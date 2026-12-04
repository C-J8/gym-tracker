"""Restore a local encrypted backup inside an isolated, temporary PostgreSQL."""

import json
import os
import subprocess
import sys
import time
import uuid
from datetime import UTC, datetime
from pathlib import Path

from cryptography.fernet import Fernet

from gym_tracker.models import Base

ROOT = Path(__file__).resolve().parents[1]


def main() -> None:
    files = sorted((ROOT / "local_backups/cloud").glob("*.dump.fernet"))
    source = (
        Path(sys.argv[1]).resolve()
        if len(sys.argv) > 1
        else files[-1]
        if files
        else None
    )
    if source is None:
        raise SystemExit("Nenhum backup local encontrado.")
    cipher = Fernet((ROOT / ".planner/cloud-backup.key").read_bytes().strip())
    payload = cipher.decrypt(source.read_bytes())
    if not payload.startswith(b"PGDMP"):
        raise SystemExit("Arquivo PostgreSQL invalido.")
    name = "academia-backup-verify-" + uuid.uuid4().hex
    created = False

    def run(args, **kwargs):
        return subprocess.run(
            ["docker", *args],
            capture_output=True,
            check=True,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
            timeout=120,
            **kwargs,
        )

    def owned() -> bool:
        info = json.loads(run(["inspect", name]).stdout)[0]
        return (
            info["Config"]["Labels"].get("academia.backup.verify") == "true"
            and info["HostConfig"]["NetworkMode"] == "none"
            and not info["HostConfig"].get("PortBindings")
            and all(mount["Type"] == "tmpfs" for mount in info["Mounts"])
        )

    try:
        run(
            [
                "run",
                "--rm",
                "--detach",
                "--name",
                name,
                "--network",
                "none",
                "--tmpfs",
                "/var/lib/postgresql/data:rw",
                "--label",
                "academia.backup.verify=true",
                "-e",
                "POSTGRES_HOST_AUTH_METHOD=trust",
                "-e",
                "POSTGRES_USER=backup_test",
                "-e",
                "POSTGRES_DB=academia_restore_test",
                "postgres:17-alpine",
            ]
        )
        created = True
        if not owned():
            raise RuntimeError("Unexpected restore target")
        for _ in range(60):
            try:
                run(
                    [
                        "exec",
                        name,
                        "pg_isready",
                        "-h",
                        "127.0.0.1",
                        "-U",
                        "backup_test",
                        "-d",
                        "academia_restore_test",
                    ]
                )
                break
            except subprocess.CalledProcessError:
                time.sleep(0.25)
        else:
            raise RuntimeError("Restore target did not start")
        run(
            [
                "exec",
                "-i",
                name,
                "pg_restore",
                "-h",
                "127.0.0.1",
                "-U",
                "backup_test",
                "-d",
                "academia_restore_test",
                "--clean",
                "--if-exists",
                "--no-owner",
                "--no-acl",
                "--single-transaction",
                "--exit-on-error",
            ],
            input=payload,
        )

        def query(sql: str) -> str:
            return (
                run(
                    [
                        "exec",
                        name,
                        "psql",
                        "-h",
                        "127.0.0.1",
                        "-U",
                        "backup_test",
                        "-d",
                        "academia_restore_test",
                        "-At",
                        "-v",
                        "ON_ERROR_STOP=1",
                        "-c",
                        sql,
                    ]
                )
                .stdout.decode()
                .strip()
            )

        names = query(
            "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename"
        ).splitlines()
        if not set(Base.metadata.tables).issubset(names):
            raise RuntimeError("Application tables missing")
        counts = {
            table: int(
                query('SELECT count(*) FROM public."' + table.replace('"', '""') + '"')
            )
            for table in names
        }
        version = query("SELECT version_num FROM public.alembic_version")
        result = {
            "verified": True,
            "verifiedAt": datetime.now(UTC).isoformat(),
            "schemaVersion": version,
            "tableCount": len(names),
            "rows": sum(counts.values()),
            "tableCounts": counts,
            "isolatedTarget": True,
            "plaintextDumpWritten": False,
        }
        source.with_suffix(source.suffix + ".verified.json").write_text(
            json.dumps(result, indent=2), encoding="utf-8"
        )
        print(
            json.dumps(
                {
                    key: result[key]
                    for key in [
                        "verified",
                        "schemaVersion",
                        "tableCount",
                        "rows",
                        "isolatedTarget",
                    ]
                }
            )
        )
    finally:
        if created and owned():
            run(["stop", name])


if __name__ == "__main__":
    try:
        main()
    except Exception:
        raise SystemExit(
            "Verificacao nao concluida; nenhum banco existente foi alterado e dados privados nao foram exibidos."
        ) from None
