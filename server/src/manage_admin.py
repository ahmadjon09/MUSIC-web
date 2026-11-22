"""Promote an existing, verified-by-the-operator account. Run on the API host."""
import argparse
import time

from .core.config import get_settings
from .core.db import Database


def main():
    parser = argparse.ArgumentParser(description="Grant admin access to an existing account on this server.")
    parser.add_argument("email", help="Existing account email; no password or token needed")
    args = parser.parse_args()
    db = Database(get_settings().database_path)
    now = int(time.time())
    def promote(c):
        user = c.execute("SELECT id FROM users WHERE email=?", (args.email.strip().lower(),)).fetchone()
        if not user:
            raise SystemExit("Account not found. Register normally, verify ownership, then run this command again.")
        c.execute("INSERT INTO account_access(user_id,role,banned,reason,updated_at) VALUES (?,'admin',0,'',?) "
                  "ON CONFLICT(user_id) DO UPDATE SET role='admin',banned=0,reason='',updated_at=excluded.updated_at", (user["id"], now))
        c.execute("INSERT INTO admin_audit(actor_id,target_id,action,at) VALUES ('operator',?,'promote',?)", (user["id"], now))
        c.execute("INSERT INTO mirror_outbox(kind,key,created_at) VALUES ('documents',?,?) ON CONFLICT(kind,key) DO UPDATE SET created_at=excluded.created_at", (user["id"], now))
    try:
        db.write_sync(promote)
    finally:
        db.close()
    print("Administrator access granted. Sign in again or refresh your profile.")


if __name__ == "__main__":
    main()
