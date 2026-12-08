"""Merge several market_data.sqlite3 files into one shared database.

Sources are opened read-only and never modified. For every candle series only the
active generation is copied. A series present in several sources is combined by
candle time; when two sources hold the same candle, the most recently fetched one
wins. Series whose candle times do not line up across sources (different
timestamp conventions) are skipped and reported instead of being mixed.
Snapshots and Saved Best runs are copied as-is; transient fetch state is not.

    python scripts/merge_market_databases.py --target ~/.tradingview-mcp/market_data.sqlite3 SRC [SRC ...]
    python scripts/merge_market_databases.py --dry-run SRC [SRC ...]
"""
from __future__ import annotations

import argparse
import sqlite3
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'src'))
from tradingview_mcp.core.services.market_data_store import MarketDataStore, SCHEMA_VERSION, database_path, interval_seconds  # noqa: E402

SERIES_COLS = ('identity', 'provider', 'symbol', 'interval', 'session', 'price_basis', 'exchange_timezone')
CANDLE_COLS = ('time', 'open', 'high', 'low', 'close', 'volume', 'is_final', 'fetched_at', 'payload')


def open_source(path: Path) -> sqlite3.Connection:
    wal = path.with_name(path.name + '-wal')
    # immutable=1 needs no -shm file but ignores the WAL, so only use it when the WAL is empty.
    mode = 'ro' if wal.exists() and wal.stat().st_size else 'ro&immutable=1'
    db = sqlite3.connect(f'file:{path}?mode={mode}', uri=True)
    db.row_factory = sqlite3.Row
    version = db.execute('PRAGMA user_version').fetchone()[0]
    if version != SCHEMA_VERSION:
        raise SystemExit(f'{path}: schema version {version}, expected {SCHEMA_VERSION}')
    return db


def read_series(db):
    """identity -> (series row, {time: candle}, [coverage rows])"""
    result = {}
    for s in db.execute('SELECT * FROM candle_series'):
        candles = {r['time']: dict(r) for r in db.execute(
            f'SELECT {",".join(CANDLE_COLS)} FROM candles WHERE series_id=? AND generation=?', (s['id'], s['active_generation']))}
        coverage = [dict(r) for r in db.execute(
            'SELECT start,end,checked_at,complete,limitation FROM fetch_coverage WHERE series_id=? AND generation=?', (s['id'], s['active_generation']))]
        result[s['identity']] = (dict(s), candles, coverage)
    return result


def aligned(existing: dict, incoming: dict, interval: str) -> bool:
    """False when two sources stamp the same series' candles differently (e.g. daily
    bars at 04:00 UTC in one and 14:30 UTC in another). Gaps are fine; offsets are not."""
    if not existing or not incoming:
        return True
    try:
        step = min(interval_seconds(interval), 86400)
    except (KeyError, ValueError):
        step = 86400  # weekly/monthly labels: compare the time of day
    phases = lambda times: {t % step for t in times}
    return bool(phases(existing) & phases(incoming))


def merge(sources: list[Path]):
    merged, report, skipped = {}, [], []
    snapshots, snapshot_rows, saved_runs = {}, {}, {}
    for path in sources:
        db = open_source(path)
        for identity, (series, candles, coverage) in read_series(db).items():
            if not candles and not coverage:
                continue  # registered but never filled
            if identity not in merged:
                merged[identity] = {'series': series, 'candles': {}, 'coverage': {}, 'from': []}
            entry = merged[identity]
            if not aligned(entry['candles'], candles, series['interval']):
                skipped.append((path, identity))
                continue
            for t, row in candles.items():
                if t not in entry['candles'] or row['fetched_at'] > entry['candles'][t]['fetched_at']:
                    entry['candles'][t] = row
            for c in coverage:
                key = (c['start'], c['end'])
                if key not in entry['coverage'] or c['checked_at'] > entry['coverage'][key]['checked_at']:
                    entry['coverage'][key] = c
            entry['series']['audited_at'] = max(entry['series']['audited_at'], series['audited_at'])
            if entry['series']['exchange_timezone'] == 'provider':
                entry['series']['exchange_timezone'] = series['exchange_timezone']
            entry['from'].append((path, len(candles)))
        for s in db.execute('SELECT * FROM candle_snapshots'):
            snapshots.setdefault(s['id'], dict(s))
            snapshot_rows.setdefault(s['id'], [dict(r) for r in db.execute('SELECT * FROM snapshot_candles WHERE snapshot_id=?', (s['id'],))])
        for r in db.execute('SELECT * FROM saved_best_runs'):
            if r['fingerprint'] not in saved_runs or r['created_at'] > saved_runs[r['fingerprint']]['created_at']:
                saved_runs[r['fingerprint']] = dict(r)
        db.close()
    for identity, entry in merged.items():
        report.append((identity, len(entry['candles']), entry['from']))
    return merged, snapshots, snapshot_rows, saved_runs, report, skipped


def write(target: Path, merged, snapshots, snapshot_rows, saved_runs):
    MarketDataStore(target).close()  # creates schema + WAL + user_version
    db = sqlite3.connect(target, timeout=30)
    with db:
        if db.execute('SELECT COUNT(*) FROM candle_series').fetchone()[0]:
            raise SystemExit(f'{target} already holds data; merge into a new file')
        for entry in merged.values():
            s = entry['series']
            sid = db.execute(f'INSERT INTO candle_series ({",".join(SERIES_COLS)},active_generation,audited_at) VALUES ({",".join("?" * (len(SERIES_COLS) + 2))})',
                             (*[s[c] for c in SERIES_COLS], 1, s['audited_at'])).lastrowid
            db.executemany(f'INSERT INTO candles (series_id,generation,{",".join(CANDLE_COLS)}) VALUES (?,1,{",".join("?" * len(CANDLE_COLS))})',
                           [(sid, *[row[c] for c in CANDLE_COLS]) for _, row in sorted(entry['candles'].items())])
            db.executemany('INSERT INTO fetch_coverage VALUES (?,1,?,?,?,?,?)',
                           [(sid, c['start'], c['end'], c['checked_at'], c['complete'], c['limitation']) for c in entry['coverage'].values()])
        for sid, s in snapshots.items():
            db.execute('INSERT INTO candle_snapshots VALUES (:id,:content_hash,:series_identity,:start,:end,:created_at,:origin,:row_count,:provenance)', s)
            db.executemany('INSERT INTO snapshot_candles VALUES (:snapshot_id,:time,:open,:high,:low,:close,:volume,:payload)', snapshot_rows[sid])
        for r in saved_runs.values():
            db.execute('INSERT INTO saved_best_runs VALUES (:fingerprint,:strategy,:symbol,:snapshot_id,:parameters,:costs,:engine_revision,:expected,:observed,:verification,:created_at)', r)
    problems = db.execute('PRAGMA integrity_check').fetchone()[0], db.execute('PRAGMA foreign_key_check').fetchall()
    db.close()
    return problems


def label(path: Path) -> str:
    return path.parent.parent.name if path.parent.parent.parent.name != '2936' else 'codex-2936'


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('sources', nargs='+', type=Path)
    parser.add_argument('--target', type=Path, default=database_path())
    parser.add_argument('--dry-run', action='store_true')
    args = parser.parse_args()
    target = args.target.expanduser().resolve()
    sources = [p.expanduser().resolve() for p in args.sources]
    if target in sources:
        raise SystemExit('target must differ from every source')
    merged, snapshots, snapshot_rows, saved_runs, report, skipped = merge(sources)
    for identity, count, origin in sorted(report):
        print(f'{identity:70} {count:6} candles  <- ' + ', '.join(f'{label(p)}:{n}' for p, n in origin))
    for path, identity in skipped:
        print(f'SKIPPED (candle times do not line up): {identity} from {path}')
    print(f'{len(merged)} series, {sum(r[1] for r in report)} candles, {len(snapshots)} snapshots, {len(saved_runs)} saved best runs')
    if args.dry_run:
        return
    if target.exists():
        raise SystemExit(f'{target} exists; move it away first')
    integrity, foreign = write(target, merged, snapshots, snapshot_rows, saved_runs)
    print(f'wrote {target}: integrity={integrity}, foreign key problems={len(foreign)}')


if __name__ == '__main__':
    main()
