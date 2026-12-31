# Nasdaq order flow playbook and backtesting plan

**Research question** — After a breakout from the previous session's value area, does waiting for a pullback and a large aggressive trade improve net expectancy over a candle-confirmed entry?

**Status** — Research specification for tradingview-mcp. No strategy has been backtested or approved for trading. The source is the [Trading Notes account of Fabio Valentini's model](https://youtu.be/nH9eRgzVulU). The full English captions were reviewed. Chart drawings and the platform's trade aggregation settings have not been independently verified. The headline return and the presenter's performance claims are unverified.

## 1. Manual playbook from the video

| Decision | Long | Short |
| --- | --- | --- |
| [Direction, 03:51](https://youtu.be/nH9eRgzVulU?t=231) | A strong five-minute move holds above yesterday's value area high (VAH). | A strong five-minute move holds below yesterday's value area low (VAL). |
| [Location, 04:20](https://youtu.be/nH9eRgzVulU?t=260) | Profile the impulse from low to high. Wait for price to fall back to a low-volume node (LVN). | Profile from high to low. Wait for a rally back to an LVN. |
| [Trigger, 05:32](https://youtu.be/nH9eRgzVulU?t=332) | Selling fails to push price lower. Look for an aggressive buy of at least 30 contracts. | Buying fails to push price higher. Look for an aggressive sell of at least 30 contracts. |
| [Confirmation, 06:15](https://youtu.be/nH9eRgzVulU?t=375) | Wait for a bullish one-minute candle with its body above the level. | Wait for a bearish one-minute candle with its body below the level. |
| [Protection, 05:51](https://youtu.be/nH9eRgzVulU?t=351) | Stop just below the large buy. | Stop just above the large sell. |
| [Management, 06:42](https://youtu.be/nH9eRgzVulU?t=402) | Move the stop to entry after the pullback high breaks. | Move the stop to entry after the pullback low breaks. |
| [Exit, 05:57](https://youtu.be/nH9eRgzVulU?t=357) | Exit in full at a prior balance point of control (POC) above entry. | Exit in full at a prior balance POC below entry. |

Trade Nasdaq during the New York session. Stay flat inside value, skip the first push, set an alert near the LVN and wait for evidence on the retest. Never leave a blind limit order at the node or hold overnight. [Cumulative volume delta, 08:22](https://youtu.be/nH9eRgzVulU?t=502) provides context. The speaker gives no mandatory threshold.

### Walkthroughs

- **[Long, 08:40–10:08](https://youtu.be/nH9eRgzVulU?t=520)** — Price holds above VAH. The presenter marks a thin area in the upward impulse. At [09:20](https://youtu.be/nH9eRgzVulU?t=560), several sell prints fail to extend the decline. A large buy follows. The next one-minute body confirms above the node. The buy price anchors the stop. At [09:50](https://youtu.be/nH9eRgzVulU?t=590), the pullback high breaks and the stop moves to entry. The presenter closes at the POC.
- **[Short, 10:09–11:09](https://youtu.be/nH9eRgzVulU?t=609)** — Price holds below VAL. The presenter profiles the downward move. At [10:40](https://youtu.be/nH9eRgzVulU?t=640), buyers fail to extend the rally. A large sell and bearish close confirm the entry. The stop sits above the sell print, moves to entry on a new low and the position closes at the POC.

These examples illustrate the sequence. They supply neither a representative sample nor enough quoted prices to reconstruct fills.

### Risk and discretion

At [03:00](https://youtu.be/nH9eRgzVulU?t=180) the speaker describes risking 0.25% per trade, limiting daily losses to 2% and using earned profits for aggressive trades. Keep fixed risk in the baseline. The video does not define which trades qualify for increased risk. Use full exits as specified in the worked examples. Treat [trailing on strong days, 06:50](https://youtu.be/nH9eRgzVulU?t=410) as a separate experiment.

## 2. Reproducible research defaults

The rules below resolve discretion for testing. In particular, the session boundaries, profile algorithm, swing timing, target search and execution buffers are assumptions. Freeze these settings before out-of-sample evaluation.

### Data and levels

- Use individual CME E-mini Nasdaq-100 futures contracts (NQ). [CME specifications](https://www.cmegroup.com/markets/equities/nasdaq/e-mini-nasdaq-100/specs) give $20 per index point and $5 per 0.25-point tick. Do not transfer the 30-contract threshold to other products without retesting.
- Use 09:30–16:00 America/New_York, adjusted for the exchange holiday and early-close calendar. Build one- and five-minute bars from the same ordered events, using half-open intervals. Select the front or next quarterly contract with greater previous-session volume. Use history for that same contract throughout the day. Skip incomplete sessions and never mix price levels across rolls.
- Group traded volume by price into four-tick bins aligned to whole points. POC is the midpoint of the largest bin, breaking ties toward the lower price. Expand from POC into the larger adjacent bin until at least 70% of session volume is included, taking the lower bin on ties. The outside edges give VAL and VAH.
- A confirmed swing high exceeds the highs of the two bars on each side. Reverse for a low. A swing becomes available only after the second right-hand bar closes. Use five-minute swings unless specified.
- An LVN is a populated interior bin below both neighboring volumes and at or below the 20th percentile of populated impulse bins by nearest rank. Mark local maxima at or above the 80th percentile as high-volume nodes for display. Use the LVN midpoint as the level and one bin on either side as the retest zone.

### Entry sequence

1. **Breakout.** Require a directional five-minute candle closing outside prior value with absolute body at least the preceding completed five-minute Wilder ATR(14). Require the next five-minute close beyond the same boundary. Do not enter on either bar.
2. **Impulse.** Start at the most recent confirmed same-session swing low known before the upside break, or swing high before a downside break. End at the first confirmed opposite swing formed at or after acceptance. Profile the inclusive swing bars only. Freeze the profile at confirmation time. Ignore earlier retests.
3. **Retest.** Select the eligible LVN outside value nearest the impulse extreme in the pullback path. Require price to approach from the breakout side after the profile freezes. Reject missing anchors, a missing node or a previously crossed zone. Cancel if price returns to value or crosses the far edge of the zone.
4. **Absorption and aggression.** Within the zone require an opposing aggressor print of at least 30 contracts followed by a same-direction print of at least 30 contracts without a breach of the far edge. Use individual reported events without combining smaller prints. Record both timestamps and the triggering price. A feed's aggregation may differ from the video's bubbles.
5. **Confirmation.** Use the first qualifying one-minute close after the trigger, no later than the end of the following minute. For longs require close > open > LVN midpoint. For shorts require close < open < LVN midpoint. On timeout or invalidation consume the setup. Require a fresh breakout for another attempt.
6. **Fill.** Enter at the next available event after confirmation with adverse slippage. Recheck stop, target and risk against the executable price. Permit one position and one entry per setup. Reject stale signals at session end.

### Exits and sizing

**Target ambiguity.** Yesterday's POC usually sits behind an outward breakout. The video refers to a previous balance area without specifying how to select it. Search the prior 20 completed same-contract session profiles for the closest POC strictly ahead of the fill in the trade direction. Skip the baseline trade if none qualifies. Record the target session and the number of skipped opportunities.

- Put the initial stop two ticks behind the trigger print. Reject a stop on the wrong side of entry. After the first trade beyond the frozen impulse extreme in the favorable direction, move the stop to entry for subsequent events. Costs and gaps can still produce a loss.
- Exit the full quantity at the target or stop. Simulate stops at the first available price at or through the stop with adverse slippage. Require a trade through the target for a limit fill at the target. Use event order, or stop first for ambiguous candle-only bars. Flatten at the first executable event in the final minute and prohibit new entries then. Flag missing liquidation data as an invalid run.
- Let E be starting session equity and P realized net session profit or loss. Available risk in dollars is `max(0, min(0.0025 × E, 0.02 × E + P))`. Per-contract risk is `abs(fill − stop) × 20 + expected exit slippage in dollars + round-trip fees`. Entry slippage is already in the fill. Quantity is the floor of available risk divided by per-contract risk, capped by available margin. Skip quantities below one.
- Require explicit per-side fees and margin settings. Start with one tick adverse slippage per market or stop fill. Halt and flatten if marked equity falls to 98% of starting equity. Log any overshoot. A loss limit cannot guarantee a fill price.
- **Sizing example.** With $100,000 starting equity, no prior losses, a 2-point stop distance, $5 exit slippage and illustrative $5 round-trip fees, risk is $50 per contract. The $250 budget allows five contracts before margin constraints.

## 3. Implementation roadmap for tradingview-mcp

### Phase 1 — Profile calculations

- [x] Add pure Python session and fixed-range profile calculations under `src/tradingview_mcp/core/services/`. Return bin edges, volumes, POC, VAH, VAL, LVNs, high-volume nodes and the time each profile became available.
- [x] For candles only, follow the existing volume distribution in `ui/charts_src/indicators.js` under the package root. Label those profiles estimated. Test volume conservation and deterministic ties.

### Phase 2 — Trade data and replay

- [x] Ingest normalized historical CSV trades with UTC event timestamp, sequence, contract, price, quantity and aggressor side.
- [ ] Evaluate the [Databento Trades schema](https://databento.com/docs/schemas/trades) for availability and cost before acquiring data.
- [x] Validate ordering, duplicates, session coverage and contract identity. Preserve legitimate simultaneous trades. Unknown-side trades contribute volume but cannot trigger entries or signed delta. Reject feeds lacking aggressor information for the full model.
- [x] Reset CVD at session open and accumulate buyer-initiated quantity minus seller-initiated quantity.
- [ ] Record signal evidence and rejection reasons so replay can reproduce each decision.

#### Running the offline foundation

From the repository root run `PYTHONPATH=src python3 -m unittest discover -s tests -p test_auction_profile.py`. The tests use synthetic data only.

For local replay, set `PYTHONPATH=src` and provide one contract in a normalized CSV with header `ts_ns,sequence,contract,price,size,side`. Use UTC Unix nanoseconds, an increasing sequence within equal timestamps, prices in points, contract counts and lowercase `buy`, `sell` or `unknown` aggressor sides. Map provider fields before ingestion.

```python
from datetime import date
from tradingview_mcp.core.services.auction_replay import read_prints, replay_session

with open("NQU6.csv", newline="") as stream:
    result = replay_session(read_prints(stream), "NQU6", date(2026, 7, 6))
print(result.profile.poc, result.minutes[-1]["cvd"], len(result.large_trades))
```

The caller selects the session date, contract and early close. Replay requires at least one print per minute and one known aggressor per session. This coverage check cannot detect every missing trade. The optional impulse tuple uses UTC epoch seconds for start, exclusive end and confirmation time. Read completed profiles only at or after `available_at`.

### Phase 3 — Strategies and backtests

- [ ] Register separate IDs in strategy configuration and backtest dispatch. Expose the selected data mode and parameters in MCP results. Keep existing strategies unchanged.
- [ ] Implement `auction_lvn_orderflow` using ordered prints. Fail clearly if unavailable. Never silently substitute candles.
- [ ] Implement `auction_lvn_proxy` using one-minute OHLCV. Require an opposing candle touching the zone without crossing its far edge, then a directional confirmation candle with volume at least twice the mean of the preceding 20 completed bars. Use the confirming low for long stop placement or high for short, plus the same buffer. Enter at the next open. This proxy cannot identify a 30-contract trade.
- [ ] Follow the repository's paired Python and Pine convention. Label any Pine implementation limited to candle inputs as a proxy or visualization. Document feed requirements in `strategies/STRATEGIES.md`.
- [ ] Persist the data source, contract, parameters, frozen levels, event times, side, fills, fees, slippage, stop changes, exit reason and net result per trade. Report rejected setups by reason.

### Phase 4 — Dashboard and paper review

- [ ] Draw prior value, target POC, impulse range, LVN zone, entry, stop and exit. Display trade bubbles and CVD only with suitable data. Show the strategy ID, data mode, current state and last rejection reason.
- [ ] Replay each decision using only information available then. Verify replay against backtest logs before considering paper trading. Keep live order routing disabled.

## 4. Validation and decision criteria

Run each comparison on identical sessions with identical execution and risk assumptions. Use trade data for the main comparison. Report the candle proxy independently.

| Run | Entry or exit change | Question |
| --- | --- | --- |
| A | Enter after breakout acceptance, stop two ticks behind the breakout candle extreme | What does direction alone contribute? |
| B | Wait for the first eligible LVN touch, stop two ticks beyond the far zone edge | Does waiting improve entries? |
| C | Add a directional one-minute body beyond the midpoint on the touch bar or next bar | Does candle confirmation help? |
| D | Require a directional 30-contract print before confirmation and use the print stop | What does the large trade plus tighter stop contribute? |
| E | Add opposing absorption, then repeat with a positive one-minute CVD change for longs or negative for shorts | Does either filter improve D? |
| F | Compare the absorption baseline with a trailing exit two ticks behind each newly confirmed favorable one-minute swing, never loosening the stop | Does trailing outperform the fixed target? |

For F, compare exits first on identical target-eligible trades. Separately report trailing trades without a qualifying POC. Never classify a trend day using its eventual return. Repeat D with C's stop to isolate the effect of the print filter.

### Checks before evaluation

- [ ] Test 29 versus 30 contracts, wrong or absent side, fragmented prints, equal timestamps, candle bodies touching the midpoint, stale signals and mirrored long/short paths.
- [ ] Test no suitable POC, target behind entry, gaps through stops, same-bar conflicts, quantity below one, daily lockout, roll dates, daylight saving, holidays and early closes.
- [ ] Append future data to each replay fixture and verify all earlier signals and frozen levels remain unchanged. Verify no fills occur before confirmation.
- [ ] Run the offline Python suite with `uv run python -m unittest discover tests`. After dashboard changes, run `npm ci` on a fresh checkout and `npm run test:ui` with the documented browser prerequisites.

### Out-of-sample review

Split complete sessions chronologically into 60% development, 20% validation and 20% untouched test. Use prior data for warmup only. Lock parameters and select the candidate before opening the final slice. Report trade count, net expectancy in units of initial risk, win rate, profit factor, maximum drawdown, longest losing streak, maximum adverse excursion, costs and results by session hour.

**Proposed paper-trading gate** — Require at least 200 closed out-of-sample trades, positive mean net return per unit of initial risk, profit factor above 1.2 and positive expectancy after doubling slippage. Require passing timing, risk and session tests. Mark smaller samples inconclusive. Report failed criteria and retain the holdout results. Passing permits a paper review only.
