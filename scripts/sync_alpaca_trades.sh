#!/usr/bin/env bash
# Reconcile the local trade database against Alpaca.
#
# Corrects entry prices to actual fills, closes rows whose position is gone at the
# broker, and flags open positions left with no resting stop/target.
# Designed to be run daily by launchd (see scripts/com.suraj.tradingview-sync.plist),
# or by hand: ./scripts/sync_alpaca_trades.sh
set -uo pipefail

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$PROJECT_DIR" || exit 1

# launchd starts with a bare PATH — add the usual homes of uv
export PATH="$HOME/.local/bin:$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

LOG_DIR="$PROJECT_DIR/data"
mkdir -p "$LOG_DIR"
LOG="$LOG_DIR/alpaca_sync.log"

# Failures must be visible: show a macOS notification and exit non-zero.
notify() {
  osascript -e "display notification \"$1\" with title \"Alpaca sync failed\" subtitle \"See data/alpaca_sync.log\"" >/dev/null 2>&1 || true
}

{
  echo "──────── $(date '+%Y-%m-%d %H:%M:%S %Z') ────────"
  # Daily backups of the shared databases, taken before the sync changes anything.
  # Done here because a dashboard that stays up for days only backs up when it starts.
  if ! PYTHONPATH=src uv run python -c "
from tradingview_mcp.core.services.trade_db import backup_if_due
from tradingview_mcp.core.services.market_data_store import MarketDataStore
for name, made in (('trades', backup_if_due()), ('market data', MarketDataStore().backup_if_due())):
    print(f'backup {name}:', made or 'recent backup exists')
"; then
      echo "ERROR: database backup failed"
      echo "exit: 3"
      notify "Backing up the shared databases failed."
      exit 3
  fi
  if [ ! -f "$PROJECT_DIR/.env" ]; then
      echo "ERROR: no .env in $PROJECT_DIR — cannot reach Alpaca."
      echo "exit: 1"
      notify "No .env in $PROJECT_DIR, so the sync could not reach Alpaca."
      exit 1
  fi
  uv run python -c "
import os, sys, json
for line in open('.env'):
    line = line.strip()
    if line and not line.startswith('#') and '=' in line:
        k, v = line.split('=', 1)
        os.environ[k.strip()] = v.split('#')[0].strip()
sys.path.insert(0, 'src')
from tradingview_mcp.core.services.execution_service import sync_broker_trades
r = sync_broker_trades('alpaca')
if r.get('error'):
    print('ERROR:', r['error']); raise SystemExit(1)
bare = r.get('unprotected_positions') or []
for u in bare:
    print(f\"UNPROTECTED: {u['symbol']} {u.get('quantity')} sh open with no resting stop/target \"
          f\"(recorded stop {u.get('recorded_stop_loss')}, target {u.get('recorded_take_profit')})\")
for m in r.get('entry_price_mismatches') or []:
    print(f\"entry corrected: {m['symbol']} {m['recorded_entry']} -> {m['actual_fill']}\")
for c in r.get('closed_at_broker') or []:
    print(f\"closed at broker: {c['symbol']} exit ~{c['exit_price']} ({c['exit_reason']})\")
for u in r.get('unresolved') or []:
    print('unresolved:', u)
# A broker lookup that failed means the reconciliation did not really happen.
failed = [u for u in (r.get('unresolved') or []) if 'failed' in str(u.get('reason', '')).lower()]
if failed:
    print('ERROR: broker lookup failed; trades were not reconciled')
    raise SystemExit(2)
if not (bare or r.get('entry_price_mismatches') or r.get('closed_at_broker') or r.get('unresolved')):
    print(f\"clean — {r.get('open_trades_checked', 0)} open trade(s) checked, nothing to correct\")
"
  rc=$?
  echo "exit: $rc"
  if [ "$rc" -ne 0 ]; then
      notify "Alpaca sync exited with code $rc."
      exit "$rc"
  fi
} >> "$LOG" 2>&1
