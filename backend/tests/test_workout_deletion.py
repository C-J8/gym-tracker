import uuid
from datetime import date

from fastapi.testclient import TestClient
from sqlalchemy import func, select

from gym_tracker.api import create_app
from gym_tracker.config import Settings
from gym_tracker.models import ParseResult, ParseReview, RawMessage, User, Workout, WorkoutSet
from gym_tracker.repositories.catalog import get_or_create_exercise, get_or_create_variant
from gym_tracker.services.accounts import provision_account
from gym_tracker.services.history_corrections import merge_imported_sessions
from gym_tracker.services.whatsapp_import import import_whatsapp_file
from gym_tracker.services.workouts import RoutineContent, save_workout, start_workout, transition_workout


def login(client, name):
    response = client.post("/auth/login", json={"login": name, "password": "senha apenas de teste"})
    assert response.status_code == 200
    return {"Authorization": f"Bearer {response.json()['access_token']}"}


def test_completed_deletion_is_private_revision_checked_durable_and_cannot_be_resurrected(session, user):
    other = User(display_name="Outra pessoa")
    session.add(other)
    session.flush()
    for person, name in ((user, "pessoa"), (other, "outra")):
        provision_account(session, person.id, name, "senha apenas de teste")
    exercise = get_or_create_exercise(session, "Extensora", "Pernas")
    variant = get_or_create_variant(session, exercise, "Máquina", "total")
    content = RoutineContent(
        name="Força", exercises=[{"variant_id": variant.id, "sets": [{"reps": 10, "weight_kg": 30}]}]
    )
    workout = start_workout(session, user.id, uuid.uuid4(), date(2026, 11, 30))
    save_workout(session, user.id, workout.id, content, 1)
    transition_workout(session, user.id, workout.id, "completed")
    workout_id, revision = workout.id, workout.revision
    session.commit()
    path = f"/workouts/{workout_id}"
    with TestClient(create_app(engine=session.get_bind())) as client:
        owner, friend = login(client, "pessoa"), login(client, "outra")
        assert client.request("DELETE", path, json={"revision": revision}).status_code == 401
        assert client.request("DELETE", path, json={"revision": revision}, headers=friend).status_code == 404
        assert client.request("DELETE", path, json={"revision": revision - 1}, headers=owner).status_code == 409
        assert client.get(path, headers=owner).status_code == 200
        assert client.request("DELETE", path, json={"revision": revision}, headers=owner).status_code == 204
        assert client.request("DELETE", path, json={"revision": revision}, headers=owner).status_code == 204
        assert client.get(path, headers=owner).status_code == 404
        assert client.get("/workouts", headers=owner).json() == []
        assert client.get("/history", headers=owner).json() == []
        assert (
            client.put(
                path, json={"revision": revision, "content": content.model_dump(mode="json")}, headers=owner
            ).status_code
            == 404
        )
        assert client.post(path + "/complete", headers=owner).status_code == 404
        assert (
            client.post(
                "/workouts", json={"id": str(workout_id), "workout_date": "2026-11-30"}, headers=owner
            ).status_code
            == 404
        )
    session.expire_all()
    assert session.get(Workout, workout_id).deleted_at is not None
    assert session.scalar(select(func.count()).select_from(WorkoutSet)) == 1


def test_in_progress_session_must_be_finished_or_cancelled_instead(session, user):
    provision_account(session, user.id, "pessoa", "senha apenas de teste")
    workout = start_workout(session, user.id, uuid.uuid4(), date(2026, 11, 30))
    workout_id = workout.id
    session.commit()
    with TestClient(create_app(engine=session.get_bind())) as client:
        owner = login(client, "pessoa")
        assert (
            client.request("DELETE", f"/workouts/{workout_id}", json={"revision": 1}, headers=owner).status_code == 409
        )
    session.expire_all()
    assert session.get(Workout, workout_id).deleted_at is None


def test_deleted_import_and_all_merged_messages_stay_deleted_after_a_new_parser_run(session, user, tmp_path):
    source = tmp_path / "synthetic.txt"
    source.write_text(
        "01/01/2026 10:00 - Pessoa: Extensora 40kg/10rep\n01/01/2026 10:01 - Pessoa: Flexora 30kg/8rep",
        encoding="utf-8",
    )
    settings = Settings(
        database_url="sqlite+pysqlite:///:memory:",
        data_backend="csv",
        openai_api_key=None,
        parser_version="deletion-v1",
    )
    report = import_whatsapp_file(session, source, user.id, settings=settings)
    assert report.sets_accepted == 2
    workouts = list(session.scalars(select(Workout)))
    main = merge_imported_sessions(session, user.id, workouts[0].id, workouts[1].id)
    workout_id, revision = main.id, main.revision
    provision_account(session, user.id, "pessoa", "senha apenas de teste")
    session.commit()
    with TestClient(create_app(engine=session.get_bind())) as client:
        owner = login(client, "pessoa")
        assert (
            client.request("DELETE", f"/workouts/{workout_id}", json={"revision": revision}, headers=owner).status_code
            == 204
        )
        assert client.get("/workouts", headers=owner).json() == []
    session.expire_all()
    assert not list(session.scalars(select(ParseResult).where(ParseResult.is_active.is_(True))))
    assert session.scalar(select(func.count()).select_from(ParseReview).where(ParseReview.status == "rejected")) == 2
    assert session.scalar(select(func.count()).select_from(RawMessage)) == 2
    second = import_whatsapp_file(
        session,
        source,
        user.id,
        settings=settings.model_copy(update={"parser_version": "deletion-v2"}),
        reprocess_existing=True,
    )
    session.commit()
    assert second.sets_accepted == 0
    assert session.scalar(select(func.count()).select_from(WorkoutSet)) == 2
    assert session.scalar(select(func.count()).select_from(Workout)) == 2
    assert not list(session.scalars(select(ParseResult).where(ParseResult.is_active.is_(True))))
