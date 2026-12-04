import uuid
from datetime import date

from fastapi.testclient import TestClient
from sqlalchemy import func, select

from gym_tracker.api import create_app
from gym_tracker.models import ScheduleCopy, ScheduledDay, User, Workout
from gym_tracker.repositories.catalog import get_or_create_exercise, get_or_create_variant
from gym_tracker.services.accounts import provision_account
from gym_tracker.services.schedule import save_day
from gym_tracker.services.workouts import RoutineContent, save_routine, save_workout, start_workout, transition_workout


def login(client, name="pessoa"):
    response = client.post("/auth/login", json={"login": name, "password": "senha apenas de teste"})
    assert response.status_code == 200
    return {"Authorization": f"Bearer {response.json()['access_token']}"}


def routine(session, person, *, cardio=False):
    exercise = get_or_create_exercise(session, "Cardio QA" if cardio else "Força QA", "Cardio" if cardio else "Pernas")
    variant = get_or_create_variant(session, exercise, "Máquina", "total")
    variant.tracking = "cardio" if cardio else "strength"
    content = RoutineContent(
        name=exercise.canonical_name,
        exercises=[
            {"variant_id": variant.id, "sets": [{"seconds": 1200}] if cardio else [{"weight_kg": 30, "reps": 10}]}
        ],
    )
    return save_routine(session, person, uuid.uuid4(), content)


def plan(session, person, day, kind="rest", reference=None):
    return save_day(session, person, uuid.uuid4(), date.fromisoformat(day), kind, reference, "Nota da origem", 0)


def test_copy_selected_days_preserves_history_ownership_and_safe_response_retries(session, user):
    friend = User(display_name="Amiga")
    session.add(friend)
    session.flush()
    for person, name in ((user, "pessoa"), (friend, "amiga")):
        provision_account(session, person.id, name, "senha apenas de teste")
    reference = routine(session, user.id)
    monday = plan(session, user.id, "2026-11-30", "routine", reference.id)
    tuesday = plan(session, user.id, "2026-12-01", "cardio")
    plan(session, user.id, "2026-12-02")
    occupied = plan(session, user.id, "2026-12-07")
    keep = plan(session, user.id, "2026-12-09", "routine", reference.id)
    workout = start_workout(session, user.id, uuid.uuid4(), date(2026, 12, 7), reference.id)
    save_workout(session, user.id, workout.id, RoutineContent.model_validate(reference.content), 1)
    transition_workout(session, user.id, workout.id, "completed")
    before = (workout.id, workout.workout_date, workout.revision, workout.sets[0].id, workout.sets[0].weight_kg)
    body = {
        "id": str(uuid.uuid4()),
        "source_week": "2026-11-30",
        "destination_week": "2026-12-07",
        "days": [
            {
                "source_id": str(monday.id),
                "source_revision": 1,
                "destination_id": str(occupied.id),
                "destination_revision": 1,
            },
            {"source_id": str(tuesday.id), "source_revision": 1, "destination_revision": 0},
        ],
    }
    session.commit()
    with TestClient(create_app(engine=session.get_bind())) as client:
        owner, other = login(client), login(client, "amiga")
        assert client.post("/schedule/copy-week", json=body).status_code == 401
        assert (
            client.post("/schedule/copy-week", json={**body, "user_id": str(friend.id)}, headers=owner).status_code
            == 422
        )
        assert client.post("/schedule/copy-week", json=body, headers=other).status_code == 404
        result = client.post("/schedule/copy-week", json=body, headers=owner)
        assert result.status_code == 200, result.text
        receipt = result.json()
        assert receipt["copied_count"] == 2
        assert receipt["days"][0]["id"] == str(occupied.id) and receipt["days"][0]["revision"] == 2
        assert receipt["days"][1]["id"] != str(tuesday.id) and receipt["days"][1]["day"] == "2026-12-08"
        assert receipt["days"][1]["kind"] == "cardio"
        assert client.post("/schedule/copy-week", json=body, headers=owner).json() == receipt
        changed = {"revision": 2, "day": "2026-12-07", "kind": "rest", "notes": "Editado depois da cópia"}
        assert client.put(f"/schedule/{occupied.id}", json=changed, headers=owner).status_code == 200
        assert client.post("/schedule/copy-week", json=body, headers=owner).json() == receipt
        current = client.get(f"/schedule/{occupied.id}", headers=owner).json()
        assert current["revision"] == 3 and current["notes"] == changed["notes"]
        assert (
            client.post(
                "/schedule/copy-week", json={**body, "destination_week": "2026-12-14"}, headers=owner
            ).status_code
            == 409
        )
        assert client.post("/schedule/copy-week", json=body, headers=other).status_code == 404
        assert client.get(f"/schedule/{monday.id}", headers=owner).json()["revision"] == 1
        assert client.get(f"/schedule/{keep.id}", headers=owner).json()["revision"] == 1
        assert client.get("/schedule/week/2026-12-07", headers=other).json()["days"] == []
    session.expire_all()
    saved = session.get(Workout, before[0])
    assert (saved.id, saved.workout_date, saved.revision, saved.sets[0].id, saved.sets[0].weight_kg) == before
    assert session.scalar(select(func.count()).select_from(Workout)) == 1
    assert session.scalar(select(func.count()).select_from(ScheduleCopy)) == 1


def test_stale_source_or_destination_rejects_entire_copy_without_partial_changes(session, user):
    provision_account(session, user.id, "pessoa", "senha apenas de teste")
    first = plan(session, user.id, "2026-11-30")
    second = plan(session, user.id, "2026-12-01")
    occupied = plan(session, user.id, "2026-12-08")
    session.commit()
    choices = [
        {"source_id": str(first.id), "source_revision": 1, "destination_revision": 0},
        {
            "source_id": str(second.id),
            "source_revision": 1,
            "destination_id": str(occupied.id),
            "destination_revision": 1,
        },
    ]
    body = {"id": str(uuid.uuid4()), "source_week": "2026-11-30", "destination_week": "2026-12-07", "days": choices}
    with TestClient(create_app(engine=session.get_bind())) as client:
        owner = login(client)
        assert (
            client.put(
                f"/schedule/{occupied.id}", json={"revision": 1, "day": "2026-12-08", "kind": "cardio"}, headers=owner
            ).status_code
            == 200
        )
        assert client.post("/schedule/copy-week", json=body, headers=owner).status_code == 409
        assert [day["day"] for day in client.get("/schedule/week/2026-12-07", headers=owner).json()["days"]] == [
            "2026-12-08"
        ]
        for override in (
            {"destination_week": "2026-11-30"},
            {"source_week": "2026-12-01"},
            {"days": [choices[0], choices[0]]},
            {"days": []},
        ):
            assert client.post("/schedule/copy-week", json={**body, **override}, headers=owner).status_code == 422
        choices[1]["destination_revision"] = 2
        assert (
            client.put(
                f"/schedule/{second.id}", json={"revision": 1, "day": "2026-12-01", "kind": "cardio"}, headers=owner
            ).status_code
            == 200
        )
        assert client.post("/schedule/copy-week", json=body, headers=owner).status_code == 409
        assert len(client.get("/schedule/week/2026-12-07", headers=owner).json()["days"]) == 1
    session.expire_all()
    assert session.scalar(select(func.count()).select_from(ScheduleCopy)) == 0


def test_invalid_routine_during_copy_rolls_back_earlier_selected_days(session, user):
    provision_account(session, user.id, "pessoa", "senha apenas de teste")
    first = plan(session, user.id, "2026-11-30")
    cardio = routine(session, user.id, cardio=True)
    second = plan(session, user.id, "2026-12-01", "cardio", cardio.id)
    strength = routine(session, user.id)
    save_routine(session, user.id, cardio.id, RoutineContent.model_validate(strength.content), 1)
    session.commit()
    body = {
        "id": str(uuid.uuid4()),
        "source_week": "2026-11-30",
        "destination_week": "2026-12-07",
        "days": [
            {"source_id": str(row.id), "source_revision": 1, "destination_revision": 0} for row in (first, second)
        ],
    }
    with TestClient(create_app(engine=session.get_bind())) as client:
        owner = login(client)
        assert client.post("/schedule/copy-week", json=body, headers=owner).status_code == 422
        assert client.get("/schedule/week/2026-12-07", headers=owner).json()["days"] == []
    session.expire_all()
    assert session.scalar(select(func.count()).select_from(ScheduledDay)) == 2
    assert session.scalar(select(func.count()).select_from(ScheduleCopy)) == 0
