import sys
import uuid
from datetime import UTC, date, datetime, timedelta
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from gym_tracker import accounts as cli
from gym_tracker.api import create_app
from gym_tracker.models import Base, LoginAccount, User
from gym_tracker.repositories.catalog import get_or_create_exercise, get_or_create_variant
from gym_tracker.services import accounts
from gym_tracker.services.workouts import RoutineContent, save_routine, save_workout, start_workout, transition_workout

OLD = "senha antiga apenas para teste"
NEW = "Nova123!"  # Exactly eight characters, accepted by change and local reset.


def test_new_account_accepts_eight_characters_and_rejects_seven(session, user):
    with pytest.raises(ValueError, match="8 a 256"):
        accounts.provision_account(session, user.id, "pessoa", "Sete12!")
    accounts.provision_account(session, user.id, "pessoa", NEW)
    assert accounts.login(session, "pessoa", NEW)


def test_change_password_checks_owner_and_old_password_and_revokes_all_owner_sessions(session, user):
    other = User(display_name="Outra pessoa")
    session.add(other)
    session.flush()
    accounts.provision_account(session, user.id, "pessoa", OLD)
    accounts.provision_account(session, other.id, "outra", OLD)
    first, second = accounts.login(session, "pessoa", OLD), accounts.login(session, "pessoa", OLD)
    friend = accounts.login(session, "outra", OLD)
    session.commit()
    with TestClient(create_app(engine=session.get_bind())) as client:
        path = "/auth/password"
        headers = {"Authorization": f"Bearer {first}"}
        body = {"current_password": OLD, "new_password": NEW}
        assert client.post(path, json=body).status_code == 401
        assert client.post(path, json={**body, "user_id": str(other.id)}, headers=headers).status_code == 422
        assert client.post(path, json={**body, "new_password": "curta"}, headers=headers).status_code == 422
        response = client.post(path, json={**body, "current_password": "errada"}, headers=headers)
        assert response.status_code == 422
        assert OLD not in response.text and NEW not in response.text
        assert client.get("/me", headers=headers).status_code == 200
        session.expire_all()
        assert session.get(LoginAccount, user.id).failed_attempts == 1
        assert client.post(path, json=body, headers=headers).status_code == 204
        for token in (first, second):
            assert client.get("/me", headers={"Authorization": f"Bearer {token}"}).status_code == 401
        assert client.get("/me", headers={"Authorization": f"Bearer {friend}"}).status_code == 200
        assert client.post("/auth/login", json={"login": "pessoa", "password": OLD}).status_code == 401
        assert client.post("/auth/login", json={"login": "pessoa", "password": NEW}).status_code == 200
        assert client.post("/auth/password/reset", json={"login": "pessoa", "new_password": NEW}).status_code == 404


def test_local_reset_unlocks_account_preserves_history_and_keeps_other_accounts(session, user):
    other = User(display_name="Outra pessoa")
    session.add(other)
    session.flush()
    account = accounts.provision_account(session, user.id, "pessoa", OLD)
    other_account = accounts.provision_account(session, other.id, "outra", OLD)
    old_hash, other_hash = account.password_hash, other_account.password_hash
    old_token = accounts.login(session, "pessoa", OLD)
    other_token = accounts.login(session, "outra", OLD)
    exercise = get_or_create_exercise(session, "Extensora", "Pernas")
    variant = get_or_create_variant(session, exercise, "Máquina", "total")
    content = RoutineContent(
        name="Preservar", exercises=[{"variant_id": variant.id, "sets": [{"weight_kg": 30, "reps": 10}]}]
    )
    routine = save_routine(session, user.id, uuid.uuid4(), content)
    workout = start_workout(session, user.id, uuid.uuid4(), date(2026, 11, 25), routine.id)
    save_workout(session, user.id, workout.id, content, 1)
    transition_workout(session, user.id, workout.id, "completed")
    set_id, revision = workout.sets[0].id, workout.revision
    account.failed_attempts = 5
    account.locked_until = datetime.now(UTC) + timedelta(minutes=5)
    accounts.reset_password(session, user.id, NEW)
    session.commit()
    assert account.password_hash != old_hash and NEW not in account.password_hash
    assert account.failed_attempts == 0 and account.locked_until is None
    assert other_account.password_hash == other_hash
    assert accounts.authenticate(session, other_token) == other.id
    with pytest.raises(accounts.Unauthorized):
        accounts.authenticate(session, old_token)
    assert accounts.authenticate(session, accounts.login(session, "pessoa", NEW)) == user.id
    assert workout.revision == revision and workout.sets[0].id == set_id
    assert workout.content == content.model_dump(mode="json")
    assert routine.content == content.model_dump(mode="json")


def test_password_change_recheck_is_limited_and_does_not_destroy_valid_session(session, user):
    account = accounts.provision_account(session, user.id, "pessoa", OLD)
    token = accounts.login(session, "pessoa", OLD)
    session.commit()
    headers = {"Authorization": f"Bearer {token}"}
    with TestClient(create_app(engine=session.get_bind())) as client:
        for _ in range(5):
            assert (
                client.post(
                    "/auth/password", headers=headers, json={"current_password": "errada", "new_password": NEW}
                ).status_code
                == 422
            )
        assert (
            client.post(
                "/auth/password", headers=headers, json={"current_password": OLD, "new_password": NEW}
            ).status_code
            == 422
        )
        assert client.get("/me", headers=headers).status_code == 200
    session.expire_all()
    assert account.failed_attempts == 5


@pytest.fixture
def cli_database(tmp_path, monkeypatch):
    url = f"sqlite:///{(tmp_path / 'accounts.sqlite').as_posix()}"
    engine = create_engine(url)
    Base.metadata.create_all(engine)
    with Session(engine) as session, session.begin():
        user = User(display_name="Pessoa local")
        session.add(user)
        session.flush()
        accounts.provision_account(session, user.id, "local", OLD)
    monkeypatch.setattr(cli, "get_settings", lambda: SimpleNamespace(database_url=url))
    yield engine
    engine.dispose()


def test_cli_reset_uses_hidden_prompts_and_never_prints_password(cli_database, monkeypatch, capsys):
    monkeypatch.setattr(sys, "argv", ["accounts", "--reset-password"])
    passwords = iter((NEW, NEW))
    monkeypatch.setattr(cli, "getpass", lambda _prompt: next(passwords))
    cli.main()
    with Session(cli_database) as session:
        assert accounts.login(session, "local", NEW)
        with pytest.raises(accounts.Unauthorized):
            accounts.login(session, "local", OLD)
    output = capsys.readouterr()
    assert NEW not in output.out and NEW not in output.err


@pytest.mark.parametrize("confirmation", ["outra senha de teste", "curta"])
def test_cli_mismatch_or_short_password_does_not_change_account(cli_database, monkeypatch, confirmation):
    monkeypatch.setattr(sys, "argv", ["accounts", "--reset-password"])
    passwords = iter((NEW if confirmation != "curta" else "curta", confirmation))
    monkeypatch.setattr(cli, "getpass", lambda _prompt: next(passwords))
    with pytest.raises(SystemExit):
        cli.main()
    with Session(cli_database) as session:
        assert accounts.login(session, "local", OLD)


def test_cli_multiple_accounts_requires_explicit_login_selection(cli_database, monkeypatch):
    with Session(cli_database) as session, session.begin():
        other = User(display_name="Outra")
        session.add(other)
        session.flush()
        accounts.provision_account(session, other.id, "outra", OLD)
    monkeypatch.setattr(sys, "argv", ["accounts", "--reset-password", "--login", "outra"])
    monkeypatch.setattr(cli, "getpass", lambda _prompt: NEW)
    cli.main()
    with Session(cli_database) as session:
        assert accounts.login(session, "local", OLD)
        assert accounts.login(session, "outra", NEW)
        assert session.scalar(select(LoginAccount).where(LoginAccount.login == "local"))
