"""Time-ordered cross-sectional research. Features use only completed bars."""

import itertools

import numpy as np

from .portfolio_math import corr

NAMES = [
    "momentum5",
    "momentum20",
    "relative20",
    "trend20",
    "volatility20",
    "relative_volume",
    "upper_wick",
    "market20",
    "margin",
    "debt_equity",
    "reported",
]


def features(bars, benchmark, filings):
    close = np.array([b["close"] for b in bars], float)
    vol = np.array([b.get("volume") or 0 for b in bars], float)
    result = np.zeros((len(bars), len(NAMES)))
    facts = sorted(filings, key=lambda f: f["available"])
    ptr = 0
    for i in range(20, len(bars)):
        b = bars[i]
        while ptr < len(facts) and facts[ptr]["available"] < b["date"]:
            ptr += 1
        reported = facts[ptr - 1] if ptr else None
        history = close[i - 20 : i + 1]
        mom = close[i] / close[i - 20] - 1
        market = benchmark[i] / benchmark[i - 20] - 1
        result[i] = [
            close[i] / close[i - 5] - 1,
            mom,
            mom - market,
            close[i] / history[-20:].mean() - 1,
            np.std(np.diff(history) / history[:-1]),
            vol[i] / max(vol[i - 20 : i].mean(), 1),
            (b["high"] - max(b["open"], b["close"])) / close[i],
            market,
            reported["margin"] if reported else 0,
            reported["debt_equity"] if reported else 0,
            int(bool(reported)),
        ]
    return result


def fit(x, y, model):
    if model == "lightgbm":
        try:
            import lightgbm as lgb
        except (ImportError, OSError) as exc:
            raise ValueError(
                "LightGBM unavailable. Install requirements-ml.txt and OpenMP."
            ) from exc
        tree = lgb.train(
            {
                "objective": "regression",
                "num_threads": 1,
                "seed": 42,
                "verbosity": -1,
                "num_leaves": 7,
                "learning_rate": 0.05,
                "deterministic": True,
                "force_col_wise": True,
            },
            lgb.Dataset(x, label=y),
            num_boost_round=40,
        )
        return lambda z: tree.predict(z, num_threads=1), tree.feature_importance("gain")
    center, scale = x.mean(0), x.std(0)
    scale[scale < 1e-9] = 1
    a = (x - center) / scale
    weights = np.linalg.solve(a.T @ a + np.eye(x.shape[1]), a.T @ (y - y.mean()))
    return lambda z: (z - center) / scale @ weights + y.mean(), np.abs(weights)


def walk(x, opens, market_open, dates, models):
    """Decision i uses close i. Labels span opens i+1 through i+6."""
    n, stocks, width = x.shape
    decisions = np.arange(20, n - 6, 5)
    labels = (
        opens[decisions + 6] / opens[decisions + 1]
        - (market_open[decisions + 6] / market_open[decisions + 1])[:, None]
    )
    reports, scores = [], {m: {} for m in models}
    # Reserve last 20% for one final evaluation. Earlier tests expand the history.
    boundaries = [int(n * p) for p in (0.50, 0.65, 0.80, 1.0)]
    for lo, hi in itertools.pairwise(boundaries):
        val = lo - int(0.12 * n)
        masks = [
            decisions + 6 < val,
            (decisions >= val) & (decisions + 6 < lo),
            (decisions >= lo) & (decisions + 6 < hi),
        ]
        train, valid, test = [decisions[mask] for mask in masks]
        train_x = x[train].reshape(-1, width)
        block = {
            "train_end": dates[train[-1] + 6],
            "validation_start": dates[valid[0]],
            "test_start": dates[test[0]],
            "test_end": dates[test[-1] + 6],
            "final": hi == n,
            "test_samples": len(test),
            "models": {},
        }
        std = train_x.std(0)
        shift = np.abs(x[test].mean((0, 1)) - train_x.mean(0))
        block["feature_drift"] = {
            k: round(float(delta / dev), 3) if dev > 1e-9 else None
            for k, delta, dev in zip(NAMES, shift, std)
        }
        for model in models:
            predict, importance = fit(train_x, labels[masks[0]].ravel(), model)
            metrics = {}
            for phase, mask in zip(("validation", "test"), masks[1:]):
                days = decisions[mask]
                pred = predict(x[days].reshape(-1, width)).reshape(-1, stocks)
                realized = labels[mask]
                ics = [
                    corr(p.argsort().argsort(), y.argsort().argsort())
                    for p, y in zip(pred, realized)
                    if len(set(p)) == stocks and len(set(y)) == stocks
                ]
                metrics[phase] = {
                    "rank_ic": float(np.mean(ics)) if ics else None,
                    "top_excess": float(
                        np.mean(realized[np.arange(len(days)), pred.argmax(1)])
                    ),
                    "spread": float(pred.std(axis=1).mean()),
                }
                if phase == "test":
                    metrics["leader_change"] = float(
                        np.mean(np.diff(pred.argmax(1)) != 0)
                    )
            # Include intervening decisions for continuous shadow accounting.
            schedule = np.arange(20, n - 1, 5)
            days = schedule[(schedule >= lo) & (schedule < hi)]
            predictions = predict(x[days].reshape(-1, width)).reshape(-1, stocks)
            scores[model].update(zip(map(int, days), predictions))
            if hi == n:
                metrics["latest"] = predict(x[-1]).tolist()
                metrics["importance"] = dict(zip(NAMES, map(float, importance)))
            block["models"][model] = metrics
        reports.append(block)
    return reports, scores
