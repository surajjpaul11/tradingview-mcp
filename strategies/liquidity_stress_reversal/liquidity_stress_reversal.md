# SPY Liquidity & Stress Reversal

Strategy ID: `liquidity_stress_reversal`  
Version: 0.1 — research implementation, November 18, 2026  
Market: SPY, daily completed sessions  
Style: long/cash, weeks-to-months holding horizon  
Status: implemented and mechanically tested; not historically validated or enabled for execution.

## Purpose and hypothesis

Detect a transition from weakening participation and increasing stress into broad recovery. The premise is that leverage and funding constraints can amplify price declines, while the easing of stress plus improving participation may identify more durable recoveries. This is a hypothesis to test, not a claim that exact tops, bottoms, or the completion of margin calls can be observed.

Version one combines four input families: SPY price, S&P 500 breadth, VIX term structure, and high-yield credit spreads. Despite the strategy name, these are market-stress proxies, not a direct measure of liquidity or outstanding margin calls. Sentiment, financial conditions, and margin-debt series are reserved for later research.

## Files and integration

- Engine: `src/tradingview_mcp/core/services/liquidity_stress_reversal.py`
- CLI: `strategies/liquidity_stress_reversal/liquidity_stress_reversal_strategy.py`
- Tests: `tests/test_liquidity_stress_reversal.py`
- This document is the authoritative version-one specification.

The engine exports `Parameters`, `align_inputs`, and `run_liquidity_stress_reversal(candles, indicators, params=None)`. It is packaged with the service code and has no third-party dependencies.

The CLI follows the repository's standalone strategy pattern. It is intentionally not registered in the price-only live scanner, automatic execution service, or generic candle-only backtester: those paths do not supply the required external series. No orders are routed. No downloaded data, performance results, or Pine implementation are included. A future integration must supply the same availability-aware input contract, rather than replace breadth or credit with price proxies.

## Data contract

Input is JSON with `symbol: "SPY"`, `interval: "1d"`, `candles`, `indicators`, and optional `parameters`.

Candles must be unique ascending trading sessions. Each has ISO `date`, positive `open`, `high`, `low`, and `close`. Volume is not required. Supply only completed sessions. The caller is responsible for a complete exchange-session calendar, corporate-action consistency, and data provenance.

`decision_at` optionally specifies the session's actual close timestamp. Its default is 16:00 America/New_York, accounting for daylight saving. **Supply the actual earlier cutoff on shortened trading sessions.** Do not use an incomplete intraday candle as a daily close.

Each indicator observation must contain:

```json
{
  "date": "2026-11-16",
  "available_at": "2026-11-17T09:30:00-05:00",
  "value": 3.34
}
```

The observation date is distinct from when the value became available. Explicit timezone offsets or `Z` are required. Both observation dates and availability timestamps must be strictly ascending within each series. Duplicate dates, later revisions for the same date, and nonfinite values are rejected. Use first-release observations for historical tests, not today's revised series relabeled as historical releases.

| Input key | Meaning and units | Maximum observation age |
|---|---|---|
| `breadth` | Percentage, 0–100, of historical S&P 500 constituents above their own 50-session simple moving average | 3 calendar days |
| `vix` | Cboe VIX index points, positive | 3 calendar days |
| `vix3m` | Cboe VIX3M index points, positive | 3 calendar days |
| `hy_oas` | ICE BofA US High Yield OAS in percentage points: 3.50 means 350 basis points | 7 calendar days |

The engine as-of joins observations available at or before each decision cutoff. A close published after that cutoff first becomes usable at a later decision. No future values are backfilled. A last known value may be carried forward only within its age limit. Ages use observation date, not publication date, so a very delayed old observation does not become fresh just because it was published today.

Historical breadth requires point-in-time constituents; today's survivors are not a valid historical universe. All series must have documented sources and publication timing before drawing performance conclusions. No automatic downloader is supplied because the repository does not yet establish these data guarantees.

A minimal schema illustration (one row is not sufficient to trade):

```json
{
  "symbol": "SPY",
  "interval": "1d",
  "candles": [
    {"date": "2026-11-17", "open": 100, "high": 102, "low": 99, "close": 101}
  ],
  "indicators": {
    "breadth": [{"date": "2026-11-17", "available_at": "2026-11-17T16:00:00-05:00", "value": 55}],
    "vix": [{"date": "2026-11-17", "available_at": "2026-11-17T16:00:00-05:00", "value": 20}],
    "vix3m": [{"date": "2026-11-17", "available_at": "2026-11-17T16:00:00-05:00", "value": 22}],
    "hy_oas": [{"date": "2026-11-16", "available_at": "2026-11-17T09:30:00-05:00", "value": 3.34}]
  },
  "parameters": {"cost_bps": 10, "annual_cash_rate": 0.0}
}
```

These prices and times are illustrative, not sourced historical data.

## Features and warmup

- Simple moving averages: 20, 50, and 200 sessions, including today's completed close. The 200-day average is diagnostic and supplies the comparison strategy; it is not a mandatory recovery filter.
- Price proximity: within 3% of the highest closing price over 252 sessions, including today.
- Breadth deterioration: current breadth at least 15 percentage points below its maximum over 60 sessions, including today.
- Volatility stress: `VIX / VIX3M`; above 1 is inverted, below 1 is normalized. Equality at 1 satisfies neither condition.
- VIX extreme: strictly above the nearest-rank 90th percentile of the **preceding** 756 aligned session readings, excluding today.
- Credit deterioration: OAS rises at least 0.50 percentage point over 20 sessions.
- Improvement: current breadth greater than its reading five sessions earlier. Optional credit confirmation uses OAS strictly below its five-session-earlier reading.

Default warmup is 757 candles. No trading occurs before warmup. This is deliberately conservative; three-year volatility history is required even for the ordinary trend route. If current required inputs or required historical windows are unavailable, the state is `data_unavailable`. An old missing VIX value can block full evaluation until it leaves the 756-session window. Carry-forward readings within the age limit count as session readings, not independent new observations.

## States and allocation rules

The strategy starts in cash. Exposure targets apply to the strategy's capital, not a recommendation about a user's entire portfolio.

| State | Conditions | Target/action |
|---|---|---|
| `warming_up` | Insufficient price history | Remain in cash |
| `data_unavailable` | Missing/stale current inputs or required historical inputs | Hold existing target; no new external-data-driven order |
| `vulnerable` | Near trailing 252-session closing high AND breadth deterioration | Warning only; hold target |
| `defensive` | Three consecutive closes below respective 50-day averages AND either ratio above 1 or credit deterioration | 0% SPY |
| `washout_watch` | Breadth below 20% AND VIX above its historical extreme threshold | Watch only; hold target |
| `recovery` | Washout within 30 sessions; three closes above respective 20-day averages; breadth above 50%; three consecutive ratios below 1; optional credit condition | Raise exposure to at least 50%; never reduce an existing 100% position |
| `trend_confirmed` | Three closes above respective 50-day averages; breadth above 50% and improving over five sessions; three ratios below 1; optional credit condition | 100% SPY, including re-entry without a washout |
| `recovery_failed` | Close strictly below the frozen recovery floor while invested | 0% SPY, clear washout episode |
| `neutral` | No actionable condition | Hold target |

Precedence: recovery failure overrides all states, including missing external data. Otherwise defensive overrides trend confirmation, which overrides recovery, washout watch, and vulnerability. All qualifying underlying flags are retained in the signal record, even when a higher-priority state wins.

Consecutive confirmations compare each close with that session's moving average; they are not comparisons to today's average. Missing volatility data resets the calm confirmation count. Defensive exits do not require prior exuberance. Trend re-entry does not require a panic.

A washout episode starts at the first qualifying washout, refreshes its last-washout date with subsequent qualifying days, and expires when the most recent washout is more than 30 sessions old. On a cash-to-recovery entry signal, freeze the lowest SPY low from episode start through the signal session. This is the recovery floor. It remains fixed after scaling to full exposure until an exit. It is not an intraday stop and does not guarantee a fill at the floor. A trend-only entry has no recovery floor and relies on the defensive exit rule.

### Explicit refinements from the research proposal

- Vulnerability omits optimism because the first version has no sentiment feed. It means participation divergence, not verified euphoria.
- Recovery requires breadth **above** 50%, not a one-day crossover. A crossover could occur before the three-session price/volatility confirmations and otherwise suppress a valid recovery.
- Recovery starts at 50%; trend confirmation upgrades to 100%. A same-day trend confirmation takes priority and may enter directly at 100%.
- The floor ends at the signal session, not the next entry session: tomorrow's intraday low is unknowable when placing tomorrow's opening order.
- Credit improvement is optional and disabled by default; missing core credit data still blocks complete evaluation.
- News sentiment, AAII, NFCI, FINRA debt, and dealer positioning are not implemented inputs.

## Parameters

All `Parameters` fields can be overridden via the JSON `parameters` object. Unknown names are rejected by the constructor.

| Parameter | Default |
|---|---:|
| `fast_window`, `trend_window`, `long_window` | 20, 50, 200 |
| `high_window`, `breadth_window`, `volatility_window` | 252, 60, 756 |
| `credit_window`, `improvement_window` | 20, 5 |
| `confirmation`, `washout_memory` | 3, 30 |
| `near_high_fraction` | 0.03 |
| `breadth_deterioration` | 15.0 percentage points |
| `washout_breadth`, `recovery_breadth` | 20.0, 50.0 percent |
| `credit_widening` | 0.50 percentage point |
| `volatility_percentile` | 0.90 |
| `recovery_allocation` | 0.50 |
| `require_credit_improvement` | false |
| `initial_capital` | 10000.0 |
| `cost_bps` | 10.0 per traded dollar, each direction |
| `annual_cash_rate` | 0.0, annual decimal rate |

## Simulation and outputs

Close-generated target changes fill at the next supplied session's open. The final session can create a pending order, never a fictional same-close fill. No leverage, shorts, volatility instruments, margin, pyramiding, or automatic execution is used.

Only target changes rebalance; positions drift with prices between changes. Fractional shares are allowed. Commission/slippage is a combined proportional cash deduction, and sizing solves the target allocation against post-cost equity. Gap moves use the actual next opening price. Cash compounds at the configured fixed annual rate over calendar days. This is a simplified assumption, not a historical Treasury yield series.

Daily equity includes unrealized gains and losses. Drawdown uses that daily marked-to-market equity, not only closed trades. Positions remain marked at the final close, without forced liquidation or fictional closing costs. Turnover is summed traded notional divided by pretrade equity at each fill; it is not annualized. Taxes and market impact beyond the configured proportional cost are excluded.

For total-return comparisons, supply consistently dividend/split-adjusted OHLC across all four price fields. Do not mix raw opens with adjusted closes. The engine does not separately book dividends. Raw OHLC produces a price-return simulation and omits dividend income; adjusted OHLC produces synthetic adjusted-price fills, not actual historical execution prices. The report cannot certify the caller's adjustment method.

Outputs include every daily state/action, target, recovery floor, conditions and reasons, indicator availability timestamps, missing current series, moving averages, fills, transaction costs, equity curve, return, drawdown, turnover, and final pending order. `buy`/`sell` mean an allocation change, not necessarily opening/closing a full position.

Buy-and-hold and a 200-day moving-average long/cash baseline use the same evaluation start, next-open convention, capital, costs, and cash rate. Both begin after strategy warmup; the baseline's 200-day window follows `long_window` if overridden. Benchmarks are price-only and may trade even when external inputs block this strategy. With fewer than 757 default candles there is no evaluated period; `evaluation_start` is null and no fills occur. Zero return in that case is not a performance result.

## Running

From the repository root:

```bash
python3 strategies/liquidity_stress_reversal/liquidity_stress_reversal_strategy.py \
  --input /absolute/path/to/spy_regime_inputs.json \
  --output /absolute/path/to/spy_regime_report.json

PYTHONPATH=src python3 -m unittest discover -s tests \
  -p test_liquidity_stress_reversal.py -v
```

Output parent directory must already exist. The CLI reports malformed inputs rather than silently selecting a different strategy. Output files are replaced if the specified path exists.

## Validation status and next research steps

Seven synthetic tests verify pending orders and next-open fills, defensive exits without exuberance, staged recovery and frozen-floor failure, release-time joins and stale inputs, prefix invariance under future data changes, costs and unrealized drawdown, invalid inputs, and empty history. These tests do not demonstrate investment returns or predictive power.

No real-data backtest has been run. Before using signals:

1. Acquire reliable historical breadth, VIX/VIX3M, and credit observations with availability metadata. Audit shortened sessions and adjustments.
2. Run historical comparisons over the common reliable sample, including sharp crashes, prolonged bear markets, quiet corrections, and sustained bull markets.
3. Assess missed upside, drawdowns, turnover, false recoveries, time invested, and sensitivity to costs and publication delays.
4. Test nearby parameters and feature ablations on development data, then evaluate once on untouched periods. Avoid selecting only the best-looking threshold combination.
5. Add historical cash yields and full dividend accounting if executable raw-price results are required.
6. Paper-trade with reliable scheduled ingestion and stale-data alerts before considering live integration.

FRED's high-yield series notes restrict its accessible history to three years starting April 2026. A 756-session warmup consumes most of that span; a meaningful long historical test will require a longer appropriately licensed history. Do not claim a multi-cycle validation from that short sample.

## Research sources

- [ECB: market and funding liquidity spirals](https://www.ecb.europa.eu/press/financial-stability-publications/fsr/special/html/ecb.fsrart202305_01~830184261b.en.html)
- [Cboe: volatility index term structure](https://www.cboe.com/tradable_products/vix/term_structure)
- [FRED: ICE BofA US High Yield OAS, BAMLH0A0HYM2](https://fred.stlouisfed.org/series/BAMLH0A0HYM2)
- [Chicago Fed: National Financial Conditions Index](https://www.chicagofed.org/research/data/nfci/current-data)
- [FINRA: monthly margin statistics and release lag](https://www.finra.org/rules-guidance/key-topics/margin-accounts/margin-statistics)
- [AAII investor sentiment survey](https://www.aaii.com/sentimentsurvey)
- [Cboe: put/call ratio distortions](https://www.cboe.com/insights/posts/how-early-exercise-order-flow-impacts-equity-option-put-call-ratios)
- [VXX prospectus: futures-linked ETN structure](https://www.sec.gov/Archives/edgar/data/312070/000095010325006107/dp228819_424b2-vxxvxzetnps.htm)

VXX is not a required input or a traded instrument in this strategy. A futures-linked ETN's long-term price includes roll effects and is not interchangeable with spot VIX or the VIX/VIX3M index ratio.
