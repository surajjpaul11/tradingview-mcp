# Finding Peak

Finding Peak rotates a blue-chip strategy between bullish and defensive exposure after a confirmed weekly trend reversal. It adapts Sloped Lines to a multi-month horizon. A top signal reduces or exits bullish exposure. A bottom signal restores it. The first implementation trades shares and cash in a historical simulation. The same signals can then drive tests of puts, LEAPS calls, and cash-secured synthetic longs.

## 1. Inputs and schedule

- Start with an explicit list of liquid U.S. blue chips across sectors. Use SPY as the market benchmark. For a historical universe study, use membership known on each date and include delisted names and their exit proceeds. Keep the fixed-list pilot results identifiable as a separate experiment.
- Aggregate regular-session daily bars into exchange-calendar weeks. Take the first open, highest high, lowest low, last close, and summed volume. Treat a holiday-shortened week as complete after its last scheduled session closes. Exclude the current partial week and flag any historical week with missing scheduled sessions.
- Use consistently split-adjusted OHLC for signals. Keep accounting consistent with the data basis by including dividends once and handling splits and other corporate actions. Use actual prices and contract terms from the trade date for options selection.
- Confirm signals at the completed weekly close and fill shares at the next available regular-session open, including any overnight gap. For options, use the first eligible quote within a fixed execution window on that session. Report the final signal as pending if its execution session falls outside the backtest.

## 2. Weekly trendlines and breaks

Use the pivot detection, line builders, and projection already in Sloped Lines. Reuse the core ATR, SMA, and RSI functions. Build and advance weekly state in Finding Peak so the daily and intraday Sloped Lines entry and fill rules stay out of the signal calculation. [Sloped Lines strategy](../strategies/sloped_lines/sloped_lines_strategy.py), [Core indicators](../src/tradingview_mcp/core/services/indicators_calc.py)

| Setting | Initial research value |
| --- | --- |
| Pivot confirmation | Two completed weeks on either side. A pivot in week `i` is available at the close of week `i + 2`. Use weekly high and low wicks as pivot prices. |
| Anchor spacing | At least four weekly bar positions apart |
| Maximum line age | 26 weeks measured from the first anchor, inclusive |
| Line validation | Weekly closes on the valid side through activation, using the Sloped Lines builders with zero tolerance and zero additional minimum price move between anchors |
| Break buffer | `0.25 × weekly Wilder ATR(14)` on each evaluated week |
| Confirmation | One buffered weekly close by default. Compare two consecutive closes beyond the same line as a separate run. |

In the bullish state, arm an ascending support line from two confirmed **higher lows**. In the defensive state, arm a descending resistance line from two confirmed **lower highs**. Pass only pivots available at that close and within the age limit to the existing builder. Keep the chosen anchors fixed while the line is active. Evaluate breaks from the week after activation and discard an expired line before testing a break. Require a positive projected line value.

- **Top** when `weekly_close < support_at_week - 0.25 * weekly_atr`.
- **Bottom** when `weekly_close > resistance_at_week + 0.25 * weekly_atr`.
- A close on or inside the buffered boundary resets a consecutive-close count. A completed break can generate one signal per position cycle. Clear the active line and its break count on a state transition.

## 3. State transitions and failed-break recovery

| Current state | Event | Action on the next execution session |
| --- | --- | --- |
| Bullish | Confirmed top | Close the strategy's shares or bullish options, then move to cash or open the configured bearish position. Save the high of the weekly bar that confirmed the top. |
| Defensive | Confirmed bottom | Close any remaining bearish position, then restore the configured bullish exposure. |
| Defensive | Failed-break recovery enabled and weekly close exceeds the saved top-signal week's high | Apply the same actions as a bottom. Log `failed_break_reclaim` as the reason. |

Start the shares/cash simulation with shares from the first eligible session after warm-up. Start later chronological evaluation windows with the state implied by prior data. Use a single pending transition per symbol and record signal time, execution time, and any skipped legs. If both recovery conditions fire on a week, record one transition with both reasons. Clear the saved high after recovery. The initial comparison should run with failed-break recovery both enabled and disabled.

Keep the signal state independent of option inventory. For example, after a put expires or is closed, the signal can remain defensive and the allocation can stay in cash until the next bullish signal. Model liquidation and entry in sequence and fund a new leg from available cash and released collateral.

### Market and momentum checks

1. **Market confirmation.** Test two scopes. Per-symbol mode trades each eligible stock from its own trendline. Basket mode uses SPY's weekly trendline to rotate the strategy's blue-chip basket. Compare basket mode with and without a top filter requiring SPY to close below its 30-week SMA on the confirmation week. If the filter vetoes a top, consume that line break and look for a fresh setup. Keep bottom rules the same in both runs so the test measures the effect of the top filter. Test sector ETF agreement or market breadth separately if historical data is available.
2. **RSI divergence.** Use weekly RSI(14) at the two most recent confirmed price highs for bearish divergence and at the two most recent confirmed price lows for bullish divergence. Higher price with lower RSI is bearish. Lower price with higher RSI is bullish. Use pivots available at the signal close, log missing or warming-up values, and test divergence as an optional filter before combining it with other filters. [Schwab on RSI divergence](https://www.schwab.com/learn/story/identifying-trend-reversals-with-rsi)
3. **Volume and close location.** For recovery signals, record weekly volume divided by the mean of the prior 20 complete weeks and the close's location within the week's high/low range. Treat absent volume and zero-range bars as unavailable. Test 1.2 times average volume and a close in the top 30% of the range as separate starting thresholds. The repo's earlier investigation used daily bars and found mixed results across symbols. [Sloped Lines conviction study](../analysis/sloped_lines_conviction/README.md)

## 4. Options simulation

Feed the same accepted signal dates to each options variant so differences in performance can be attributed to the instruments. The ranges below are starting points for historical comparisons.

| Side | Variant | Initial contract selection |
| --- | --- | --- |
| Defensive | Cash | Sell the strategy's bullish exposure and hold cash. Use the same cash yield assumption as the comparators. |
| Defensive | Long put | Start with 3–6 months to expiration. Prefer the expiration nearest six months and a strike nearest spot. |
| Defensive | Put debit spread | Use the same expiration and long-put strike. Sell a lower-strike put with the same expiration. Test a short strike nearest 90% of spot as the first fixed width rule. |
| Bullish | Shares | Restore the blue-chip share allocation after a bottom or recovery signal. |
| Bullish | LEAPS call | Start with 12–24 months to expiration. Prefer the expiration nearest 18 months and a call delta nearest 0.70 where quote-time delta is available. |
| Bullish | Cash-secured synthetic long | Buy a call and sell one put on the same underlying, strike, and expiration. Start with the expiration nearest 18 months within the same range and a strike nearest spot. Fully reserve the put's assignment cash. |

- Use historical, timestamped chain quotes. Apply a spread and quote-size screen before ranking eligible contracts. Use deterministic ties, such as a narrower spread followed by the contract identifier. Model buys at the ask and sells at the bid with commissions per leg. Use quote-time underlying prices and Greeks for selection. For the delta-based LEAPS variant, skip entries without the required delta data. Log missing or stale data, skipped trades, and delays caused by unavailable quotes. Keep a closing order pending until quotes permit a fill. If the entry window has closed or the new position lacks eligible quotes, hold the released cash until the next signal. [Cboe historical option quotes](https://datashop.cboe.com/option-quote-intervals)
- Set a premium budget for long options, a reserved cash limit for short puts, and a cap on combined exposure across the basket. Report contracts, effective share exposure, capital committed, and worst-case position loss alongside returns. The synthetic long has stock-like downside and can be assigned early. Its smaller initial debit comes with an obligation to buy the underlying. [OIC on LEAPS](https://www.optionseducation.org/optionsoverview/leaps-overview), [OIC on synthetic long stock](https://www.optionseducation.org/strategies/all-strategies/synthetic-long-stock), [OIC on put spreads](https://www.optionseducation.org/strategies/all-strategies/bear-put-spread)
- Close on the next accepted opposite signal or failed-break recovery. For initial simulations, also schedule a close once the contract reaches 30 calendar days to expiration, with residual cash held until the next signal. Treat rolling as a separate experiment. If a close cannot be filled before expiration, handle settlement, exercise, or assignment using the contract's terms. Model short-leg early assignment assumptions explicitly and stress-test immediate assignment. Track shares, residual contracts, and collateral after assignment. Use one spread or synthetic order in execution modeling, with a conservative combined bid/ask fill.

## 5. Backtest and reporting

1. **Validate the signal engine.** Compare buy-and-hold, shares/cash using a weekly close above or below the 30-week SMA, and Finding Peak shares/cash. Apply the same next-session fill rule to both signal-driven strategies. Add failed-break recovery, market confirmation, RSI, and volume one at a time. Compare one and two closes on the same data and account for the added signal delay.
2. **Test multiple market cycles.** Include sustained bull markets, prolonged drawdowns, and fast reversals. Use chronological walk-forward comparisons and reserve a final untouched period. Report results by ticker, sector, and market cycle. Count simultaneous stock signals from the same market event when judging how much independent evidence the sample provides.
3. **Measure missed upside and avoided downside.** Report total return, maximum drawdown, time in each state, flips per year, median holding period, turnover, and costs. For each defensive spell, show the underlying return between fill times, the deepest interim loss, and the largest interim rally. Report first-break-to-fill delay, including gaps. Predefine a false-break diagnostic as a weekly close back above the top-signal week's high within four completed weeks, regardless of whether the recovery rule is enabled.
4. **Measure the contribution of options.** Use the same dates and market universe for the shares/cash and options runs. Report returns on total account equity, including collateral and idle cash, plus premium losses, bid/ask drag, skipped fills, and assignments. Compare the results with realistic and adverse fill assumptions.

The initial cached-chart pilot used 103 weeks ending September 18, 2026. It found four one-close flips for SPY and two for AAPL. A second weekly close produced the same number of flips on both. One SPY defensive spell lasted 53 weeks while SPY rose 23.5% between modeled exit and re-entry opens. The pilot measured signal cadence and underlying price moves, and it motivates testing the failed-break rule before adding options. [SPY chart data](../strategies/sloped_lines/sloped_lines_chart_SPY_2y.html), [AAPL chart data](../strategies/sloped_lines/sloped_lines_chart_AAPL_2y.html)

## 6. Repository implementation order

1. Create `strategies/finding_peak/finding_peak_strategy.py` with a standalone CLI. Accept daily candles and an optional aligned benchmark series. Return signal events independently of fills. Each event should include the symbol or basket, week, previous and target states, confirmation reason, anchors and confirmation dates, line value, ATR buffer, and enabled filter results. Add the shares/cash runner and a daily account equity series for drawdown analysis.
2. Create the paired `strategies/finding_peak/finding_peak_strategy.pine` in Pine v6. Port the weekly signals and plot line anchors, confirmation markers, and reclaims. Use completed weekly values and verify that markers match the Python signal dates on the same OHLC data. The Pine version models the underlying signal and shares/cash orders.
3. Add the `finding_peak` label and single-symbol shares/cash adapter to the backtest service once the CLI results are verified. Keep basket and options accounting in their own runner. The existing generic backtester receives one symbol's candles and calculates costs from a simple entry and exit price. Check that the adapter's treatment of open trades and marks matches its reported metrics. [Backtest service](../src/tradingview_mcp/core/services/backtest_service.py)
4. Verify pivot timing by rerunning every historical prefix and comparing events through that prefix. Cover holiday weeks, incomplete weeks, expired lines, failed-break reclaims, duplicate signals, next-session gaps, and a final pending signal. For options, cover stale quotes, bid/ask direction, single-leg assignment, expiration settlement, and collateral release. Use fixed fixtures for these checks.

## Running the implementation

Run from the repository root. The single-symbol CLI reports signals, next-session fills, daily equity, failed-break diagnostics, and the buy-and-hold and 30-week SMA comparators.

```bash
python strategies/finding_peak/finding_peak_strategy.py --symbol AAPL --period 5y
python strategies/finding_peak/finding_peak_strategy.py --candles aapl.json --confirmation-weeks 2
python strategies/finding_peak/finding_peak_strategy.py --basket blue_chips.json --benchmark spy.json --market-filter
python strategies/finding_peak/finding_peak_strategy.py --candles aapl.json --option-quotes aapl_chain.json --defensive put_spread --bullish synthetic --initial-capital 100000
```

- MCP accepts `strategy="finding_peak"` and `interval="1d"` through the existing backtest, comparison, and walk-forward tools. The Pine companion uses a chart set to one week.
- Each candle file is a JSON array with `date` in ISO format and `open`, `high`, `low`, `close`, and optional `volume`. For options, supply execution-basis `raw_open` and `raw_close` when signal prices are adjusted. `--sessions` overrides the recurring U.S. market calendar with a JSON object mapping each valid session date to its exchange-local closing time. Supply a complete calendar for studies that need historical exceptional closures.
- `--basket` takes a JSON object from ticker to candle array and uses equally funded sleeves. Construct that input from eligible blue chips. The included basket runner uses fixed membership and shares/cash. The options runner simulates one underlying at a time.
- `--option-quotes` takes a JSON array of one underlying's regular 100-share contracts. Each row needs an offset-aware `timestamp`, `contract` identifier, `kind` of `put` or `call`, `strike`, settlement-session `expiration` as an ISO date, `bid`, `ask`, `bid_size`, `ask_size`, and quote-time `underlying` price. The LEAPS variant also needs `delta`. Rows with the same timestamp form one snapshot. Use fresh quote snapshots between 09:35 and 10:00 Eastern for fills, and provide daily quotes for marks. Runs report any positions marked from a prior quote.
- The options runner reserves the full short-put strike cost, including for put spreads. It uses a 5% premium budget by default, which can leave the allocated cash undeployed when a full contract costs more. `--stress-assignment` assigns an in-the-money short put before expiration on the first eligible open and tracks the delivered shares. Long legs that reach expiration are modeled at intrinsic liquidation value. Use contract and stock data adjusted for corporate actions when evaluating multi-year results.
- The equity ledgers use zero cash yield. Supply optional per-share `dividend` values on ex-dates for cash-flow modeling. Price-only inputs produce price returns. Prepare corporate-action and dividend inputs consistently before using the results for total-return comparisons. The options engine accepts supplied historical chains. The repository does not include a historical chain dataset.
