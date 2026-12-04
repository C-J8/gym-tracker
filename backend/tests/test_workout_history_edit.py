import uuid
from copy import deepcopy
from datetime import date

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from gym_tracker.api import create_app
from gym_tracker.config import Settings
from gym_tracker.models import ParseResult, ParseReview, RawMessage, User, Workout
from gym_tracker.repositories.catalog import get_or_create_exercise, get_or_create_variant
from gym_tracker.services.accounts import provision_account
from gym_tracker.services.history_corrections import merge_imported_sessions
from gym_tracker.services.whatsapp_import import import_whatsapp_file
from gym_tracker.services.workouts import RoutineContent, save_routine, save_workout, start_workout, transition_workout


def headers(client, name):
    response = client.post("/auth/login", json={"login": name, "password": "senha apenas de teste"})
    assert response.status_code == 200
    return {"Authorization": f"Bearer {response.json()['access_token']}"}


def test_completed_edit_is_private_atomic_revision_checked_and_keeps_plan_and_identity(session, user):
    other = User(display_name="Outra pessoa")
    session.add(other)
    session.flush()
    for person, name in ((user, "pessoa"), (other, "outra")):
        provision_account(session, person.id, name, "senha apenas de teste")
    variant = get_or_create_variant(session, get_or_create_exercise(session, "Extensora", "Pernas"), "Máquina", "total")
    content = RoutineContent(
        name="Original", exercises=[{"variant_id": variant.id, "sets": [{"number": 2, "weight_kg": 30, "reps": 10}]}]
    )
    routine = save_routine(session, user.id, uuid.uuid4(), content)
    workout = start_workout(session, user.id, uuid.uuid4(), date(2026, 11, 30), routine.id)
    save_workout(session, user.id, workout.id, content, 1)
    transition_workout(session, user.id, workout.id, "completed")
    original = (workout.sets[0].id, workout.completed_at, workout.started_at, deepcopy(workout.routine_snapshot))
    body = {"revision": workout.revision, "workout_date": "2026-11-29", "content": content.model_dump(mode="json")}
    body["content"]["exercises"][0]["sets"][0].update(weight_kg=35, reps=8)
    path = f"/workouts/{workout.id}/history"
    session.commit()
    with TestClient(create_app(engine=session.get_bind())) as client:
        owner, friend = headers(client, "pessoa"), headers(client, "outra")
        assert client.put(path, json=body).status_code == 401
        assert client.put(path, json=body, headers=friend).status_code == 404
        assert client.put(path, json={**body, "workout_date": "bad"}, headers=owner).status_code == 422
        result = client.put(path, json=body, headers=owner)
        assert result.status_code == 200
        saved = result.json()
        assert saved["workout_date"] == "2026-11-29"
        assert saved["sets"][0]["id"] == str(original[0])
        assert saved["sets"][0]["number"] == 2
        assert float(saved["sets"][0]["weight_kg"]) == 35
        assert saved["sets"][0]["reps"] == 8
        assert saved["status"] == "completed"
        assert saved["routine_snapshot"] == original[3]
        assert client.put(path, json=body, headers=owner).status_code == 409
        assert client.get("/routines", headers=owner).json()[0]["content"] == content.model_dump(mode="json")
        assert float(client.get("/history", headers=owner).json()[0]["peso_kg"]) == 35
        bad = {**body, "revision": saved["revision"], "content": {"name": "Empty", "exercises": []}}
        assert client.put(path, json=bad, headers=owner).status_code == 422
        assert client.get(f"/workouts/{workout.id}", headers=owner).json() == saved
    session.expire_all()
    assert session.get(Workout, workout.id).completed_at == original[1].replace(tzinfo=None)


@pytest.mark.parametrize("legacy", [False, True])
def test_merged_import_edits_survive_reimports_keep_messages_and_support_cardio_only(session, user, tmp_path, legacy):
    source = tmp_path / "synthetic.txt"
    source.write_text(
        "01/01/2026 10:00 - Pessoa: Extensora 40kg/10rep\n01/01/2026 10:01 - Pessoa: Flexora 30kg/8rep",
        encoding="utf-8",
    )
    settings = Settings(
        database_url="sqlite+pysqlite:///:memory:", data_backend="csv", openai_api_key=None, parser_version="edit-v1"
    )
    assert import_whatsapp_file(session, source, user.id, settings=settings).sets_accepted == 2
    rows = list(session.scalars(select(Workout).order_by(Workout.created_at, Workout.id)))
    workout = merge_imported_sessions(session, user.id, rows[0].id, rows[1].id)
    session.flush()
    session.expire(workout, ["sets"])
    original_sets = list(workout.sets)
    if legacy:
        for row in original_sets:
            row.parse_result.payload = None
    raw_before = [
        (raw.id, raw.raw_content, raw.sent_at) for raw in session.scalars(select(RawMessage).order_by(RawMessage.id))
    ]
    variant_id, set_id = original_sets[0].exercise_variant_id, original_sets[0].id
    cardio = get_or_create_variant(
        session, get_or_create_exercise(session, "Cardio", "Cardio"), "Não informado", "total"
    )
    cardio.tracking = "cardio"
    provision_account(session, user.id, "pessoa", "senha apenas de teste")
    content = {
        "name": "Corrigido",
        "notes": "Correção explícita",
        "exercises": [
            {
                "variant_id": str(variant_id),
                "sets": [{"number": 1, "weight_kg": 45, "reps": 9}, {"number": 2, "weight_kg": 50, "reps": 6}],
            },
            {"variant_id": str(cardio.id), "sets": [{"number": 1, "seconds": 1200}]},
        ],
    }
    path = f"/workouts/{workout.id}"
    body = {"revision": workout.revision, "workout_date": "2026-01-02", "content": content}
    session.commit()
    with TestClient(create_app(engine=session.get_bind())) as client:
        owner = headers(client, "pessoa")
        response = client.put(path + "/history", json=body, headers=owner)
        assert response.status_code == 200, response.text
        saved = response.json()
        assert saved["sets"][0]["id"] == str(set_id)
        assert len(saved["sets"]) == 2
        assert len(client.get("/workouts", headers=owner).json()) == 1
        assert len(client.get("/history", headers=owner).json()) == 2
        # Deleting all strength rows must not hide a legitimate timed session.
        only_cardio = {"name": "Cardio corrigido", "exercises": [content["exercises"][1]]}
        response = client.put(
            path + "/history", json={**body, "revision": saved["revision"], "content": only_cardio}, headers=owner
        )
        assert response.status_code == 200, response.text
        assert response.json()["sets"] == []
        assert len(client.get("/workouts", headers=owner).json()) == 1
    session.expire_all()
    second = import_whatsapp_file(
        session,
        source,
        user.id,
        settings=settings.model_copy(update={"parser_version": "edit-v2"}),
        reprocess_existing=True,
    )
    assert second.sets_accepted == 0
    session.commit()
    session.expire_all()
    assert session.get(Workout, workout.id).content["name"] == "Cardio corrigido"
    assert [
        (raw.id, raw.raw_content, raw.sent_at) for raw in session.scalars(select(RawMessage).order_by(RawMessage.id))
    ] == raw_before
    assert all(
        result.parse_method == "manual"
        for result in session.scalars(select(ParseResult).where(ParseResult.is_active.is_(True)))
    )
    reviews = list(
        session.scalars(select(ParseReview).where(ParseReview.reason == "Treino corrigido pelo usuário no app."))
    )
    assert len(reviews) == 4
    assert all(review.proposed_payload is not None for review in reviews)
    # A second edit still knows the source after every strength row was removed.
    with TestClient(create_app(engine=session.get_bind())) as client:
        owner = headers(client, "pessoa")
        current = client.get(path, headers=owner).json()
        response = client.put(path + "/history", json={**body, "revision": current["revision"]}, headers=owner)
        assert response.status_code == 200, response.text
        assert len(response.json()["sets"]) == 2
