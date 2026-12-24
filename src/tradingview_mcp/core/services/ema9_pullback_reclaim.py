"""Regular-session US equities. All decisions use completed candles."""
from collections import Counter, defaultdict, deque
from dataclasses import dataclass, replace
from datetime import datetime, timezone
from math import floor, isfinite
from statistics import mean
from zoneinfo import ZoneInfo

from .indicators_calc import calc_atr, calc_ema

NY = ZoneInfo("America/New_York")
NAME = "ema9_pullback_reclaim"


@dataclass(frozen=True)
class Preset:
    momentum: float
    max_age: int
    max_depth_atr: float
    min_rvol: float
    min_room_r: float
    cutoff: int  # Exclusive, in exchange-local minutes since midnight.
    require_contraction: bool
    require_vwap: bool
    exit_ema: int = 9
    scale_out: bool = True


BALANCED = Preset(.08, 8, .75, 1.10, 2.5, 780, False, True)
PRESETS = {
    "baseline": Preset(.15, 5, .50, 1.30, 3.0, 690, True, True),
    "balanced": BALANCED,
    "balanced_trend_rider": replace(BALANCED, exit_ema=21, scale_out=False),
    "relaxed": Preset(.05, 10, 1.0, 1.00, 2.0, 900, False, False),
}


def daily_setup(rows, benchmark, preset=PRESETS["baseline"]):
    """rows ends at yesterday's close. No intraday lookahead."""
    if len(rows) < 252:
        raise ValueError("Need 252 previous daily stock sessions")
    closes = [r["close"] for r in rows]
    highs = [r["high"] for r in rows]
    ema = calc_ema(closes, 9)[-1]
    mid = calc_ema(closes, 21)
    atr = calc_atr(highs, [r["low"] for r in rows], closes)[-1]
    peak = max(highs[-20:])
    age = highs[::-1].index(peak)
    change = closes[-1] / closes[-21] - 1
    try:
        relative = change - (benchmark[rows[-1]["date"]] / benchmark[rows[-21]["date"]] - 1)
    except KeyError as exc:
        raise ValueError(f"Missing QQQ close for {exc.args[0]}") from exc
    checks = {
        "price": closes[-1] > 10,
        "liquidity": mean(r["volume"] * r["close"] for r in rows[-20:]) > 30e6,
        "trend": ema > mid[-1] > calc_ema(closes, 50)[-1] and mid[-1] > mid[-6],
        "momentum": change > preset.momentum,
        "relative_strength": relative > 0,
        "near_high": closes[-1] >= .8 * max(highs[-252:]),
        "pullback": 1 <= age <= preset.max_age,
        "contraction": not preset.require_contraction or (
            age > 0 and mean(r["volume"] for r in rows[-age:]) <
            mean(r["volume"] for r in rows[-20:])
        ),
    }
    return ema, atr, peak, [k for k, ok in checks.items() if not ok]


def run_reclaim(bars, daily, qqq, start, interval="5m", initial_capital=100000,
                commission_pct=0, slippage_pct=0, risk_pct=.25, min_rvol=None,
                stop_buffer=.05, tick=.01, variant="baseline", allow_sparse=False):
    """start is the first execution timestamp. Earlier bars warm up same-slot volume."""
    if variant not in PRESETS:
        raise ValueError("EMA9 variant must be one of " + ", ".join(PRESETS))
    preset = PRESETS[variant]
    if min_rvol is None:
        min_rvol = preset.min_rvol
    if interval not in ("5m", "15m"):
        raise ValueError("Select 5m or 15m for EMA9")
    if not all(isfinite(v) and v > 0 for v in (initial_capital, tick, min_rvol, risk_pct)) or risk_pct > 1:
        raise ValueError("Use positive capital, tick and RVOL, and risk in (0, 1]%")
    if not all(isfinite(v) and 0 <= v < 100 for v in (commission_pct, slippage_pct, stop_buffer)):
        raise ValueError("Invalid costs or ATR buffer")
    target_stages = (1, 2) if preset.scale_out else ()
    minutes = int(interval[:-1])
    fee, slip = commission_pct / 100, slippage_pct / 100
    benchmark = {r["date"][:10]: r["close"] for r in qqq}
    sessions = defaultdict(list)
    slots = defaultdict(lambda: deque(maxlen=20))
    for b in bars:
        dt = datetime.fromtimestamp(b["time"], NY)
        slot = dt.hour * 60 + dt.minute
        if 570 <= slot < 960:
            sessions[dt.date().isoformat()].append((slot, b))
    cash = high_water = initial_capital
    drawdown = 0
    position = first = None
    events, overlays, trades, curve = [], [], [], []
    rejected = Counter()
    tested = skipped = 0

    def mark(kind, price, qty=0, **extra):
        events.append(dict(time=t, kind=kind, price=round(price, 5), quantity=qty,
                           trade_id=position["id"] if position else None, **extra))

    def line(label, color, points):
        if len(points) > 1:
            overlays.append(dict(label=label, color=color, points=points))

    def level(label, color, begin, end, price):
        line(label, color, [dict(time=begin, value=price), dict(time=end, value=price)])

    def sell(qty, price, reason):
        nonlocal cash, position
        if not qty:
            return
        p = position
        proceeds = qty * price * (1 - fee)
        cash += proceeds
        p["end"] = t
        p["left"] -= qty
        p["net"] += proceeds
        p["gross"] += qty * price
        mark(reason, price, qty, remaining=p["left"], fee=qty * price * fee)
        if not p["left"]:
            p.update(closed_at=datetime.fromtimestamp(t, timezone.utc).isoformat(),
                     exit_reason=reason, exit_price=p["gross"] / p["quantity"],
                     pnl_usd=round(p["net"], 2), pnl_pct=round(100 * p["net"] / p["cost"], 4),
                     r=round(p["net"] / (p["quantity"] * p["risk"]), 4))
            position = None

    for day, group in sessions.items():
        if group[-1][1]["time"] < start:
            for slot, b in group:
                slots[slot].append(b["volume"])
            continue
        prior = [r for r in daily if r["date"][:10] < day]
        ema, atr, peak, failures = daily_setup(prior, benchmark, preset)
        # Historical SIP data may omit no-print intervals. Never fill a gap
        # with a synthetic candle or extend a pending order past its deadline.
        if allow_sparse:
            invalid = group[0][0] != 570 or any(
                (slot - 570) % minutes or (i and slot <= group[i-1][0])
                for i, (slot, _) in enumerate(group)
            )
        else:
            invalid = any(slot != 570 + i * minutes for i, (slot, _) in enumerate(group))
        if invalid:
            raise ValueError(f"Incomplete {interval} session on {day}")
        if any(len(slots[s]) < 20 for s, _ in group if s < preset.cutoff):
            if tested:
                raise ValueError(f"Missing same-slot volume history on {day}")
            skipped += 1
            for slot, b in group:
                slots[slot].append(b["volume"])
            continue
        tested += 1
        rejected.update(failures)
        first_bar = group[0][1]["time"]
        last_bar = group[-1][1]["time"]
        level("Daily EMA9", "#3b82f6", first_bar, last_bar, ema)
        # Only the prior session's completed daily close can trigger an open exit.
        trail = calc_ema([r["close"] for r in prior], preset.exit_ema)[-1]
        if preset.exit_ema != 9:
            level(f"Daily EMA{preset.exit_ema}", "#f59e0b", first_bar, last_bar, trail)
        exit_open = position and prior[-1]["close"] < trail
        low, pv, vol, attempts = float("inf"), 0, 0, 0
        pending = None
        armed = False
        vwaps = []
        for i, (slot, b) in enumerate(group):
            t, o, h, l, c, v = (b[k] for k in ("time", "open", "high", "low", "close", "volume"))
            first = first or o
            baseline = mean(slots[slot]) if slots[slot] else 0
            slots[slot].append(v)
            pv += (h + l + c) / 3 * v
            vol += v
            vwap = pv / vol if vol else None
            if vwap is not None:
                vwaps.append(dict(time=t, value=vwap))
            old_low, low = low, min(low, l)
            was_open = position is not None
            if position and i == 0 and exit_open and o > position["stop"]:
                reason = "EMA exit" if preset.exit_ema == 9 else f"EMA{preset.exit_ema} exit"
                sell(position["left"], o * (1 - slip), reason)
            had_order = pending is not None
            if pending:
                trigger, stop, expiry = pending
                if slot > expiry or slot >= preset.cutoff or o < old_low:
                    rejected["expired_or_invalid"] += 1
                    pending = None
                elif h >= trigger:
                    pending = None
                    price = max(trigger, o) * (1 + slip)
                    risk = price - stop
                    unit = risk + fee * price + stop * (slip + fee * (1 - slip))
                    qty = floor(min(cash * risk_pct / 100 / unit, cash * .20 / price))
                    if qty and 0 < risk <= price * .025 and peak >= price + preset.min_room_r * risk:
                        attempts += 1
                        cost = qty * price * (1 + fee)
                        cash -= cost
                        position = dict(id=len(trades)+1, entry_price=price, quantity=qty,
                                        left=qty, risk=risk, stop=stop, initial_stop=stop,
                                        cost=cost, net=-cost, gross=0, begin=t, stage=0,
                                        created_at=datetime.fromtimestamp(t, timezone.utc).isoformat())
                        trades.append(position)
                        mark("BUY", price, qty, fee=fee * price * qty)
                    else:
                        rejected["risk_or_room"] += 1
                elif l < old_low:
                    pending = None
                    rejected["new_low"] += 1
            if position:
                p = position
                p["end"] = t
                # A known opening gap takes priority over unknown intrabar ordering.
                active_stop = p["stop"]
                for stage in target_stages:
                    target = p["entry_price"] + (stage + 1) * p["risk"]
                    if p["stage"] >= stage or h < target:
                        continue
                    if l <= active_stop and o < target:
                        p["ambiguous_bar"] = True
                        break
                    p["stage"] = stage
                    p[f"tp{stage}"] = t
                    sell(p["quantity"] // 4, max(o, target), f"T{stage}")
                if l <= active_stop:
                    # The opening print predates an intrabar buy-stop fill.
                    stop_fill = min(o, active_stop) if was_open else active_stop
                    sell(p["left"], stop_fill * (1 - slip), "STOP")
                elif p.get("tp1") == t:
                    p["stop"] = p["entry_price"]
                    mark("BE next bar", p["stop"])
            if not (was_open or position or had_order or failures) and slot + minutes < preset.cutoff and attempts < 2:
                if l < ema and not armed and low >= ema - preset.max_depth_atr * atr:
                    armed = True
                    mark("Flush", l)
                if armed and low >= ema - preset.max_depth_atr * atr and c > max(o, ema) and c-l >= .7*(h-l):
                    vwap_ok = not preset.require_vwap or (vwap is not None and c > vwap)
                    if vwap_ok and baseline > 0 and v >= min_rvol * baseline:
                        trigger = (floor(h / tick + 1e-8) + 1) * tick
                        stop = floor((low - stop_buffer * atr) / tick + 1e-8) * tick
                        pending = trigger, stop, slot + 3 * minutes
                        armed = False
                        mark("Reclaim", trigger, rvol=round(v / baseline, 2), stop=stop)
                        level("Resistance", "#64748b", t, group[min(i+3,len(group)-1)][1]["time"], peak)
                    else:
                        rejected["volume" if vwap_ok else "vwap"] += 1
            equity = cash + (position["left"] * c if position else 0)
            high_water = max(high_water, equity)
            drawdown = max(drawdown, 1 - equity / high_water)
            curve.append(dict(time=t, equity=round(equity, 2)))
        line("VWAP", "#a855f7", vwaps)

    if not tested:
        raise ValueError("No eligible history. Need 20 prior intraday sessions plus the test window.")
    for p in trades:
        a, z = p["begin"], p["end"]
        level("Entry", "#22c55e", a, z, p["entry_price"])
        level("Stop", "#ef4444", a, p.get("tp1", z), p["initial_stop"])
        if "tp1" in p and p["stop"] == p["entry_price"]:
            level("Breakeven", "#f59e0b", p["tp1"], z, p["entry_price"])
        for k in target_stages:
            level(f"T{k}", "#14b8a6", a, p.get(f"tp{k}", z), p["entry_price"]+(k+1)*p["risk"])
    closed = [p for p in trades if not p["left"]]
    total = round((equity / initial_capital - 1)*100, 4)
    stats = dict(variant=variant, min_rvol=min_rvol, total_trades=len(closed), open_trades=int(position is not None),
                 total_pnl_pct=total, total_return_pct=total, final_equity=round(equity, 2),
                 buy_and_hold_pct=round((c / first - 1)*100, 3),
                 win_rate_pct=round(100*sum(p["net"] > 0 for p in closed)/max(1,len(closed)), 2),
                 max_drawdown_pct=round(drawdown*100, 3),
                 expectancy_r=round(mean(p["r"] for p in closed), 3) if closed else None,
                 tested_sessions=tested, skipped_sessions=skipped, first_bar=curve[0]["time"],
                 last_bar=curve[-1]["time"], rejections=dict(rejected))
    return dict(stats=stats, trades=trades, events=events, overlays=overlays, equity_curve=curve)
