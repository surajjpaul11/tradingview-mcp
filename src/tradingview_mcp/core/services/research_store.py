"""Local research journal. No broker access or trade database mutations."""

import hashlib
import json
import sqlite3
import subprocess
import zlib
from contextlib import closing
from pathlib import Path

from .trade_db import _get_db_path


def encode(obj):
    return json.dumps(obj, sort_keys=True, allow_nan=False, separators=(",", ":"))


def digest(obj):
    return hashlib.sha256(encode(obj).encode()).hexdigest()


def connect(path=None):
    db = sqlite3.connect(
        path or Path(_get_db_path()).with_name("research.sqlite"), timeout=10
    )
    db.row_factory = sqlite3.Row
    db.executescript("""
        CREATE TABLE IF NOT EXISTS snapshots(hash TEXT PRIMARY KEY, payload BLOB NOT NULL);
        CREATE TABLE IF NOT EXISTS experiments(
          id INTEGER PRIMARY KEY, created TEXT DEFAULT CURRENT_TIMESTAMP, kind TEXT,
          version TEXT, params TEXT, state TEXT, snapshot TEXT, result TEXT, error TEXT,
          review TEXT DEFAULT 'pending', reason TEXT DEFAULT '');
    """)
    return db


def version():
    here = Path(__file__).resolve().parent
    try:
        head = subprocess.check_output(
            ["git", "rev-parse", "HEAD"], cwd=here, stderr=subprocess.DEVNULL, text=True
        ).strip()
    except (OSError, subprocess.SubprocessError):
        head = "installed"
    files = sorted(here.glob("*.py"))
    return head + ":" + digest({p.name: p.read_text() for p in files})[:16]


class Experiment:
    def __init__(self, kind, params, path=None):
        self.path = path
        with closing(connect(path)) as db, db:
            self.id = db.execute(
                "INSERT INTO experiments(kind,version,params,state) VALUES(?,?,?,'running')",
                (kind, version(), encode(params)),
            ).lastrowid

    def save(self, payload):
        key = digest(payload)
        with closing(connect(self.path)) as db, db:
            db.execute(
                "INSERT OR IGNORE INTO snapshots VALUES(?,?)",
                (key, zlib.compress(encode(payload).encode())),
            )
            db.execute("UPDATE experiments SET snapshot=? WHERE id=?", (key, self.id))
        return key

    def finish(self, result=None, error=None):
        with closing(connect(self.path)) as db, db:
            db.execute(
                "UPDATE experiments SET state=?,result=?,error=? WHERE id=?",
                ("failed" if error else "complete", encode(result), error, self.id),
            )


def load_snapshot(key, path=None):
    with closing(connect(path)) as db:
        row = db.execute(
            "SELECT payload FROM snapshots WHERE hash=?", (key,)
        ).fetchone()
    if not row:
        raise ValueError("Unknown snapshot")
    data = json.loads(zlib.decompress(row[0]))
    if digest(data) != key:
        raise ValueError("Snapshot fingerprint mismatch")
    return data


def history(run_id=None, path=None):
    with closing(connect(path)) as db:
        if run_id is None:
            return [
                dict(r)
                for r in db.execute(
                    "SELECT id,created,kind,state,snapshot,error,review FROM experiments ORDER BY id DESC LIMIT 50"
                )
            ]
        row = db.execute("SELECT * FROM experiments WHERE id=?", (run_id,)).fetchone()
        if not row:
            raise ValueError("Unknown experiment")
        return {
            **dict(row),
            "params": json.loads(row["params"]),
            "result": json.loads(row["result"] or "null"),
        }
