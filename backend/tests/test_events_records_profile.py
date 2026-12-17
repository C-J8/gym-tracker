import uuid
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from zoneinfo import ZoneInfo

from fastapi.testclient import TestClient

from gym_tracker.api import create_app
from gym_tracker.models import EventParticipant, User, Workout, WorkoutSet
from gym_tracker.repositories.catalog import get_or_create_exercise, get_or_create_variant
from gym_tracker.services.accounts import provision_account


def setup_people(session, user):
    friend, stranger = User(display_name="Amiga"), User(display_name="Fora")
    session.add_all([friend, stranger])
    session.flush()
    for person, name in ((user, "pessoa"), (friend, "amiga"), (stranger, "fora")):
        provision_account(session, person.id, name, "senha apenas de teste")
    session.commit()
    return user.id, friend.id, stranger.id


def login(client, name):
    response = client.post("/auth/login", json={"login": name, "password": "senha apenas de teste"})
    assert response.status_code == 200
    return {"Authorization": f"Bearer {response.json()['access_token']}"}


def actual(session, person, day, *, seconds=None, variant=None, weight=None, reps=10, status="completed"):
    workout = Workout(
        user_id=person,
        workout_date=day,
        workout_type="Treino real",
        source="app",
        status=status,
        content={
            "name": "Treino real",
            "exercises": [{"variant_id": str(variant.id), "sets": [{"seconds": seconds}]}] if seconds else [],
        },
    )
    session.add(workout)
    session.flush()
    if weight is not None:
        session.add(
            WorkoutSet(
                workout_id=workout.id,
                exercise_variant_id=variant.id,
                set_number=1,
                weight_kg=Decimal(str(weight)),
                reps=reps,
                parse_method="manual",
                parser_version="test",
            )
        )
    session.flush()
    return workout


def event_body(day, **overrides):
    return {
        "revision": 0,
        "title": "Semana da turma",
        "theme": "custom",
        "starts_on": str(day),
        "ends_on": str(day + timedelta(days=6)),
        "goal_type": "days",
        "goal_target": 3,
        **overrides,
    }


def group(client, owner, friend):
    identifier = str(uuid.uuid4())
    assert client.post("/groups", json={"id": identifier, "name": "Turma"}, headers=owner).status_code == 201
    code = client.post(f"/groups/{identifier}/invite", headers=owner).json()["code"]
    assert client.post("/groups/join", json={"code": code}, headers=friend).status_code == 200
    return identifier, code


def test_events_validate_dates_permissions_revisions_and_private_scope(session, user):
    setup_people(session, user)
    day = datetime.now(ZoneInfo("America/Sao_Paulo")).date()
    identifier = str(uuid.uuid4())
    path = f"/events/{identifier}"
    with TestClient(create_app(engine=session.get_bind())) as client:
        owner, friend, stranger = [login(client, name) for name in ("pessoa", "amiga", "fora")]
        body = event_body(day)
        assert client.get("/events").status_code == 401
        assert client.put(path, json=body).status_code == 401
        for overrides in (
            {"ends_on": str(day - timedelta(days=1))},
            {"ends_on": str(day + timedelta(days=366))},
            {"goal_target": 8},
            {"goal_type": None},
            {"title": "   "},
            {"theme": "unsafe"},
            {"owner_id": str(user.id)},
        ):
            assert client.put(path, json={**body, **overrides}, headers=owner).status_code == 422
        saved = client.put(path, json=body, headers=owner)
        assert saved.status_code == 200, saved.text
        assert saved.json()["revision"] == 1
        assert client.get(path, headers=friend).status_code == 404
        assert client.get("/events", headers=friend).json() == []
        assert client.put(path, json=body, headers=friend).status_code == 404
        assert client.put(path, json=body, headers=owner).status_code == 409
        assert (
            client.put(path, json={**body, "revision": 1, "title": "Semana leve"}, headers=owner).json()["revision"]
            == 2
        )
        assert client.request("DELETE", path, json={"revision": 1}, headers=owner).status_code == 409
        assert client.request("DELETE", path, json={"revision": 2}, headers=owner).status_code == 204
        assert client.get(path, headers=owner).status_code == 404
        assert client.put(path, json=body, headers=owner).status_code == 404
        gid, _ = group(client, owner, friend)
        body = event_body(day, group_id=gid)
        path = f"/events/{uuid.uuid4()}"
        assert client.put(path, json=body, headers=friend).status_code == 403
        assert client.put(path, json=body, headers=stranger).status_code == 404
        assert client.put(path, json=body, headers=owner).status_code == 200
        assert client.get(path, headers=friend).status_code == 200
        assert client.get(f"/groups/{gid}/events", headers=friend).json()[0]["id"] == path.split("/")[-1]
        assert client.get(f"/groups/{gid}/events", headers=stranger).status_code == 404
        assert client.put(path, json={**body, "revision": 1}, headers=friend).status_code == 403
        assert client.put(path, json={**body, "group_id": None, "revision": 1}, headers=owner).status_code == 422


def test_goals_count_real_unique_days_and_only_shared_group_participation(session, user):
    owner_id, friend_id, _ = setup_people(session, user)
    day = datetime.now(ZoneInfo("America/Sao_Paulo")).date()
    own = [actual(session, owner_id, day) for _ in range(2)]
    other = actual(session, friend_id, day)
    actual(session, owner_id, day + timedelta(days=1), status="cancelled")
    deleted = actual(session, owner_id, day + timedelta(days=2))
    deleted.deleted_at = datetime.now(UTC)
    session.commit()
    with TestClient(create_app(engine=session.get_bind())) as client:
        owner, friend = login(client, "pessoa"), login(client, "amiga")
        personal = f"/events/{uuid.uuid4()}"
        body = event_body(day)
        assert client.put(personal, json=body, headers=owner).status_code == 200
        assert client.get(personal, headers=owner).json()["progress"][0]["value"] == 1
        gid, code = group(client, owner, friend)
        path = f"/events/{uuid.uuid4()}"
        assert client.put(path, json=event_body(day, group_id=gid, goal_target=1), headers=owner).status_code == 200
        assert client.get(path, headers=friend).json()["progress"] == []
        for headers in (owner, friend):
            assert client.post(path + "/join", headers=headers).status_code == 200
            assert client.post(path + "/join", headers=headers).status_code == 200
        for workout in own:
            for _ in range(2):
                assert client.put(f"/groups/{gid}/checkins/{workout.id}", json={}, headers=owner).status_code == 200
        progress = client.get(path, headers=friend).json()["progress"]
        assert [(item["value"], item["rank"], item["reached"]) for item in progress] == [(1, 1, True), (0, 2, False)]
        assert client.put(f"/groups/{gid}/checkins/{other.id}", json={}, headers=friend).status_code == 200
        assert {item["rank"] for item in client.get(path, headers=owner).json()["progress"]} == {1}
        assert client.post(path + "/leave", headers=friend).status_code == 200
        assert len(client.get(path, headers=owner).json()["progress"]) == 1
        assert client.post(path + "/join", headers=friend).status_code == 200
        assert client.post(f"/groups/{gid}/leave", headers=friend).status_code == 204
        assert client.get(path, headers=friend).status_code == 404
        assert client.post("/groups/join", json={"code": code}, headers=friend).status_code == 200
        assert client.get(path, headers=friend).json()["participating"] is False
        assert len(client.get(path, headers=owner).json()["progress"]) == 1
        session.expire_all()
        assert session.get(EventParticipant, (uuid.UUID(path.split("/")[-1]), friend_id)).left_at is not None


def test_cardio_goals_do_not_count_plank_time_or_unshared_workouts(session, user):
    owner_id, _, _ = setup_people(session, user)
    day = datetime.now(ZoneInfo("America/Sao_Paulo")).date()
    cardio = get_or_create_variant(
        session, get_or_create_exercise(session, "Esteira QA", "Cardio"), "Máquina", "", "total"
    )
    cardio.tracking = "cardio"
    plank = get_or_create_variant(
        session, get_or_create_exercise(session, "Prancha QA", "Abdômen"), "Peso corporal", "", "adicional"
    )
    plank.tracking = "duration"
    actual(session, owner_id, day, variant=cardio, seconds=30)
    actual(session, owner_id, day, variant=cardio, seconds=31)
    actual(session, owner_id, day + timedelta(days=1), variant=plank, seconds=3600)
    session.commit()
    with TestClient(create_app(engine=session.get_bind())) as client:
        owner = login(client, "pessoa")
        path = f"/events/{uuid.uuid4()}"
        body = event_body(day, theme="cardio", goal_type="cardio_minutes", goal_target=1)
        assert client.put(path, json=body, headers=owner).status_code == 200
        score = client.get(path, headers=owner).json()["progress"][0]
        assert score["value"] == 1.02 and score["reached"]
        assert client.put(path, json={**body, "revision": 1, "goal_type": "days"}, headers=owner).status_code == 200
        assert client.get(path, headers=owner).json()["progress"][0]["value"] == 1


def test_personal_records_separate_equipment_owner_and_deleted_records(session, user):
    owner_id, friend_id, _ = setup_people(session, user)
    day = datetime.now(ZoneInfo("America/Sao_Paulo")).date()
    exercise = get_or_create_exercise(session, "Supino QA", "Peito")
    machine = get_or_create_variant(session, exercise, "Máquina", "total")
    dumbbell = get_or_create_variant(session, exercise, "Halter", "por_halter")
    actual(session, owner_id, day, variant=machine, weight=30, reps=8)
    best = actual(session, owner_id, day, variant=machine, weight=40, reps=5)
    actual(session, owner_id, day, variant=machine, weight=20, reps=12)
    actual(session, owner_id, day, variant=dumbbell, weight=16, reps=10)
    actual(session, friend_id, day, variant=machine, weight=99, reps=10)
    actual(session, owner_id, day, variant=machine, weight=100, status="in_progress")
    deleted = actual(session, owner_id, day, variant=machine, weight=200)
    deleted.deleted_at = datetime.now(UTC)
    session.commit()
    with TestClient(create_app(engine=session.get_bind())) as client:
        owner = login(client, "pessoa")
        assert client.get("/records").status_code == 401
        records = client.get("/records", headers=owner)
        assert records.status_code == 200, records.text
        rows = records.json()
        assert len(rows) == 2
        record = next(row for row in rows if row["equipment"] == "Máquina")
        assert record["best_load"]["weight_kg"] == "40.00"
        assert record["best_load"]["reps"] == 5
        assert record["best_reps"]["reps"] == 12
        assert "1rm" not in records.text.lower()
        assert client.request("DELETE", f"/workouts/{best.id}", json={"revision": 1}, headers=owner).status_code == 204
        record = next(row for row in client.get("/records", headers=owner).json() if row["equipment"] == "Máquina")
        assert record["best_load"]["weight_kg"] == "30.00"


def test_machine_biceps_old_and_new_names_share_records_without_mixing_other_equipment(session, user):
    owner_id, _, _ = setup_people(session, user)
    old = get_or_create_variant(session, get_or_create_exercise(session, "Bíceps", "Bíceps"), "Máquina", "total")
    new = get_or_create_variant(
        session, get_or_create_exercise(session, "Bíceps máquina", "Bíceps"), "Máquina", "total"
    )
    dumbbell = get_or_create_variant(session, old.exercise, "Halter", "por_halter")
    day = datetime.now(UTC).date()
    actual(session, owner_id, day, variant=old, weight=30, reps=12)
    actual(session, owner_id, day, variant=new, weight=40, reps=6)
    actual(session, owner_id, day, variant=dumbbell, weight=15, reps=10)
    session.commit()
    with TestClient(create_app(engine=session.get_bind())) as client:
        rows = client.get("/records", headers=login(client, "pessoa")).json()
        assert len(rows) == 2
        machine = next(row for row in rows if row["equipment"] == "Máquina")
        assert machine["exercise"] == "Bíceps máquina"
        assert machine["best_load"]["weight_kg"] == "40.00"
        assert machine["best_reps"]["reps"] == 12


def test_profile_revision_and_feed_preferences_preserve_private_workouts(session, user):
    owner_id, _, _ = setup_people(session, user)
    day = datetime.now(ZoneInfo("America/Sao_Paulo")).date()
    workout = actual(session, owner_id, day)
    session.commit()
    with TestClient(create_app(engine=session.get_bind())) as client:
        owner, friend, stranger = [login(client, name) for name in ("pessoa", "amiga", "fora")]
        gid, _ = group(client, owner, friend)
        assert (
            client.put(
                f"/groups/{gid}/checkins/{workout.id}", json={"note": "Mensagem compartilhada"}, headers=owner
            ).status_code
            == 200
        )
        assert client.get("/social/activity", headers=stranger).json() == []
        me = client.get("/me", headers=owner).json()
        assert me["weekly_goal"] == 3 and me["share_workout_name"] and me["profile_revision"] == 0
        body = {"revision": 0, "display_name": "Nome atualizado", "weekly_goal": 4, "share_workout_name": False}
        assert client.put("/me", json={**body, "user_id": str(owner_id)}, headers=owner).status_code == 422
        assert client.put("/me", json={**body, "weekly_goal": 8}, headers=owner).status_code == 422
        assert client.put("/me", json=body, headers=owner).json()["profile_revision"] == 1
        assert client.put("/me", json=body, headers=owner).status_code == 409
        assert client.get("/me", headers=friend).json()["display_name"] == "Amiga"
        post = client.get(f"/groups/{gid}", headers=friend).json()["checkins"][0]
        assert post["workout_name"] == "Treino concluído" and post["author"]["display_name"] == "Nome atualizado"
        feed = client.get("/social/activity", headers=friend).json()
        assert len(feed) == 1 and feed[0]["workout_name"] == "Treino concluído"
        assert client.get(f"/workouts/{workout.id}", headers=owner).json()["name"] == "Treino real"
        assert client.get(f"/workouts/{workout.id}", headers=friend).status_code == 404
        assert client.post(f"/groups/{gid}/leave", headers=friend).status_code == 204
        assert client.get("/social/activity", headers=friend).json() == []
