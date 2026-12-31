"""Offline replay of normalized NQ trades. Each call starts a fresh session."""

import csv
from dataclasses import dataclass
from datetime import date, datetime, time
from math import isfinite
from typing import Iterable, TextIO
from zoneinfo import ZoneInfo

from .auction_profile import ProfileBuilder, VolumeProfile

NS = 1_000_000_000
NY = ZoneInfo("America/New_York")


@dataclass(frozen=True, slots=True)
class Print:
    ts_ns: int
    sequence: int
    contract: str
    price: float
    size: int
    side: str


def read_prints(stream: TextIO) -> Iterable[Print]:
    """Read normalized CSV. Sequence must disambiguate equal event times."""
    reader = csv.DictReader(stream)
    if not set(Print.__annotations__).issubset(reader.fieldnames or []):
        raise ValueError("missing trade columns, including required aggressor side")
    for row in reader:
        try:
            yield Print(int(row["ts_ns"]), int(row["sequence"]), row["contract"],
                        float(row["price"]), int(row["size"]), row["side"])
        except (TypeError, ValueError) as exc:
            raise ValueError(f"invalid trade at CSV line {reader.line_num}") from exc


@dataclass(frozen=True)
class Replay:
    profile: VolumeProfile
    minutes: tuple[dict, ...]
    five_minutes: tuple[dict, ...]
    large_trades: tuple[Print, ...]
    unknown_volume: int


def _bar(t, price):
    return dict(time=t, open=price, high=price, low=price, close=price, volume=0)


def _update(bar, trade, cvd):
    bar["high"] = max(bar["high"], trade.price)
    bar["low"] = min(bar["low"], trade.price)
    bar.update(close=trade.price, volume=bar["volume"] + trade.size, cvd=cvd)


def replay_session(trades: Iterable[Print], contract: str, day: date, *,
                   close: time = time(16), threshold: int = 30,
                   impulse: tuple[int, int, int] | None = None) -> Replay:
    """Replay one contract/day. Supply the exchange close on shortened sessions.

    Optional impulse (start, end, confirmation) in UTC seconds restricts only
    the profile. Consume each bar at its close and each print at its event time.
    """
    start = int(datetime.combine(day, time(9, 30), NY).timestamp())
    end = int(datetime.combine(day, close, NY).timestamp())
    if not contract or threshold < 1 or end <= start or (end - start) % 300:
        raise ValueError("invalid session, contract or threshold")
    a, b, confirmed = impulse if impulse is not None else (start, end, end)
    if not start <= a < b <= confirmed <= end:
        raise ValueError("invalid impulse or confirmation time")
    profile = ProfileBuilder(estimated=False)
    previous = None
    minutes, five, large = [], [], []
    cvd = unknown = known = 0
    for trade in trades:
        if not start * NS <= trade.ts_ns < end * NS:
            continue
        key = trade.ts_ns, trade.sequence
        if previous is not None and key <= previous:
            raise ValueError("duplicate or out-of-order trade")
        previous = key
        if trade.contract != contract:
            raise ValueError("mixed contracts in session")
        if (not isfinite(trade.price) or trade.price <= 0 or trade.price * 4 % 1
                or type(trade.size) is not int or trade.size <= 0 or trade.sequence < 0):
            raise ValueError("invalid NQ print")
        if trade.side == "unknown":
            unknown += trade.size
        elif trade.side in ("buy", "sell"):
            known += trade.size
            cvd += trade.size if trade.side == "buy" else -trade.size
            if trade.size >= threshold:
                large.append(trade)
        else:
            raise ValueError("expected buy, sell or unknown aggressor")
        t = trade.ts_ns // NS
        if a <= t < b:
            profile.add(trade.price, trade.price, trade.size)
        for period, bars in ((60, minutes), (300, five)):
            bucket = t - t % period
            if not bars or bars[-1]["time"] != bucket:
                bars.append(_bar(bucket, trade.price))
            _update(bars[-1], trade, cvd)
    if not known:
        raise ValueError("no signed trades available for order flow")
    if len(minutes) != (end - start) // 60:
        raise ValueError("missing minutes in session")
    return Replay(profile.freeze(a, b, confirmed), tuple(minutes), tuple(five), tuple(large), unknown)
