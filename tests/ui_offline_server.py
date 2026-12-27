"""Run the dashboard with made-up market data and no internet access.

Used by tests/dashboard_basic_smoke.mjs so the UI check gives the same answer
on every run: on a laptop, in GitHub Actions, or when Yahoo is down or rate
limits cloud IPs. It changes nothing in the app itself.

    python tests/ui_offline_server.py --port 8123

What it does before the app is imported:
  * replaces the dashboard's yfinance module with a fake whose
    Ticker(...).history(...) returns a fixed, seeded price series, and points
    the backtest service's own Yahoo download and the Hyperliquid download at
    the same kind of fake;
  * blocks every outbound network connection except to this machine, so any
    page that still reaches the internet fails the test instead of passing by
    luck.

The database paths come from the usual environment variables
(MARKET_DATA_DB_PATH, TRADES_DB_PATH, MARKET_HOURS_CONFIG); the test points
them at a throwaway folder.
"""
from __future__ import annotations

import argparse
import ipaddress
import math
import os
import random
import socket
import sys
import zlib
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

import pandas as pd  # noqa: E402  (installed with yfinance)

_PERIOD_DAYS = {
    "1d": 1, "5d": 5, "7d": 7, "1mo": 31, "60d": 60, "3mo": 92, "6mo": 183,
    "ytd": 366, "1y": 366, "2y": 731, "5y": 1827, "10y": 3653, "max": 3653,
}
_INTRADAY_MINUTES = {"1m": 1, "2m": 2, "5m": 5, "15m": 15, "30m": 30, "60m": 60, "90m": 90, "1h": 60}


def _candle_times(start: datetime, end: datetime, interval: str) -> list[datetime]:
    """Weekday timestamps in [start, end): daily closes or regular-hours bars."""
    times: list[datetime] = []
    day = start.replace(hour=0, minute=0, second=0, microsecond=0)
    step_minutes = _INTRADAY_MINUTES.get(interval)
    while day < end:
        if day.weekday() < 5:
            if step_minutes is None:
                times.append(day)
            else:
                # 9:30 to 16:00 New York, written in UTC (EST offset; DST does
                # not matter for a smoke test).
                bar = day.replace(hour=14, minute=30)
                close = day.replace(hour=21, minute=0)
                while bar < close:
                    if start <= bar < end:
                        times.append(bar)
                    bar += timedelta(minutes=step_minutes)
        day += timedelta(days=1)
    return times


def _price_rows(symbol: str, interval: str, times: list[datetime]) -> list[tuple]:
    """(open, high, low, close, volume) per timestamp. Same symbol, same prices on
    every run: a gentle trend with swings and noise, so trendline and channel
    strategies have something to draw."""
    rng = random.Random(zlib.crc32(f"{symbol}|{interval}".encode()))
    base = 50 + (zlib.crc32(symbol.encode()) % 400)
    rows = []
    for t in times:
        days = (t - datetime(2000, 1, 1, tzinfo=timezone.utc)).total_seconds() / 86_400
        trend = base * (1 + 0.0004 * (days % 3650))
        swing = 0.08 * base * math.sin(days / 23.0) + 0.04 * base * math.sin(days / 7.3)
        close = max(1.0, trend + swing + rng.gauss(0, 0.012 * base))
        open_ = close * (1 + rng.gauss(0, 0.006))
        high = max(open_, close) * (1 + abs(rng.gauss(0, 0.005)))
        low = min(open_, close) * (1 - abs(rng.gauss(0, 0.005)))
        rows.append((open_, high, low, close, float(rng.randint(500_000, 5_000_000))))
    return rows


class _FakeTicker:
    def __init__(self, symbol: str):
        self.symbol = symbol.upper()

    def history(self, period: str | None = None, interval: str = "1d", start=None, end=None, **_kwargs):
        interval = (interval or "1d").lower()
        now = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
        if start is not None:
            begin = pd.Timestamp(start, tz="UTC").to_pydatetime()
            finish = pd.Timestamp(end, tz="UTC").to_pydatetime() if end is not None else now
        else:
            begin = now - timedelta(days=_PERIOD_DAYS.get((period or "1y").lower(), 366))
            finish = now + timedelta(days=1)
        times = _candle_times(begin, min(finish, now + timedelta(days=1)), interval)
        if not times:
            return pd.DataFrame(columns=["Open", "High", "Low", "Close", "Volume"])

        rows = _price_rows(self.symbol, interval, times)
        index = pd.DatetimeIndex(times).tz_convert("America/New_York")
        return pd.DataFrame(rows, index=index, columns=["Open", "High", "Low", "Close", "Volume"])


class _FakeYFinance:
    """Only what the dashboard uses: yf.Ticker(symbol).history(...)."""

    Ticker = _FakeTicker

    @staticmethod
    def download(*_args, **_kwargs):
        raise RuntimeError("yfinance.download is not available in the offline UI test")


def _fake_download_ohlcv(symbol: str, period: str, interval: str = "1d", trading_window: str = None, start=None, end=None) -> list[dict]:
    """Stand-in for backtest_service._download_ohlcv, which calls Yahoo's chart API directly."""
    if start is not None:
        start = datetime.fromtimestamp(start, timezone.utc).strftime("%Y-%m-%d %H:%M")
        end = datetime.fromtimestamp(end, timezone.utc).strftime("%Y-%m-%d %H:%M") if end is not None else None
    frame = _FakeTicker(symbol).history(period=period, interval=interval, start=start, end=end)
    date_fmt = "%Y-%m-%d %H:%M" if interval in ("1h", "30m") else "%Y-%m-%d"
    candles = []
    for stamp, row in frame.iterrows():
        utc = stamp.tz_convert("UTC")
        candles.append({
            "time": int(utc.timestamp()), "date": utc.strftime(date_fmt),
            "open": round(float(row["Open"]), 4), "high": round(float(row["High"]), 4),
            "low": round(float(row["Low"]), 4), "close": round(float(row["Close"]), 4),
            "volume": float(row["Volume"]),
        })
    return candles


_HL_SECONDS = {"m": 60, "h": 3600, "d": 86_400}


def _fake_download_hyperliquid(coin: str, tf: str, period: str, range_start=None, range_end=None):
    """Stand-in for server._download_hyperliquid_candles: 24/7 bars, newest 5000 at most."""
    base_tf = "1d" if tf == "5d" else tf
    step = int(base_tf[:-1]) * _HL_SECONDS[base_tf[-1]]
    now = int(datetime.now(timezone.utc).timestamp())
    end = min(range_end if range_end is not None else now, now)
    begin = range_start if range_start is not None else end - 86_400
    first = max(begin - begin % step, end - end % step - 4999 * step)
    times = [datetime.fromtimestamp(t, timezone.utc) for t in range(first, end, step) if t >= begin]
    candles = [
        {"time": int(t.timestamp()), "date": t.strftime("%Y-%m-%d %H:%M"),
         "open": o, "high": h, "low": l, "close": c, "volume": v, "session": "24/7"}
        for t, (o, h, l, c, v) in zip(times, _price_rows(f"HL:{coin.upper()}", base_tf, times))
    ]
    if tf == "5d":
        from tradingview_mcp.ui import server
        candles = server._aggregate_candles(candles, 5 * 86_400)
    return candles, tf, period


def _block_outbound_network() -> None:
    real_connect = socket.socket.connect
    real_connect_ex = socket.socket.connect_ex

    def _is_local(address) -> bool:
        if isinstance(address, (str, bytes)):  # Unix socket path
            return True
        host = address[0] if isinstance(address, tuple) else str(address)
        if host in ("localhost", ""):
            return True
        try:
            return ipaddress.ip_address(host).is_loopback
        except ValueError:
            return False

    def connect(sock, address):
        if not _is_local(address):
            raise OSError(f"offline UI test: outbound connection to {address!r} blocked")
        return real_connect(sock, address)

    def connect_ex(sock, address):
        if not _is_local(address):
            raise OSError(f"offline UI test: outbound connection to {address!r} blocked")
        return real_connect_ex(sock, address)

    socket.socket.connect = connect
    socket.socket.connect_ex = connect_ex


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, required=True)
    args = parser.parse_args()

    for name in ("MARKET_DATA_DB_PATH", "TRADES_DB_PATH"):
        if not os.environ.get(name):
            sys.exit(f"{name} must point at a throwaway file for the offline UI test")

    # A proxy on this machine would let traffic slip past the block below.
    for name in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"):
        os.environ.pop(name, None)
    sys.modules["yfinance"] = _FakeYFinance  # before the app imports it
    _block_outbound_network()

    import uvicorn
    from tradingview_mcp.ui import server

    from tradingview_mcp.core.services import backtest_service

    server.yf = _FakeYFinance
    backtest_service._download_ohlcv = _fake_download_ohlcv
    server._download_hyperliquid_candles = _fake_download_hyperliquid
    uvicorn.run(server.app, host=args.host, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
