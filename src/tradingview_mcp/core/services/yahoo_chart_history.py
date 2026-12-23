"""Adjusted chart candles shared by the dashboard and intraday research."""
from datetime import date as calendar_date, timedelta

import yfinance as yf

from .market_data_store import SymbolUnavailable
from .market_hours import (load_market_config, normalize_trading_window,
                           timestamp_in_trading_window, market_session_label)


def _download_market_candles(yf_symbol: str, timeframe: str = "1d", period: str = "1y", trading_window: str = None, start_date: str = None, end_date: str = None) -> tuple[list[dict], str, str]:
    """
    Fetch OHLCV candles via yfinance with automatic range clamping & resampling:
      - 5m, 15m, 30m: max 60d
      - 1h, 4h, 12h: max 2y
      - 12h: resampled from 1h
      - 1d, 5d: up to max
    Returns (candles, actual_timeframe, actual_period)
    """
    import math
    tf = timeframe.lower().strip()
    if tf in ("daily", "1day"):
        tf = "1d"
    elif tf in ("weekly", "1week"):
        tf = "5d"
    elif tf in ("hourly", "60m"):
        tf = "1h"

    req_period = period.lower().strip()
    actual_period = req_period

    if tf in ("5m", "15m", "30m") and req_period in ("3mo", "6mo", "1y", "2y", "5y", "max"):
        actual_period = "60d"
    elif tf in ("1h", "4h", "12h") and req_period in ("5y", "max"):
        actual_period = "2y"

    fetch_tf = "1h" if tf in ("4h", "12h") else tf

    market_config = load_market_config()
    selected_window = normalize_trading_window(trading_window, market_config)
    candles = []
    try:
        ticker = yf.Ticker(yf_symbol)
        include_extended_hours = selected_window != "regular market"
        if start_date:
            # Yahoo end is exclusive; UI captured dates are inclusive.
            exclusive_end = (calendar_date.fromisoformat(end_date) + timedelta(days=1)).isoformat()
            df = ticker.history(start=start_date, end=exclusive_end, interval=fetch_tf, prepost=include_extended_hours, auto_adjust=True)
        else:
            df = ticker.history(period=actual_period, interval=fetch_tf, prepost=include_extended_hours, auto_adjust=True)
        if df is not None and not df.empty:
            if tf in ("4h", "12h"):
                df = df.resample(tf).agg({
                    "Open": "first", "High": "max", "Low": "min", "Close": "last", "Volume": "sum"
                }).dropna()

            fmt = "%Y-%m-%d %H:%M" if tf in ("5m", "15m", "30m", "1h", "4h", "12h") else "%Y-%m-%d"
            for date, row in df.iterrows():
                if start_date and not (start_date <= date.strftime("%Y-%m-%d") <= end_date):
                    continue
                if tf in ("5m", "15m", "30m", "1h", "4h", "12h"):
                    candle_time = date.to_pydatetime() if hasattr(date, "to_pydatetime") else date
                    if not timestamp_in_trading_window(candle_time, selected_window, market_config):
                        continue
                o = float(row["Open"])
                h = float(row["High"])
                l = float(row["Low"])
                c = float(row["Close"])
                v = float(row.get("Volume", 0.0))
                if any(math.isnan(x) for x in (o, h, l, c)):
                    continue
                candles.append({
                    "time": int(date.timestamp()),
                    "exchange_timezone": str(getattr(date, "tzinfo", None) or "UTC"),
                    "date": date.strftime(fmt),
                    "open": round(o, 4),
                    "high": round(h, 4),
                    "low": round(l, 4),
                    "close": round(c, 4),
                    "volume": round(v, 2),
                    "session": market_session_label(candle_time, market_config) if tf in ("5m", "15m", "30m", "1h", "4h", "12h") else "regular market",
                })
    except Exception:
        raise

    if not candles:
        # yfinance raises YFRateLimitError for rate limits, so an empty frame is
        # specific to this symbol/window and must not pause Yahoo for every symbol.
        raise SymbolUnavailable(f"Yahoo returned no usable candles for {yf_symbol}; the symbol may not exist or the requested window has no data")
    return candles, tf, actual_period
