"""NQ volume profiles for completed time ranges. Times are UTC epoch seconds."""

from collections import defaultdict
from dataclasses import dataclass
from math import ceil, floor, isfinite
from typing import Iterable, Mapping


@dataclass(frozen=True)
class VolumeProfile:
    start: int
    end: int
    available_at: int
    estimated: bool
    # Consecutive (inclusive lower edge, exclusive upper edge, volume) bins.
    bins: tuple[tuple[float, float, float], ...]
    poc: float
    val: float
    vah: float
    lvns: tuple[float, ...]
    hvns: tuple[float, ...]


class ProfileBuilder:
    """Accumulate either normalized prints or estimated candle volume, never both."""

    def __init__(self, *, estimated: bool, bin_ticks: int = 4):
        if type(bin_ticks) is not int or bin_ticks < 1:
            raise ValueError("bin_ticks must be a positive integer")
        self.estimated = estimated
        self.width = bin_ticks * 0.25
        self._volume = defaultdict(float)

    def add(self, low: float, high: float, volume: float) -> None:
        if not all(map(isfinite, (low, high, volume))) or not 0 < low <= high or volume < 0:
            raise ValueError("invalid NQ price range or volume")
        if not self.estimated and low != high:
            raise ValueError("trade prints require a single price")
        if volume == 0:
            return
        first = floor(low / self.width)
        if low == high:
            self._volume[first] += volume
            return
        # Match the dashboard's uniform spread across the candle's high-low range.
        for i in range(first, ceil(high / self.width)):
            overlap = min(high, (i + 1) * self.width) - max(low, i * self.width)
            self._volume[i] += volume * overlap / (high - low)

    def freeze(self, start: int, end: int, available_at: int, value_fraction: float = .70):
        if not start < end <= available_at or not 0 < value_fraction <= 1:
            raise ValueError("invalid profile window or value fraction")
        if not self._volume:
            raise ValueError("profile has no traded volume")
        bins = tuple(
            (i * self.width, (i + 1) * self.width, self._volume.get(i, 0.0))
            for i in range(min(self._volume), max(self._volume) + 1)
        )
        values = [b[2] for b in bins]
        peak = values.index(max(values))
        left = right = peak
        covered = values[peak]
        target = sum(values) * value_fraction
        while covered < target and (left or right + 1 < len(values)):
            if left and (right + 1 == len(values) or values[left - 1] >= values[right + 1]):
                left -= 1
                covered += values[left]
            else:
                right += 1
                covered += values[right]

        populated = sorted(v for v in values if v > 0)
        low = populated[ceil(.2 * len(populated)) - 1]
        high = populated[ceil(.8 * len(populated)) - 1]

        def midpoint(i):
            return (bins[i][0] + bins[i][1]) / 2

        lvns, hvns = [], []
        for i in range(1, len(values) - 1):
            v = values[i]
            if 0 < v <= low and values[i - 1] > v < values[i + 1]:
                lvns.append(midpoint(i))
            if v >= high and values[i - 1] < v > values[i + 1]:
                hvns.append(midpoint(i))
        return VolumeProfile(start, end, available_at, self.estimated, bins, midpoint(peak),
                             bins[left][0], bins[right][1], tuple(lvns), tuple(hvns))


def candle_profile(candles: Iterable[Mapping], start: int, end: int, *,
                   seconds: int = 60, available_at: int | None = None,
                   bin_ticks: int = 4, value_fraction: float = .70) -> VolumeProfile:
    """Build from consecutive completed candles with opening times in [start, end)."""
    if seconds <= 0 or (end - start) % seconds:
        raise ValueError("window must contain whole candles")
    builder = ProfileBuilder(estimated=True, bin_ticks=bin_ticks)
    expected = start
    for candle in candles:
        time = candle["time"]
        if not start <= time < end:
            continue
        if time != expected:
            raise ValueError("missing, duplicate or out-of-order candle")
        builder.add(candle["low"], candle["high"], candle["volume"])
        expected += seconds
    if expected != end:
        raise ValueError("incomplete candle range")
    return builder.freeze(start, end, end if available_at is None else available_at, value_fraction)
