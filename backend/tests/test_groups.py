import uuid
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

from fastapi.testclient import TestClient
from sqlalchemy import select

from gym_tracker.api import create_app
from gym_tracker.models import GroupCheckin, TrainingGroup, User, Workout
from gym_tracker.services.accounts import provision_account


def people(session, user):
    friend, stranger = User(display_name="Amiga"), User(display_name="Fora do grupo")
    session.add_all([friend, stranger])
    session.flush()
    for person, login in ((user, "pessoa"), (friend, "amiga"), (stranger, "fora")):
        provision_account(session, person.id, login, "senha apenas de teste")
    session.commit()
    return user.id, friend.id, stranger.id


def login(client, name):
    response = client.post("/auth/login", json={"login": name, "password": "senha apenas de teste"})
    assert response.status_code == 200
    return {"Authorization": f"Bearer {response.json()['access_token']}"}


def completed(session, owner, day, name="Treino compartilhado", status="completed", source="app"):
    workout = Workout(
        user_id=owner,
        workout_date=day,
        workout_type=name,
        source=source,
        status=status,
        notes="OBSERVACAO PRIVADA",
        content={"name": name, "notes": "OBSERVACAO PRIVADA", "exercises": []},
        routine_snapshot={"private": "FICHA PRIVADA"},
    )
    session.add(workout)
    session.flush()
    return workout


def test_group_membership_invites_and_explicit_sharing_never_expose_private_history(session, user):
    owner_id, friend_id, _ = people(session, user)
    today = datetime.now(ZoneInfo("America/Sao_Paulo")).date()
    own = completed(session, owner_id, today)
    second = completed(session, owner_id, today, name="Outro treino no mesmo dia")
    private = completed(session, owner_id, today, name="Treino não compartilhado")
    friend_workout = completed(session, friend_id, today)
    unfinished = completed(session, owner_id, today, status="in_progress")
    session.commit()
    group_id = str(uuid.uuid4())
    path = f"/groups/{group_id}"
    body = {"id": group_id, "name": "Galera", "description": "Treinando juntos"}
    with TestClient(create_app(engine=session.get_bind())) as client:
        owner, friend, stranger = [login(client, name) for name in ("pessoa", "amiga", "fora")]
        assert client.get("/groups").status_code == 401
        assert client.post("/groups", json=body).status_code == 401
        assert client.post("/groups", json={**body, "owner_id": str(friend_id)}, headers=owner).status_code == 422
        assert client.post("/groups", json={**body, "name": "   "}, headers=owner).status_code == 422
        assert client.post("/groups", json=body, headers=owner).status_code == 201
        assert client.post("/groups", json=body, headers=owner).status_code == 201  # Safe response retry.
        assert client.post("/groups", json=body, headers=friend).status_code == 404
        assert client.get(path, headers=friend).status_code == 404
        assert client.get("/groups", headers=friend).json() == []
        code = client.post(path + "/invite", headers=owner).json()["code"]
        session.expire_all()
        assert session.get(TrainingGroup, uuid.UUID(group_id)).invite_hash != code
        assert client.post("/groups/join", json={"code": code}, headers=friend).status_code == 200
        assert client.post("/groups/join", json={"code": code}, headers=friend).status_code == 200
        assert client.get(path, headers=friend).json()["member_count"] == 2
        assert client.get(path, headers=stranger).status_code == 404
        assert client.post(path + "/invite", headers=friend).status_code == 403
        assert client.get(path, headers=friend).json()["checkins"] == []
        assert client.put(path + f"/checkins/{own.id}", json={}, headers=stranger).status_code == 404
        assert client.put(path + f"/checkins/{friend_workout.id}", json={}, headers=owner).status_code == 404
        assert client.put(path + f"/checkins/{unfinished.id}", json={}, headers=owner).status_code == 404
        shared = client.put(path + f"/checkins/{own.id}", json={"note": "Feito!"}, headers=owner)
        assert shared.status_code == 200, shared.text
        checkin_id = shared.json()["id"]
        assert (
            client.put(path + f"/checkins/{own.id}", json={"note": "Feito!"}, headers=owner).json()["id"] == checkin_id
        )
        assert client.put(path + f"/checkins/{own.id}", json={"note": "Sobrescrever"}, headers=owner).status_code == 409
        assert client.put(path + f"/checkins/{second.id}", json={}, headers=owner).status_code == 200
        detail = client.get(path, headers=friend).json()
        assert len(detail["checkins"]) == 2
        assert next(member for member in detail["members"] if member["id"] == str(owner_id))["weekly_days"] == 1
        assert next(member for member in detail["members"] if member["id"] == str(friend_id))["weekly_days"] == 0
        text = str(detail)
        for secret in ("OBSERVACAO PRIVADA", "FICHA PRIVADA", private.workout_type, "password", "invite_hash", code):
            assert secret not in text
        assert set(detail["checkins"][0]) == {
            "id",
            "author",
            "workout_name",
            "workout_date",
            "note",
            "can_remove",
            "created_at",
        }
        assert client.get(f"/workouts/{own.id}", headers=friend).status_code == 404
        assert client.delete(path + f"/checkins/{checkin_id}", headers=friend).status_code == 403
        assert client.delete(path + f"/checkins/{checkin_id}", headers=owner).status_code == 204
        assert client.delete(path + f"/checkins/{checkin_id}", headers=owner).status_code == 204
        assert client.post(path + "/leave", headers=owner).status_code == 409
        assert client.put(path + f"/checkins/{friend_workout.id}", json={}, headers=friend).status_code == 200
        assert client.post(path + "/leave", headers=friend).status_code == 204
        assert client.get(path, headers=friend).status_code == 404
        assert client.get("/groups", headers=friend).json() == []
        assert client.get(path, headers=owner).json()["member_count"] == 1
        assert client.post("/groups/join", json={"code": code}, headers=friend).status_code == 200
        assert len(client.get(path, headers=friend).json()["checkins"]) == 1
    session.expire_all()
    assert session.get(Workout, own.id).notes == "OBSERVACAO PRIVADA"
    assert not list(session.scalars(select(GroupCheckin).where(GroupCheckin.user_id == friend_id)))


def test_rotated_expired_and_archived_invites_and_deleted_workout_visibility(session, user):
    owner_id, _, _ = people(session, user)
    today = datetime.now(ZoneInfo("America/Sao_Paulo")).date()
    workout = completed(session, owner_id, today)
    older = completed(session, owner_id, today - timedelta(days=8))
    inactive = completed(session, owner_id, today, source="whatsapp")
    session.commit()
    identifier = str(uuid.uuid4())
    path = f"/groups/{identifier}"
    with TestClient(create_app(engine=session.get_bind())) as client:
        owner, friend = login(client, "pessoa"), login(client, "amiga")
        assert client.post("/groups", json={"id": identifier, "name": "Grupo"}, headers=owner).status_code == 201
        old_code = client.post(path + "/invite", headers=owner).json()["code"]
        new_code = client.post(path + "/invite", headers=owner).json()["code"]
        assert client.post("/groups/join", json={"code": old_code}, headers=friend).status_code == 404
        row = session.get(TrainingGroup, uuid.UUID(identifier))
        row.invite_expires_at = datetime.now(UTC) - timedelta(seconds=1)
        session.commit()
        assert client.post("/groups/join", json={"code": new_code}, headers=friend).status_code == 404
        new_code = client.post(path + "/invite", headers=owner).json()["code"]
        assert client.post("/groups/join", json={"code": new_code}, headers=friend).status_code == 200
        assert client.put(path + f"/checkins/{inactive.id}", json={}, headers=owner).status_code == 404
        for item in (workout, older):
            assert client.put(path + f"/checkins/{item.id}", json={}, headers=owner).status_code == 200
        assert (
            next(
                member for member in client.get(path, headers=friend).json()["members"] if member["id"] == str(owner_id)
            )["weekly_days"]
            == 1
        )
        assert (
            client.request("DELETE", f"/workouts/{workout.id}", json={"revision": 1}, headers=owner).status_code == 204
        )
        detail = client.get(path, headers=friend).json()
        assert len(detail["checkins"]) == 1
        assert all(member["weekly_days"] == 0 for member in detail["members"])
        assert client.request("DELETE", path, json={"revision": 1}, headers=friend).status_code == 403
        assert client.request("DELETE", path, json={"revision": 99}, headers=owner).status_code == 409
        assert client.request("DELETE", path, json={"revision": 1}, headers=owner).status_code == 204
        assert client.get("/groups", headers=owner).json() == []
        assert client.get(path, headers=friend).status_code == 404
        assert client.post("/groups/join", json={"code": new_code}, headers=friend).status_code == 404
