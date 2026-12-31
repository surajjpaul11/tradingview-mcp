# Cumulative strategy research

Append only. Preserve every earlier cycle, rejection and verdict. Use UTC timestamps and unique cycle/iteration IDs. Link prior research during onboarding. Use iteration 0 for the unchanged original with candidate figures marked N/A. Append the following block once per completed ID, replacing placeholders in the appended copy. The sequence of summary rows forms the cumulative ledger.

### Entry format

#### <cycle/iteration> — <UTC timestamp> — <experiment>

| ID | Experiment | Retained validation net return | Retained max drawdown | Decision | Retained code SHA |
|---|---|---:|---:|---|---|
| <ID> | <change> | <return> | <drawdown> | <baseline/retain/reject> | <SHA> |

- Baseline SHA, candidate SHA and restoration SHA if applicable — <references>
- Evidence, hypothesis and single change — <details>
- Snapshot, tests and raw results — <hash and artifact references>

| Window | Buy and hold return / DD | Incumbent return / DD | Candidate return / DD |
|---|---|---|---|
| Development | <values> | <values> | <values> |
| Validation | <values> | <values> | <values> |

- Decision and applicable rule — <explanation>
- Observed effect versus prediction — <measurements>
- Lessons, repeated ideas to avoid and next action — <analysis>


Append one final record per cycle after evaluation with cycle/final ID, UTC,
selected SHA, snapshot, benchmark and selected net return and drawdown,
result reference, terminal status and reason.
