"""Causal, daily SPY Liquidity & Stress Reversal research strategy.

External observations require explicit availability timestamps. No downloads,
order routing, forward-looking joins, or price-only proxy substitutions.
"""
from __future__ import annotations

from bisect import bisect_right
from dataclasses import asdict, dataclass
from datetime import date, datetime, time, timezone
from math import ceil, isfinite
from statistics import mean
from zoneinfo import ZoneInfo

NY = ZoneInfo("America/New_York")
SERIES = ("breadth", "vix", "vix3m", "hy_oas")


@dataclass(frozen=True)
class Parameters:
    fast_window: int = 20
    trend_window: int = 50
    long_window: int = 200
    high_window: int = 252
    breadth_window: int = 60
    volatility_window: int = 756
    credit_window: int = 20
    improvement_window: int = 5
    confirmation: int = 3
    washout_memory: int = 30
    near_high_fraction: float = 0.03
    breadth_deterioration: float = 15.0
    washout_breadth: float = 20.0
    recovery_breadth: float = 50.0
    credit_widening: float = 0.50
    volatility_percentile: float = 0.90
    recovery_allocation: float = 0.50
    require_credit_improvement: bool = False
    initial_capital: float = 10000.0
    cost_bps: float = 10.0  # Commission plus slippage, each traded dollar.
    annual_cash_rate: float = 0.0

    def __post_init__(self):
        for name in ("fast_window", "trend_window", "long_window", "high_window",
                     "breadth_window", "volatility_window", "credit_window",
                     "improvement_window", "confirmation", "washout_memory"):
            v = getattr(self, name)
            if isinstance(v, bool) or not isinstance(v, int) or v < 1:
                raise ValueError(f"{name} must be a positive integer")
        for name, value in asdict(self).items():
            if isinstance(value, (int, float)) and not isfinite(value):
                raise ValueError(f"{name} must be finite")
        if not 0 < self.volatility_percentile <= 1:
            raise ValueError("volatility_percentile must be in (0, 1]")
        if not 0 < self.recovery_allocation <= 1:
            raise ValueError("recovery_allocation must be in (0, 1]")
        if not 0 <= self.near_high_fraction < 1:
            raise ValueError("near_high_fraction must be in [0, 1)")
        if not 0 <= self.washout_breadth < self.recovery_breadth <= 100:
            raise ValueError("breadth thresholds must be ordered within [0, 100]")
        if not 0 <= self.breadth_deterioration <= 100 or self.credit_widening < 0:
            raise ValueError("deterioration thresholds are invalid")
        if self.initial_capital <= 0 or not 0 <= self.cost_bps < 10000:
            raise ValueError("invalid capital or costs")
        if self.annual_cash_rate <= -1:
            raise ValueError("annual_cash_rate must exceed -1")
        if not isinstance(self.require_credit_improvement, bool):
            raise ValueError("require_credit_improvement must be boolean")


def _timestamp(value: str) -> datetime:
    dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if dt.tzinfo is None:
        raise ValueError("availability/cutoff timestamps require an explicit timezone")
    return dt.astimezone(timezone.utc)


def _number(value, label: str) -> float:
    if isinstance(value, bool):
        raise ValueError(f"{label} must be numeric")
    v = float(value)
    if not isfinite(v):
        raise ValueError(f"{label} must be finite")
    return v


def align_inputs(candles: list[dict], indicators: dict[str, list[dict]]) -> list[dict]:
    """As-of join at each session close; age is measured from observation date.

    Supply candle decision_at for early closes; otherwise assume 16:00 New York.
    Later vintage revisions are intentionally rejected (supply first releases).
    """
    prepared = {}
    for key in SERIES:
        items = []
        prior_date = None
        for row in indicators.get(key, []):
            observed = date.fromisoformat(row["date"])
            available = _timestamp(row["available_at"])
            value = _number(row["value"], key)
            if observed > available.astimezone(NY).date():
                raise ValueError(f"{key}: observation date follows availability")
            if prior_date is not None and observed <= prior_date:
                raise ValueError(f"{key}: observation dates must be unique and ascending")
            if items and available <= items[-1][0]:
                raise ValueError(f"{key}: availability must be strictly ascending")
            if value < 0 or (key == "breadth" and value > 100) or (key in ("vix", "vix3m") and value == 0):
                raise ValueError(f"{key}: invalid range")
            items.append((available, observed, value))
            prior_date = observed
        prepared[key] = ([x[0] for x in items], items)

    result = []
    previous = None
    for candle in candles:
        session = date.fromisoformat(candle["date"])
        if previous is not None and session <= previous:
            raise ValueError("candle dates must be unique and ascending")
        previous = session
        cutoff = (_timestamp(candle["decision_at"]) if candle.get("decision_at") else
                  datetime.combine(session, time(16), NY).astimezone(timezone.utc))
        if cutoff.astimezone(NY).date() != session:
            raise ValueError("decision_at must belong to the candle session")
        values, timestamps, missing = {}, {}, []
        for key, (times, items) in prepared.items():
            index = bisect_right(times, cutoff) - 1
            item = items[index] if index >= 0 else None
            max_age = 7 if key == "hy_oas" else 3
            if item is None or (session - item[1]).days > max_age:
                values[key] = None
                missing.append(key)
            else:
                values[key] = item[2]
            timestamps[key] = item[0].isoformat() if item else None
        prices = {k: _number(candle[k], k) for k in ("open", "high", "low", "close")}
        if min(prices.values()) <= 0 or not (prices["low"] <= min(prices["open"], prices["close"]) <= max(prices["open"], prices["close"]) <= prices["high"]):
            raise ValueError("invalid OHLC prices")
        result.append({"date": session.isoformat(), **prices, **values,
                       "available_at": timestamps, "missing": missing,
                       "decision_at": cutoff.isoformat()})
    return result


def _simulate(rows: list[dict], targets: list[float], p: Parameters, start: int) -> dict:
    cash, shares, held_target = p.initial_capital, 0.0, 0.0
    fills, equity = [], []
    peak, max_dd, turnover = cash, 0.0, 0.0
    for i in range(start, len(rows)):
        row = rows[i]
        if i > start:
            days = (date.fromisoformat(row["date"]) - date.fromisoformat(rows[i-1]["date"])).days
            cash *= (1 + p.annual_cash_rate) ** (days / 365.25)
            target = targets[i-1]
            if target != held_target:
                nav = cash + shares * row["open"]
                fee = p.cost_bps / 10000
                old_value = shares * row["open"]
                # Solve target allocation against equity AFTER transaction costs.
                buying = target * nav > old_value
                new_value = target * (nav + (fee * old_value if buying else -fee * old_value)) / (1 + fee * target if buying else 1 - fee * target)
                delta = new_value - old_value
                cost = abs(delta) * fee
                cash -= delta + cost
                shares = new_value / row["open"]
                turnover += abs(delta) / nav
                fills.append({"signal_date": rows[i-1]["date"], "fill_date": row["date"],
                              "side": "buy" if delta > 0 else "sell", "price": row["open"],
                              "notional": abs(delta), "cost": cost, "target_exposure": target})
                held_target = target
        nav = cash + shares * row["close"]
        peak = max(peak, nav)
        max_dd = min(max_dd, nav / peak - 1)
        equity.append({"date": row["date"], "equity": nav, "cash": cash,
                       "shares": shares, "exposure": shares * row["close"] / nav})
    final = equity[-1]["equity"] if equity else p.initial_capital
    return {"total_return_pct": (final / p.initial_capital - 1) * 100,
            "max_drawdown_pct": max_dd * 100, "final_equity": final,
            "turnover": turnover, "fills": fills, "equity_curve": equity}


def run_liquidity_stress_reversal(candles: list[dict], indicators: dict[str, list[dict]],
                                  params: Parameters | None = None) -> dict:
    p = params or Parameters()
    rows = align_inputs(candles, indicators)
    closes = [r["close"] for r in rows]
    warmup = max(p.long_window, p.high_window, p.breadth_window,
                 p.trend_window + p.confirmation - 1,
                 p.fast_window + p.confirmation - 1,
                 p.volatility_window + 1, p.credit_window + 1,
                 p.improvement_window + 1)
    signals, targets = [], []
    target, floor, washout_start, last_washout = 0.0, None, None, None
    above_fast = above_trend = below_trend = calm = 0
    for i, row in enumerate(rows):
        close = row["close"]
        sma = lambda window: mean(closes[i-window+1:i+1]) if i+1 >= window else None
        fast, trend, long = sma(p.fast_window), sma(p.trend_window), sma(p.long_window)
        above_fast = above_fast + 1 if fast is not None and close > fast else 0
        above_trend = above_trend + 1 if trend is not None and close > trend else 0
        below_trend = below_trend + 1 if trend is not None and close < trend else 0
        ratio = row["vix"] / row["vix3m"] if row["vix"] is not None and row["vix3m"] is not None else None
        calm = calm + 1 if ratio is not None and ratio < 1 else 0
        breadth_history = [r["breadth"] for r in rows[max(0, i-p.breadth_window+1):i+1]]
        vol_history = [r["vix"] for r in rows[max(0, i-p.volatility_window):i]]
        ready = i+1 >= warmup
        complete = (not row["missing"] and None not in breadth_history and None not in vol_history)
        prior_credit = rows[i-p.credit_window]["hy_oas"] if i >= p.credit_window else None
        prior_breadth = rows[i-p.improvement_window]["breadth"] if i >= p.improvement_window else None
        older_credit = rows[i-p.improvement_window]["hy_oas"] if i >= p.improvement_window else None
        complete = complete and prior_credit is not None and prior_breadth is not None
        if p.require_credit_improvement:
            complete = complete and older_credit is not None
        state, reasons, new_target = "neutral", [], target
        flags = {"vulnerable": False, "defensive": False, "washout": False,
                 "recovery": False, "trend_reentry": False}
        if not ready:
            state = "warming_up"
        elif not complete:
            state, reasons = "data_unavailable", ["missing_or_stale_current_or_lookback_data"]
        else:
            threshold = sorted(vol_history)[ceil(p.volatility_percentile * len(vol_history))-1]
            flags["vulnerable"] = (close >= (1-p.near_high_fraction)*max(closes[i-p.high_window+1:i+1])
                                   and max(breadth_history)-row["breadth"] >= p.breadth_deterioration)
            flags["defensive"] = below_trend >= p.confirmation and (ratio > 1 or row["hy_oas"]-prior_credit >= p.credit_widening)
            flags["washout"] = row["breadth"] < p.washout_breadth and row["vix"] > threshold
            if last_washout is not None and i-last_washout > p.washout_memory:
                washout_start = last_washout = None
            if flags["washout"]:
                if washout_start is None:
                    washout_start = i
                last_washout = i
            credit_ok = not p.require_credit_improvement or row["hy_oas"] < older_credit
            flags["recovery"] = (last_washout is not None and above_fast >= p.confirmation
                                  and row["breadth"] > p.recovery_breadth and calm >= p.confirmation and credit_ok)
            flags["trend_reentry"] = (above_trend >= p.confirmation and row["breadth"] > p.recovery_breadth
                                      and row["breadth"] > prior_breadth and calm >= p.confirmation and credit_ok)
            if flags["defensive"]:
                state, new_target = "defensive", 0.0
            elif flags["trend_reentry"]:
                state, new_target = "trend_confirmed", 1.0
            elif flags["recovery"]:
                state, new_target = "recovery", max(target, p.recovery_allocation)
            elif flags["washout"]:
                state = "washout_watch"
            elif flags["vulnerable"]:
                state = "vulnerable"
            reasons = [key for key, value in flags.items() if value]
        # A frozen recovery floor remains actionable even when external data fails.
        if target > 0 and floor is not None and close < floor:
            state, new_target, reasons = "recovery_failed", 0.0, ["close_below_recovery_floor"]
            washout_start = last_washout = None
        if new_target > target and target == 0 and state == "recovery":
            floor = min(r["low"] for r in rows[washout_start:i+1])
        if new_target == 0:
            floor = None
        action = "buy" if new_target > target else "sell" if new_target < target else "hold"
        target = new_target
        targets.append(target)
        signals.append({"date": row["date"], "state": state, "action": action,
                        "target_exposure": target, "recovery_floor": floor,
                        "reasons": reasons, "conditions": flags, "vix_ratio": ratio,
                        "sma_fast": fast, "sma_trend": trend, "sma_long": long,
                        "breadth": row["breadth"], "hy_oas": row["hy_oas"],
                        "missing": row["missing"], "available_at": row["available_at"],
                        "decision_at": row["decision_at"]})
    start = warmup-1
    simulation = _simulate(rows, targets, p, start)
    bh = _simulate(rows, [1.0]*len(rows), p, start)
    baseline = [float(i+1 >= p.long_window and closes[i] > mean(closes[i-p.long_window+1:i+1])) for i in range(len(rows))]
    trend_baseline = _simulate(rows, baseline, p, start)
    return {"strategy": "liquidity_stress_reversal", "strategy_label": "SPY Liquidity & Stress Reversal",
            "symbol": "SPY", "interval": "1d", "status": "research_unvalidated",
            "parameters": asdict(p), "warmup_bars": warmup,
            "evaluation_start": rows[start]["date"] if start < len(rows) else None,
            "signals": signals, **simulation,
            "benchmarks": {"buy_and_hold": bh, "sma_200_long_cash": trend_baseline},
            "pending_order": ({"signal_date": signals[-1]["date"], "action": signals[-1]["action"],
                               "target_exposure": targets[-1]} if signals and signals[-1]["action"] != "hold" else None)}
