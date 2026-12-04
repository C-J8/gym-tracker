import hashlib
import uuid
from datetime import date

from fastapi.testclient import TestClient
from sqlalchemy import func, select

from gym_tracker.api import create_app
from gym_tracker.models import AccessSession, LoginAccount, User
from gym_tracker.repositories.catalog import get_or_create_exercise, get_or_create_variant
from gym_tracker.services.accounts import login, provision_account
from gym_tracker.services.workouts import RoutineContent, save_routine, save_workout, start_workout, transition_workout


def test_registration_creates_a_fresh_owner_and_cannot_claim_existing_history(session, user):
    provision_account(session, user.id, "pessoa", "senha antiga de teste")
    exercise = get_or_create_exercise(session, "Extensora", "Pernas")
    variant = get_or_create_variant(session, exercise, "Máquina", "total")
    content = RoutineContent(
        name="Ficha privada", exercises=[{"variant_id": variant.id, "sets": [{"reps": 10, "weight_kg": 30}]}]
    )
    routine = save_routine(session, user.id, uuid.uuid4(), content)
    workout = start_workout(session, user.id, uuid.uuid4(), date(2026, 11, 30), routine.id)
    save_workout(session, user.id, workout.id, content, 1)
    transition_workout(session, user.id, workout.id, "completed")
    old_workout, old_routine = str(workout.id), str(routine.id)
    session.commit()
    with TestClient(create_app(engine=session.get_bind())) as client:
        response = client.post(
            "/auth/register",
            json={"display_name": user.display_name, "login": "  NOVA.PESSOA ", "password": "Nova123!"},
        )
        assert response.status_code == 201
        token = response.json()["access_token"]
        headers = {"Authorization": f"Bearer {token}"}
        person = client.get("/me", headers=headers).json()
        assert person["id"] != str(user.id)
        assert person["display_name"] == user.display_name
        assert client.get("/routines", headers=headers).json() == []
        assert client.get("/workouts", headers=headers).json() == []
        assert client.get("/history", headers=headers).json() == []
        assert client.get(f"/workouts/{old_workout}", headers=headers).status_code == 404
        assert (
            client.put(
                f"/routines/{old_routine}",
                json={"revision": 1, "content": content.model_dump(mode="json")},
                headers=headers,
            ).status_code
            == 404
        )
        duplicate = client.post(
            "/auth/register",
            json={"display_name": "Outro nome", "login": "nova.pessoa", "password": "outra senha de teste"},
        )
        assert duplicate.status_code == 409
        assert "em uso" in duplicate.json()["detail"]
        assert client.post("/auth/login", json={"login": "NOVA.PESSOA", "password": "Nova123!"}).status_code == 200
        assert (
            client.post("/auth/login", json={"login": "pessoa", "password": "senha antiga de teste"}).status_code == 200
        )
        session.expire_all()
        assert session.scalar(select(func.count()).select_from(User)) == 2
        account = session.scalar(select(LoginAccount).where(LoginAccount.login == "nova.pessoa"))
        assert account.password_hash != "Nova123!"
        assert session.get(AccessSession, hashlib.sha256(token.encode()).hexdigest()).user_id == account.user_id


def test_registration_rejects_invalid_fields_and_never_echoes_passwords_or_leaves_people(session, user):
    provision_account(session, user.id, "pessoa", "senha antiga de teste")
    session.commit()
    with TestClient(create_app(engine=session.get_bind())) as client:
        valid = {"display_name": "Nova pessoa", "login": "nova", "password": "Nova123!"}
        cases = [
            {**valid, "password": "Sete12!"},
            {**valid, "display_name": "   "},
            {**valid, "login": "login com espaços"},
            {**valid, "user_id": str(user.id)},
            {**valid, "login": "pessoa"},
        ]
        for index, body in enumerate(cases):
            response = client.post("/auth/register", json=body)
            assert response.status_code == (409 if index == 4 else 422)
            assert body["password"] not in response.text
        session.expire_all()
        assert session.scalar(select(func.count()).select_from(User)) == 1
        assert session.scalar(select(func.count()).select_from(LoginAccount)) == 1
        assert login(session, "pessoa", "senha antiga de teste")


def test_signup_attempts_are_bounded_without_blocking_login(session, user):
    provision_account(session, user.id, "pessoa", "senha antiga de teste")
    session.commit()
    with TestClient(create_app(engine=session.get_bind())) as client:
        duplicate = {"display_name": "Nome", "login": "pessoa", "password": "outra senha de teste"}
        for _ in range(10):
            assert client.post("/auth/register", json=duplicate).status_code == 409
        limited = client.post("/auth/register", json=duplicate)
        assert limited.status_code == 429
        assert limited.headers["Retry-After"] == "60"
        assert (
            client.post("/auth/login", json={"login": "pessoa", "password": "senha antiga de teste"}).status_code == 200
        )
