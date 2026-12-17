import hashlib
import json
import subprocess

import pytest
from cryptography.fernet import Fernet, InvalidToken

from gym_tracker.cloud_backup import backup_environment, encrypted_backup


def test_cloud_dump_is_encrypted_before_persisting_and_credentials_stay_out_of_arguments(tmp_path, monkeypatch):
    key = Fernet.generate_key()
    monkeypatch.setenv("GYM_BACKUP_KEY", key.decode())
    monkeypatch.setenv(
        "GYM_DATABASE_URL", "postgresql://example:private%40password@pooler.example:5432/postgres?sslmode=require"
    )
    calls = []

    def dump(command, **kwargs):
        calls.append((command, kwargs))
        return subprocess.CompletedProcess(command, 0, stdout=b"PGDMP\x00synthetic", stderr=b"")

    monkeypatch.setattr(subprocess, "run", dump)
    result = encrypted_backup(tmp_path, docker=True)
    encrypted = result.read_bytes()
    assert Fernet(key).decrypt(encrypted) == b"PGDMP\x00synthetic"
    arguments = " ".join(calls[0][0])
    assert "private@password" not in arguments
    assert "private%40password" not in arguments
    assert "postgresql://" not in arguments
    assert calls[0][1]["env"]["PGPASSWORD"] == "private@password"
    metadata = json.loads(result.with_suffix(result.suffix + ".json").read_text())
    assert metadata["sha256"] == hashlib.sha256(encrypted).hexdigest()
    assert metadata["schemas"] == ["public", "gym_private"]
    assert not list(tmp_path.glob("*.dump"))
    with pytest.raises(InvalidToken):
        Fernet(Fernet.generate_key()).decrypt(encrypted)


@pytest.mark.parametrize(
    "url",
    [
        "postgresql://example:password@pooler.example/postgres?sslmode=disable",
        "postgresql://example:password@pooler.example/postgres?sslmode=require&host=other.example",
    ],
)
def test_cloud_backup_requires_tls_and_refuses_connection_overrides(url):
    with pytest.raises(ValueError, match="sslmode"):
        backup_environment(url)


def test_cloud_backup_enforces_tls_when_the_uri_omits_sslmode():
    assert backup_environment("postgresql://example:password@pooler.example/postgres")["PGSSLMODE"] == "require"
