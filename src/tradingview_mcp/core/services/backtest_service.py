"""
Backtesting Service for tradingview-mcp — v3 (v0.7.0)

Pure Python — no pandas, no numpy, no external backtesting libraries.

Supported strategies (6):
  rsi, bollinger, macd, ema_cross, supertrend, donchian

v0.7.0 additions:
  - 1h (hourly) timeframe support
  - Full trade log with per-trade detail
  - Equity curve data points
  - Walk-forward backtesting (overfitting detection)
"""
from __future__ import annotations

import json
import math
import statistics
import urllib.request
from datetime import datetime, timedelta, timezone
from typing import Optional
import importlib.util
from pathlib import Path
from zoneinfo import ZoneInfo

from tradingview_mcp.core.services.indicators_calc import (
    calc_rsi, calc_bollinger, calc_macd, calc_ema, calc_supertrend, calc_donchian,
    calc_vwma, calc_atr, calc_sma,
)
from tradingview_mcp.core.services.volume_price_breakout import run_volume_price_breakout

_UA       = "tradingview-mcp/0.7.0 backtest-bot"
_YF_BASE  = "https://query1.finance.yahoo.com/v8/finance/chart"

_VALID_PERIODS   = {"5d", "1mo", "3mo", "6mo", "1y", "2y", "5y"}
_VALID_INTERVALS = {"1d", "1h", "30m"}

# Annualization factor for Sharpe ratio
_ANNUALIZATION = {"1d": 252, "1h": 252 * 6, "30m": 252 * 13}

_STRATEGY_LABELS = {
    "rsi":        "RSI Oversold/Overbought",
    "bollinger":  "Bollinger Band Mean Reversion",
    "macd":       "MACD Crossover",
    "ema_cross":  "EMA 20/50 Golden/Death Cross",
    "supertrend": "Supertrend (ATR-based Trend Following)",
    "donchian":   "Donchian Channel Breakout",
    "vwma17":       "VWMA 17 Crossover (ATR Stop/TP)",
    "higher_highs": "Higher Highs / Lower Lows (MTF Structure)",
    "enhanced_lines": "Enhanced Straight Lines (Channel + Volume Sizing)",
    "straight_line": "Straight Line (Trendline Bounce)",
    "buy_and_protect": "Buy and Protect (Regime Filtered Trend Following)",
    "volatility_harvester": "Volatility Harvester (Multi-Indicator Expansion)",
    "ema21":        "EMA 21 Price Crossover (Long + Short)",
    "enhanced_channel": "Enhanced Channel (MTF Regression Channel Bounce)",
    "sloped_lines": "Sloped Lines (Alternating Trendline Breakout)",
    "finding_peak": "Finding Peak (Weekly Reversal)",
    "volume_price_breakout": "Volume-Confirmed Price Breakout",
    "resistance_lines": "Resistance Lines (Horizontal S/R Bounce, Long Only)",
    "liquidity_exhaustion": "Liquidity & Capitulation Exhaustion (Macro Term Structure + Credit)",
}


# ─── Data Fetching ────────────────────────────────────────────────────────────

def _download_ohlcv(symbol: str, period: str, interval: str = "1d", trading_window: str = None, start=None, end=None) -> list[dict]:
    selected_window = None
    market_config = None
    if trading_window is not None:
        from tradingview_mcp.core.services.market_hours import load_market_config, normalize_trading_window
        market_config = load_market_config()
        selected_window = normalize_trading_window(trading_window, market_config)
    include_prepost = selected_window is not None and selected_window != "regular market"
    url = f"{_YF_BASE}/{symbol}?interval={interval}&range={period}&includePrePost={'true' if include_prepost else 'false'}"
    if start is not None:
        from urllib.parse import urlencode
        url = f"{_YF_BASE}/{symbol}?" + urlencode({'interval': interval, 'period1': start, 'period2': end,
                                                   'includePrePost': 'true' if include_prepost else 'false'})
    req = urllib.request.Request(url, headers={"User-Agent": _UA})

    data = None
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except Exception as exc:
        if getattr(exc, 'code', None) == 429:
            raise  # Let the shared store enforce Retry-After instead of proxy retries.

    if data is None:
        try:
            from tradingview_mcp.core.services.proxy_manager import build_opener_with_proxy
            opener = build_opener_with_proxy(_UA)
            with opener.open(url, timeout=18) as resp:
                data = json.loads(resp.read().decode("utf-8"))
        except Exception as e:
            raise RuntimeError(f"Both direct and proxy connections failed: {e}")

    result     = data["chart"]["result"][0]
    timestamps = result["timestamp"]
    q          = result["indicators"]["quote"][0]
    date_fmt   = "%Y-%m-%d %H:%M" if interval in ("1h", "30m") else "%Y-%m-%d"

    candles = []
    for i, ts in enumerate(timestamps):
        if selected_window is not None and interval in ("1h", "30m"):
            from tradingview_mcp.core.services.market_hours import timestamp_in_trading_window
            candle_time = datetime.fromtimestamp(ts, tz=timezone.utc)
            if not timestamp_in_trading_window(candle_time, selected_window, market_config):
                continue
        o, h, l, c, v = q["open"][i], q["high"][i], q["low"][i], q["close"][i], q["volume"][i]
        if None in (o, h, l, c):
            continue
        candles.append({
            "time": ts,
            "date":   datetime.fromtimestamp(ts, tz=timezone.utc).strftime(date_fmt),
            "open":   round(o, 4),
            "high":   round(h, 4),
            "low":    round(l, 4),
            "close":  round(c, 4),
            "volume": v or 0,
        })
    return candles


def _fetch_ohlcv(symbol: str, period: str, interval: str = "1d", trading_window: str = None) -> list[dict]:
    from tradingview_mcp.core.services.market_data_store import Series, get_market_store, yahoo_request_bounds
    from tradingview_mcp.core.services.market_hours import load_market_config, normalize_trading_window
    session = normalize_trading_window(trading_window or 'regular market', load_market_config())
    start, end = yahoo_request_bounds(symbol, period, session)
    result = get_market_store().history(Series('yahoo', symbol.upper(), interval, session, 'raw'), start, end,
        lambda a, b: _download_ohlcv(symbol, period, interval, session, a, b))
    # Preserve the public research candle shape and completed-bar filtering.
    return [{k: v for k, v in row.items() if k != 'time'} for row in result.candles]


def _completed_candles(candles: list[dict], symbol: str, interval: str,
                       now: datetime | None = None) -> list[dict]:
    """Exclude a provider's still-changing most recent bar from research/signals."""
    if not candles:
        return candles
    now_utc = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    latest = candles[-1]["date"]
    if interval == "1d":
        if symbol.upper().endswith("-USD"):
            # Yahoo crypto daily bars roll at UTC midnight.
            unfinished = latest == now_utc.date().isoformat()
        else:
            eastern = now_utc.astimezone(ZoneInfo("America/New_York"))
            unfinished = (latest == eastern.date().isoformat()
                          and (eastern.hour, eastern.minute) < (16, 15))
    elif interval in ("1h", "30m"):
        bar_start = datetime.fromisoformat(latest.replace(" ", "T")).replace(tzinfo=timezone.utc)
        duration = timedelta(hours=1) if interval == "1h" else timedelta(minutes=30)
        unfinished = now_utc < bar_start + duration
    else:
        unfinished = False
    return candles[:-1] if unfinished else candles


# ─── Strategy Engines ─────────────────────────────────────────────────────────

def _run_rsi(candles, oversold=40, overbought=60, period=14, include_open=False, **_):
    closes = [c["close"] for c in candles]
    rsi    = calc_rsi(closes, period)
    trades, position = [], None
    for i in range(1, len(candles)):
        if rsi[i] is None:
            continue
        price, date = candles[i]["close"], candles[i]["date"]
        if position is None and rsi[i] < oversold:
            position = {"entry_date": date, "entry_price": price, "strategy": "rsi"}
        elif position is not None and rsi[i] > overbought:
            trades.append({**position, "exit_date": date, "exit_price": price})
            position = None
    if include_open and position is not None:
        trades.append({**position, "exit_date": None, "side": "long"})
    return trades


def _run_bollinger(candles, period=20, std_mult=2.0, include_open=False, **_):
    closes = [c["close"] for c in candles]
    bb     = calc_bollinger(closes, period, std_mult)
    trades, position = [], None
    for i in range(1, len(candles)):
        if bb["lower"][i] is None:
            continue
        price, date = candles[i]["close"], candles[i]["date"]
        if position is None and price < bb["lower"][i]:
            position = {"entry_date": date, "entry_price": price, "strategy": "bollinger"}
        elif position is not None and price > bb["middle"][i]:
            trades.append({**position, "exit_date": date, "exit_price": price})
            position = None
    if include_open and position is not None:
        trades.append({**position, "exit_date": None, "side": "long"})
    return trades


def _run_macd(candles, fast=12, slow=26, signal=9, include_open=False, **_):
    closes = [c["close"] for c in candles]
    macd   = calc_macd(closes, fast, slow, signal)
    trades, position = [], None
    for i in range(1, len(candles)):
        m, s, mp, sp = macd["macd"][i], macd["signal"][i], macd["macd"][i-1], macd["signal"][i-1]
        if None in (m, s, mp, sp):
            continue
        price, date = candles[i]["close"], candles[i]["date"]
        if position is None and mp < sp and m >= s:
            position = {"entry_date": date, "entry_price": price, "strategy": "macd"}
        elif position is not None and mp > sp and m <= s:
            trades.append({**position, "exit_date": date, "exit_price": price})
            position = None
    if include_open and position is not None:
        trades.append({**position, "exit_date": None, "side": "long"})
    return trades


def _run_ema21(candles, ema_period=21, use_atr_exits=False,
               atr_period=14, atr_sl_mult=1.5, atr_tp_mult=2.0,
               include_open=False, **_):
    closes = [c["close"] for c in candles]
    highs = [c["high"] for c in candles]
    lows = [c["low"] for c in candles]
    ema = calc_ema(closes, ema_period)
    atr = calc_atr(highs, lows, closes, atr_period) if use_atr_exits else None
    trades, position = [], None
    for i in range(1, len(candles)):
        e, ep = ema[i], ema[i - 1]
        if e is None or ep is None:
            continue
        price, date = candles[i]["close"], candles[i]["date"]
        hi, lo = candles[i]["high"], candles[i]["low"]
        # Check ATR exits on open position
        if position is not None and use_atr_exits and atr is not None:
            if position["side"] == "long":
                if lo <= position["_sl"]:
                    trades.append({**position, "exit_date": date, "exit_price": position["_sl"]})
                    position = None
                    continue
                if hi >= position["_tp"]:
                    trades.append({**position, "exit_date": date, "exit_price": position["_tp"]})
                    position = None
                    continue
            else:
                if hi >= position["_sl"]:
                    trades.append({**position, "exit_date": date, "exit_price": position["_sl"]})
                    position = None
                    continue
                if lo <= position["_tp"]:
                    trades.append({**position, "exit_date": date, "exit_price": position["_tp"]})
                    position = None
                    continue
        prev_close = candles[i - 1]["close"]
        cross_up = prev_close < ep and price >= e
        cross_down = prev_close > ep and price <= e
        if cross_up:
            if position is not None and position["side"] == "short":
                trades.append({**position, "exit_date": date, "exit_price": price})
            atr_val = atr[i] if atr and atr[i] else 0
            position = {"entry_date": date, "entry_price": price,
                        "strategy": "ema21", "side": "long",
                        "_sl": price - atr_sl_mult * atr_val if use_atr_exits else 0,
                        "_tp": price + atr_tp_mult * atr_val if use_atr_exits else 0}
        elif cross_down:
            if position is not None and position["side"] == "long":
                trades.append({**position, "exit_date": date, "exit_price": price})
            atr_val = atr[i] if atr and atr[i] else 0
            position = {"entry_date": date, "entry_price": price,
                        "strategy": "ema21", "side": "short",
                        "_sl": price + atr_sl_mult * atr_val if use_atr_exits else 0,
                        "_tp": price - atr_tp_mult * atr_val if use_atr_exits else 0}
    # Strip internal keys from trade dicts
    for t in trades:
        t.pop("_sl", None)
        t.pop("_tp", None)
    if include_open and position is not None:
        trades.append({**position, "exit_date": None})
    return trades


def _run_ema_cross(candles, fast_period=20, slow_period=50, include_open=False, **_):
    closes   = [c["close"] for c in candles]
    ema_fast = calc_ema(closes, fast_period)
    ema_slow = calc_ema(closes, slow_period)
    trades, position = [], None
    for i in range(1, len(candles)):
        f, s, fp, sp = ema_fast[i], ema_slow[i], ema_fast[i-1], ema_slow[i-1]
        if None in (f, s, fp, sp):
            continue
        price, date = candles[i]["close"], candles[i]["date"]
        if position is None and fp < sp and f >= s:
            position = {"entry_date": date, "entry_price": price, "strategy": "ema_cross"}
        elif position is not None and fp > sp and f <= s:
            trades.append({**position, "exit_date": date, "exit_price": price})
            position = None
    if include_open and position is not None:
        trades.append({**position, "exit_date": None, "side": "long"})
    return trades


def _run_supertrend(candles, atr_period=10, multiplier=3.0, include_open=False, **_):
    highs  = [c["high"]  for c in candles]
    lows   = [c["low"]   for c in candles]
    closes = [c["close"] for c in candles]
    st     = calc_supertrend(highs, lows, closes, atr_period, multiplier)
    trades, position = [], None
    for i in range(1, len(candles)):
        d, dp = st["direction"][i], st["direction"][i - 1]
        if d is None or dp is None:
            continue
        price, date = candles[i]["close"], candles[i]["date"]
        if position is None and dp == -1 and d == 1:
            position = {"entry_date": date, "entry_price": price, "strategy": "supertrend"}
        elif position is not None and dp == 1 and d == -1:
            trades.append({**position, "exit_date": date, "exit_price": price})
            position = None
    if include_open and position is not None:
        trades.append({**position, "exit_date": None, "side": "long"})
    return trades


def _run_donchian(candles, period=20, include_open=False, **_):
    highs  = [c["high"] for c in candles]
    lows   = [c["low"]  for c in candles]
    dc     = calc_donchian(highs, lows, period)
    trades, position = [], None
    for i in range(1, len(candles)):
        if dc["upper"][i - 1] is None:
            continue
        price, date = candles[i]["close"], candles[i]["date"]
        # The preceding channel is the last fully known breakout boundary.
        if position is None and price > dc["upper"][i - 1]:
            position = {"entry_date": date, "entry_price": price, "strategy": "donchian"}
        elif position is not None and price < dc["lower"][i - 1]:
            trades.append({**position, "exit_date": date, "exit_price": price})
            position = None
    if include_open and position is not None:
        trades.append({**position, "exit_date": None, "side": "long"})
    return trades


def _calc_efficiency_ratio(closes: list[float], period: int = 50) -> list[float | None]:
    """
    Kaufman Efficiency Ratio — measures trend strength per bar.

    ER = |net change over period| / sum(|bar-to-bar changes| over period)
    Near 1.0 = strong trend, near 0.0 = choppy/mean-reverting.
    """
    n = len(closes)
    result: list[float | None] = [None] * n
    if n < period + 1:
        return result
    for i in range(period, n):
        net_change = abs(closes[i] - closes[i - period])
        sum_changes = sum(abs(closes[j] - closes[j - 1]) for j in range(i - period + 1, i + 1))
        result[i] = net_change / sum_changes if sum_changes > 0 else 0.0
    return result


def _run_vwma17(candles, vwma_length=17, atr_length=14, atr_multiplier=1.5, tp_multiplier=2.0,
                er_period=50, er_threshold=0.3, sma_trending=200, sma_choppy=100,
                include_open=False, **_):
    """
    VWMA 17 Strategy — with adaptive SMA trend filter.

    Adaptive trend filter:
      Uses Kaufman Efficiency Ratio to detect trending vs choppy regimes.
      ER > threshold (trending) → use longer SMA (200) as filter
      ER <= threshold (choppy)  → use shorter SMA (100) as filter

    Entry:
      Long  → close crosses above VWMA(17) AND close > active SMA
      Short → close crosses below VWMA(17) AND close < active SMA

    Exit:
      ATR-based stop loss and take profit per trade.
      Long  SL = entry - ATR * atr_multiplier,  TP = entry + ATR * tp_multiplier
      Short SL = entry + ATR * atr_multiplier,  TP = entry - ATR * tp_multiplier
    """
    closes  = [c["close"]  for c in candles]
    highs   = [c["high"]   for c in candles]
    lows    = [c["low"]    for c in candles]
    volumes = [c["volume"] for c in candles]

    vwma     = calc_vwma(closes, volumes, vwma_length)
    atr      = calc_atr(highs, lows, closes, atr_length)
    sma_long = calc_sma(closes, sma_trending)
    sma_short = calc_sma(closes, sma_choppy)
    er       = _calc_efficiency_ratio(closes, er_period)

    trades   = []
    position = None  # None, or dict with side="long"/"short"

    for i in range(1, len(candles)):
        if vwma[i] is None or vwma[i - 1] is None or atr[i] is None:
            continue

        price = candles[i]["close"]
        high  = candles[i]["high"]
        low   = candles[i]["low"]
        date  = candles[i]["date"]

        # Check exits first (stop loss / take profit hit during this bar)
        if position is not None:
            if position["side"] == "long":
                if low <= position["stop_loss"]:
                    trades.append({
                        "entry_date":  position["entry_date"],
                        "entry_price": position["entry_price"],
                        "exit_date":   date,
                        "exit_price":  position["stop_loss"],
                        "strategy":    "vwma17",
                        "side":        "long",
                        "exit_reason": "stop_loss",
                    })
                    position = None
                elif high >= position["take_profit"]:
                    trades.append({
                        "entry_date":  position["entry_date"],
                        "entry_price": position["entry_price"],
                        "exit_date":   date,
                        "exit_price":  position["take_profit"],
                        "strategy":    "vwma17",
                        "side":        "long",
                        "exit_reason": "take_profit",
                    })
                    position = None
            elif position["side"] == "short":
                if high >= position["stop_loss"]:
                    trades.append({
                        "entry_date":  position["entry_date"],
                        "entry_price": position["entry_price"],
                        "exit_date":   date,
                        "exit_price":  position["stop_loss"],
                        "strategy":    "vwma17",
                        "side":        "short",
                        "exit_reason": "stop_loss",
                        "short":       True,
                    })
                    position = None
                elif low <= position["take_profit"]:
                    trades.append({
                        "entry_date":  position["entry_date"],
                        "entry_price": position["entry_price"],
                        "exit_date":   date,
                        "exit_price":  position["take_profit"],
                        "strategy":    "vwma17",
                        "side":        "short",
                        "exit_reason": "take_profit",
                        "short":       True,
                    })
                    position = None

        # Pick active SMA based on efficiency ratio (adaptive filter)
        if position is None:
            trending = er[i] is not None and er[i] > er_threshold
            sma = sma_long if trending else sma_short
            active_sma = sma[i]

            if active_sma is None:
                continue

            trend_up   = price > active_sma
            trend_down = price < active_sma

            # Long: close crosses above VWMA AND price above active SMA (uptrend)
            if closes[i - 1] <= vwma[i - 1] and closes[i] > vwma[i] and trend_up:
                stop_loss   = price - atr[i] * atr_multiplier
                take_profit = price + atr[i] * tp_multiplier
                position = {
                    "entry_date":  date,
                    "entry_price": price,
                    "side":        "long",
                    "stop_loss":   stop_loss,
                    "take_profit": take_profit,
                    "strategy":    "vwma17",
                }
            # Short: close crosses below VWMA AND price below active SMA (downtrend)
            elif closes[i - 1] >= vwma[i - 1] and closes[i] < vwma[i] and trend_down:
                stop_loss   = price + atr[i] * atr_multiplier
                take_profit = price - atr[i] * tp_multiplier
                position = {
                    "entry_date":  date,
                    "entry_price": price,
                    "side":        "short",
                    "stop_loss":   stop_loss,
                    "take_profit": take_profit,
                    "strategy":    "vwma17",
                }

    if include_open and position is not None:
        trades.append({**position, "exit_date": None})
    return trades


def _aggregate_candles(candles: list[dict], factor: int = 8) -> list[dict]:
    """Aggregate lower-timeframe candles into higher-timeframe bars."""
    htf: list[dict] = []
    for start in range(0, len(candles), factor):
        chunk = candles[start : start + factor]
        if not chunk:
            continue
        htf.append({
            "date":   chunk[0]["date"],
            "open":   chunk[0]["open"],
            "high":   max(c["high"] for c in chunk),
            "low":    min(c["low"] for c in chunk),
            "close":  chunk[-1]["close"],
            "volume": sum(c["volume"] for c in chunk),
        })
    return htf


def _find_swings(highs: list[float], lows: list[float], lookback: int = 5
                 ) -> tuple[list[tuple[int, float, int]], list[tuple[int, float, int]]]:
    """Detect swing highs/lows. Returns (swing_highs, swing_lows) as (bar, price, confirmed_at)."""
    n = len(highs)
    swing_highs: list[tuple[int, float, int]] = []
    swing_lows: list[tuple[int, float, int]] = []
    for i in range(lookback, n - lookback):
        window = range(i - lookback, i + lookback + 1)
        if all(highs[i] >= highs[j] for j in window):
            swing_highs.append((i, highs[i], i + lookback))
        if all(lows[i] <= lows[j] for j in window):
            swing_lows.append((i, lows[i], i + lookback))
    return swing_highs, swing_lows


def _get_structure(confirmed_highs: list[tuple[int, float]],
                   confirmed_lows: list[tuple[int, float]],
                   min_swings: int = 2) -> str:
    """Assess market structure: 'bullish', 'bearish', or 'neutral'."""
    need = min_swings + 1
    if len(confirmed_highs) < need or len(confirmed_lows) < need:
        return "neutral"
    rh = [p for _, p in confirmed_highs[-need:]]
    rl = [p for _, p in confirmed_lows[-need:]]
    hh = all(rh[j + 1] > rh[j] for j in range(min_swings))
    hl = all(rl[j + 1] > rl[j] for j in range(min_swings))
    lh = all(rh[j + 1] < rh[j] for j in range(min_swings))
    ll = all(rl[j + 1] < rl[j] for j in range(min_swings))
    if hh and hl:
        return "bullish"
    if lh and ll:
        return "bearish"
    return "neutral"


def _run_higher_highs(candles, pivot_lookback=5, min_swings=2, htf_multiplier=8,
                      include_open=False, **_):
    """
    Higher Highs / Lower Lows — multi-timeframe market structure strategy.

    HTF (aggregated): detect trend via swing structure (HH/HL = bullish, LH/LL = bearish)
    LTF (raw candles): time entries on pullbacks (higher low for long, lower high for short)
    Exit: HTF structure break.
    """
    highs  = [c["high"]  for c in candles]
    lows   = [c["low"]   for c in candles]
    closes = [c["close"] for c in candles]

    htf_candles = _aggregate_candles(candles, htf_multiplier)
    htf_highs   = [c["high"] for c in htf_candles]
    htf_lows    = [c["low"]  for c in htf_candles]
    htf_sh, htf_sl = _find_swings(htf_highs, htf_lows, pivot_lookback)

    htf_sh_ltf = [(idx, price, (conf + 1) * htf_multiplier - 1) for idx, price, conf in htf_sh]
    htf_sl_ltf = [(idx, price, (conf + 1) * htf_multiplier - 1) for idx, price, conf in htf_sl]

    ltf_sh, ltf_sl = _find_swings(highs, lows, pivot_lookback)

    trades: list[dict]   = []
    position: dict | None = None

    htf_confirmed_highs: list[tuple[int, float]] = []
    htf_confirmed_lows:  list[tuple[int, float]] = []
    ltf_confirmed_highs: list[tuple[int, float]] = []
    ltf_confirmed_lows:  list[tuple[int, float]] = []

    htf_sh_ptr = htf_sl_ptr = ltf_sh_ptr = ltf_sl_ptr = 0

    for i in range(len(candles)):
        date  = candles[i]["date"]
        price = closes[i]

        new_htf_high = new_htf_low = False
        while htf_sh_ptr < len(htf_sh_ltf) and htf_sh_ltf[htf_sh_ptr][2] <= i:
            htf_confirmed_highs.append(htf_sh_ltf[htf_sh_ptr][:2])
            htf_sh_ptr += 1
            new_htf_high = True
        while htf_sl_ptr < len(htf_sl_ltf) and htf_sl_ltf[htf_sl_ptr][2] <= i:
            htf_confirmed_lows.append(htf_sl_ltf[htf_sl_ptr][:2])
            htf_sl_ptr += 1
            new_htf_low = True

        new_ltf_high = new_ltf_low = False
        while ltf_sh_ptr < len(ltf_sh) and ltf_sh[ltf_sh_ptr][2] <= i:
            ltf_confirmed_highs.append(ltf_sh[ltf_sh_ptr][:2])
            ltf_sh_ptr += 1
            new_ltf_high = True
        while ltf_sl_ptr < len(ltf_sl) and ltf_sl[ltf_sl_ptr][2] <= i:
            ltf_confirmed_lows.append(ltf_sl[ltf_sl_ptr][:2])
            ltf_sl_ptr += 1
            new_ltf_low = True

        if position is not None:
            if position["side"] == "long" and new_htf_low and len(htf_confirmed_lows) >= 2:
                if htf_confirmed_lows[-1][1] < htf_confirmed_lows[-2][1]:
                    trades.append({
                        "entry_date": position["entry_date"], "entry_price": position["entry_price"],
                        "exit_date": date, "exit_price": price,
                        "side": "long", "exit_reason": "htf_structure_break", "strategy": "higher_highs",
                    })
                    position = None
            elif position["side"] == "short" and new_htf_high and len(htf_confirmed_highs) >= 2:
                if htf_confirmed_highs[-1][1] > htf_confirmed_highs[-2][1]:
                    trades.append({
                        "entry_date": position["entry_date"], "entry_price": position["entry_price"],
                        "exit_date": date, "exit_price": price,
                        "side": "short", "exit_reason": "htf_structure_break", "strategy": "higher_highs",
                    })
                    position = None

        if position is None:
            htf_struct = _get_structure(htf_confirmed_highs, htf_confirmed_lows, min_swings)
            if htf_struct == "bullish" and new_ltf_low and len(ltf_confirmed_lows) >= 2:
                if ltf_confirmed_lows[-1][1] > ltf_confirmed_lows[-2][1]:
                    position = {"entry_date": date, "entry_price": price, "side": "long"}
            elif htf_struct == "bearish" and new_ltf_high and len(ltf_confirmed_highs) >= 2:
                if ltf_confirmed_highs[-1][1] < ltf_confirmed_highs[-2][1]:
                    position = {"entry_date": date, "entry_price": price, "side": "short"}

    if include_open and position is not None:
        trades.append({**position, "exit_date": None, "strategy": "higher_highs"})
    return trades


# ─── Dynamic Importer for Standalone Strategies ───────────────────────────────

def _get_dynamic_runner(file_name: str, func_name: str):
    """Returns a callable matching the signature of strategy functions via dynamic import."""
    def runner(candles, **kwargs):
        base_dir = Path(__file__).resolve().parent.parent.parent.parent.parent
        strategy_path = base_dir / "strategies" / file_name

        # Also check subdirectory named after strategy (e.g. strategies/enhanced_lines/enhanced_lines_strategy.py)
        if not strategy_path.exists():
            stem = file_name.replace("_strategy.py", "")
            strategy_path = base_dir / "strategies" / stem / file_name

        if not strategy_path.exists():
            raise FileNotFoundError(f"Strategy file not found: {strategy_path}")
            
        spec = importlib.util.spec_from_file_location("dynamic_strategy", strategy_path)
        if spec is None or spec.loader is None:
            raise ImportError(f"Could not load strategy from {strategy_path}")
            
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        
        if not hasattr(module, func_name):
            raise AttributeError(f"Function {func_name} not found in {file_name}")
            
        strategy_func = getattr(module, func_name)
        return strategy_func(candles, **kwargs)
    return runner

_finding_peak = _get_dynamic_runner("finding_peak_strategy.py", "run_finding_peak")


def _finding_peak_trades(candles, **kwargs):
    if not candles or len(candles[0]["date"]) != 10:
        return []
    return _finding_peak(candles, **kwargs).get("trades", [])


_STRATEGY_MAP = {
    "rsi":          _run_rsi,
    "bollinger":    _run_bollinger,
    "macd":         _run_macd,
    "ema_cross":    _run_ema_cross,
    "supertrend":   _run_supertrend,
    "donchian":     _run_donchian,
    "vwma17":       _run_vwma17,
    "higher_highs": _run_higher_highs,
    "enhanced_lines": _get_dynamic_runner("enhanced_lines_strategy.py", "run_enhanced_lines"),
    "straight_line": _get_dynamic_runner("straight_line_strategy.py", "run_straight_line"),
    "buy_and_protect": _get_dynamic_runner("buy_and_protect_strategy.py", "run_buy_and_protect"),
    "volatility_harvester": _get_dynamic_runner("volatility_harvester_strategy.py", "run_volatility_harvester"),
    "ema21":        _run_ema21,
    "enhanced_channel": _get_dynamic_runner("enhanced_channel_strategy.py", "run_enhanced_channel_trades"),
    "finding_peak": _finding_peak_trades,
    "sloped_lines": _get_dynamic_runner("sloped_lines_strategy.py", "run_sloped_lines_trades"),
    "volume_price_breakout": run_volume_price_breakout,
    "resistance_lines": _get_dynamic_runner("resistance_lines_strategy.py", "run_resistance_lines"),
    "liquidity_exhaustion": _get_dynamic_runner("liquidity_exhaustion_strategy.py", "run_liquidity_exhaustion_trades"),
}


# ─── Transaction Costs ────────────────────────────────────────────────────────

def _apply_costs(trades: list[dict], commission_pct: float, slippage_pct: float) -> list[dict]:
    total_cost_pct = (commission_pct + slippage_pct) * 2
    result = []
    for t in trades:
        if t.get("side") == "short":
            gross = (t["entry_price"] - t["exit_price"]) / t["entry_price"] * 100
        else:
            gross = (t["exit_price"] - t["entry_price"]) / t["entry_price"] * 100
        net   = round(gross - total_cost_pct, 3)
        result.append({**t, "return_pct": net, "gross_return_pct": round(gross, 3),
                        "cost_pct": round(-total_cost_pct, 3)})
    return result


# ─── Trade Log & Equity Curve ─────────────────────────────────────────────────

def _realized_pnl(trade: dict, capital: float) -> float:
    """Convert a net trade return into account P&L using its actual exposure."""
    if "shares" in trade:
        exposure = float(trade["shares"]) * float(trade["entry_price"])
    else:
        exposure = capital * float(trade.get("size_pct", 1.0))
    return exposure * float(trade["return_pct"]) / 100.0

def _build_trade_log(trades: list[dict], initial_capital: float) -> list[dict]:
    """Full per-trade log with holding days, running capital, cumulative return."""
    capital = initial_capital
    log = []
    for i, t in enumerate(trades):
        capital_before = capital
        pnl = _realized_pnl(t, capital)
        capital += pnl
        cum_return = round((capital - initial_capital) / initial_capital * 100, 2)
        try:
            entry_dt     = datetime.fromisoformat(t["entry_date"].replace(" ", "T"))
            exit_dt      = datetime.fromisoformat(t["exit_date"].replace(" ", "T"))
            holding_days = max(1, (exit_dt - entry_dt).days)
        except Exception:
            holding_days = None
        log.append({
            "trade_no":              i + 1,
            "entry_date":            t["entry_date"],
            "entry_price":           t["entry_price"],
            "exit_date":             t["exit_date"],
            "exit_price":            t["exit_price"],
            "side":                  t.get("side", "long"),
            "shares":                t.get("shares"),
            "size_pct":              t.get("size_pct"),
            "exit_reason":           t.get("exit_reason"),
            "pnl_usd":               round(pnl, 2),
            "holding_days":          holding_days,
            "return_pct":            t["return_pct"],
            "gross_return_pct":      t.get("gross_return_pct", t["return_pct"]),
            "cost_pct":              t.get("cost_pct", 0),
            "capital_before":        round(capital_before, 2),
            "capital_after":         round(capital, 2),
            "cumulative_return_pct": cum_return,
        })
    return log


def _build_equity_curve(trades: list[dict], initial_capital: float) -> list[dict]:
    """Equity curve: capital + drawdown at each trade exit."""
    capital = initial_capital
    peak    = capital
    curve   = [{"date": "start", "equity": round(capital, 2), "drawdown_pct": 0.0}]
    for t in trades:
        capital += _realized_pnl(t, capital)
        peak     = max(peak, capital)
        dd       = round((peak - capital) / peak * 100, 2)
        curve.append({
            "date":         t["exit_date"],
            "equity":       round(capital, 2),
            "drawdown_pct": -dd,
        })
    return curve


# ─── Metrics ──────────────────────────────────────────────────────────────────

def _calc_metrics(trades: list[dict], initial_capital: float, interval: str = "1d") -> dict:
    empty = {
        "total_trades": 0, "win_rate_pct": 0, "winning_trades": 0, "losing_trades": 0,
        "total_return_pct": 0, "final_capital": initial_capital,
        "avg_gain_pct": 0, "avg_loss_pct": 0, "max_drawdown_pct": 0,
        "profit_factor": 0, "sharpe_ratio": 0, "calmar_ratio": 0,
        "expectancy_pct": 0, "best_trade": None, "worst_trade": None,
    }
    if not trades:
        return empty

    winners = [t for t in trades if t["return_pct"] > 0]
    losers  = [t for t in trades if t["return_pct"] <= 0]

    capital = initial_capital
    peak    = capital
    max_dd  = 0.0
    returns = []
    pnls = []
    for t in trades:
        pnl = _realized_pnl(t, capital)
        r = pnl / capital if capital else 0.0
        capital += pnl
        pnls.append(pnl)
        returns.append(r)
        peak   = max(peak, capital)
        max_dd = max(max_dd, (peak - capital) / peak * 100)

    total_return  = (capital - initial_capital) / initial_capital * 100
    avg_gain      = sum(t["return_pct"] for t in winners) / len(winners) if winners else 0
    avg_loss      = sum(t["return_pct"] for t in losers)  / len(losers)  if losers  else 0
    gp            = sum(p for p in pnls if p > 0)
    gl            = abs(sum(p for p in pnls if p <= 0))
    profit_factor = round(gp / gl, 2) if gl > 0 else float("inf")

    ann  = _ANNUALIZATION.get(interval, 252)
    sharpe = 0.0
    if len(returns) > 1:
        mean_r = statistics.mean(returns)
        std_r  = statistics.stdev(returns)
        if std_r > 0:
            sharpe = round((mean_r - 0.04 / ann) / std_r * math.sqrt(ann), 2)

    calmar = round(total_return / max_dd, 2) if max_dd > 0 else 0.0

    wr         = len(winners) / len(trades)
    expectancy = round(wr * avg_gain + (1 - wr) * avg_loss, 2)
    best       = max(trades, key=lambda t: t["return_pct"])
    worst      = min(trades, key=lambda t: t["return_pct"])

    return {
        "total_trades":     len(trades),
        "winning_trades":   len(winners),
        "losing_trades":    len(losers),
        "win_rate_pct":     round(wr * 100, 1),
        "final_capital":    round(capital, 2),
        "total_return_pct": round(total_return, 2),
        "avg_gain_pct":     round(avg_gain, 2),
        "avg_loss_pct":     round(avg_loss, 2),
        "max_drawdown_pct": round(-max_dd, 2),
        "profit_factor":    profit_factor,
        "sharpe_ratio":     sharpe,
        "calmar_ratio":     calmar,
        "expectancy_pct":   expectancy,
        "best_trade":       {k: best[k]  for k in ("entry_date", "exit_date", "return_pct")},
        "worst_trade":      {k: worst[k] for k in ("entry_date", "exit_date", "return_pct")},
    }


def _finding_peak_metrics(result, initial_capital):
    trades = result["trades"]
    metrics = _calc_metrics(trades, initial_capital)
    final = result["final_capital"]
    total_return = 100 * (final / initial_capital - 1)
    drawdown = result["max_drawdown_pct"]
    values = [initial_capital, *(row["equity"] for row in result["equity_curve"])]
    returns = [b / a - 1 for a, b in zip(values, values[1:]) if a > 0]
    volatility = statistics.stdev(returns) if len(returns) > 1 else 0
    metrics.update(final_capital=round(final, 2), total_return_pct=round(total_return, 2),
                   max_drawdown_pct=round(drawdown, 2),
                   sharpe_ratio=round(statistics.mean(returns) / volatility * math.sqrt(252), 2) if volatility else 0,
                   calmar_ratio=round(total_return / -drawdown, 2) if drawdown else 0)
    return trades, metrics, round(100 * (result["buy_and_hold"]["final_capital"] / initial_capital - 1), 2)


def _buy_and_hold_return(candles: list[dict]) -> float:
    if len(candles) < 2:
        return 0.0
    return round((candles[-1]["close"] - candles[0]["close"]) / candles[0]["close"] * 100, 2)


# ─── Public API: run_backtest ─────────────────────────────────────────────────

def run_backtest(
    symbol: str,
    strategy: str,
    period: str = "1y",
    initial_capital: float = 10_000.0,
    commission_pct: float = 0.1,
    slippage_pct: float = 0.05,
    interval: str = "1d",
    include_trade_log: bool = False,
    include_equity_curve: bool = False,
    variant: str = "baseline",
) -> dict:
    strategy = strategy.lower().strip()
    period   = period.lower().strip()
    interval = interval.lower().strip()

    if strategy != "ema9_pullback_reclaim" and variant != "baseline":
        return {"error": "EMA9 variants require ema9_pullback_reclaim"}
    if strategy == "ema9_pullback_reclaim":
        from .reclaim_history import backtest_reclaim
        from .market_data_store import MarketDataUnavailable
        try:
            run = backtest_reclaim(symbol, interval, period, variant=variant, initial_capital=initial_capital,
                                   commission_pct=commission_pct, slippage_pct=slippage_pct)
        except (ValueError, MarketDataUnavailable) as exc:
            return {"error": str(exc)}
        report = dict(symbol=symbol, strategy=strategy, interval=interval, period=period,
                      initial_capital=initial_capital, recent_trades=run["trades"][-5:],
                      **run["stats"])
        if include_trade_log:
            report.update(trade_log=run["trades"], events=run["events"])
        if include_equity_curve:
            report["equity_curve"] = run["equity_curve"]
        return report

    if strategy not in _STRATEGY_MAP:
        return {"error": f"Unknown strategy '{strategy}'. Choose: {', '.join(_STRATEGY_MAP)}"}
    if period not in _VALID_PERIODS:
        return {"error": f"Invalid period '{period}'. Choose: {', '.join(_VALID_PERIODS)}"}
    if interval not in _VALID_INTERVALS:
        return {"error": f"Invalid interval '{interval}'. Choose: 1d or 1h"}

    if strategy == "finding_peak" and interval != "1d":
        return {"error": "Finding Peak requires daily candles for weekly aggregation"}

    try:
        candles = _completed_candles(_fetch_ohlcv(symbol, period, interval), symbol, interval)
    except Exception as e:
        return {"error": f"Failed to fetch data for '{symbol}': {e}"}

    min_bars = 30 if interval == "1d" else 100
    if len(candles) < min_bars:
        return {"error": f"Not enough data ({len(candles)} bars). Try a longer period."}

    # Automatically resolve best parameter defaults for strategy-ticker combination
    strat_kwargs = {}
    try:
        from tradingview_mcp.core.services.strategy_config import get_best_parameters
        best_cfg = get_best_parameters(strategy, symbol)
        if best_cfg and "parameters" in best_cfg:
            strat_kwargs.update(best_cfg["parameters"])
    except Exception:
        pass

    finding_peak = None
    if strategy == "finding_peak":
        finding_peak = _finding_peak(candles, symbol=symbol.upper(), initial_capital=initial_capital,
                                     commission_pct=commission_pct, slippage_pct=slippage_pct, **strat_kwargs)
        if "error" in finding_peak:
            return finding_peak
        trades, metrics, bnh = _finding_peak_metrics(finding_peak, initial_capital)
    else:
        try:
            raw_trades = _STRATEGY_MAP[strategy](candles, **strat_kwargs)
        except TypeError:
            raw_trades = _STRATEGY_MAP[strategy](candles)
        trades = _apply_costs(raw_trades, commission_pct, slippage_pct)
        metrics = _calc_metrics(trades, initial_capital, interval)
        bnh = _buy_and_hold_return(candles)

    result = {
        "symbol":                  symbol.upper(),
        "strategy":                strategy,
        "strategy_label":          _STRATEGY_LABELS[strategy],
        "period":                  period,
        "interval":                interval,
        "timeframe":               "Hourly (1h)" if interval == "1h" else "Daily (1d)",
        "candles_analyzed":        len(candles),
        "date_from":               candles[0]["date"],
        "date_to":                 candles[-1]["date"],
        "initial_capital":         round(initial_capital, 2),
        "commission_pct":          commission_pct,
        "slippage_pct":            slippage_pct,
        **metrics,
        "buy_and_hold_return_pct": bnh,
        "vs_buy_and_hold_pct":     round(metrics["total_return_pct"] - bnh, 2),
        "recent_trades":           trades[-5:],
        "data_source":             "Yahoo Finance",
        "disclaimer":              "Past performance does not guarantee future results. For educational use only.",
        "timestamp":               datetime.now(timezone.utc).isoformat(),
    }

    if finding_peak is not None:
        result.update({key: finding_peak[key] for key in
                       ("signals", "pending_signals", "executions", "open_position", "missing_weeks",
                        "defensive_spells", "false_breaks_within_four_weeks")})
    if include_trade_log:
        result["trade_log"] = finding_peak["trades"] if finding_peak else _build_trade_log(trades, initial_capital)

    if include_equity_curve:
        result["equity_curve"] = (finding_peak["equity_curve"] if finding_peak
                                  else _build_equity_curve(trades, initial_capital))

    return result


# ─── Public API: compare_strategies ──────────────────────────────────────────

def compare_strategies(
    symbol: str,
    period: str = "1y",
    initial_capital: float = 10_000.0,
    commission_pct: float = 0.1,
    slippage_pct: float = 0.05,
    interval: str = "1d",
) -> dict:
    """Run all 6 strategies on one symbol. Supports 1d and 1h intervals."""
    interval = interval.lower().strip()
    if interval not in _VALID_INTERVALS:
        return {"error": f"Invalid interval '{interval}'. Choose: 1d or 1h"}

    try:
        candles = _completed_candles(_fetch_ohlcv(symbol, period, interval), symbol, interval)
    except Exception as e:
        return {"error": f"Failed to fetch data for '{symbol}': {e}"}

    min_bars = 30 if interval == "1d" else 100
    if len(candles) < min_bars:
        return {"error": f"Not enough data ({len(candles)} bars)."}

    results = []
    for strat, fn in _STRATEGY_MAP.items():
        if strat == "finding_peak":
            if interval != "1d":
                continue
            peak = _finding_peak(candles, initial_capital=initial_capital,
                                 commission_pct=commission_pct, slippage_pct=slippage_pct)
            if "error" in peak:
                continue
            _, m, _ = _finding_peak_metrics(peak, initial_capital)
        else:
            trades = _apply_costs(fn(candles), commission_pct, slippage_pct)
            m = _calc_metrics(trades, initial_capital, interval)
        results.append({
            "strategy":         strat,
            "strategy_label":   _STRATEGY_LABELS[strat],
            "total_return_pct": m["total_return_pct"],
            "win_rate_pct":     m["win_rate_pct"],
            "total_trades":     m["total_trades"],
            "profit_factor":    m["profit_factor"],
            "sharpe_ratio":     m["sharpe_ratio"],
            "calmar_ratio":     m["calmar_ratio"],
            "max_drawdown_pct": m["max_drawdown_pct"],
            "expectancy_pct":   m["expectancy_pct"],
        })

    results.sort(key=lambda x: x["total_return_pct"], reverse=True)
    for i, r in enumerate(results):
        r["rank"] = i + 1

    bnh = _buy_and_hold_return(candles)

    return {
        "symbol":                  symbol.upper(),
        "period":                  period,
        "interval":                interval,
        "timeframe":               "Hourly (1h)" if interval == "1h" else "Daily (1d)",
        "candles_analyzed":        len(candles),
        "date_from":               candles[0]["date"],
        "date_to":                 candles[-1]["date"],
        "initial_capital":         round(initial_capital, 2),
        "commission_pct":          commission_pct,
        "slippage_pct":            slippage_pct,
        "buy_and_hold_return_pct": bnh,
        "winner":                  results[0]["strategy"] if results else None,
        "ranking":                 results,
        "disclaimer":              "Past performance does not guarantee future results.",
        "timestamp":               datetime.now(timezone.utc).isoformat(),
    }


# ─── Public API: walk_forward_backtest ────────────────────────────────────────

def walk_forward_backtest(
    symbol: str,
    strategy: str,
    period: str = "2y",
    initial_capital: float = 10_000.0,
    commission_pct: float = 0.1,
    slippage_pct: float = 0.05,
    n_splits: int = 3,
    train_ratio: float = 0.7,
    interval: str = "1d",
) -> dict:
    """
    Walk-forward backtesting — detect overfitting via train/test splits.

    Splits full history into n_splits folds. Each fold:
      - Train (70%): in-sample strategy simulation
      - Test  (30%): out-of-sample forward validation

    Robustness score (test_return / train_return):
      >= 0.8  → ROBUST    (no overfitting)
      >= 0.5  → MODERATE  (some degradation)
      >= 0.2  → WEAK      (likely overfitted)
      < 0.2   → OVERFITTED (do not trade live)
    """
    strategy = strategy.lower().strip()
    period   = period.lower().strip()
    interval = interval.lower().strip()

    if strategy not in _STRATEGY_MAP:
        return {"error": f"Unknown strategy '{strategy}'. Choose: {', '.join(_STRATEGY_MAP)}"}
    if period not in _VALID_PERIODS:
        return {"error": f"Invalid period '{period}'. Choose: {', '.join(_VALID_PERIODS)}"}
    if interval not in _VALID_INTERVALS:
        return {"error": f"Invalid interval '{interval}'. Choose: 1d or 1h"}
    if not (2 <= n_splits <= 10):
        return {"error": "n_splits must be between 2 and 10"}
    if not (0.5 <= train_ratio <= 0.9):
        return {"error": "train_ratio must be between 0.5 and 0.9"}

    if strategy == "finding_peak" and interval != "1d":
        return {"error": "Finding Peak requires daily candles for weekly aggregation"}

    try:
        candles = _completed_candles(_fetch_ohlcv(symbol, period, interval), symbol, interval)
    except Exception as e:
        return {"error": f"Failed to fetch data for '{symbol}': {e}"}

    min_bars = max(60, n_splits * 20)
    if len(candles) < min_bars:
        return {"error": f"Not enough data ({len(candles)} bars) for {n_splits} splits. Try longer period."}

    fn        = _STRATEGY_MAP[strategy]
    fold_size = len(candles) // n_splits

    folds: list[dict]   = []
    all_test_trades: list[dict] = []
    peak_test_curves = []

    for fold_i in range(n_splits):
        start  = fold_i * fold_size
        end    = (start + fold_size) if fold_i < n_splits - 1 else len(candles)
        window = candles[start:end]
        split  = int(len(window) * train_ratio)

        train_c = window[:split]
        test_c  = window[split:]

        if len(train_c) < 20 or len(test_c) < 5:
            continue

        if strategy == "finding_peak":
            settings = dict(initial_capital=initial_capital, commission_pct=commission_pct,
                            slippage_pct=slippage_pct)
            train = _finding_peak(candles[:start + split], start_date=train_c[0]["date"], **settings)
            test = _finding_peak(candles[:end], start_date=test_c[0]["date"], **settings)
            if "error" in train or "error" in test:
                continue
            _, train_m, _ = _finding_peak_metrics(train, initial_capital)
            test_t, test_m, _ = _finding_peak_metrics(test, initial_capital)
            peak_test_curves.append(test["equity_curve"])
        else:
            train_t = _apply_costs(fn(train_c), commission_pct, slippage_pct)
            # Preserve causal indicator and pivot history from the training slice.
            # Score only trades opened in the test slice; positions spanning the
            # split are intentionally excluded until a portfolio carry model exists.
            test_start = test_c[0]["date"]
            test_raw = [t for t in fn(window) if t["entry_date"] >= test_start]
            test_t = _apply_costs(test_raw, commission_pct, slippage_pct)
            train_m = _calc_metrics(train_t, initial_capital, interval)
            test_m  = _calc_metrics(test_t,  initial_capital, interval)

        all_test_trades.extend(test_t)

        tr, te = train_m["total_return_pct"], test_m["total_return_pct"]
        # A return ratio is meaningful only when both periods actually traded
        # and the training period was profitable. Compare return per scored bar
        # because the train and test slices have different durations.
        if train_m["total_trades"] == 0 or test_m["total_trades"] == 0 or tr <= 0:
            fold_rob = None
        else:
            train_rate = tr / len(train_c)
            test_rate = te / len(test_c)
            fold_rob = round(max(min(test_rate / train_rate, 2.0), -1.0), 2)

        folds.append({
            "fold":                  fold_i + 1,
            "train_from":            train_c[0]["date"],
            "train_to":              train_c[-1]["date"],
            "train_candles":         len(train_c),
            "train_return_pct":      train_m["total_return_pct"],
            "train_trades":          train_m["total_trades"],
            "train_sharpe":          train_m["sharpe_ratio"],
            "test_from":             test_c[0]["date"],
            "test_to":               test_c[-1]["date"],
            "test_candles":          len(test_c),
            "test_return_pct":       test_m["total_return_pct"],
            "test_trades":           test_m["total_trades"],
            "test_sharpe":           test_m["sharpe_ratio"],
            "fold_robustness_score": fold_rob,
        })

    if not folds:
        return {"error": "Could not generate any valid folds. Try a longer period or fewer splits."}

    avg_train  = round(statistics.mean(f["train_return_pct"] for f in folds), 2)
    avg_test   = round(statistics.mean(f["test_return_pct"]  for f in folds), 2)
    valid_scores = [f["fold_robustness_score"] for f in folds
                    if f["fold_robustness_score"] is not None]
    avg_robust = round(statistics.mean(valid_scores), 2) if valid_scores else None
    if strategy == "finding_peak":
        balance, peak, max_drawdown = initial_capital, initial_capital, 0.0
        equity_curve = []
        for curve in peak_test_curves:
            starting_balance = balance
            for row in curve:
                balance = starting_balance * row["equity"] / initial_capital
                peak = max(peak, balance)
                max_drawdown = min(max_drawdown, 100 * (balance / peak - 1))
                equity_curve.append({**row, "equity": balance})
        combined = {"trades": all_test_trades, "equity_curve": equity_curve,
                    "final_capital": balance, "max_drawdown_pct": max_drawdown,
                    "buy_and_hold": {"final_capital": initial_capital}}
        _, oos_m, _ = _finding_peak_metrics(combined, initial_capital)
    else:
        oos_m = _calc_metrics(all_test_trades, initial_capital, interval)

    if len(valid_scores) != len(folds) or oos_m["total_trades"] < 5:
        verdict = "INSUFFICIENT EVIDENCE — too few trades or inactive/unprofitable training folds"
    elif avg_robust >= 0.8 and avg_test > 0:
        verdict = "ROBUST — strategy performs consistently in-sample and out-of-sample"
    elif avg_robust >= 0.5 and avg_test > 0:
        verdict = "MODERATE — some degradation out-of-sample, use with caution"
    elif avg_robust >= 0.2 and avg_test > 0:
        verdict = "WEAK — significant out-of-sample degradation, likely overfitted"
    else:
        verdict = "OVERFITTED — strategy fails out-of-sample, do not trade live"

    return {
        "symbol":                  symbol.upper(),
        "strategy":                strategy,
        "strategy_label":          _STRATEGY_LABELS[strategy],
        "period":                  period,
        "interval":                interval,
        "timeframe":               "Hourly (1h)" if interval == "1h" else "Daily (1d)",
        "total_candles":           len(candles),
        "n_splits":                n_splits,
        "train_ratio":             train_ratio,
        "date_from":               candles[0]["date"],
        "date_to":                 candles[-1]["date"],
        "avg_train_return_pct":    avg_train,
        "avg_test_return_pct":     avg_test,
        "robustness_score":        avg_robust,
        "verdict":                 verdict,
        "oos_total_trades":        oos_m["total_trades"],
        "oos_win_rate_pct":        oos_m["win_rate_pct"],
        "oos_sharpe_ratio":        oos_m["sharpe_ratio"],
        "oos_max_drawdown_pct":    oos_m["max_drawdown_pct"],
        "oos_total_return_pct":    oos_m["total_return_pct"],
        "buy_and_hold_return_pct": _buy_and_hold_return(candles),
        "folds":                   folds,
        "initial_capital":         round(initial_capital, 2),
        "commission_pct":          commission_pct,
        "slippage_pct":            slippage_pct,
        "data_source":             "Yahoo Finance",
        "disclaimer":              "Past performance does not guarantee future results. For educational use only.",
        "timestamp":               datetime.now(timezone.utc).isoformat(),
    }
