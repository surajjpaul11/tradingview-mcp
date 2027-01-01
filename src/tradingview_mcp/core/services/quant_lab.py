"""Read-only market research and local, replayable shadow portfolios."""

import math
from datetime import date
from importlib.metadata import version
from itertools import combinations

import numpy as np

from .backtest_service import _STRATEGY_MAP, _completed_candles, _fetch_ohlcv
from .opportunity_service import _SYMBOL_RE
from .portfolio_math import corr, portfolio, returns, risk, stress
from .ranking import NAMES, features, walk
from .research import FEE, GRIDS
from .research_store import Experiment, load_snapshot

POLICY = (
    "Yahoo quote OHLC, provider split basis, dividends excluded, completed daily bars"
)


def prepare(symbols, period, sectors, filings, fetcher):
    names = list(dict.fromkeys(s.strip().upper() for s in symbols))
    if not 2 <= len(names) <= 10 or any(not _SYMBOL_RE.fullmatch(s) for s in names):
        raise ValueError("Choose 2–10 distinct symbols")
    if period not in ("2y", "5y", "10y"):
        raise ValueError("Expected 2y, 5y or 10y")
    if not set(sectors).union(filings) <= set(names):
        raise ValueError("Sector and filing tickers must match the uppercase watchlist")
    for facts in filings.values():
        seen = set()
        for fact in facts:
            d = fact.get("available")
            if (
                not isinstance(d, str)
                or date.fromisoformat(d).isoformat() != d
                or d in seen
                or any(
                    type(fact.get(k)) not in (float, int) or not math.isfinite(fact[k])
                    for k in ("margin", "debt_equity")
                )
            ):
                raise ValueError(
                    "Provide distinct public filing dates, margin and debt_equity"
                )
            seen.add(d)
    raw = {}
    for s in dict.fromkeys(["SPY", *names]):
        series = _completed_candles(fetcher(s, period, "1d"), s, "1d")
        if not series:
            raise ValueError(f"No completed prices for {s}")
        raw[s] = {}
        for bar in series:
            d = bar["date"]
            if (
                date.fromisoformat(d).isoformat() != d
                or (raw[s] and d <= next(reversed(raw[s])))
                or any(
                    not math.isfinite(bar[k]) or bar[k] <= 0
                    for k in ("open", "high", "low", "close")
                )
                or not bar["low"]
                <= min(bar["open"], bar["close"])
                <= max(bar["open"], bar["close"])
                <= bar["high"]
                or not math.isfinite(bar.get("volume", 0))
                or bar.get("volume", 0) < 0
            ):
                raise ValueError(f"Invalid or unordered bar for {s} on {d}")
            raw[s][d] = bar
    first = max(next(iter(v)) for v in raw.values())
    dates = [d for d in raw["SPY"] if d >= first]
    if len(dates) < 300:
        raise ValueError(
            "Require 300 common SPY sessions. Choose longer history or exclude recent listings."
        )
    for s in names:
        missing = [d for d in dates if d not in raw[s]]
        if missing:
            raise ValueError(
                f"{s} missing {len(missing)} SPY sessions from {missing[0]}. No imputation."
            )
    return {
        "kind": "portfolio",
        "policy": POLICY,
        "symbols": names,
        "period": period,
        "sectors": sectors,
        "filings": filings,
        "prices": {s: [v[d] for d in dates] for s, v in raw.items()},
    }


def rolling_pairs(series):
    pairs = []
    for a, b in combinations(series, 2):
        x, y = series[a], series[b]
        pairs.append(
            {
                "left": a,
                "right": b,
                "recent": corr(x[-60:], y[-60:]),
                "prior": corr(x[-120:-60], y[-120:-60]),
                "rolling": [
                    corr(x[i - 60 : i], y[i - 60 : i]) for i in range(len(x), 59, -20)
                ][::-1],
            }
        )
    return pairs


def positions(bars, strategy):
    index = {b["date"]: i for i, b in enumerate(bars)}
    active = np.zeros(len(bars))
    for trade in _STRATEGY_MAP[strategy](bars, include_open=True):
        active[
            index[trade["entry_date"]] : index.get(trade.get("exit_date"), len(bars))
        ] = 1
    return active


def analyze(payload, trees=False):
    names, prices = payload["symbols"], payload["prices"]
    dates = [b["date"] for b in prices["SPY"]]

    def series(s, k):
        return np.array([b[k] for b in prices[s]], float)

    market = series("SPY", "close")
    opens, closes = [
        np.column_stack([series(s, k) for s in names]) for k in ("open", "close")
    ]
    x = np.stack(
        [features(prices[s], market, payload["filings"].get(s, [])) for s in names],
        axis=1,
    )
    models = ["ridge", "lightgbm"] if trees else ["ridge"]
    folds, scores = walk(x, opens, series("SPY", "open"), dates, models)
    n, width = closes.shape
    # Static references enter at the same next open as the first ranked portfolio.
    start = min(scores["ridge"])

    def allocate(mask):
        return mask / max(2.0, sum(mask))

    def leaders(values):
        weights = np.zeros(width)
        weights[np.argsort(-values, kind="stable")[: min(3, max(1, width // 2))]] = 1
        return allocate(weights)

    schedules = {m: {i: leaders(v) for i, v in scores[m].items()} for m in models}
    schedules["equal_hold"] = {start: np.ones(width) / width}
    schedules["equal_rebalance"] = {i: np.ones(width) / width for i in scores["ridge"]}
    active = {
        k: np.column_stack([positions(prices[s], k) for s in names]) for k in GRIDS
    }
    for name, signals in active.items():
        schedules[name] = {
            i: allocate(signals[i])
            for i in range(start, n - 1)
            if i == start or not np.array_equal(signals[i], signals[i - 1])
        }
    # Simulate fixed strategies on past sessions to choose a trailing regime leader.
    histories = {}
    for k, signals in active.items():
        past = {
            i: allocate(signals[i])
            for i in range(n - 1)
            if i == 0 or not np.array_equal(signals[i], signals[i - 1])
        }
        histories[k] = returns(portfolio(opens, closes, past)[0])
    regime = x[:, 0, NAMES.index("market20")] >= 0
    selection, choices = {}, {}
    for i in scores["ridge"]:
        matching = regime[i - 120 : i] == regime[i]
        if matching.sum() >= 20:
            best = max(
                histories, key=lambda k: histories[k][i - 120 : i][matching].mean()
            )
            selection[i] = allocate(active[best][i])
            choices[dates[i]] = best
        else:
            selection[i] = np.zeros(width)
            choices[dates[i]] = "cash"
    schedules["regime"] = selection
    bench = returns(market[start:])
    daily, summaries, curves, exposure = {}, {}, {}, {}
    for k, schedule in schedules.items():
        equity, weights, ledger = portfolio(opens, closes, schedule)
        daily[k] = returns(equity[start:])
        exposure[k] = weights[-1]
        curves[k] = equity[start:].tolist()
        summaries[k] = {
            "risk": risk(daily[k], bench),
            "ledger": ledger,
            "current_weights": dict(zip(names, weights[-1].tolist())),
        }
    summaries["SPY"] = {"risk": risk(bench, bench)}
    curves["SPY"] = (market[start:] / market[start]).tolist()
    stress_result = stress(daily, exposure["ridge"], 42)
    stress_result["ridge_scenarios"] = {
        label: float(portfolio(opens, closes, schedules["ridge"], **args)[0][-1] - 1)
        for label, args in (
            ("triple_cost", {"fee": 3 * FEE}),
            ("miss_every_fifth", {"skip": 5}),
        )
    }
    stress_result["historical"] = {}
    for year in ("2020", "2022"):
        mask = np.array([d.startswith(year) for d in dates[1:]])
        stress_result["historical"][year] = (
            {k: float(np.prod(1 + r[mask]) - 1) for k, r in histories.items()}
            if dates[0] < year and dates[-1][:4] > year and mask.sum() >= 240
            else None
        )
    returns_by_name = {s: returns(closes[:, j]) for j, s in enumerate(names)}
    sectors = payload["sectors"]
    groups = {
        g: [s for s in names if sectors.get(s) == g]
        for g in sorted(set(sectors.values()))
    }
    sector_returns = {
        g: np.mean([returns_by_name[s] for s in members], axis=0)
        for g, members in groups.items()
    }
    correlations = {
        "stocks": rolling_pairs(returns_by_name),
        "sectors": rolling_pairs(sector_returns),
        "strategies": rolling_pairs({k: daily[k] for k in GRIDS}),
    }
    warnings = [
        f"{p['left']} / {p['right']} correlation ≥ 0.8"
        for p in correlations["stocks"]
        if p["recent"] is not None and p["recent"] >= 0.8
    ]
    for g, members in groups.items():
        if sum(exposure["ridge"][names.index(s)] for s in members) > 0.5:
            warnings.append(f"Ridge exposure above 50% in {g}")
    for model in models:
        metrics = folds[-1]["models"][model]
        later = metrics["test"]["rank_ic"]
        earlier = metrics["validation"]["rank_ic"]
        if later is None:
            warnings.append(
                f"{model} rank correlation unavailable (ties or too few observations)"
            )
        elif earlier is not None and earlier - later >= 0.15:
            warnings.append(
                f"{model} rank correlation fell by at least 0.15 from validation"
            )
    shifted = [
        name
        for name, value in folds[-1]["feature_drift"].items()
        if value is not None and value > 1.0
    ]
    if shifted:
        warnings.append(
            "Mean shift above one training standard deviation in " + ", ".join(shifted)
        )
    if len(sectors) < width:
        warnings.append("Incomplete sector coverage")
    # Descriptive non-overlapping five-day outcomes, not a causal test.
    facts = {}
    for j, s in enumerate(names):
        idx = np.arange(20, n - 6, 5)
        idx = idx[x[idx, j, -1] == 1]
        groups_f = {}
        for tag, subset in (
            ("positive_margin", idx[x[idx, j, -3] > 0]),
            ("other", idx[x[idx, j, -3] <= 0]),
        ):
            groups_f[tag] = {
                "count": len(subset),
                "forward": float(
                    np.mean(opens[subset + 6, j] / opens[subset + 1, j] - 1)
                )
                if len(subset)
                else None,
            }
        facts[s] = groups_f
    return {
        "symbols": names,
        "dates": dates[start:],
        "first": dates[0],
        "policy": payload["policy"],
        "warnings": warnings,
        "portfolios": summaries,
        "curves": curves,
        "stress": stress_result,
        "correlations": correlations,
        "folds": folds,
        "regime_selection": choices,
        "fundamentals": facts,
        "features": {
            s: dict(zip(NAMES, x[-1, j].tolist())) for j, s in enumerate(names)
        },
    }


def run_lab(
    symbols,
    period="5y",
    sectors=None,
    filings=None,
    trees=False,
    hypothesis="",
    snapshot=None,
    *,
    path=None,
    fetcher=None,
):
    params = {
        "symbols": symbols,
        "period": period,
        "sectors": sectors or {},
        "filings": filings or {},
        "trees": trees,
        "hypothesis": hypothesis,
        "fee": FEE,
        "seed": 42,
        "snapshot": snapshot,
        "numpy": np.__version__,
        "models": ["ridge", "lightgbm"] if trees else ["ridge"],
    }
    run = Experiment("portfolio", params, path)
    try:
        payload = (
            load_snapshot(snapshot, path)
            if snapshot
            else prepare(
                symbols, period, sectors or {}, filings or {}, fetcher or _fetch_ohlcv
            )
        )
        if payload.get("kind") != "portfolio":
            raise ValueError("Expected portfolio snapshot")
        key = run.save(payload)
        result = dict(id=run.id, snapshot=key, **analyze(payload, trees))
        result["runtime"] = {
            "numpy": np.__version__,
            "lightgbm": version("lightgbm") if trees else None,
        }
        run.finish(result)
        return result
    except Exception as exc:
        run.finish(
            error=str(exc) if isinstance(exc, ValueError) else type(exc).__name__
        )
        raise
