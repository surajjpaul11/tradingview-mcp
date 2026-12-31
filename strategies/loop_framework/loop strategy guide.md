# Strategy improvement loop guide

Use this guide to set up one independent historical research cycle per strategy. A cycle succeeds only if the selected version **beats buy and hold after costs** and **has equal or smaller maximum drawdown** on a previously unseen period. Neither condition can be relaxed.

These documents describe work for an agent or researcher. They do not install a scheduler, backtester or execution lock. Implement and verify missing capabilities before activation. Never connect this loop to a broker or place orders.

## 1. Create an isolated workspace

Start from a clean repository root containing this framework. Choose a unique strategy slug and an existing base commit containing the strategy or intended starting code. For example, after the framework lands on develop, run the following in Bash.

```bash
set -eu
strategy=resistance_lines
git fetch origin
base=origin/develop
git cat-file -e "$base:strategies/loop_framework/templates"
checkout="$(dirname "$(git rev-parse --show-toplevel)")/research-$strategy"
git worktree add --no-track -b "research/$strategy" "$checkout" "$base"
cd "$checkout"
git status --short --branch
```

For an existing research branch, locate its checkout with `git worktree list`. Reuse it if dedicated and clean, or attach an unmounted local branch with `git worktree add "$checkout" "research/$strategy"`. If only a remote branch exists, use its remote ref as the base when creating the local branch. Integrate missing framework files before setup. Never reset existing research to the base.

In the dedicated checkout, set the strategy slug and copy the four files once. Use a dedicated documentation directory for strategies implemented in shared code. Adapt the destination to the existing layout.

```bash
set -eu
strategy=resistance_lines
cd "$(git rev-parse --show-toplevel)"
dest="strategies/$strategy"
mkdir -p "$dest"
for src in strategies/loop_framework/templates/*.[mM][dD]; do
  target="$dest/${src##*/}"
  if [ -e "$target" ] || [ -L "$target" ]; then
    echo "Existing research file: $target" >&2
    exit 1
  fi
done
cp strategies/loop_framework/templates/*.[mM][dD] "$dest/"
```

Keep shared templates pristine. Each strategy owns these copies.

| Copy | Owner and update rule |
|---|---|
| [loop-execution.md](templates/loop-execution.md) | Researcher fills in the permanent instructions before the cycle. Read first every run. |
| [next loop.md](templates/next%20loop.md) | Agent replaces with one evidence-based hypothesis after each continuing round. |
| [previous improvements.md](templates/previous%20improvements.md) | Agent appends one record per completed iteration, including rejections. |
| [current loop outcome.MD](templates/current%20loop%20outcome.MD) | Agent updates recovery state and replaces the latest report after completion. |

## 2. Establish the original strategy

**Existing strategy.** Read source, comparison scripts, tests, parameter files, Git history and previous research logs. Describe the entry, exit, risk, sizing and timing rules. Identify the canonical implementation and record its commit. Link prior work and list failed ideas with conditions under which new evidence might justify revisiting them. Preserve existing files and behaviors during baseline measurement.

**New strategy.** Write the market hypothesis and falsifiable rules first. Implement the original version without tuning. Follow repository conventions for matching Python and Pine Script v6 files. Document platform limitations and test parity on common bars. For an existing strategy with different interfaces, map its actual paths and describe any missing counterpart.

Fill every angle-bracket field in the copied execution instructions. Use an explicit reason for inapplicable items. Keep the example settings only when appropriate. Record actual, tested commands relative to the checkout root. Confirm that the chosen data resolution, direction and cost model match the strategy. After initialization, change research assumptions only with explicit user review and a new cycle.

## 3. Connect the backtester

The commands in the profile can invoke existing scripts or a strategy-specific adapter. Require these capabilities before scheduling.

1. **Prepare data once.** Check coverage, timestamp ordering, duplicates, missing trading sessions, corporate actions and timezone. Freeze aligned market data and warm-up bars. Store a manifest with source, adjustment method, date bounds, counts and SHA-256 hashes. Separate the holdout physically or by an access-controlled loader. Verify integrity without exposing holdout values to optimization.
2. **Define splits.** Use consecutive, disjoint development, validation and final windows. Confirm prior research never used the final window. If uncertain, reserve genuinely fresh data or pause. Reset cash and positions at every scored start. Prior bars can initialize indicators only. No future data may influence a signal.
3. **Run an exact version.** Accept a commit, data snapshot and named split. Use isolated code copies for incumbent and candidate. Supply identical dates, symbols, capital, allocation, prices, valuation points and applicable costs. Disable live downloads and automatic parameter searches. Preserve per-run inputs and outputs outside the source tree.
4. **Produce evidence.** Return timestamped portfolio equity including open positions, per-symbol attribution, orders, fills, fees, slippage and exposure. Reconcile starting equity plus net P&L to ending equity. Record per-split metrics using the definitions in the execution instructions. Explain unavailable metrics. Never substitute zero for unknown values.
5. **Protect the final window.** Ordinary commands must reject requests for final dates. A separate one-time command must require a frozen selection, persist a start marker before access and save a durable result keyed by cycle, dataset and selected commit.

## 4. Run the baseline manually

Run the configured tests, then the unchanged strategy and benchmark on development and validation only. Repeat to confirm reproducibility. Record iteration 0 in the history and outcome with the original commit as retained version. Leave candidate fields inapplicable. Baseline initialization consumes no improvement rounds.

If both windows already qualify, follow the final evaluation procedure immediately. Otherwise, diagnose the largest measurable weakness and fill the next experiment. Commit the configured copies locally. Keep the schedule disabled until the checks below pass.

### Worked example A — existing Resistance Lines

Use `strategies/resistance_lines/` and preserve the support/resistance bounce hypothesis. Inspect the available interfaces from the repository root.

```bash
python3 strategies/resistance_lines/resistance_lines_strategy.py --help
python3 strategies/resistance_lines/compare_resistance_lines.py --help
```

The comparison script runs a basket of variants over a rolling period. For this loop, first provide a fixed-snapshot runner that evaluates only the exact selected parameters and the configured basket. Confirm the script's fee units before mapping 0.10% commission and 0.05% slippage. Compare the untouched Python version with the Pine signal rules. If the trade log shows repeated losses on first touches, test requiring one additional touch while holding zone width, stops and exits fixed. Record the actual count and loss contribution before proposing it.

### Worked example B — new moving-average trend strategy

Create a new strategy directory and matching implementations. Start long-only when a completed daily close crosses above its 50-session simple moving average, exit on the opposite cross and fill at the next open. Use at least 51 prior sessions for signal context. Test first eligible signal, gap fills, costs and terminal valuation. Configure the example ETF basket and verified unused dates. Record iteration 0. If losses cluster around immediate reversals, test a two-close entry confirmation alone. Keep the exit and position sizes unchanged. These examples illustrate hypotheses, not measured results.

## 5. Choose one change from evidence

Use development trade logs and equity curves for diagnosis. Use validation for selection. Before proposing a change, search the cumulative history and cited legacy logs.

| Observation to quantify | One possible change |
|---|---|
| Large moves before entry | Shorten confirmation delay |
| Repeated whipsaws in ranges | Add one trend-strength condition |
| Excess turnover relative to gross profit | Require a minimum signal magnitude |
| Winners surrender most open profit | Test a trailing exit |
| Losses concentrate in volatile sessions | Scale position size by prior volatility |
| Excess time in cash during trends | Test a continuation entry |

Record what stays fixed, how the expected effect will be measured and what would refute the idea. Run exactly one candidate. Changing the strategy's central hypothesis requires user review.

## 6. Verify before scheduling

Use disposable copies and synthetic data for failure simulations. Never spend a real holdout on a rehearsal.

- [ ] Verify branch, absolute checkout path, command environment, original commit, filled profile and data hashes. Reproduce iteration 0 manually.
- [ ] Check signal timing, costs, stops, open-position drawdown and platform parity. Verify that changing future bars cannot affect earlier decisions.
- [ ] Confirm that ordinary runs cannot read the holdout. Simulate both final verdicts and prove a second final invocation cannot run.
- [ ] Exercise retention and rejection. For a benchmark drawdown of 15%, an incumbent returning 12% with 14% drawdown may be replaced by 13% with 15% drawdown. Reject 14% with 16% drawdown. Confirm rejected code remains accessible and the incumbent is restored.
- [ ] Interrupt after the candidate commit and again during report replacement. Resume the same ID with one history entry. Test simultaneous starts, missing data, unexpected edits, repeated test failures and paused runs.
- [ ] Check that all four files agree on cycle, version and next action. Confirm the permanent instructions stayed unchanged after initialization.

## 7. Configure a local Codex automation

Create one local automation named **<Strategy Name> — Strategy Improvement Loop** in the persistent research checkout. Use the profile cadence, default every three hours. Keep it disabled during setup. Replace the path below with the exact strategy-relative path.

```text
Read strategies/<strategy_name>/loop-execution.md first and follow it.
Read the other three research files in that directory. Verify checkout,
branch, status and snapshot. Acquire the exclusive lock before writing.
Recover an interrupted run or execute at most one eligible improvement.
Test, compare, retain or restore, update records and commit locally.
Respect the one-time final gate and every pause condition. Never trade,
push, merge or change the benchmark. Report the cycle, iteration, decision,
return and drawdown versus buy and hold, retained commit and next action.
```

Verify the displayed working directory, timezone, cadence and next run time before leaving the schedule enabled. Set the outcome to ACTIVE only after verification, with a single pending experiment. Monitor the first run for a local commit and a consistent report. A persisted pause or terminal state always prevents further experiments even if the scheduler remains enabled.

After a completed cycle preserve the verdict, history and artifacts. For a new cycle archive the prior reports, assign a fresh cycle ID, retain the cumulative history and select a new unseen period. Never tune against the old final result and reuse it as unseen evidence.
