"""Per-key account state with tombstones and optimistic conflict detection."""
from __future__ import annotations

import json
import re
import time
from typing import Any

from ..core.db import Database
from ..core.errors import InvalidRequest

KEY = re.compile(r"^(playlist|track|preference|interest|like|history|search):[A-Za-z0-9_:-]{1,100}$")
MAX_VALUE = 600_000


class AccountDocuments:
    def __init__(self, db: Database):
        self.db = db

    async def read(self, user_id: str, version: int | None = None) -> dict[str, Any]:
        if version is not None:
            current = await self.db.read(lambda c: c.execute("SELECT COALESCE(SUM(revision),0) FROM account_document WHERE user_id=?", (user_id,)).fetchone()[0])
            if current == version:
                return {}
        rows = await self.db.read(lambda c: c.execute(
            "SELECT key,value,revision FROM account_document WHERE user_id=?", (user_id,)
        ).fetchall())
        return {r["key"]: {"value": json.loads(r["value"]), "revision": r["revision"]} for r in rows}

    async def patch(self, user_id: str, changes: dict[str, Any]) -> dict[str, Any]:
        encoded = []
        for key, entry in changes.items():
            if not KEY.fullmatch(key) or not isinstance(entry, dict):
                raise InvalidRequest("Invalid account state.")
            revision = entry.get("revision", 0)
            if not isinstance(revision, int) or revision < 0:
                raise InvalidRequest("Invalid account revision.")
            value = json.dumps(entry.get("value"), ensure_ascii=False, allow_nan=False)
            if len(value.encode()) > MAX_VALUE:
                raise InvalidRequest("Account item is too large.")
            encoded.append((key, value, revision))
        if sum(len(v.encode()) for _, v, _ in encoded) > 2_000_000:
            raise InvalidRequest("Account update is too large.")

        def tx(conn):
            keys = {row[0] for row in conn.execute("SELECT key FROM account_document WHERE user_id=?", (user_id,))}
            if len(keys | {key for key, _, _ in encoded}) > 12_000:
                raise InvalidRequest("Account storage limit reached.")
            now = int(time.time())
            for key, value, revision in encoded:
                if revision == 0:
                    conn.execute(
                        "INSERT INTO account_document(user_id,key,value,revision,updated_at) VALUES (?,?,?,1,?) "
                        "ON CONFLICT(user_id,key) DO UPDATE SET value=excluded.value, revision=account_document.revision+1, "
                        "updated_at=excluded.updated_at WHERE account_document.revision=0",
                        (user_id, key, value, now),
                    )
                else:
                    conn.execute(
                        "UPDATE account_document SET value=?,revision=revision+1,updated_at=? WHERE user_id=? AND key=? AND revision=?",
                        (value, now, user_id, key, revision),
                    )
        await self.db.write(tx)
        return await self.read(user_id)
