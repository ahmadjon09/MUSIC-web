"""D1 over HTTP: batching, retries and the shape of an answer.

The API's data lives on the Space's disk, which on a free Space is wiped whenever the
container is rebuilt. D1 is used as the durable copy: this module is only the transport,
``mirror.py`` decides what moves.

Why HTTP and not a driver: D1 has no network protocol of its own outside a Worker, and its
management API takes SQL as JSON. One call can carry a batch of statements, which keeps a
sync round trip to a handful of requests.

Every failure is an ``D1Unavailable`` with a short code. Nothing here logs a token, a
statement's parameters or a returned row: parameters include password hashes and session
digests, and rows are listeners' data.
"""

from __future__ import annotations

import asyncio
import logging
import time
from dataclasses import dataclass
from typing import Any, Iterable, Sequence

import httpx

from ..core.endpoints import endpoint

log = logging.getLogger("auralis.cloud")

#: How many statements travel in one call. D1 caps a batch's size and the API caps the
#: request body; 60 keeps a full round trip (users, likes, searches, status) under it.
BATCH_STATEMENTS = 60
REQUEST_TIMEOUT = 20.0
RETRIES = 2


class D1Unavailable(Exception):
    """The edge database could not be reached or refused a statement."""

    def __init__(self, message: str, *, code: str = "d1_unavailable", status: int | None = None) -> None:
        super().__init__(message)
        self.code = code
        self.status = status


@dataclass(frozen=True)
class Statement:
    sql: str
    params: tuple[Any, ...] = ()


@dataclass(frozen=True)
class Answer:
    """Rows of one statement, in the order the statements were sent."""

    rows: list[dict[str, Any]]
    changes: int = 0


@dataclass(frozen=True)
class D1Config:
    """Where the database is and how to authenticate. Empty values mean "not configured"."""

    account_id: str = ""
    database_id: str = ""
    token: str = ""
    api_url: str = ""

    @classmethod
    def from_settings(cls, settings: Any) -> "D1Config":
        return cls(
            account_id=(settings.d1_account_id or "").strip(),
            database_id=(settings.d1_database_id or "").strip(),
            token=(settings.d1_api_token or "").strip(),
            api_url=(settings.d1_api_url or endpoint("D1_API_URL")).rstrip("/"),
        )

    @property
    def configured(self) -> bool:
        return bool(self.account_id and self.database_id and self.token and self.api_url)

    def endpoint_url(self) -> str:
        return f"{self.api_url}/accounts/{self.account_id}/d1/database/{self.database_id}/query"


def _tidy(value: Any) -> Any:
    """D1 accepts strings, numbers, null and booleans; everything else is stringified."""
    if value is None or isinstance(value, (str, int, float, bool)):
        return value
    return str(value)


class D1Client:
    """One database, reached over HTTPS, with a bounded number of retries."""

    def __init__(
        self,
        config: D1Config,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
        timeout: float = REQUEST_TIMEOUT,
        sleep: Any = asyncio.sleep,
    ) -> None:
        self.config = config
        self._transport = transport
        self._timeout = timeout
        self._client: httpx.AsyncClient | None = None
        self._sleep = sleep
        self._lock = asyncio.Lock()
        self.last_ok_at: float | None = None
        self.last_error: str | None = None
        self.sent = 0
        self.received = 0

    @property
    def enabled(self) -> bool:
        return self.config.configured

    async def _http(self) -> httpx.AsyncClient:
        if self._client is None or self._client.is_closed:
            self._client = httpx.AsyncClient(
                timeout=httpx.Timeout(self._timeout, connect=8.0),
                headers={
                    "Authorization": f"Bearer {self.config.token}",
                    "Content-Type": "application/json",
                    "Accept": "application/json",
                },
                transport=self._transport,
            )
        return self._client

    async def close(self) -> None:
        if self._client is not None and not self._client.is_closed:
            await self._client.aclose()
        self._client = None

    async def execute(self, statements: Sequence[Statement]) -> list[Answer]:
        """Run ``statements`` in order and return one ``Answer`` each.

        The batch is atomic on the database's side: either every statement applies or
        none does, which is what makes a half-written account impossible.
        """
        if not statements:
            return []
        if not self.enabled:
            raise D1Unavailable("The durable copy is not configured.", code="d1_disabled")
        payload = {
            "batch": [{"sql": statement.sql, "params": [_tidy(p) for p in statement.params]} for statement in statements]
        }
        async with self._lock:
            for attempt in range(RETRIES + 1):
                try:
                    client = await self._http()
                    response = await client.post(self.config.endpoint_url(), json=payload)
                except httpx.HTTPError as exc:
                    self.last_error = type(exc).__name__
                    if attempt < RETRIES:
                        await self._sleep(0.4 * (attempt + 1))
                        continue
                    raise D1Unavailable("The durable copy could not be reached.", code="d1_unreachable") from exc
                if response.status_code in (429, 500, 502, 503, 504) and attempt < RETRIES:
                    self.last_error = f"http_{response.status_code}"
                    await self._sleep(0.6 * (attempt + 1))
                    continue
                return self._parse(response)

    def _parse(self, response: httpx.Response) -> list[Answer]:
        if response.status_code == 401 or response.status_code == 403:
            self.last_error = "d1_denied"
            raise D1Unavailable("The durable copy refused this token.", code="d1_denied", status=response.status_code)
        if response.status_code >= 400:
            self.last_error = f"http_{response.status_code}"
            raise D1Unavailable(
                "The durable copy answered with an error.", code=f"http_{response.status_code}", status=response.status_code
            )
        try:
            body = response.json()
        except ValueError as exc:
            self.last_error = "d1_bad_json"
            raise D1Unavailable("The durable copy answered with something else.", code="d1_bad_json") from exc
        if not isinstance(body, dict) or body.get("success") is False:
            errors = body.get("errors") if isinstance(body, dict) else None
            code = "d1_rejected"
            if isinstance(errors, list) and errors and isinstance(errors[0], dict):
                code = str(errors[0].get("code") or code)
            self.last_error = "d1_rejected"
            raise D1Unavailable("The durable copy rejected a statement.", code=f"d1_{code}"[:40])
        answers: list[Answer] = []
        for result in body.get("result") or []:
            if not isinstance(result, dict):
                continue
            rows = [row for row in (result.get("results") or []) if isinstance(row, dict)]
            meta = result.get("meta") or {}
            changes = 0
            if isinstance(meta, dict):
                try:
                    changes = int(meta.get("changes") or 0)
                except (TypeError, ValueError):
                    changes = 0
            answers.append(Answer(rows=rows, changes=changes))
        self.sent += len(answers)
        self.received += sum(len(answer.rows) for answer in answers)
        self.last_ok_at = time.time()
        self.last_error = None
        return answers

    async def query(self, sql: str, params: Iterable[Any] = ()) -> list[dict[str, Any]]:
        """One read: the rows of a single statement."""
        answers = await self.execute([Statement(sql, tuple(params))])
        return answers[0].rows if answers else []

    async def write(self, statements: Sequence[Statement]) -> int:
        """One write: how many rows the batch changed, in total."""
        answers = await self.execute(statements)
        return sum(answer.changes for answer in answers)

    def snapshot(self) -> dict[str, Any]:
        return {
            "enabled": self.enabled,
            "last_ok_age_s": round(time.time() - self.last_ok_at, 1) if self.last_ok_at else None,
            "last_error": self.last_error,
            "statements": self.sent,
            "rows": self.received,
        }
