import uuid
from datetime import UTC, date, datetime

from fastapi.testclient import TestClient

from gym_tracker.api import create_app
from gym_tracker.models import User
from gym_tracker.repositories.catalog import get_or_create_exercise, get_or_create_variant
from gym_tracker.services.accounts import provision_account
from gym_tracker.services.workouts import RoutineContent, save_routine


def test_delayed_start_keeps_original_plan_time_and_owner_and_is_idempotent(session, user):
    other = User(display_name="Outra pessoa")
    session.add(other)
    session.flush()
    for person, name in ((user, "pessoa"), (other, "outra")):
        provision_account(session, person.id, name, "senha apenas de teste")
    exercise = get_or_create_exercise(session, "Extensora", "Pernas")
    variant = get_or_create_variant(session, exercise, "Máquina", "total")
    content = RoutineContent(
        name="Ficha original", exercises=[{"variant_id": variant.id, "sets": [{"reps": 10, "weight_kg": 30}]}]
    )
    routine = save_routine(session, user.id, uuid.uuid4(), content)
    save_routine(session, user.id, routine.id, content.model_copy(update={"name": "Ficha revisada"}), 1)
    session.commit()
    with TestClient(create_app(engine=session.get_bind())) as client:

        def headers(name):
            token = client.post("/auth/login", json={"login": name, "password": "senha apenas de teste"}).json()[
                "access_token"
            ]
            return {"Authorization": f"Bearer {token}"}

        owner, friend = headers("pessoa"), headers("outra")
        body = {
            "id": str(uuid.uuid4()),
            "workout_date": str(date(2026, 11, 25)),
            "routine_id": str(routine.id),
            "routine_revision": 1,
            "planned_content": content.model_dump(mode="json"),
            "started_at": datetime(2026, 11, 25, 10, tzinfo=UTC).isoformat(),
        }
        assert client.post("/workouts", json=body, headers=friend).status_code == 404
        assert client.post("/workouts", json={**body, "routine_revision": 99}, headers=owner).status_code == 409
        response = client.post("/workouts", json=body, headers=owner)
        assert response.status_code == 200
        saved = response.json()
        assert saved["routine_snapshot"]["revision"] == 1
        assert saved["routine_snapshot"]["content"]["name"] == "Ficha original"
        assert datetime.fromisoformat(saved["started_at"]) == datetime.fromisoformat(body["started_at"])
        assert saved["sets"] == []
        assert client.post("/workouts", json=body, headers=owner).json()["id"] == saved["id"]
        assert len(client.get("/workouts", headers=owner).json()) == 1
        assert client.get("/me", headers=owner).json()["session_expires_at"]
