"""Offline Finding Peak rotation against timestamped historical option chains."""
from __future__ import annotations

from collections import defaultdict
from datetime import date, datetime, time
from math import floor, isfinite
from zoneinfo import ZoneInfo

_EASTERN = ZoneInfo("America/New_York")
_WINDOW_START = time(9, 35)
_WINDOW_END = time(10)


def _snapshots(rows):
    sessions = defaultdict(lambda: defaultdict(dict))
    for row in rows:
        stamp = datetime.fromisoformat(row["timestamp"].replace("Z", "+00:00"))
        if stamp.tzinfo is None:
            raise ValueError("Option quotes require offset-aware timestamps")
        stamp = stamp.astimezone(_EASTERN)
        if row.get("multiplier", 100) != 100:
            continue
        bid, ask = row["bid"], row["ask"]
        if not (isfinite(bid) and isfinite(ask) and 0 <= bid <= ask and ask > 0):
            continue
        chain = sessions[stamp.date().isoformat()][stamp]
        if row["contract"] in chain:
            raise ValueError(f"Duplicate quote for {row['contract']} at {stamp.isoformat()}")
        chain[row["contract"]] = row
    return {day: sorted(snapshots.items()) for day, snapshots in sessions.items()}


def _select(chain, variant, day, max_spread):
    date_today = date.fromisoformat(day)
    short_term = variant in {"put", "put_spread"}
    lower, target, upper = (90, 180, 183) if short_term else (365, 548, 731)

    def eligible(row):
        days = (date.fromisoformat(row["expiration"]) - date_today).days
        width = (row["ask"] - row["bid"]) / ((row["ask"] + row["bid"]) / 2)
        return (lower <= days <= upper and row["bid"] > 0 and width <= max_spread
                and row["underlying"] > 0 and row["strike"] > 0
                and (variant != "leaps" or row.get("delta") is not None))

    def distance(row, metric):
        return (abs((date.fromisoformat(row["expiration"]) - date_today).days - target),
                metric, row["ask"] - row["bid"], row["contract"])

    available = [r for r in chain.values() if eligible(r)]
    buy_kind = "put" if short_term else "call"
    buys = [r for r in available if r["kind"] == buy_kind and r["ask_size"] > 0]
    for long in sorted(buys, key=lambda r: distance(
            r, abs(r["delta"] - 0.70) if variant == "leaps" else abs(r["strike"] / r["underlying"] - 1))):
        if variant in {"leaps", "put"}:
            return [(long, 1)]
        shorts = [r for r in available if r["kind"] == "put" and r["bid_size"] > 0
                  and r["expiration"] == long["expiration"]
                  and (r["strike"] < long["strike"] if variant == "put_spread"
                       else r["strike"] == long["strike"])]
        if shorts:
            strike = long["underlying"] * 0.90 if variant == "put_spread" else long["strike"]
            short = min(shorts, key=lambda r: distance(r, abs(r["strike"] - strike)))
            return [(long, 1), (short, -1)]
    return []


def _intrinsic(leg, spot):
    difference = spot - leg["strike"]
    return max(0, difference if leg["kind"] == "call" else -difference)


def options_backtest(candles, events, quotes, *, start_after, start_date=None,
                     initial_capital=10_000, bullish="leaps", defensive="put",
                     premium_fraction=0.05, collateral_fraction=1.0, max_spread=0.25,
                     option_fee=0.65, share_cost=0.0015, stress_assignment=False):
    """Simulate one underlying with simultaneous multi-leg fills and cash collateral.

    The input expiration dates identify the settlement session. Long options
    reaching expiration are valued at their intrinsic liquidation proceeds.
    Short puts that settle in the money deliver shares.
    """
    if bullish not in {"shares", "leaps", "synthetic"} or defensive not in {"cash", "put", "put_spread"}:
        raise ValueError("Unknown option allocation")
    if (initial_capital <= 0 or not 0 <= premium_fraction <= 1 or not 0 <= collateral_fraction <= 1
            or max_spread < 0 or option_fee < 0 or not 0 <= share_cost < 1):
        raise ValueError("Invalid options budget or costs")
    sessions = _snapshots(quotes)
    cash, shares, cursor = initial_capital, 0.0, 0
    peak = initial_capital
    target = "bullish"
    fills, misses, curve, legs, allocations = [], [], [], [], []
    pending_close, started = False, False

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

        entry = (bullish if target == "bullish" else defensive) if signal or not started else None
        if not started and signal is None and cursor == 0:
            entry = "shares"
        started = True
        snapshots = sessions.get(day, [])
        opening = [(ts, chain) for ts, chain in snapshots if _WINDOW_START <= ts.time() <= _WINDOW_END]
        spot = bar.get("raw_open", bar["open"])
        cash += shares * bar.get("dividend", 0)
        if signal or pending_close:
            cash += shares * spot * (1 - share_cost)
            if shares:
                fills.append({"date": day, "action": "sell_shares", "shares": shares, "price": spot})
            shares = 0.0

        for leg in legs[:]:
            if (stress_assignment and leg["quantity"] < 0 and day > leg["opened"]
                    and day < leg["expiration"] and _intrinsic(leg, spot) > 0):
                delivered = -leg["quantity"] * 100
                cash -= delivered * leg["strike"]
                shares += delivered
                legs.remove(leg)
                fills.append({"date": day, "action": "early_assignment", "contract": leg["contract"],
                              "shares": delivered})
                pending_close = True

        close_requested = pending_close or bool(signal) or any(
            (date.fromisoformat(leg["expiration"]) - date.fromisoformat(day)).days <= 30 for leg in legs)
        closed_at, closing_spot = None, None
        if close_requested and legs:
            for stamp, chain in opening:
                records = [(leg, chain.get(leg["contract"])) for leg in legs]
                if all(row and row["bid_size" if leg["quantity"] > 0 else "ask_size"] >= abs(leg["quantity"])
                       for leg, row in records):
                    for leg, row in records:
                        quantity = leg["quantity"]
                        price = row["bid"] if quantity > 0 else row["ask"]
                        cash += 100 * quantity * price - abs(quantity) * option_fee
                        fills.append({"date": day, "timestamp": stamp.isoformat(), "action": "close",
                                      "contract": leg["contract"], "quantity": -quantity, "price": price})
                    legs = []
                    closed_at, closing_spot = stamp, records[0][1]["underlying"]
                    break
        pending_close = close_requested and bool(legs or shares)

        if entry == "shares" and not legs and not shares and cash > 0:
            price = closing_spot if closing_spot is not None else spot
            shares = cash / (price * (1 + share_cost))
            cash = 0.0
            fills.append({"date": day, "action": "buy_shares", "shares": shares, "price": price})
        elif entry in {"put", "put_spread", "leaps", "synthetic"} and not legs and not shares:
            for stamp, chain in opening:
                if closed_at is not None and stamp < closed_at:
                    continue
                selected = _select(chain, entry, day, max_spread)
                if not selected:
                    continue
                debit = sum(100 * direction * row["ask" if direction > 0 else "bid"] + option_fee
                            for row, direction in selected)
                collateral = sum(100 * row["strike"] for row, direction in selected if direction < 0)
                size = min(row["ask_size" if direction > 0 else "bid_size"] for row, direction in selected)
                if debit > 0:
                    size = min(size, floor(cash * premium_fraction / debit))
                if collateral:
                    size = min(size, floor(cash * collateral_fraction / collateral))
                size = min(size, floor(cash / max(debit + collateral, 0.01)))
                if size < 1:
                    continue
                cash -= debit * size
                deltas = [row.get("delta") for row, _ in selected]
                allocations.append({
                    "date": day, "variant": entry, "contracts_per_leg": size,
                    "net_debit": debit * size, "reserved_cash": collateral * size,
                    "worst_case_loss": (debit + (collateral if entry == "synthetic" else 0)) * size,
                    "delta_equivalent_shares": (sum(delta * direction for delta, (_, direction)
                                                     in zip(deltas, selected)) * size * 100
                                                 if all(delta is not None for delta in deltas) else None),
                })
                for row, direction in selected:
                    quantity = direction * size
                    leg = {k: row[k] for k in ("contract", "kind", "strike", "expiration")}
                    legs.append({**leg, "quantity": quantity, "opened": day,
                                 "mark": row["bid" if direction > 0 else "ask"]})
                    fills.append({"date": day, "timestamp": stamp.isoformat(), "action": "open", **leg,
                                  "quantity": quantity, "price": row["ask" if direction > 0 else "bid"]})
                break
            if not legs:
                misses.append({"date": day, "allocation": entry, "reason": "no_affordable_eligible_quote"})
        elif entry not in {None, "cash"} and legs:
            misses.append({"date": day, "allocation": entry, "reason": "prior_position_pending_close"})

        close = bar.get("raw_close", bar["close"])
        stale_marks = []
        for leg in legs[:]:
            quantity = leg["quantity"]
            if day >= leg["expiration"]:
                intrinsic = _intrinsic(leg, close)
                if quantity < 0 and intrinsic > 0:
                    delivered = -100 * quantity
                    cash -= delivered * leg["strike"]
                    shares += delivered
                    pending_close = True
                    action = "expiration_assignment"
                else:
                    cash += 100 * quantity * intrinsic
                    action = "expiration_settlement"
                fills.append({"date": day, "action": action, "contract": leg["contract"],
                              "intrinsic": intrinsic, "quantity": quantity})
                legs.remove(leg)
                continue
            latest = next((chain[leg["contract"]] for _, chain in reversed(snapshots)
                           if leg["contract"] in chain), None)
            if latest:
                leg["mark"] = latest["bid" if quantity > 0 else "ask"]
            else:
                stale_marks.append(leg["contract"])

        reserved = sum(-100 * leg["quantity"] * leg["strike"] for leg in legs if leg["quantity"] < 0)
        equity = cash + shares * close + sum(100 * leg["quantity"] * leg["mark"] for leg in legs)
        peak = max(peak, equity)
        curve.append({"date": day, "equity": equity, "cash": cash, "reserved_cash": reserved,
                      "shares": shares, "state": target, "stale_marks": stale_marks,
                      "drawdown_pct": 100 * (equity / peak - 1)})
    return {"fills": fills, "allocations": allocations, "skipped_entries": misses, "equity_curve": curve, "open_legs": legs,
            "pending_signals": events[cursor:], "pending_close": pending_close,
            "final_capital": curve[-1]["equity"] if curve else initial_capital,
            "max_drawdown_pct": min((point["drawdown_pct"] for point in curve), default=0.0)}
