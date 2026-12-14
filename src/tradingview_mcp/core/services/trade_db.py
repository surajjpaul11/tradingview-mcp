"""
Trade Tracking Database — tradingview-mcp

SQLite-based persistent storage for all executed and simulated trades.
Tracks strategy attribution, P&L, and provides data for charting.

Usage:
    from tradingview_mcp.core.services.trade_db import (
        init_db, log_trade, close_trade, get_trade_history,
        get_pnl_summary, get_equity_curve,
    )
"""
from __future__ import annotations

import os
import sqlite3
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional


# ─── Database Path ────────────────────────────────────────────────────────────

def _get_db_path() -> str:
    """Return the trade database path, creating its folder if needed.

    One database shared by every checkout and worktree, next to the shared market
    data in ~/.tradingview-mcp/. Set TRADES_DB_PATH to use another file (tests do).
    """
    path = Path(os.environ.get("TRADES_DB_PATH") or Path.home() / ".tradingview-mcp" / "trades.db").expanduser()
    path.parent.mkdir(parents=True, exist_ok=True)
    return str(path)


BACKUPS_KEPT = 7
BACKUP_INTERVAL_SECONDS = 86400


def backup_if_due(db_path: Optional[str] = None, keep: int = BACKUPS_KEPT,
                  interval: int = BACKUP_INTERVAL_SECONDS, now: Optional[float] = None) -> Optional[Path]:
    """Daily online-safe copy (SQLite backup API) into <db dir>/backups, keeping the newest `keep`.

    Same scheme as the market-data backups. Returns the new file, or None if a recent one exists.
    """
    path = Path(db_path or _get_db_path())
    if not path.exists():
        return None
    now = time.time() if now is None else now
    folder = path.parent / "backups"
    folder.mkdir(parents=True, exist_ok=True)
    pattern = path.stem + "-*.sqlite3"
    existing = sorted(folder.glob(pattern))
    created = None
    if not existing or now - existing[-1].stat().st_mtime >= interval:
        stamp = datetime.fromtimestamp(now, timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        created = folder / f"{path.stem}-{stamp}.sqlite3"
        partial = created.with_suffix(".partial")
        source = sqlite3.connect(path, timeout=30)
        target = sqlite3.connect(partial)
        try:
            source.backup(target)
        finally:
            target.close()
            source.close()
        os.replace(partial, created)
        existing = sorted(folder.glob(pattern))
    for old in existing[:-keep]:
        old.unlink(missing_ok=True)
    return created


def _get_connection(db_path: Optional[str] = None) -> sqlite3.Connection:
    """Get a connection to the database."""
    path = db_path or _get_db_path()
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


# ─── Schema ───────────────────────────────────────────────────────────────────

_SCHEMA = """
CREATE TABLE IF NOT EXISTS trades (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    trade_id        TEXT UNIQUE NOT NULL,
    symbol          TEXT NOT NULL,
    side            TEXT NOT NULL,
    strategy        TEXT NOT NULL,
    broker          TEXT NOT NULL,
    quantity        REAL NOT NULL,
    entry_price     REAL NOT NULL,
    stop_loss       REAL,
    take_profit     REAL,
    capital_usd     REAL NOT NULL,
    mode            TEXT NOT NULL,
    order_id        TEXT,
    status          TEXT NOT NULL DEFAULT 'open',
    interval        TEXT DEFAULT '1d',
    signal_price    REAL,
    notes           TEXT,
    created_at      TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS trade_exits (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    trade_id        TEXT NOT NULL REFERENCES trades(trade_id),
    exit_price      REAL NOT NULL,
    exit_reason     TEXT,
    pnl_usd         REAL NOT NULL,
    pnl_pct         REAL NOT NULL,
    holding_seconds INTEGER,
    fees_usd        REAL DEFAULT 0,
    closed_at       TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS strategy_snapshots (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    strategy        TEXT NOT NULL,
    broker          TEXT NOT NULL,
    symbol          TEXT NOT NULL,
    cumulative_pnl  REAL NOT NULL DEFAULT 0,
    total_trades    INTEGER NOT NULL DEFAULT 0,
    winning_trades  INTEGER NOT NULL DEFAULT 0,
    losing_trades   INTEGER NOT NULL DEFAULT 0,
    win_rate_pct    REAL,
    snapshot_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_trades_strategy ON trades(strategy);
CREATE INDEX IF NOT EXISTS idx_trades_symbol ON trades(symbol);
CREATE INDEX IF NOT EXISTS idx_trades_broker ON trades(broker);
CREATE INDEX IF NOT EXISTS idx_trades_status ON trades(status);
CREATE INDEX IF NOT EXISTS idx_trades_created ON trades(created_at);
CREATE INDEX IF NOT EXISTS idx_trade_exits_trade_id ON trade_exits(trade_id);
CREATE INDEX IF NOT EXISTS idx_snapshots_strategy ON strategy_snapshots(strategy);
"""


def init_db(db_path: Optional[str] = None) -> None:
    """Create all tables and indexes if they don't exist."""
    conn = _get_connection(db_path)
    try:
        conn.executescript(_SCHEMA)
        conn.commit()
    finally:
        conn.close()


# ─── Trade Logging ────────────────────────────────────────────────────────────

def log_trade(
    symbol: str,
    side: str,
    strategy: str,
    broker: str,
    quantity: float,
    entry_price: float,
    capital_usd: float,
    mode: str = "dry_run",
    stop_loss: Optional[float] = None,
    take_profit: Optional[float] = None,
    order_id: Optional[str] = None,
    interval: str = "1d",
    signal_price: Optional[float] = None,
    notes: Optional[str] = None,
    db_path: Optional[str] = None,
) -> str:
    """
    Log a new trade to the database.

    Returns the generated trade_id (UUID).
    """
    trade_id = str(uuid.uuid4())
    now = datetime.now(timezone.utc).isoformat()

    conn = _get_connection(db_path)
    try:
        conn.execute(
            """INSERT INTO trades
               (trade_id, symbol, side, strategy, broker, quantity, entry_price,
                stop_loss, take_profit, capital_usd, mode, order_id, status,
                interval, signal_price, notes, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?)""",
            (trade_id, symbol, side, strategy, broker, quantity, entry_price,
             stop_loss, take_profit, capital_usd, mode, order_id,
             interval, signal_price, notes, now, now),
        )
        conn.commit()
    finally:
        conn.close()

    return trade_id


def update_trade_fill(
    trade_id: str,
    entry_price: float,
    quantity: Optional[float] = None,
    db_path: Optional[str] = None,
) -> dict:
    """
    Correct an open trade's entry price (and quantity) once the broker reports the fill.

    Orders are logged at the pre-trade quote because a market order has no fill price yet.
    Only OPEN trades are corrected; a closed trade's P&L has already been computed from the
    recorded entry, so rewriting it would silently change past results.
    """
    conn = _get_connection(db_path)
    try:
        row = conn.execute(
            "SELECT entry_price, quantity, status, capital_usd, notes FROM trades WHERE trade_id = ?",
            (trade_id,)).fetchone()
        if not row:
            return {"error": f"Trade '{trade_id}' not found"}
        if row["status"] != "open":
            return {"error": f"Trade '{trade_id}' is {row['status']}; only open trades are corrected"}

        old_price = row["entry_price"]
        old_qty = row["quantity"]
        new_qty = quantity if quantity is not None else old_qty
        if abs(old_price - entry_price) < 1e-9 and abs(old_qty - new_qty) < 1e-9:
            return {"trade_id": trade_id, "updated": False, "reason": "already matches the fill"}

        note = (row["notes"] or "").strip()
        stamp = datetime.now(timezone.utc).isoformat(timespec="seconds")
        note = (note + " | " if note else "") + f"entry corrected {old_price} -> {entry_price} at {stamp}"
        now = datetime.now(timezone.utc).isoformat()
        conn.execute(
            "UPDATE trades SET entry_price = ?, quantity = ?, capital_usd = ?, notes = ?, updated_at = ? "
            "WHERE trade_id = ?",
            (entry_price, new_qty, round(entry_price * new_qty, 2), note, now, trade_id))
        conn.commit()
        return {
            "trade_id": trade_id,
            "updated": True,
            "entry_price": {"was": old_price, "now": entry_price},
            "quantity": {"was": old_qty, "now": new_qty},
            "capital_usd": round(entry_price * new_qty, 2),
        }
    finally:
        conn.close()


def close_trade(
    trade_id: str,
    exit_price: float,
    exit_reason: str = "manual",
    fees_usd: float = 0.0,
    db_path: Optional[str] = None,
) -> dict:
    """
    Close an existing trade — computes P&L and updates status.

    Returns the computed P&L dict.
    """
    conn = _get_connection(db_path)
    try:
        row = conn.execute(
            "SELECT * FROM trades WHERE trade_id = ?", (trade_id,)
        ).fetchone()

        if not row:
            return {"error": f"Trade '{trade_id}' not found"}
        if row["status"] == "closed":
            return {"error": f"Trade '{trade_id}' is already closed"}

        entry_price = row["entry_price"]
        quantity = row["quantity"]
        side = row["side"]
        capital_usd = row["capital_usd"]

        # Calculate P&L
        if side == "buy":
            pnl_usd = (exit_price - entry_price) * quantity - fees_usd
        else:  # sell / short
            pnl_usd = (entry_price - exit_price) * quantity - fees_usd

        pnl_pct = (pnl_usd / capital_usd) * 100 if capital_usd > 0 else 0.0

        # Calculate holding duration
        try:
            created = datetime.fromisoformat(row["created_at"])
            now = datetime.now(timezone.utc)
            holding_seconds = int((now - created).total_seconds())
        except Exception:
            holding_seconds = None

        now_str = datetime.now(timezone.utc).isoformat()

        # Insert exit record
        conn.execute(
            """INSERT INTO trade_exits
               (trade_id, exit_price, exit_reason, pnl_usd, pnl_pct,
                holding_seconds, fees_usd, closed_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
            (trade_id, exit_price, exit_reason, round(pnl_usd, 4),
             round(pnl_pct, 4), holding_seconds, fees_usd, now_str),
        )

        # Update trade status
        conn.execute(
            "UPDATE trades SET status = 'closed', updated_at = ? WHERE trade_id = ?",
            (now_str, trade_id),
        )

        # Update strategy snapshot
        _update_snapshot(conn, row["strategy"], row["broker"], row["symbol"],
                         pnl_usd, pnl_pct > 0)

        conn.commit()

        return {
            "trade_id": trade_id,
            "symbol": row["symbol"],
            "side": side,
            "strategy": row["strategy"],
            "entry_price": entry_price,
            "exit_price": exit_price,
            "exit_reason": exit_reason,
            "pnl_usd": round(pnl_usd, 2),
            "pnl_pct": round(pnl_pct, 2),
            "holding_seconds": holding_seconds,
            "status": "closed",
        }
    finally:
        conn.close()


def _update_snapshot(
    conn: sqlite3.Connection,
    strategy: str,
    broker: str,
    symbol: str,
    pnl_usd: float,
    is_winner: bool,
) -> None:
    """Update or create a strategy snapshot after closing a trade."""
    row = conn.execute(
        """SELECT * FROM strategy_snapshots
           WHERE strategy = ? AND broker = ? AND symbol = ?
           ORDER BY snapshot_at DESC LIMIT 1""",
        (strategy, broker, symbol),
    ).fetchone()

    now_str = datetime.now(timezone.utc).isoformat()

    if row:
        cum_pnl = row["cumulative_pnl"] + pnl_usd
        total = row["total_trades"] + 1
        wins = row["winning_trades"] + (1 if is_winner else 0)
        losses = row["losing_trades"] + (0 if is_winner else 1)
        wr = round(wins / total * 100, 1) if total > 0 else 0
    else:
        cum_pnl = pnl_usd
        total = 1
        wins = 1 if is_winner else 0
        losses = 0 if is_winner else 1
        wr = 100.0 if is_winner else 0.0

    conn.execute(
        """INSERT INTO strategy_snapshots
           (strategy, broker, symbol, cumulative_pnl, total_trades,
            winning_trades, losing_trades, win_rate_pct, snapshot_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (strategy, broker, symbol, round(cum_pnl, 2), total,
         wins, losses, wr, now_str),
    )


# ─── Query Functions ──────────────────────────────────────────────────────────

def get_trade_history(
    strategy: Optional[str] = None,
    symbol: Optional[str] = None,
    broker: Optional[str] = None,
    status: Optional[str] = None,
    limit: int = 50,
    db_path: Optional[str] = None,
) -> list[dict]:
    """
    Query trade history with optional filters.
    Returns most recent trades first.
    """
    conn = _get_connection(db_path)
    try:
        query = """
            SELECT t.*,
                   te.exit_price, te.exit_reason, te.pnl_usd, te.pnl_pct,
                   te.holding_seconds, te.fees_usd, te.closed_at
            FROM trades t
            LEFT JOIN trade_exits te ON t.trade_id = te.trade_id
            WHERE 1=1
        """
        params: list = []

        if strategy:
            query += " AND t.strategy = ?"
            params.append(strategy.lower().strip())
        if symbol:
            query += " AND t.symbol = ?"
            params.append(symbol.upper().strip())
        if broker:
            query += " AND t.broker = ?"
            params.append(broker.lower().strip())
        if status:
            query += " AND t.status = ?"
            params.append(status.lower().strip())

        query += " ORDER BY t.created_at DESC LIMIT ?"
        params.append(min(limit, 500))

        rows = conn.execute(query, params).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def get_pnl_summary(
    strategy: Optional[str] = None,
    symbol: Optional[str] = None,
    broker: Optional[str] = None,
    db_path: Optional[str] = None,
) -> dict:
    """
    Aggregated P&L summary. Filters by strategy/symbol/broker if provided.
    Designed for dashboards and reports.
    """
    conn = _get_connection(db_path)
    try:
        where_parts = ["t.status = 'closed'"]
        params: list = []

        if strategy:
            where_parts.append("t.strategy = ?")
            params.append(strategy.lower().strip())
        if symbol:
            where_parts.append("t.symbol = ?")
            params.append(symbol.upper().strip())
        if broker:
            where_parts.append("t.broker = ?")
            params.append(broker.lower().strip())

        where_clause = " AND ".join(where_parts)

        row = conn.execute(f"""
            SELECT
                COUNT(*) as total_trades,
                COALESCE(SUM(te.pnl_usd), 0) as total_pnl_usd,
                COALESCE(AVG(te.pnl_pct), 0) as avg_pnl_pct,
                SUM(CASE WHEN te.pnl_usd > 0 THEN 1 ELSE 0 END) as winning_trades,
                SUM(CASE WHEN te.pnl_usd <= 0 THEN 1 ELSE 0 END) as losing_trades,
                MAX(te.pnl_usd) as best_trade_usd,
                MIN(te.pnl_usd) as worst_trade_usd,
                MAX(te.pnl_pct) as best_trade_pct,
                MIN(te.pnl_pct) as worst_trade_pct,
                COALESCE(SUM(t.capital_usd), 0) as total_capital_deployed,
                COALESCE(SUM(te.fees_usd), 0) as total_fees_usd
            FROM trades t
            JOIN trade_exits te ON t.trade_id = te.trade_id
            WHERE {where_clause}
        """, params).fetchone()

        total = row["total_trades"] or 0
        wins = row["winning_trades"] or 0

        # Strategy breakdown if no strategy filter
        strategies = []
        if not strategy:
            strat_rows = conn.execute(f"""
                SELECT t.strategy,
                       COUNT(*) as trades,
                       COALESCE(SUM(te.pnl_usd), 0) as pnl_usd,
                       COALESCE(AVG(te.pnl_pct), 0) as avg_pnl_pct
                FROM trades t
                JOIN trade_exits te ON t.trade_id = te.trade_id
                WHERE {where_clause}
                GROUP BY t.strategy
                ORDER BY pnl_usd DESC
            """, params).fetchall()
            strategies = [dict(r) for r in strat_rows]

        total_pnl = round(row["total_pnl_usd"], 2)
        total_pnl_pct = round((total_pnl / 10000.0) * 100, 2) if total > 0 else 0.0

        # Calculate Buy & Hold return across the trade period
        buy_and_hold_pct = 0.0
        if total > 0:
            bnh_rows = conn.execute(f"""
                SELECT t.entry_price as start_price, te.exit_price as end_price
                FROM trades t
                JOIN trade_exits te ON t.trade_id = te.trade_id
                WHERE {where_clause}
                ORDER BY t.created_at ASC
            """, params).fetchall()
            if bnh_rows:
                first_p = bnh_rows[0]["start_price"]
                last_p = bnh_rows[-1]["end_price"] or bnh_rows[-1]["start_price"]
                if first_p and first_p > 0:
                    buy_and_hold_pct = round(((last_p - first_p) / first_p) * 100, 2)

        return {
            "total_trades": total,
            "total_pnl_usd": total_pnl,
            "total_pnl_pct": total_pnl_pct,
            "buy_and_hold_pct": buy_and_hold_pct,
            "avg_pnl_pct": round(row["avg_pnl_pct"], 2),
            "win_rate_pct": round(wins / total * 100, 1) if total > 0 else 0,
            "winning_trades": wins,
            "losing_trades": row["losing_trades"] or 0,
            "best_trade_usd": round(row["best_trade_usd"], 2) if row["best_trade_usd"] else None,
            "worst_trade_usd": round(row["worst_trade_usd"], 2) if row["worst_trade_usd"] else None,
            "best_trade_pct": round(row["best_trade_pct"], 2) if row["best_trade_pct"] else None,
            "worst_trade_pct": round(row["worst_trade_pct"], 2) if row["worst_trade_pct"] else None,
            "total_capital_deployed": round(row["total_capital_deployed"], 2),
            "total_fees_usd": round(row["total_fees_usd"], 2),
            "strategy_breakdown": strategies,
            "filters": {
                "strategy": strategy,
                "symbol": symbol,
                "broker": broker,
            },
            "timestamp": datetime.now(timezone.utc).isoformat(),
        }
    finally:
        conn.close()


def get_equity_curve(
    strategy: Optional[str] = None,
    symbol: Optional[str] = None,
    broker: Optional[str] = None,
    db_path: Optional[str] = None,
) -> list[dict]:
    """
    Running cumulative P&L over time — ready for charting.
    Returns one data point per closed trade, ordered chronologically.
    """
    conn = _get_connection(db_path)
    try:
        where_parts = ["t.status = 'closed'"]
        params: list = []

        if strategy:
            where_parts.append("t.strategy = ?")
            params.append(strategy.lower().strip())
        if symbol:
            where_parts.append("t.symbol = ?")
            params.append(symbol.upper().strip())
        if broker:
            where_parts.append("t.broker = ?")
            params.append(broker.lower().strip())

        where_clause = " AND ".join(where_parts)

        rows = conn.execute(f"""
            SELECT te.closed_at, te.pnl_usd, te.pnl_pct,
                   t.symbol, t.strategy, t.side
            FROM trades t
            JOIN trade_exits te ON t.trade_id = te.trade_id
            WHERE {where_clause}
            ORDER BY te.closed_at ASC
        """, params).fetchall()

        curve = []
        cumulative_pnl = 0.0
        for r in rows:
            cumulative_pnl += r["pnl_usd"]
            curve.append({
                "date": r["closed_at"],
                "pnl_usd": round(r["pnl_usd"], 2),
                "cumulative_pnl_usd": round(cumulative_pnl, 2),
                "pnl_pct": round(r["pnl_pct"], 2),
                "symbol": r["symbol"],
                "strategy": r["strategy"],
                "side": r["side"],
            })

        return curve
    finally:
        conn.close()


# ─── Auto-init on import ─────────────────────────────────────────────────────

try:
    init_db()
except Exception:
    pass  # Will be created on first use
