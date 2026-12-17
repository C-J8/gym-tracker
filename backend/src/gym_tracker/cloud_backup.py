"""Encrypted cloud exports; never place a database URI in process arguments."""

import argparse
import hashlib
import json
import os
import subprocess
from datetime import UTC, datetime
from pathlib import Path

from cryptography.fernet import Fernet
from sqlalchemy.engine import make_url


def backup_environment(database: str) -> dict[str, str]:
    url = make_url(database)
    if (
        url.get_backend_name() != "postgresql"
        or not url.host
        or not url.database
        or not url.username
        or not url.password
        or url.query.get("sslmode", "require") not in {"require", "verify-full"}
        or set(url.query) - {"sslmode"}
    ):
        raise ValueError("Configure GYM_DATABASE_URL com PostgreSQL e sslmode=require.")
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith("PG")}
    env.update(
        PGHOST=url.host,
        PGPORT=str(url.port or 5432),
        PGDATABASE=url.database,
        PGUSER=url.username,
        PGPASSWORD=url.password,
        PGSSLMODE=url.query.get("sslmode", "require"),
    )
    return env


def encrypted_backup(directory: Path, *, docker: bool = False) -> Path:
    cipher = Fernet(os.environ.get("GYM_BACKUP_KEY", "").encode())
    env = backup_environment(os.environ.get("GYM_DATABASE_URL", ""))
    command = ["pg_dump", "-Fc", "--schema=public", "--schema=gym_private", "--no-owner", "--no-acl"]
    if docker:
        command = [
            "docker",
            "run",
            "--rm",
            *sum(
                (["-e", name] for name in ["PGHOST", "PGPORT", "PGDATABASE", "PGUSER", "PGPASSWORD", "PGSSLMODE"]), []
            ),
            "postgres:17-alpine",
            *command,
        ]
    result = subprocess.run(command, env=env, capture_output=True, timeout=300, check=True)
    if not result.stdout.startswith(b"PGDMP"):
        raise ValueError("O servidor não produziu um arquivo PostgreSQL válido.")
    encrypted = cipher.encrypt(result.stdout)
    directory.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%S%fZ")
    destination = directory / f"academia-{stamp}.dump.fernet"
    with destination.open("xb") as output:
        output.write(encrypted)
    destination.with_suffix(destination.suffix + ".json").write_text(
        json.dumps(
            {
                "createdAt": datetime.now(UTC).isoformat(),
                "schema": "public",
                "schemas": ["public", "gym_private"],
                "format": "pg_dump-custom+fernet",
                "bytes": len(encrypted),
                "sha256": hashlib.sha256(encrypted).hexdigest(),
            },
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    return destination


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--directory", type=Path, default=Path("../local_backups/cloud"))
    parser.add_argument("--docker", action="store_true")
    parser.add_argument("--decrypt", type=Path)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    try:
        if args.decrypt:
            if args.output is None:
                raise ValueError("Informe --output para um novo arquivo local.")
            plain = Fernet(os.environ.get("GYM_BACKUP_KEY", "").encode()).decrypt(args.decrypt.read_bytes())
            with args.output.open("xb") as output:
                output.write(plain)
            print("Backup descriptografado em arquivo novo; restauração não executada.")
        else:
            destination = encrypted_backup(args.directory, docker=args.docker)
            print(f"Backup criptografado criado: {destination.name}")
    except Exception:
        raise SystemExit(
            "Backup não concluído. Confira os secrets, a conectividade e pg_dump 17; credenciais não foram exibidas."
        ) from None


if __name__ == "__main__":
    main()
