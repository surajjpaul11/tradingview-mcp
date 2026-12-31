# Current research outcome

Use this copy for persisted state. Update checkpoints during execution. Replace the report after each completed round. Preserve the last completed results on retry or pause.

## Execution state

| Field | Value |
|---|---|
| Strategy and cycle ID | Pending setup |
| Status | NOT_INITIALIZED |
| Last completed iteration ID | None |
| Completed improvements / cap | 0 / 8 |
| Active experiment ID and phase | None |
| Starting HEAD and retained code SHA | None |
| Candidate SHA and decision | None |
| Test attempts and last error | 0 |
| Snapshot dates and manifest SHA-256 | Pending |
| Journal and evidence paths | Pending |
| Last execution UTC | Never |
| Final evaluation | NOT_STARTED |
| Next action | Configure profile and run iteration 0 manually |

Allowed statuses are NOT_INITIALIZED, ACTIVE, RUNNING, RETRY_PENDING, PAUSED, COMPLETED_SUCCESS and COMPLETED_FAILED. Final evaluation progresses from NOT_STARTED to STARTED to FINISHED. While testing setup use PAUSED after baseline if further experiments are needed.

## Latest comparison

Record each window independently. For iteration 0 put original results in Previous best. Use N/A with a reason for undefined metrics. Display rounded figures only after applying the full-precision decision rule.

| Metric | Development buy and hold | Previous best | Candidate | Validation buy and hold | Previous best | Candidate |
|---|---:|---:|---:|---:|---:|---:|
| Total net return | — | — | — | — | — | — |
| CAGR | — | — | — | — | — | — |
| Maximum drawdown | — | — | — | — | — | — |
| Sharpe ratio | — | — | — | — | — | — |
| Sortino ratio | — | — | — | — | — | — |
| Closed trades | — | — | — | — | — | — |
| Win rate | — | — | — | — | — | — |
| Profit factor | — | — | — | — | — | — |
| Market exposure | — | — | — | — | — | — |
| Trading costs | — | — | — | — | — | — |
| Final portfolio value | — | — | — | — | — | — |

## Attribution and analysis

Repeat rows by window, symbol and calendar year. Include portfolio totals for each year. Pair returns with positive drawdown magnitudes.

| Window | Symbol or portfolio | Year | Buy and hold return / DD | Previous best return / DD | Candidate return / DD |
|---|---|---|---|---|---|
| — | — | — | — | — | — |

- Strongest and weakest periods, missed opportunities and avoidable losses — pending
- Underperformance drivers and supporting trade or equity evidence — pending
- Correctness results and limitations — pending
- Retention rule, decision and current best version — pending
- Retained return and drawdown gaps versus benchmark in each window — pending
- Next hypothesis or stopping reason — pending

## Final unseen evaluation

Leave blank until the frozen selection is evaluated once. Keep this verdict separate from the latest comparison.

| Selected SHA | Dates | Snapshot | Buy and hold return / DD | Selected return / DD | Verdict |
|---|---|---|---|---|---|
| — | — | — | — | — | — |

Record UTC completion, durable result reference, symbol and annual breakdown, supporting risk metrics, both pass conditions and reason for pausing. Past performance does not guarantee future results.
