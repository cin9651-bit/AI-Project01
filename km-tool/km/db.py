import json
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone

from km.config import SQLITE_PATH

SCHEMA = """
CREATE TABLE IF NOT EXISTS documents (
    doc_id TEXT PRIMARY KEY,
    filename TEXT NOT NULL,
    source TEXT NOT NULL,
    source_ref TEXT,
    tags TEXT,
    sensitive INTEGER NOT NULL DEFAULT 0,
    ingested_at TEXT NOT NULL,
    path TEXT NOT NULL
);
"""


@contextmanager
def get_conn():
    SQLITE_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(SQLITE_PATH)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute(SCHEMA)
        yield conn
        conn.commit()
    finally:
        conn.close()


def insert_document(doc_id, filename, source, source_ref, tags, sensitive, path):
    with get_conn() as conn:
        conn.execute(
            "INSERT INTO documents (doc_id, filename, source, source_ref, tags, sensitive, ingested_at, path) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (
                doc_id,
                filename,
                source,
                source_ref,
                json.dumps(tags or []),
                1 if sensitive else 0,
                datetime.now(timezone.utc).isoformat(),
                str(path),
            ),
        )


def list_documents():
    with get_conn() as conn:
        rows = conn.execute("SELECT * FROM documents ORDER BY ingested_at DESC").fetchall()
        return [dict(r) for r in rows]


def set_sensitive(doc_id, sensitive):
    with get_conn() as conn:
        conn.execute(
            "UPDATE documents SET sensitive = ? WHERE doc_id = ?",
            (1 if sensitive else 0, doc_id),
        )
