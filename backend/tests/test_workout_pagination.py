import uuid
from datetime import UTC, date, datetime, timedelta

from fastapi.testclient import TestClient

from gym_tracker.api import create_app
from gym_tracker.models import Workout
from gym_tracker.services.accounts import provision_account


def test_workout_pages_reach_oldest_record_and_keep_new_insertions_out_of_later_pages(session, user):
    provision_account(session, user.id, "pagination", "senha apenas para testes")
    for index in range(201):
        session.add(
            Workout(
                id=uuid.uuid4(),
                user_id=user.id,
                source="app",
                status="completed",
                workout_date=date(2026, 12, 1),
                created_at=datetime(2026, 12, 1, tzinfo=UTC) + timedelta(seconds=index),
            )
        )
    session.commit()
    with TestClient(create_app(engine=session.get_bind())) as client:
        token = client.post("/auth/login", json={"login": "pagination", "password": "senha apenas para testes"}).json()[
            "access_token"
        ]
        headers = {"Authorization": f"Bearer {token}"}
        first = client.get("/workouts?limit=200", headers=headers)
        assert first.status_code == 200
        assert len(first.json()) == 200
        session.add(
            Workout(id=uuid.uuid4(), user_id=user.id, source="app", status="completed", workout_date=date(2026, 12, 2))
        )
        session.commit()
        second = client.get("/workouts", params={"limit": 200, "before": first.json()[-1]["id"]}, headers=headers)
        assert second.status_code == 200
        assert len(second.json()) == 1
        assert not {r["id"] for r in first.json()} & {r["id"] for r in second.json()}
        assert client.get("/workouts", params={"before": uuid.uuid4()}, headers=headers).status_code == 404
        assert client.get("/workouts?before=invalid", headers=headers).status_code == 422
