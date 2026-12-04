import uuid
from datetime import date

from fastapi.testclient import TestClient
from sqlalchemy import func, select

from gym_tracker.api import create_app
from gym_tracker.models import ScheduledDay, User, Workout
from gym_tracker.repositories.catalog import get_or_create_exercise, get_or_create_variant
from gym_tracker.services.accounts import provision_account
from gym_tracker.services.workouts import RoutineContent, save_routine, save_workout, start_workout, transition_workout


def login(client, name):
    response = client.post("/auth/login", json={"login": name, "password": "senha apenas de teste"})
    assert response.status_code == 200
    return {"Authorization": f"Bearer {response.json()['access_token']}"}


def routine(session, person, name="Força", tracking="strength"):
    exercise = get_or_create_exercise(session, name, "Cardio" if tracking == "cardio" else "Pernas")
    variant = get_or_create_variant(session, exercise, "Máquina", "total")
    variant.tracking = tracking
    content = RoutineContent(
        name=name,
        exercises=[
            {
                "variant_id": variant.id,
                "sets": [
                    {"seconds": 1200} if tracking == "cardio" else {"weight_kg": 30, "reps": 10},
                ],
            }
        ],
    )
    return save_routine(session, person.id, uuid.uuid4(), content)


def test_schedule_is_private_revision_checked_and_replanning_never_changes_history(session, user):
    friend = User(display_name="Outra pessoa")
    session.add(friend)
    session.flush()
    for person, name in ((user, "pessoa"), (friend, "outra")):
        provision_account(session, person.id, name, "senha apenas de teste")
    plan = routine(session, user)
    private = routine(session, friend, name="Privada")
    workout = start_workout(session, user.id, uuid.uuid4(), date(2026, 12, 1), plan.id)
    save_workout(session, user.id, workout.id, RoutineContent.model_validate(plan.content), 1)
    transition_workout(session, user.id, workout.id, "completed")
    before = (workout.id, workout.workout_date, workout.revision, workout.sets[0].id, workout.sets[0].weight_kg)
    session.commit()
    identifier = str(uuid.uuid4())
    path = f"/schedule/{identifier}"
    body = {"revision": 0, "day": "2026-12-01", "kind": "routine", "routine_id": str(plan.id), "notes": "Superior A"}
    with TestClient(create_app(engine=session.get_bind())) as client:
        owner, other = login(client, "pessoa"), login(client, "outra")
        assert client.get("/schedule/week/2026-11-30").status_code == 401
        assert client.put(path, json=body).status_code == 401
        assert client.put(path, json={**body, "user_id": str(friend.id)}, headers=owner).status_code == 422
        assert client.put(path, json={**body, "routine_id": str(private.id)}, headers=owner).status_code == 404
        assert client.put(path, json={**body, "routine_id": None}, headers=owner).status_code == 422
        assert client.put(path, json={**body, "kind": "rest"}, headers=owner).status_code == 422
        assert client.put(path, json={**body, "kind": "cardio"}, headers=owner).status_code == 422
        created = client.put(path, json=body, headers=owner)
        assert created.status_code == 200, created.text
        row = created.json()
        assert row["revision"] == 1
        assert "user_id" not in row
        assert client.put(path, json=body, headers=owner).status_code == 409
        assert client.get(path, headers=other).status_code == 404
        assert client.put(path, json=body, headers=other).status_code == 404
        assert client.request("DELETE", path, json={"revision": 1}, headers=other).status_code == 404
        assert client.put(f"/schedule/{uuid.uuid4()}", json=body, headers=owner).status_code == 409
        # The other account has an independent calendar, including the same date.
        own = {"revision": 0, "day": "2026-12-01", "kind": "rest"}
        assert client.put(f"/schedule/{uuid.uuid4()}", json=own, headers=other).status_code == 200
        week = client.get("/schedule/week/2026-11-30", headers=owner).json()
        assert [item["id"] for item in week["days"]] == [identifier]
        assert [item["id"] for item in week["workouts"]] == [str(workout.id)]
        assert client.get("/schedule/week/2026-11-30", headers=other).json()["workouts"] == []
        assert client.get("/schedule/week/2026-12-01", headers=owner).status_code == 422
        moved = client.put(path, json={**body, "day": "2026-12-08", "revision": 1}, headers=owner)
        assert moved.status_code == 200
        assert moved.json()["id"] == identifier
        assert moved.json()["revision"] == 2
        assert client.get("/schedule/week/2026-11-30", headers=owner).json()["days"] == []
        assert client.get("/schedule/week/2026-12-07", headers=owner).json()["days"][0]["day"] == "2026-12-08"
        assert client.put(path, json={**body, "revision": 1}, headers=owner).status_code == 409
        assert client.request("DELETE", path, json={"revision": 1}, headers=owner).status_code == 409
        assert client.request("DELETE", path, json={"revision": 2}, headers=owner).status_code == 204
        assert client.request("DELETE", path, json={"revision": 2}, headers=owner).status_code == 204
        assert client.get(path, headers=owner).status_code == 404
        assert client.put(path, json=body, headers=owner).status_code == 409
        assert (
            client.put(f"/schedule/{uuid.uuid4()}", json={**body, "day": "2026-12-08"}, headers=owner).status_code
            == 200
        )
    session.expire_all()
    saved = session.get(Workout, before[0])
    assert (saved.id, saved.workout_date, saved.revision, saved.sets[0].id, saved.sets[0].weight_kg) == before
    assert session.scalar(select(func.count()).select_from(Workout)) == 1
    assert session.scalar(select(func.count()).select_from(ScheduledDay).where(ScheduledDay.user_id == user.id)) == 2


def test_cardio_reservations_and_week_visibility_exclude_cancelled_and_deleted_workouts(session, user):
    provision_account(session, user.id, "pessoa", "senha apenas de teste")
    cardio = routine(session, user, "Esteira", "cardio")
    completed = start_workout(session, user.id, uuid.uuid4(), date(2026, 12, 1), cardio.id)
    save_workout(session, user.id, completed.id, RoutineContent.model_validate(cardio.content), 1)
    transition_workout(session, user.id, completed.id, "completed")
    cancelled = start_workout(session, user.id, uuid.uuid4(), date(2026, 12, 2), cardio.id)
    transition_workout(session, user.id, cancelled.id, "cancelled")
    session.commit()
    with TestClient(create_app(engine=session.get_bind())) as client:
        owner = login(client, "pessoa")
        for day, reference in (("2026-12-01", None), ("2026-12-02", str(cardio.id))):
            response = client.put(
                f"/schedule/{uuid.uuid4()}",
                json={"revision": 0, "day": day, "kind": "cardio", "routine_id": reference},
                headers=owner,
            )
            assert response.status_code == 200, response.text
        week = client.get("/schedule/week/2026-11-30", headers=owner).json()
        assert len(week["days"]) == 2
        assert [workout["id"] for workout in week["workouts"]] == [str(completed.id)]
        assert (
            client.request(
                "DELETE", f"/workouts/{completed.id}", json={"revision": completed.revision}, headers=owner
            ).status_code
            == 204
        )
        assert client.get("/schedule/week/2026-11-30", headers=owner).json()["workouts"] == []
