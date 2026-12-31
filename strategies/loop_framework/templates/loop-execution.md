# Permanent strategy loop instructions

Read this file first on every wake-up. Configure the copied profile before use. Leave these instructions unchanged during the cycle. Historical simulation only. Never place orders, push, merge, alter the benchmark or edit shared templates.

## Frozen profile

Replace all angle-bracket fields. Confirm or replace the example defaults before initialization. An incomplete profile blocks activation.

| Setting | Value |
|---|---|
| Strategy, unique cycle ID, original commit | <name, cycle, SHA> |
| Central hypothesis and rules | <signals, entries, exits, sizing, risk and timing> |
| Allowed experiments and protected behavior | <boundaries> |
| Absolute dedicated checkout and branch | <path, branch> |
| Strategy, counterpart and comparison paths | <paths and known platform differences> |
| Permitted code and test files | <explicit paths> |
| Prior research | <logs, decisions and relevant rejected ideas> |
| Cadence and round cap | Every 3 hours, 8 completed improvements including rejections |
| Symbols and capital | SPY, QQQ, DIA with USD 10,000 equally allocated initially |
| Trading model | Long only, fractional units, no rebalancing, idle cash earns zero |
| Bars, calendar and fills | Daily, US equity sessions, completed signals filled next open |
| Risk execution | <stop, gap, intrabar priority, leverage and financing rules> |
| Commission and slippage | 0.10% commission and 0.05% adverse slippage per side |
| Valuation and annualization | Daily close, 252 sessions per year, zero risk-free rate |
| Development | 2016-01-01 through 2021-12-31 inclusive |
| Validation | 2022-01-01 through 2023-12-31 inclusive |
| Unseen final | 2024-01-01 through 2025-12-31 inclusive |
| Holdout provenance | <evidence of prior non-use and access restriction> |
| Snapshot | <source, timezone, adjusted OHLC convention, warm-up, manifest path and SHA-256> |
| Durable artifacts outside checkout | <absolute strategy-specific directory> |
| Environment and correctness tests | <exact setup, test and parity commands> |
| Snapshot verification | <command validating manifest, split isolation and data completeness> |
| Research comparison | <exact commands with commit, development or validation split, and output path> |
| One-time final evaluation | <guarded command with selection, cycle ID and durable output path> |

## Comparison rules

For each scored window restart from the same capital, with no inherited positions. Use only earlier bars for warm-up. Buy and hold purchases the configured basket at the first eligible open using the initial weights, then holds without rebalancing. Include entry and terminal liquidation costs for both methods. Apply adverse slippage to fills and commission to traded value exactly once. Respect cash constraints. Use identical adjusted prices and valuation timestamps for all versions.

- Net return equals ending equity divided by initial equity minus one. CAGR annualizes the same ratio over actual elapsed years.
- Mark all open positions to market at least daily and at the configured finer frequency if applicable. Include starting capital and terminal costs. Maximum drawdown is the largest positive value of one minus equity divided by its running peak. Never average individual drawdowns.
- Use periodic portfolio returns for annualized Sharpe and Sortino, with sample volatility and root-mean-square negative excess returns respectively. Use the profile annualization factor and report undefined ratios as N/A.
- Count closed round trips. Report profitable trades as a fraction of closed trades, gross winning P&L divided by absolute losing P&L after costs, fraction of scored intervals with exposure, and fees plus slippage in account currency. Explain undefined metrics.

Use full precision. A window passes only when net return strictly exceeds buy and hold and drawdown is no greater. **Only a passing unseen evaluation establishes success.**

## One scheduled execution

1. Read `next loop.md`, `previous improvements.md` and `current loop outcome.MD` beside this file. Check the profile, checkout and branch. Skip NOT_INITIALIZED, PAUSED, COMPLETED_SUCCESS and COMPLETED_FAILED. Never write into an unexpected checkout.
2. Take a nonblocking OS advisory lock on a stable file in the strategy artifact directory. Hold it across the entire run, including Git operations. For example, have a persistent supervisor hold Python `fcntl.flock(fd, LOCK_EX | LOCK_NB)` while the worker runs. A busy lock means skip without writing. Never delete the lock file. If no full-run lock is available, do not start.
3. Re-read state under lock. Verify expected HEAD, allowed paths, snapshot and prior checkpoints. Recover RUNNING or RETRY_PENDING before any new work. If edits cannot be attributed to this run, preserve them and pause. Report externally in the run summary if writing the outcome would overwrite user work.
4. For ACTIVE, require one hypothesis targeting the retained commit and next sequential ID. Save the starting HEAD, incumbent code SHA, planned ID and test attempt count in a durable journal keyed by cycle and iteration. Set RUNNING before edits. Never start a second experiment on the same wake-up.
5. Implement one logical change. Keep paired implementations aligned. Check completed bars, confirmed pivots and higher timeframes where relevant, fill timing, gaps, stops, sizing, short accounting if applicable, fees, slippage, terminal equity, parity and absence of look-ahead. Repair defects without changing the hypothesis. After three failed attempts on this ID, preserve diagnostics and candidate work, restore verified agent-only changes to the incumbent and pause.
6. Commit only candidate code and tests locally with the cycle and iteration ID. Save its SHA. Run the benchmark, incumbent and candidate on identical development and validation inputs. Save raw evidence and confirm accounting before comparing. Never inspect final-window performance here.
7. Apply the selection rules below. On rejection restore only the experiment's changed paths from the starting HEAD, including removal of agent-created additions. Use path-scoped Git restore for index and worktree after verifying ownership. Commit the restoration locally. The candidate commit remains recoverable. On retention the candidate SHA becomes the new code reference.
8. Append one history entry, replace the latest report and increment completed count once. If continuing, diagnose a measured weakness, check prior attempts and replace the pending experiment. Set ACTIVE. If stopping, follow the final gate below. Commit only the intended records locally. Release the lock on every exit.

## Selection and stopping

Use validation drawdown first to classify a version as within or outside the benchmark limit. Evaluate these rules in order.

| Incumbent and candidate | Decision |
|---|---|
| Only candidate within limit | Retain as first within limit, even if return falls |
| Only incumbent within limit | Reject |
| Both within limit | Retain only for strictly higher net return |
| Both outside limit | Retain only for strictly higher net return with no increase in drawdown |

Otherwise keep the incumbent. Report development separately. Do not select the best result from multiple unplanned variants.

When the retained version passes **both** development and validation, or the completed count reaches the cap, clear the pending file and freeze the retained SHA. This also applies to a qualifying iteration 0. Keep status RUNNING during finalization. Record the selection, dataset and final STARTED marker durably before opening unseen data. Evaluate only that version and buy and hold once. Persist the result before rendering the report. Record FINISHED, append the verdict to history and set COMPLETED_SUCCESS or COMPLETED_FAILED. Pause the scheduler if supported. Require a fresh evaluation design after failure.

## Recovery protocol

- Keep a journal of phase, unique ID, starting and candidate commits, expected changed paths and hashes, attempts, result locations and final marker. Persist intent before each side effect. Write files through temporary siblings and atomic rename. Preserve all old history text when appending. The journal coordinates recovery across files.
- On restart reconcile journal, outcome, history IDs and Git commits. Resume the first unfinished step of the same ID. Reuse saved results and commits. If already committed, finish bookkeeping and exit. Never count or append twice. If ownership or progress is ambiguous, pause for review.
- Missing data or infrastructure failure before final access sets RETRY_PENDING. Preserve the last completed report, log the failure and retry the same step next time without charging a round. Never silently replace a frozen snapshot.
- If final access started, recover a durable result without rerunning. If the result is missing or ambiguous, set PAUSED for investigation. A manual pause preserves the pending experiment and resume phase. Clear the pending file only when the cycle ends or enters final evaluation.
