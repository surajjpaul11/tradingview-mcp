"""Weekly Finding Peak signals and shares/cash simulation."""
from __future__ import annotations

import argparse
import json
from functools import lru_cache
from datetime import date, datetime, time, timedelta
from itertools import groupby
from math import isfinite
from pathlib import Path
import sys
from zoneinfo import ZoneInfo

# Allow the standalone CLI to run from a source checkout.
if __package__ in (None, ""):
    root = Path(__file__).resolve().parents[2]
    for directory in (root / "src", root):
        if str(directory) not in sys.path:
            sys.path.insert(0, str(directory))

from strategies.sloped_lines.sloped_lines_strategy import (
    build_ascending_support, build_descending_resistance, find_swings, trendline_value,
)
from tradingview_mcp.core.services.indicators_calc import calc_atr, calc_rsi, calc_sma
from tradingview_mcp.core.services.market_hours import load_market_config


@lru_cache(maxsize=64)
def _standard_market_holidays(year):
    """Recurring US equity holidays. The configured calendar adds exceptions."""
    def weekday_in_month(month, weekday, n):
        first = date(year, month, 1)
        return first + timedelta(days=(weekday - first.weekday()) % 7 + 7 * (n - 1))

    def observed(month, day, *, friday=True):
        holiday = date(year, month, day)
        if holiday.weekday() == 5 and friday:
            return holiday - timedelta(days=1)
        if holiday.weekday() == 6:
            return holiday + timedelta(days=1)
        return holiday

    # Gregorian Easter (Meeus/Jones/Butcher), then subtract two days.
    a, (b, c) = year % 19, divmod(year, 100)
    d, e = divmod(b, 4)
    f = (b + 8) // 25
    g = (b - f + 1) // 3
    h = (19 * a + b - d - g + 15) % 30
    i, k = divmod(c, 4)
    offset = (32 + 2 * e + 2 * i - h - k) % 7
    correction = (a + 11 * h + 22 * offset) // 451
    month, day = divmod(h + offset - 7 * correction + 114, 31)
    good_friday = date(year, month, day + 1) - timedelta(days=2)

    may_end = date(year, 5, 31)
    holidays = {
        observed(1, 1, friday=False), weekday_in_month(2, 0, 3), good_friday,
        may_end - timedelta(days=may_end.weekday()), observed(7, 4),
        weekday_in_month(9, 0, 1), weekday_in_month(11, 3, 4), observed(12, 25),
    }
    if year >= 1998:
        holidays.add(weekday_in_month(1, 0, 3))
    if year >= 2022:
        holidays.add(observed(6, 19))
    return holidays


def _market_close(day, config):
    key = day.isoformat()
    if day.weekday() not in config["weekdays"] or key in config["holidays"]:
        return None
    if day in _standard_market_holidays(day.year):
        return None
    thanksgiving = date(day.year, 11, 22)
    thanksgiving += timedelta(days=(3 - thanksgiving.weekday()) % 7)
    early = day == thanksgiving + timedelta(days=1) or (day.month, day.day) in {(7, 3), (12, 24)}
    return config["early_closes"].get(key, "13:00" if early else config["close_time"])


def weekly_bars(candles, *, as_of=None, sessions=None):
    """Return completed weekly bars and dates of weeks with missing sessions.

    Supply a date-to-close-time calendar for historical exchange closures.
    The default uses the project's configured US market calendar.
    """
    config = load_market_config()
    eastern = ZoneInfo(config["timezone"])
    as_of = (as_of or datetime.now(eastern)).astimezone(eastern)
    days = [date.fromisoformat(bar["date"]) for bar in candles]
    if days != sorted(set(days)):
        raise ValueError("Finding Peak requires unique, ordered daily bars")
    if not days:
        return [], []

    def monday(day):
        return day - timedelta(days=day.weekday())

    by_day = dict(zip(days, candles))
    weeks, missing = [], []
    week = monday(days[0])
    while week <= monday(days[-1]):
        candidates = [week + timedelta(days=i) for i in range(7)]
        schedule = {}
        for day in candidates:
            key = day.isoformat()
            close = sessions.get(key) if sessions is not None else _market_close(day, config)
            if close is not None:
                schedule[day] = close
        if schedule:
            last = max(schedule)
            close_at = datetime.combine(last, time.fromisoformat(schedule[last]), eastern)
            if close_at <= as_of:
                absent = schedule.keys() - by_day.keys()
                if absent:
                    # A file may begin midweek. Never synthesize the missing bars.
                    if week > monday(days[0]) or days[0] <= min(schedule):
                        missing.append(week.isoformat())
                else:
                    bars = [by_day[day] for day in schedule]
                    volumes = [bar.get("volume") for bar in bars]
                    weeks.append({
                        "date": last.isoformat(), "week": week.isoformat(),
                        "open": bars[0]["open"], "close": bars[-1]["close"],
                        "high": max(bar["high"] for bar in bars),
                        "low": min(bar["low"] for bar in bars),
                        "volume": None if None in volumes else sum(volumes),
                    })
        week += timedelta(weeks=1)
    return weeks, missing


def _volume_features(weeks, i):
    bar = weeks[i]
    prior = [item["volume"] for item in weeks[max(0, i - 20):i]]
    ratio = None
    if len(prior) == 20 and None not in prior and sum(prior) > 0 and bar["volume"] is not None:
        ratio = bar["volume"] / (sum(prior) / 20)
    span = bar["high"] - bar["low"]
    location = (bar["close"] - bar["low"]) / span if span > 0 else None
    return ratio, location


def _divergence(pivots, rsi, i, *, bearish):
    available = [point for point in pivots if point[2] <= i]
    if len(available) < 2:
        return None
    first, second = available[-2:]
    a, b = rsi[first[0]], rsi[second[0]]
    if a is None or b is None:
        return None
    if bearish:
        return second[1] > first[1] and b < a
    return second[1] < first[1] and b > a


def weekly_signals(weeks, *, symbol=None, confirmation_weeks=1, recovery=True,
                   market_weeks=None, market_filter=False, rsi_filter=False,
                   volume_filter=False, close_filter=False):
    """Build a causal weekly signal stream. Each event is known at its week's close."""
    if confirmation_weeks not in (1, 2):
        raise ValueError("confirmation_weeks must be 1 or 2")
    highs, lows, closes = ([row[key] for row in weeks] for key in ("high", "low", "close"))
    atr = calc_atr(highs, lows, closes)
    rsi = calc_rsi(closes)
    market = weeks if market_weeks is None else market_weeks
    market_sma = dict(zip(
        (bar["week"] for bar in market),
        (None if avg is None else bar["close"] < avg
         for bar, avg in zip(market, calc_sma([bar["close"] for bar in market], 30))),
    ))
    events = []
    bullish, active, breaches, saved_high = True, None, 0, None
    segment = 0
    market_ready = not market_filter
    # Pivots are kept inside consecutive calendar weeks.
    pivot_groups = {}
    numbered = enumerate(weeks)
    for _, group in groupby(numbered, key=lambda item: date.fromisoformat(item[1]["week"])
                            - timedelta(weeks=item[0])):
        indices = [i for i, _ in group]
        start, end = indices[0], indices[-1] + 1
        pivot_groups[start] = [
            [(a + start, price, confirmed + start) for a, price, confirmed in points]
            for points in find_swings(highs[start:end], lows[start:end], 2)
        ]
    for i, bar in enumerate(weeks):
        if i in pivot_groups:
            segment = i
            active, breaches = None, 0
        market_ready = market_ready or market_sma.get(bar["week"]) is not None
        if atr[i] is None or not market_ready:
            continue
        pivots_high, pivots_low = pivot_groups[segment]
        if active and i - active["anchor1"][0] > 26:
            active, breaches = None, 0
        value, anchors, line_break = None, None, False
        buffer = 0.25 * atr[i]
        if active:
            anchors = [active["anchor1"], active["anchor2"]]
            value = trendline_value(*anchors, i)
            distance = value - bar["close"] if bullish else bar["close"] - value
            breaches = breaches + 1 if value > 0 and distance > buffer else 0
            line_break = breaches == confirmation_weeks

        reclaim = recovery and saved_high is not None and bar["close"] > saved_high
        if line_break or reclaim:
            divergence = _divergence(pivots_high if bullish else pivots_low, rsi, i, bearish=bullish)
            volume, location = _volume_features(weeks, i)
            market_ok = market_sma.get(bar["week"])
            accepted = (
                (not market_filter or not bullish or market_ok is True)
                and (not rsi_filter or divergence is True)
                and (bullish or not volume_filter or volume is not None and volume >= 1.2)
                and (bullish or not close_filter or location is not None and location >= 0.7)
            )
            if reclaim or accepted:
                reasons = []
                if line_break:
                    reasons.append("support_break" if bullish else "resistance_break")
                if reclaim:
                    reasons.append("failed_break_reclaim")
                events.append({
                    "symbol": symbol, "date": bar["date"],
                    "previous_state": "bullish" if bullish else "defensive",
                    "target_state": "defensive" if bullish else "bullish",
                    "reasons": reasons, "line_value": value, "atr_buffer": buffer,
                    "anchors": [
                        {"date": weeks[a]["date"], "price": price, "confirmed_at": weeks[a + 2]["date"]}
                        for a, price in (anchors or [])
                    ],
                    "filters": {"market_below_sma": market_ok, "rsi_divergence": divergence,
                                "relative_volume": volume, "close_location": location},
                })
                saved_high = bar["high"] if bullish else None
                bullish = not bullish
                active, breaches = None, 0
                continue
            active, breaches = None, 0

        if active is None:
            builder, pivots = ((build_ascending_support, pivots_low) if bullish
                               else (build_descending_resistance, pivots_high))
            active = builder(
                [point for point in pivots if point[2] <= i], closes,
                search_after_bar=max(segment, i - 25), current_bar=i,
                min_anchor_bars=4, line_angle=0, validation_boundary="close",
            )
    return events


def shares_backtest(candles, events, *, start_after, initial_capital=10_000,
                    commission_pct=0.1, slippage_pct=0.05, start_date=None):
    """Execute known signals at subsequent daily opens and mark equity each close."""
    cost = (commission_pct + slippage_pct) / 100
    if (not all(isfinite(value) for value in (initial_capital, commission_pct, slippage_pct))
            or initial_capital <= 0 or min(commission_pct, slippage_pct) < 0 or cost >= 1):
        raise ValueError("Invalid initial capital or transaction costs")
    cash, shares, peak = initial_capital, 0.0, initial_capital
    target, entry, cursor = "bullish", None, 0
    trades, curve, executions = [], [], []
    for bar in candles:
        day = bar["date"]
        if day <= start_after:
            continue
        signal = None
        while cursor < len(events) and events[cursor]["date"] < day:
            signal = events[cursor]
            target = signal["target_state"]
            cursor += 1
        if start_date and day < start_date:
            continue
        price = bar["open"]
        cash += shares * bar.get("dividend", 0)
        if target == "bullish" and not shares:
            shares = cash / (price * (1 + cost))
            entry = {"entry_date": day, "entry_price": price, "entry_cost": cash,
                     "shares": shares, "side": "long", "strategy": "finding_peak"}
            cash = 0.0
        elif target == "defensive" and shares:
            cash += shares * price * (1 - cost)
            trades.append({
                **entry, "exit_date": day, "exit_price": price,
                "exit_reason": signal["reasons"][0], "pnl_usd": cash - entry["entry_cost"],
                "trade_no": len(trades) + 1, "capital_before": entry["entry_cost"],
                "capital_after": cash, "cumulative_return_pct": 100 * (cash / initial_capital - 1),
                "holding_days": (date.fromisoformat(day) - date.fromisoformat(entry["entry_date"])).days,
                "gross_return_pct": 100 * (price / entry["entry_price"] - 1),
                "return_pct": 100 * (cash / entry["entry_cost"] - 1),
            })
            shares, entry = 0.0, None
        if signal:
            executions.append({
                **signal, "execution_date": day, "execution_price": price,
                "delay_days": (date.fromisoformat(day) - date.fromisoformat(signal["date"])).days,
            })
        equity = cash + shares * bar["close"]
        peak = max(peak, equity)
        curve.append({"date": day, "equity": equity, "drawdown_pct": 100 * (equity / peak - 1),
                      "state": target})
    spells = []
    top = None
    for event in executions:
        if event["target_state"] == "defensive":
            top = event
        elif top is not None:
            days = [bar for bar in candles if top["execution_date"] <= bar["date"] < event["execution_date"]]
            basis = top["execution_price"]
            finish = event["execution_price"]
            spells.append({
                "from": top["execution_date"], "to": event["execution_date"],
                "underlying_return_pct": 100 * (finish / basis - 1),
                "lowest_move_pct": 100 * (min(finish, *(bar["low"] for bar in days)) / basis - 1),
                "highest_move_pct": 100 * (max(finish, *(bar["high"] for bar in days)) / basis - 1),
            })
            top = None
    return {
        "flips": len(executions), "defensive_sessions": sum(row["state"] == "defensive" for row in curve),
        "defensive_spells": spells, "trades": trades, "executions": executions, "pending_signals": events[cursor:],
        "open_position": entry, "equity_curve": curve,
        "final_capital": curve[-1]["equity"] if curve else initial_capital,
        "max_drawdown_pct": min((row["drawdown_pct"] for row in curve), default=0.0),
    }


def run_finding_peak(candles, *, symbol=None, as_of=None, sessions=None, benchmark=None,
                     initial_capital=10_000, commission_pct=0.1, slippage_pct=0.05,
                     start_date=None, **signal_settings):
    if as_of is not None:
        cutoff = as_of.astimezone(ZoneInfo(load_market_config()["timezone"])).date().isoformat()
        candles = [bar for bar in candles if bar["date"] <= cutoff]
    if benchmark is not None:
        execution_dates = [bar["date"] for bar in candles]
        if execution_dates != sorted(set(execution_dates)):
            raise ValueError("Finding Peak requires unique, ordered daily bars")
    weeks, missing = weekly_bars(benchmark if benchmark is not None else candles,
                                 as_of=as_of, sessions=sessions)
    warmup = 30 if signal_settings.get("market_filter") else 15
    events = weekly_signals(weeks, symbol=symbol, **signal_settings)
    if len(weeks) < warmup:
        return {"error": f"Finding Peak needs at least {warmup} completed weekly bars",
                "missing_weeks": missing}
    start_after = weeks[warmup - 1]["date"]
    ledger = {"initial_capital": initial_capital, "commission_pct": commission_pct,
              "slippage_pct": slippage_pct, "start_date": start_date}
    result = shares_backtest(candles, events, start_after=start_after, **ledger)
    sma_events = []
    bullish = True
    for bar, avg in zip(weeks, calc_sma([bar["close"] for bar in weeks], 30)):
        if avg is None or bar["close"] == avg:
            continue
        next_bullish = bar["close"] > avg
        if next_bullish != bullish:
            sma_events.append({"date": bar["date"], "reasons": ["sma_regime"],
                               "target_state": "bullish" if next_bullish else "defensive"})
            bullish = next_bullish
    weekly_index = {bar["date"]: i for i, bar in enumerate(weeks)}
    false_breaks = []
    for event in events:
        if event["target_state"] != "defensive":
            continue
        i = weekly_index[event["date"]]
        future = [bar for bar in weeks[i + 1:i + 5]
                  if date.fromisoformat(bar["week"]) - date.fromisoformat(weeks[i]["week"])
                  <= timedelta(weeks=4)]
        if any(bar["close"] > weeks[i]["high"] for bar in future):
            false_breaks.append(event["date"])
    result.update({"signals": events, "missing_weeks": missing, "start_after": start_after,
                   "false_breaks_within_four_weeks": false_breaks,
                   "buy_and_hold": shares_backtest(candles, [], start_after=start_after, **ledger),
                   "sma_30_week": shares_backtest(candles, sma_events, start_after=start_after, **ledger)
                   if len(weeks) >= 30 else None})
    return result


def run_basket(basket, benchmark, *, initial_capital=10_000, **settings):
    """Apply a shared benchmark signal to fixed, equal-capital stock sleeves."""
    if not basket or not benchmark:
        raise ValueError("A basket requires constituents and a benchmark")
    sleeve_capital = initial_capital / len(basket)
    sleeves = {symbol: run_finding_peak(
        bars, symbol=symbol, benchmark=benchmark, initial_capital=sleeve_capital, **settings,
    ) for symbol, bars in basket.items()}
    errors = {symbol: result["error"] for symbol, result in sleeves.items() if "error" in result}
    if errors:
        return {"error": "Basket backtest could not start", "symbols": errors}
    marks = {symbol: {row["date"]: row["equity"] for row in result["equity_curve"]}
             for symbol, result in sleeves.items()}
    dates = sorted({day for sleeve in marks.values() for day in sleeve})
    equity = dict.fromkeys(sleeves, sleeve_capital)
    peak = initial_capital
    curve = []
    for day in dates:
        for symbol, sleeve in marks.items():
            equity[symbol] = sleeve.get(day, equity[symbol])
        total = sum(equity.values())
        peak = max(peak, total)
        curve.append({"date": day, "equity": total, "drawdown_pct": 100 * (total / peak - 1)})
    return {"sleeves": sleeves, "equity_curve": curve,
            "final_capital": curve[-1]["equity"] if curve else initial_capital,
            "max_drawdown_pct": min((row["drawdown_pct"] for row in curve), default=0)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--symbol", help="Download daily candles through the existing Yahoo feed")
    source.add_argument("--basket", type=Path, help="JSON mapping of symbols to daily candle arrays")
    source.add_argument("--candles", type=Path, help="JSON array of daily OHLCV bars with ISO dates")
    parser.add_argument("--period", default="5y")
    parser.add_argument("--initial-capital", type=float, default=10_000)
    parser.add_argument("--sessions", type=Path, help="JSON mapping of session dates to local close times")
    parser.add_argument("--benchmark", type=Path, help="JSON daily bars used to drive basket-wide signals")
    parser.add_argument("--confirmation-weeks", type=int, choices=(1, 2), default=1)
    parser.add_argument("--no-recovery", action="store_true")
    parser.add_argument("--market-filter", action="store_true")
    parser.add_argument("--rsi-filter", action="store_true")
    parser.add_argument("--volume-filter", action="store_true")
    parser.add_argument("--close-filter", action="store_true")
    parser.add_argument("--start-date", help="First evaluation date after signal warm-up")
    parser.add_argument("--option-quotes", type=Path, help="Normalized historical chain snapshots as JSON")
    parser.add_argument("--defensive", choices=("cash", "put", "put_spread"), default="put")
    parser.add_argument("--bullish", choices=("shares", "leaps", "synthetic"), default="leaps")
    parser.add_argument("--premium-fraction", type=float, default=0.05)
    parser.add_argument("--collateral-fraction", type=float, default=1)
    parser.add_argument("--stress-assignment", action="store_true")
    args = parser.parse_args()

    settings = dict(
        sessions=json.loads(args.sessions.read_text()) if args.sessions else None,
        benchmark=json.loads(args.benchmark.read_text()) if args.benchmark else None,
        confirmation_weeks=args.confirmation_weeks, recovery=not args.no_recovery,
        market_filter=args.market_filter, rsi_filter=args.rsi_filter,
        volume_filter=args.volume_filter, close_filter=args.close_filter,
        start_date=args.start_date, initial_capital=args.initial_capital,
    )
    if args.basket:
        if not args.benchmark or args.option_quotes:
            parser.error("--basket requires --benchmark and supports shares/cash")
        result = run_basket(json.loads(args.basket.read_text()), **settings)
    else:
        if args.candles:
            candles = json.loads(args.candles.read_text())
        else:
            from tradingview_mcp.core.services.backtest_service import _completed_candles, _fetch_ohlcv
            candles = _completed_candles(_fetch_ohlcv(args.symbol, args.period), args.symbol, "1d")
        result = run_finding_peak(candles, symbol=args.symbol, **settings)
        if args.option_quotes and "error" not in result:
            from strategies.finding_peak.options import options_backtest
            result["options"] = options_backtest(
                candles, result["signals"], json.loads(args.option_quotes.read_text()),
                start_after=result["start_after"], start_date=args.start_date,
                initial_capital=args.initial_capital, defensive=args.defensive, bullish=args.bullish,
                premium_fraction=args.premium_fraction, collateral_fraction=args.collateral_fraction,
                stress_assignment=args.stress_assignment,
            )
    print(json.dumps(result, indent=2))
    return 1 if "error" in result else 0


if __name__ == "__main__":
    raise SystemExit(main())
