import base64
import uuid
from datetime import UTC, date, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from gym_tracker.api import create_app
from gym_tracker.models import NotificationSettings, RestReminder, User, Workout
from gym_tracker.services.accounts import provision_account


def subscription(endpoint="https://fcm.googleapis.com/fcm/send/synthetic-test"):
    def encode(value):
        return base64.urlsafe_b64encode(value).decode().rstrip("=")

    return {"endpoint": endpoint, "p256dh": encode(b"\x04" + bytes(64)), "auth": encode(bytes(16))}


@pytest.fixture
def device(session, user):
    other = User(display_name="Outra pessoa")
    session.add(other)
    session.flush()
    for person, name in ((user, "avisos"), (other, "outra")):
        provision_account(session, person.id, name, "senha apenas de teste")
    session.add(
        NotificationSettings(
            id=1,
            public_key="public-only",
            private_key="private-never-returned",
            dispatch_secret="dispatch-never-returned",
            edge_url="https://example.invalid/edge",
            ready=True,
        )
    )
    workout = Workout(
        user_id=user.id,
        workout_date=date.today(),
        source="app",
        status="in_progress",
        content={"name": "Treino", "exercises": []},
    )
    session.add(workout)
    session.commit()
    with TestClient(create_app(engine=session.get_bind())) as client:

        def login(name):
            token = client.post("/auth/login", json={"login": name, "password": "senha apenas de teste"}).json()[
                "access_token"
            ]
            return {"Authorization": f"Bearer {token}"}

        yield client, login("avisos"), login("outra"), str(uuid.uuid4()), str(workout.id)


def test_notification_configuration_requires_auth_and_exposes_only_public_key(device):
    client, owner, _, _, _ = device
    assert client.get("/notifications/config").status_code == 401
    result = client.get("/notifications/config", headers=owner)
    assert result.json() == {"available": True, "public_key": "public-only"}
    assert "private-never" not in result.text and "dispatch-never" not in result.text


def test_rest_reminders_are_owned_idempotent_and_cannot_be_reinstated_by_late_requests(device, session):
    client, owner, other, cid, wid = device
    assert client.put(f"/notifications/subscriptions/{cid}", headers=owner, json=subscription()).status_code == 200
    body = {
        "id": str(uuid.uuid4()),
        "generation": 10,
        "workout_id": wid,
        "rest_until": (datetime.now(UTC) + timedelta(seconds=90)).isoformat(),
    }
    assert client.put(f"/notifications/rest/{cid}", headers=other, json=body).status_code == 404
    for _ in range(2):
        assert client.put(f"/notifications/rest/{cid}", headers=owner, json=body).status_code == 204
    assert len(session.scalars(select(RestReminder)).all()) == 1
    cancel = {"id": str(uuid.uuid4()), "generation": 11, "rest_until": None}
    assert client.put(f"/notifications/rest/{cid}", headers=owner, json=cancel).status_code == 204
    assert client.put(f"/notifications/rest/{cid}", headers=owner, json=body).status_code == 204
    session.expire_all()
    reminder = session.scalar(select(RestReminder))
    assert reminder.cancelled and reminder.generation == 11 and reminder.rest_until is None
    assert client.delete(f"/notifications/subscriptions/{cid}", headers=other).status_code == 404
    assert client.delete(f"/notifications/subscriptions/{cid}", headers=owner).status_code == 204
    assert session.scalar(select(RestReminder)) is None


@pytest.mark.parametrize(
    "endpoint",
    [
        "http://127.0.0.1/push",
        "https://localhost/push",
        "https://fcm.googleapis.com.attacker.test/push",
        "https://fcm.googleapis.com:1234/push",
        "https://example.invalid/push",
        "https://user:password@fcm.googleapis.com/push",
    ],
)
def test_subscription_refuses_arbitrary_network_targets(device, endpoint):
    client, owner, _, cid, _ = device
    assert (
        client.put(f"/notifications/subscriptions/{cid}", headers=owner, json=subscription(endpoint)).status_code == 422
    )


def test_timer_refuses_finished_workouts_and_unbounded_schedules(device, session):
    client, owner, _, cid, wid = device
    client.put(f"/notifications/subscriptions/{cid}", headers=owner, json=subscription())
    body = {
        "id": str(uuid.uuid4()),
        "generation": 1,
        "workout_id": wid,
        "rest_until": (datetime.now(UTC) + timedelta(hours=2)).isoformat(),
    }
    assert client.put(f"/notifications/rest/{cid}", headers=owner, json=body).status_code == 422
    workout = session.get(Workout, uuid.UUID(wid))
    workout.status = "completed"
    session.commit()
    body["rest_until"] = (datetime.now(UTC) + timedelta(seconds=90)).isoformat()
    assert client.put(f"/notifications/rest/{cid}", headers=owner, json=body).status_code == 404
