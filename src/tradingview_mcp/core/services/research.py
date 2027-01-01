"""Read-only experiments for single-position, long-only close signal strategies."""

import math
import random
from statistics import mean

from .backtest_service import _STRATEGY_MAP, _completed_candles, _fetch_ohlcv
from .opportunity_service import _SYMBOL_RE

# Keep the runner default as the baseline in every experiment.
GRIDS = {
    "rsi": ("period", (14, 7, 21)),
    "bollinger": ("std_mult", (2, 1.5, 2.5)),
    "macd": ("signal", (9, 6, 12)),
    "ema_cross": ("fast_period", (20, 10, 30)),
    "donchian": ("period", (20, 10, 40)),
    "supertrend": ("multiplier", (3, 2, 4)),
}
FEE = 0.0015  # 0.10% commission plus 0.05% slippage on each fill


def replay(bars, signals, start=0, stop=None):
    """Start flat. Signal on bar i, fill at i+1, mark positions every close."""
    entries = {t["entry_date"] for t in signals}
    exits = {t["exit_date"] for t in signals if t.get("exit_date")}
    equity = peak = 1.0
    drawdown = units = 0.0
    basis, entry, gap, trend = 1.0, None, 0.0, None
    closed = []
    for i in range(start, len(bars) if stop is None else stop):
        bar = bars[i]
        prev = bars[i - 1] if i > start else None
        if prev and units and prev["date"] in exits:
            equity = units * bar["open"] * (1 - FEE)
            closed.append(
                {
                    "entry": entry,
                    "exit": bar["date"],
                    "net": 100 * (equity / basis - 1),
                    "gap": gap,
                    "trend": trend,
                }
            )
            units = 0
        elif prev and not units and prev["date"] in entries:
            basis = equity
            entry = bar["date"]
            units = basis / (bar["open"] * (1 + FEE))
            gap = 100 * (bar["open"] / prev["close"] - 1)
            trend = (
                "warmup"
                if i < 20
                else (
                    "above"
                    if prev["close"] > mean(b["close"] for b in bars[i - 20 : i])
                    else "at/below"
                )
            )
        if units:
            equity = units * bar["close"]
        peak = max(peak, equity)
        drawdown = max(drawdown, 1 - equity / peak)
    return {
        "return_pct": round(100 * (equity - 1), 3),
        "drawdown_pct": round(100 * drawdown, 3),
        "open": bool(units),
        "count": len(closed),
    }, closed


def investigate(trades):
    losses = [t for t in trades if t["net"] < 0]
    groups = []
    for label in ("above", "at/below", "warmup"):
        sample = [t for t in trades if t["trend"] == label]
        if sample:
            groups.append(
                {
                    "trend": label,
                    "count": len(sample),
                    "losses": sum(t["net"] < 0 for t in sample),
                    "mean_pct": round(mean(t["net"] for t in sample), 3),
                }
            )
    worst = sorted(losses, key=lambda t: t["net"])[:5]
    return {
        "losses": len(losses),
        "groups": groups,
        "worst": [
            {**t, "net": round(t["net"], 3), "gap": round(t["gap"], 3)} for t in worst
        ],
    }


def simulate(returns, paths=1000, seed=42):
    """Circular moving-block bootstrap, 30 closed trades per path."""
    if len(returns) < 20:
        return None
    rng = random.Random(seed)
    outcomes, declines = [], []
    for _ in range(paths):
        value = peak = 1.0
        decline = 0.0
        for _ in range(10):
            index = rng.randrange(len(returns))
            for offset in range(3):
                value *= 1 + returns[(index + offset) % len(returns)] / 100
                peak = max(peak, value)
                decline = max(decline, 1 - value / peak)
        outcomes.append(100 * (value - 1))
        declines.append(100 * decline)
    outcomes.sort()
    declines.sort()

    def percentile(values, p):
        return round(values[math.ceil(paths * p) - 1], 2)

    return {
        "paths": paths,
        "seed": seed,
        "trades_per_path": 30,
        "p05": percentile(outcomes, 0.05),
        "median": percentile(outcomes, 0.50),
        "p95": percentile(outcomes, 0.95),
        "drawdown95": percentile(declines, 0.95),
        "loss_pct": round(100 * sum(x < 0 for x in outcomes) / paths, 2),
    }


def dominates(a, b):
    return (
        a["return_pct"] >= b["return_pct"]
        and a["drawdown_pct"] <= b["drawdown_pct"]
        and (a["return_pct"] > b["return_pct"] or a["drawdown_pct"] < b["drawdown_pct"])
    )


def experiment(bars, name):
    key, values = GRIDS[name]
    split = int(len(bars) * 0.7)
    variants = []
    runner = _STRATEGY_MAP[name]
    for value in values:
        params = {key: value}
        train, _ = replay(
            bars, runner(bars[:split], include_open=True, **params), stop=split
        )
        variants.append({"value": value, "train": train})
    eligible = [v["train"] for v in variants if v["train"]["count"] >= 10]
    for v in variants:
        train = v["train"]
        v["frontier"] = train["count"] >= 10 and not any(
            dominates(a, train) for a in eligible
        )
        signals = runner(bars, include_open=True, **{key: v["value"]})
        v["test"], _ = replay(bars, signals, start=split)
        if v is variants[0]:
            summary, trades = replay(bars, signals)
    return {
        "strategy": name,
        "summary": summary,
        "investigation": investigate(trades),
        "simulation": simulate([t["net"] for t in trades]),
        "parameter": key,
        "variants": variants,
    }


def research(
    symbol, period="5y", interval="1d", strategy="all", fetcher=None, *, path=None
):
    from .research_store import Experiment

    run = Experiment(
        "single",
        {
            "symbol": symbol,
            "period": period,
            "interval": interval,
            "strategy": strategy,
            "fee": FEE,
            "seed": 42,
        },
        path,
    )
    try:
        result = _study(symbol, period, interval, strategy, fetcher, run)
        run.finish(result)
        return result
    except Exception as exc:
        run.finish(
            error=str(exc) if isinstance(exc, ValueError) else type(exc).__name__
        )
        raise


def _study(symbol, period, interval, strategy, fetcher, run):
    symbol = symbol.strip().upper()
    if not _SYMBOL_RE.fullmatch(symbol):
        raise ValueError("Invalid ticker")
    if interval not in ("1d", "1h") or period not in ("1y", "2y", "5y", "10y"):
        raise ValueError("Choose daily or hourly bars and 1, 2, 5 or 10 years")
    if interval == "1h" and period not in ("1y", "2y"):
        raise ValueError("Hourly data is limited to one or two years")
    if strategy != "all" and strategy not in GRIDS:
        raise ValueError("Unsupported research strategy")
    bars = _completed_candles(
        (fetcher or _fetch_ohlcv)(symbol, period, interval), symbol, interval
    )
    if len(bars) < 100:
        raise ValueError("Need at least 100 completed bars")
    for i, b in enumerate(bars):
        if (
            (i and b["date"] <= bars[i - 1]["date"])
            or any(
                not math.isfinite(b[k]) or b[k] <= 0
                for k in ("open", "high", "low", "close")
            )
            or not b["low"]
            <= min(b["open"], b["close"])
            <= max(b["open"], b["close"])
            <= b["high"]
        ):
            raise ValueError("Invalid OHLC or unordered bars")
    key = run.save(
        {
            "kind": "single",
            "symbol": symbol,
            "interval": interval,
            "prices": bars,
            "policy": "Provider OHLC excluding dividends",
        }
    )
    return {
        "id": run.id,
        "snapshot": key,
        "symbol": symbol,
        "interval": interval,
        "period": period,
        "bars": len(bars),
        "first": bars[0]["date"],
        "last": bars[-1]["date"],
        "test_start": bars[int(0.7 * len(bars))]["date"],
        "rows": [
            experiment(bars, name)
            for name in (GRIDS if strategy == "all" else [strategy])
        ],
    }
