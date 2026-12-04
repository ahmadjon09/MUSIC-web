"""Runs the Rust API against a real PostgreSQL and checks its contracts.

The Rust service answers the same contracts as the Python one (docs/API.md).
This script starts a bundled PostgreSQL, applies the migrations, starts the
Rust binary, and then asks it the questions a client asks. Every check is the
same shape as the ones the Python server's own suite uses, so the two are
held to one standard.

    python3 scripts/parity.py --binary ../target/release/auralis
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
REPO = os.path.dirname(ROOT)


class Client:
    """A small HTTP client, so the checks read like the contract."""

    def __init__(self, base: str) -> None:
        self.base = base.rstrip("/")

    def call(self, method: str, path: str, body=None, headers=None):
        url = f"{self.base}{path}"
        data = None
        request_headers = dict(headers or {})
        if body is not None:
            data = json.dumps(body).encode()
            request_headers["content-type"] = "application/json"
        request = urllib.request.Request(url, data=data, method=method, headers=request_headers)
        try:
            with urllib.request.urlopen(request, timeout=20) as response:
                payload = response.read()
                return response.status, _headers(response.headers), _decode(payload)
        except urllib.error.HTTPError as error:
            payload = error.read()
            return error.code, _headers(error.headers), _decode(payload)
        except urllib.error.URLError as error:
            return 0, {}, {"error": str(error)}

    def get(self, path, headers=None):
        return self.call("GET", path, None, headers)

    def get_without_following(self, path, headers=None):
        """A GET that stops at a redirect, so the address it names is seen."""
        class NoRedirect(urllib.request.HTTPRedirectHandler):
            def redirect_request(self, req, fp, code, msg, headers, newurl):
                return None

        opener = urllib.request.build_opener(NoRedirect)
        url = f"{self.base}{path}"
        request = urllib.request.Request(url, method="GET", headers=dict(headers or {}))
        try:
            with opener.open(request, timeout=20) as response:
                return response.status, _headers(response.headers), _decode(response.read())
        except urllib.error.HTTPError as error:
            return error.code, _headers(error.headers), _decode(error.read())
        except urllib.error.URLError as error:
            return 0, {}, {"error": str(error)}

    def post(self, path, body=None, headers=None):
        return self.call("POST", path, body if body is not None else {}, headers)


def _decode(payload: bytes):
    try:
        return json.loads(payload)
    except ValueError:
        return payload.decode("utf-8", "replace")


def _headers(raw) -> dict:
    """The answer's headers, with lower-case names.

    HTTP header names do not care about case, so a check may ask for
    ``Cache-Control`` or ``cache-control`` and get the same answer.
    """
    return {name.lower(): value for name, value in raw.items()}


class Checks:
    """The checks, and what they found."""

    def __init__(self) -> None:
        self.passed = 0
        self.failed: list[str] = []

    def check(self, name: str, condition: bool, detail: str = "") -> None:
        if condition:
            self.passed += 1
            print(f"  ok   {name}")
        else:
            self.failed.append(f"{name}{': ' + detail if detail else ''}")
            print(f"  FAIL {name}{': ' + detail if detail else ''}")


def run(binary: str) -> int:
    sys.path.insert(0, os.path.join(REPO, "server"))
    os.chdir(os.path.join(REPO, "server"))

    import pgserver  # noqa: PLC0415 - the test database is only needed here

    data_dir = os.path.join("/tmp", "auralis-parity-postgres")
    server = pgserver.get_server(data_dir)
    checks = Checks()
    try:
        server.psql("CREATE DATABASE auralis_parity;")
        dsn = server.get_uri("auralis_parity")

        # The schema is the Python server's: one schema, two servers.
        from src.core.pg import Database  # noqa: PLC0415

        Database(dsn, min_size=1, max_size=2).close()

        port = 7971
        environment = dict(os.environ)
        environment.update(
            {
                "DATABASE_URL": dsn,
                "SESSION_SECRET": "parity-secret",
                "PORT": str(port),
                "ENVIRONMENT": "test",
                "ENFORCE_ORIGIN": "false",
                "REQUIRE_SESSION": "true",
            }
        )
        process = subprocess.Popen(
            [binary],
            env=environment,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
        )
        base = f"http://127.0.0.1:{port}"
        client = Client(base)
        try:
            _wait_for(client)
            _check_contracts(client, checks, dsn)
        finally:
            process.terminate()
            try:
                output = process.communicate(timeout=10)[0]
            except subprocess.TimeoutExpired:
                process.kill()
                output = process.communicate()[0]
            if output:
                text = output.decode("utf-8", "replace")
                print("\n--- the server said ---")
                print(text[-8000:])
                print("--- end ---")
    finally:
        server.cleanup()

    print(f"\n{checks.passed} passed, {len(checks.failed)} failed")
    for failure in checks.failed:
        print(f"  - {failure}")
    return 1 if checks.failed else 0


def _wait_for(client: Client) -> None:
    for _ in range(100):
        status, _, _ = client.get("/api/v1/healthz")
        if status == 200:
            return
        time.sleep(0.2)
    raise SystemExit("the Rust server did not start")


def _check_contracts(client: Client, checks: Checks, dsn: str = "") -> None:
    print("\nthe health and status routes")
    status, headers, body = client.get("/api/v1/healthz")
    checks.check("healthz answers 200", status == 200, str(status))
    checks.check("healthz says what it is", isinstance(body, dict) and body.get("status") in {"ok", "degraded"})
    checks.check("healthz names the version", isinstance(body, dict) and bool(body.get("version")))

    status, headers, body = client.get("/api/v1/uptime")
    checks.check("uptime answers 200", status == 200, str(status))
    checks.check("uptime is cacheable", "max-age=30" in headers.get("cache-control", ""), headers.get("cache-control", ""))
    checks.check("uptime has the shape the contract says", isinstance(body, dict) and "generated_at" in body and "overall" in body)

    print("\nthe error envelope")
    status, _, body = client.get("/api/v1/nowhere")
    checks.check("an unknown route answers 404", status == 404, str(status))
    checks.check("the error has the documented shape", isinstance(body, dict) and isinstance(body.get("error"), dict))
    checks.check("the error code is a stable string", isinstance(body, dict) and body.get("error", {}).get("code") == "not_found")
    checks.check("the error carries a message for people", isinstance(body, dict) and bool(body.get("error", {}).get("message")))

    print("\nthe session")
    status, _, body = client.post("/api/v1/session")
    checks.check("a session is opened", status == 200, str(status))
    checks.check("the session has a token", isinstance(body, dict) and bool(body.get("token")))
    checks.check("the session says when it ends", isinstance(body, dict) and isinstance(body.get("expires_at"), int))
    checks.check("the session says how long it lasts", isinstance(body, dict) and isinstance(body.get("ttl"), int))
    token = body.get("token", "") if isinstance(body, dict) else ""
    session = {"X-Session-Token": token}

    print("\nthe catalogue needs a session")
    status, _, body = client.get("/api/v1/charts")
    checks.check("a catalogue read without a session answers 401", status == 401, str(status))
    checks.check("the code says the session is missing", isinstance(body, dict) and body.get("error", {}).get("code") == "session_required")

    status, chart_headers, body = client.get("/api/v1/charts", session)
    checks.check("a catalogue read with a session answers 200", status == 200, str(status))
    checks.check("a catalogue read is a list", isinstance(body, dict) and "items" in body and "next_cursor" in body)
    checks.check("a catalogue read is cacheable", "max-age" in chart_headers.get("cache-control", ""), chart_headers.get("cache-control", ""))

    status, _, body = client.get("/api/v1/tracks/p0000000000000000", session)
    checks.check("a track that is not there answers 404", status == 404, str(status))
    checks.check("the code says the track is unavailable", isinstance(body, dict) and body.get("error", {}).get("code") == "track_unavailable")

    status, _, body = client.get("/api/v1/genres", session)
    checks.check("the genres answer 200", status == 200, str(status))

    print("\nthe accounts")
    email = f"parity-{int(time.time())}@example.test"
    status, _, body = client.post("/api/v1/auth/register", {"email": email, "password": "a-long-enough-password"})
    checks.check("an account is made", status == 200, f"{status} {body}")
    checks.check("the account answer has a token", isinstance(body, dict) and bool(body.get("token")))
    checks.check("the account answer has the listener", isinstance(body, dict) and isinstance(body.get("user"), dict))
    if isinstance(body, dict):
        user = body.get("user", {})
        checks.check("the listener has an id", bool(user.get("id")))
        checks.check("the listener has the email", user.get("email") == email)
        checks.check("the name is the part before the @", user.get("display_name") == email.split("@")[0])
        checks.check("the listener has a role", user.get("role") in {"user", "admin"})
    auth_token = body.get("token", "") if isinstance(body, dict) else ""
    account = {"X-Auth-Token": auth_token}

    status, _, body = client.post("/api/v1/auth/register", {"email": email, "password": "a-long-enough-password"})
    checks.check("the same email answers 409", status == 409, str(status))
    checks.check("the code says the email is taken", isinstance(body, dict) and body.get("error", {}).get("code") == "email_taken")

    status, _, body = client.post("/api/v1/auth/login", {"email": email, "password": "wrong-password-here"})
    checks.check("a wrong password answers 401", status == 401, str(status))
    checks.check("the code says the credentials are wrong", isinstance(body, dict) and body.get("error", {}).get("code") == "invalid_credentials")

    status, login_headers, body = client.post("/api/v1/auth/login", {"email": email, "password": "a-long-enough-password"})
    checks.check("the right password signs in", status == 200, str(status))
    checks.check("the sign-in is not cached", "no-store" in login_headers.get("cache-control", ""), login_headers.get("cache-control", ""))

    status, _, body = client.get("/api/v1/me", account)
    checks.check("the account reads itself", status == 200, str(status))
    checks.check("the account has a library", isinstance(body, dict) and isinstance(body.get("library"), dict))
    if isinstance(body, dict) and isinstance(body.get("library"), dict):
        library = body["library"]
        checks.check("the library has likes", "likes" in library)
        checks.check("the library has history", "history" in library)
        checks.check("the library has searches", "searches" in library)
        checks.check("the library has stats", "stats" in library)

    status, _, body = client.get("/api/v1/me")
    checks.check("the account route without a token answers 401", status == 401, str(status))
    checks.check("the code says sign in is needed", isinstance(body, dict) and body.get("error", {}).get("code") == "auth_required")

    print("\nthe events")
    status, _, body = client.post(
        "/api/v1/me/events",
        {
            "events": [
                {"type": "play", "client_id": "abc", "track_id": "p0000000000000001", "duration_ms": 1000, "listened_ms": 900},
                {"type": "like", "track_id": "p0000000000000001"},
                {"type": "search", "q": "something"},
            ]
        },
        account,
    )
    checks.check("events are accepted", status == 200, f"{status} {body}")

    status, _, body = client.get("/api/v1/me", account)
    library = body.get("library", {}) if isinstance(body, dict) else {}
    checks.check("the like was kept", len(library.get("likes", [])) == 1, str(library.get("likes")))
    checks.check("the play was kept", len(library.get("history", [])) == 1, str(library.get("history")))
    checks.check("the search was kept", len(library.get("searches", [])) == 1, str(library.get("searches")))

    print("\nthe pictures")
    # A picture that is in the database and has been uploaded is answered with
    # the address of the image host, not with the bytes.
    if dsn:
        from src.core.pg import Database  # noqa: PLC0415

        database = Database(dsn, min_size=1, max_size=2)
        try:
            database.write_sync(
                lambda cursor: cursor.execute(
                    "INSERT INTO hosted_image(digest, url, content_type, bytes, uploaded_at) "
                    "VALUES (%s,%s,%s,%s,%s) ON CONFLICT(digest) DO NOTHING",
                    ("d" * 64, "https://i.ibb.co/parity.jpg", "image/jpeg", 10, 1),
                )
            )
            database.write_sync(
                lambda cursor: cursor.execute(
                    "INSERT INTO artwork(key, content_type, digest, bytes, updated_at) "
                    "VALUES (%s,%s,%s,%s,%s) ON CONFLICT(key) DO NOTHING",
                    ("t-p0000000000000001-md", "image/jpeg", "d" * 64, b"\x89504e47", 1),
                )
            )
        finally:
            database.close()
    status, headers, body = client.get_without_following("/api/v1/art/p0000000000000001?s=md")
    checks.check("a picture that was uploaded is a redirect", status == 302, str(status))
    checks.check(
        "the redirect names the image host",
        headers.get("location", "").startswith("https://i.ibb.co/"),
        headers.get("location", ""),
    )
    checks.check("the redirect may be kept for a year", "immutable" in headers.get("cache-control", ""), headers.get("cache-control", ""))
    status, headers, body = client.get("/api/v1/art/p0000000000000002?s=md")
    checks.check("a cover answers 200", status == 200, str(status))
    checks.check("a cover is an image", "image/" in headers.get("content-type", ""), headers.get("content-type", ""))
    checks.check("a cover may be kept", "max-age" in headers.get("cache-control", ""), headers.get("cache-control", ""))
    checks.check("a cover cannot be sniffed", headers.get("x-content-type-options") == "nosniff")
    status, headers, body = client.get("/api/v1/art/artist/q00000000000000?s=md")
    checks.check("an artist picture answers 200", status == 200, str(status))
    checks.check("an artist picture is an image", "image/" in headers.get("content-type", ""), headers.get("content-type", ""))
    status, _, body = client.get("/api/v1/art/u/00000000000000000000/not-a-real-payload")
    checks.check("a picture with a forged sign is not found", status == 404, str(status))
    checks.check("the error has the documented shape", isinstance(body, dict) and isinstance(body.get("error"), dict))
    status, _, body = client.get("/api/v1/playlists/9001", session)
    checks.check("a playlist this server does not have answers 404", status == 404, str(status))

    print("\nthe headers")
    status, headers, _ = client.get("/api/v1/healthz")
    checks.check("the answer says it is JSON", "application/json" in headers.get("content-type", ""), headers.get("content-type", ""))
    checks.check("the answer cannot be sniffed", headers.get("x-content-type-options") == "nosniff")
    checks.check("the answer cannot be framed", headers.get("x-frame-options") == "DENY")
    checks.check("the referrer is limited", "strict-origin" in headers.get("referrer-policy", ""))
    checks.check("the microphone is the only thing allowed", "microphone=(self)" in headers.get("permissions-policy", ""))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", default=os.path.join(ROOT, "target", "release", "auralis"))
    arguments = parser.parse_args()
    raise SystemExit(run(arguments.binary))
