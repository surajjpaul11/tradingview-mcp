"""Daily, long-only, self-financing research portfolios."""

import numpy as np


def returns(values):
    return values[1:] / values[:-1] - 1


def corr(x, y):
    if len(x) < 2 or np.std(x) < 1e-12 or np.std(y) < 1e-12:
        return None
    return round(float(np.corrcoef(x, y)[0, 1]), 5)


def risk(r, benchmark):
    r, b = np.asarray(r, float), np.asarray(benchmark, float)
    equity = np.r_[1.0, np.cumprod(1 + r)]
    dd = 1 - equity / np.maximum.accumulate(equity)
    annual = equity[-1] ** (252 / len(r)) - 1
    vol = r.std(ddof=1) * np.sqrt(252)
    downside = np.sqrt(np.mean(np.minimum(r, 0) ** 2) * 252)
    beta = np.cov(r, b)[0, 1] / b.var(ddof=1) if b.std() > 1e-12 else None
    threshold = np.quantile(r, 0.05, method="lower")
    peak, longest = 0, 0
    for i, loss in enumerate(dd):
        if loss < 1e-12:
            peak = i
        longest = max(longest, i - peak)
    values = {
        "total": equity[-1] - 1,
        "annual": annual,
        "volatility": vol,
        "beta": beta,
        "alpha": None if beta is None else 252 * (r.mean() - beta * b.mean()),
        "sharpe": 252 * r.mean() / vol if vol > 1e-12 else None,
        "sortino": 252 * r.mean() / downside if downside > 1e-12 else None,
        "calmar": annual / dd.max() if dd.max() > 1e-12 else None,
        "max_drawdown": dd.max(),
        "underwater_days": longest,
        "unrecovered": bool(dd[-1] > 1e-12),
        "var95": -threshold,
        "es95": -r[r <= threshold].mean(),
        "tracking_error": (r - b).std(ddof=1) * np.sqrt(252),
    }
    return {
        k: round(float(v), 7) if isinstance(v, (np.floating, float)) else v
        for k, v in values.items()
    }


def portfolio(opens, closes, targets, fee=0.0015, skip=0):
    """Target dated t executes at t+1 open. Sell first, scale purchases to cash."""
    shares = np.zeros(opens.shape[1])
    cash = 1.0
    equity, exposures = [], []
    costs = turnover = 0.0
    count = 0
    for i, prices in enumerate(opens):
        if i - 1 in targets:
            count += 1
            if not skip or count % skip:
                weights = targets[i - 1]
                if np.min(weights) < 0 or sum(weights) > 1.0000001:
                    raise ValueError("Invalid allocation")
                change = weights * (cash + shares @ prices) - shares * prices
                sells = np.maximum(-change, 0)
                cash += sells.sum() * (1 - fee)
                buys = np.maximum(change, 0)
                if buys.sum():
                    buys *= min(1.0, cash / (buys.sum() * (1 + fee)))
                cash -= buys.sum() * (1 + fee)
                cash = max(cash, 0.0)
                shares = np.maximum(0.0, shares + (buys - sells) / prices)
                turnover += sells.sum() + buys.sum()
                costs += fee * (buys.sum() + sells.sum())
        holdings = shares * closes[i]
        equity.append(float(cash + holdings.sum()))
        exposures.append(holdings / equity[-1])
    return (
        np.array(equity),
        np.array(exposures),
        {
            "cash": float(cash),
            "costs": float(costs),
            "turnover": float(turnover),
            "shares": shares.tolist(),
        },
    )


def stress(daily, exposures, seed):
    """Sample whole days together across portfolios, in five-session blocks."""
    rng = np.random.default_rng(seed)
    n = len(exposures)
    indices = (rng.integers(n, size=(1000, 12, 1)) + np.arange(5)) % n
    result = {}
    for name, series in daily.items():
        paths = np.cumprod(1 + series[indices.reshape(1000, 60)], axis=1)
        peaks = np.maximum(1, np.maximum.accumulate(paths, axis=1))
        result[name] = {
            "p05": float(np.quantile(paths[:, -1] - 1, 0.05)),
            "dd95": float(np.quantile((1 - paths / peaks).max(axis=1), 0.95)),
            "loss_frequency": float(np.mean(paths[:, -1] < 1)),
        }
    return {"paths": result, "largest_position_gap": -0.15 * float(exposures.max())}
