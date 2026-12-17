"""Install/probe the reviewed notification setup, keeping secrets out of arguments and logs."""

import base64
import json
import logging
import os
import secrets
import subprocess
import sys
from pathlib import Path

from alembic import command
from alembic.config import Config
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session

from gym_tracker.models import NotificationSettings

ROOT = Path(__file__).resolve().parents[1]
EDGE = "https://nlgxifjlhxxnwibtyrzr.supabase.co/functions/v1/gym-rest-alerts"
STAGE = "start"


def probe(settings):
    # Windows PowerShell uses this user's system certificate store. Secrets travel
    # through private child stdin, never its command line or console output.
    script = """
$ErrorActionPreference='Stop'
$privateRequest=[Console]::In.ReadToEnd() | ConvertFrom-Json
$result=Invoke-RestMethod -Method Post -Uri $privateRequest.uri -Headers @{'x-gym-notify-key'=$privateRequest.token} -ContentType 'application/json' -Body '{"probe":true}' -TimeoutSec 30
$result | ConvertTo-Json -Compress
"""
    result = subprocess.run(
        ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script],
        input=json.dumps({"uri": settings.edge_url, "token": settings.dispatch_secret}),
        capture_output=True,
        text=True,
        check=True,
        timeout=40,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    if not json.loads(result.stdout).get("configured"):
        raise RuntimeError("Notification probe failed")


def main():
    global STAGE
    logging.disable(logging.CRITICAL)
    action = sys.argv[1]
    if action not in {"prepare", "probe", "activate", "check"}:
        raise ValueError("Unknown action")
    url = make_url(os.environ["GYM_DATABASE_URL"]).set(drivername="postgresql+psycopg")
    if not url.host or not url.host.endswith(".supabase.com"):
        raise ValueError("Expected the configured Supabase session pooler")
    url = url.update_query_dict({"sslmode": "require"})
    engine = create_engine(url, echo=False)
    if action == "prepare":
        STAGE = "migration"
        os.environ["DATABASE_URL"] = url.render_as_string(hide_password=False)
        os.chdir(ROOT / "backend")
        command.upgrade(Config("alembic.ini"), "head")
        STAGE = "key-configuration"
        with Session(engine) as session, session.begin():
            settings = session.get(NotificationSettings, 1)
            if settings is None:
                key = ec.generate_private_key(ec.SECP256R1())

                def encode(value):
                    return base64.urlsafe_b64encode(value).decode().rstrip("=")

                settings = NotificationSettings(
                    id=1,
                    public_key=encode(
                        key.public_key().public_bytes(
                            serialization.Encoding.X962,
                            serialization.PublicFormat.UncompressedPoint,
                        )
                    ),
                    private_key=encode(
                        key.private_numbers().private_value.to_bytes(32, "big")
                    ),
                    dispatch_secret=secrets.token_urlsafe(32),
                    edge_url=EDGE,
                    ready=False,
                )
                session.add(settings)
            elif settings.edge_url != EDGE:
                raise RuntimeError(
                    "Existing configuration points to another notification worker"
                )
            recovery = ROOT / ".planner/rest-notifications-keys.json"
            if not recovery.exists():
                recovery.write_text(
                    json.dumps(
                        {
                            "public_key": settings.public_key,
                            "private_key": settings.private_key,
                            "dispatch_secret": settings.dispatch_secret,
                        },
                        indent=2,
                    ),
                    encoding="utf-8",
                )
        with engine.begin() as connection:
            STAGE = "scheduler"
            connection.execute(
                text(
                    (ROOT / "deployment/gym/rest-notifications.sql").read_text(
                        encoding="utf-8"
                    )
                )
            )
    with Session(engine) as session:
        settings = session.get(NotificationSettings, 1)
        if settings is None:
            raise RuntimeError("Prepare notifications first")
        if action in {"probe", "activate"}:
            STAGE = "probe"
            probe(settings)
        if action == "activate":
            settings.ready = True
            session.commit()
        security = session.execute(
            text("""
select count(*)=3 and bool_and(c.relrowsecurity) from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname='public' and c.relname in ('notification_settings','push_subscriptions','rest_reminders')
""")
        ).scalar_one()
        result = {
            "action": action,
            "configured": True,
            "ready": settings.ready,
            "newTablesRls": bool(security),
        }
        if not security:
            raise RuntimeError("Notification tables require RLS")
        (ROOT / ".planner/rest-notifications-status.json").write_text(
            json.dumps(result, indent=2), encoding="utf-8"
        )
        print(json.dumps(result))
    engine.dispose()


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(
            json.dumps(
                {
                    "stage": STAGE,
                    "error": type(error).__name__,
                    "sqlstate": getattr(getattr(error, "orig", None), "sqlstate", None),
                }
            )
        )
        raise SystemExit(
            "Notification setup not completed; private values were not displayed."
        ) from None
