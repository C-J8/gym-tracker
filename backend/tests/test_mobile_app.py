import uuid
from datetime import date

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from gym_tracker.api import create_app
from gym_tracker.config import Settings
from gym_tracker.models import ExerciseVariant, WorkoutSet
from gym_tracker.repositories.catalog import get_or_create_exercise, get_or_create_variant
from gym_tracker.services.accounts import provision_account
from gym_tracker.services.app_catalog import seed_app_catalog
from gym_tracker.services.workouts import (
    RoutineContent,
    SetEntry,
    save_routine,
    save_workout,
    start_workout,
    transition_workout,
)


def test_catalog_seed_is_repeatable_and_keeps_existing_identity(session):
    exercise = get_or_create_exercise(session, "Extensora", "Pernas")
    existing = get_or_create_variant(session, exercise, "Máquina", "total")
    assert seed_app_catalog(session) == 97
    count = session.scalar(select(func.count()).select_from(ExerciseVariant))
    seed_app_catalog(session)
    assert session.scalar(select(func.count()).select_from(ExerciseVariant)) == count == 97
    assert session.get(ExerciseVariant, existing.id).exercise.canonical_name == "Extensora"


def test_timed_only_workout_is_durable_and_never_fabricates_strength_metrics(session, user):
    seed_app_catalog(session)
    treadmill = session.scalar(
        select(ExerciseVariant).where(ExerciseVariant.tracking == "cardio", ExerciseVariant.supports_distance.is_(True))
    )
    plan = RoutineContent(
        name="Cardio",
        notes="Leve",
        exercises=[{"variant_id": treadmill.id, "sets": [{"seconds": 1200, "distance_km": 2}]}],
    )
    routine = save_routine(session, user.id, uuid.uuid4(), plan)
    workout = start_workout(session, user.id, uuid.uuid4(), date(2026, 11, 22), routine.id)
    actual = plan.model_copy(deep=True)
    actual.exercises[0].sets[0].seconds = 1830
    save_workout(session, user.id, workout.id, actual, 1)
    transition_workout(session, user.id, workout.id, "completed")
    assert workout.content["exercises"][0]["sets"][0]["seconds"] == 1830
    assert workout.routine_snapshot["content"]["exercises"][0]["sets"][0]["seconds"] == 1200
    assert session.scalar(select(func.count()).select_from(WorkoutSet)) == 0


def test_planned_load_is_optional_actual_load_required_and_number_stable(session, user):
    seed_app_catalog(session)
    machine = session.scalar(
        select(ExerciseVariant).where(ExerciseVariant.load_basis == "total", ExerciseVariant.tracking == "strength")
    )
    plan = RoutineContent(name="Força", exercises=[{"variant_id": machine.id, "sets": [{"reps": 10}]}])
    routine = save_routine(session, user.id, uuid.uuid4(), plan)
    workout = start_workout(session, user.id, uuid.uuid4(), date(2026, 11, 22), routine.id)
    with pytest.raises(ValueError, match="carga"):
        save_workout(session, user.id, workout.id, plan, 1)
    actual = RoutineContent(
        name="Força", exercises=[{"variant_id": machine.id, "sets": [{"number": 2, "weight_kg": 30, "reps": 8}]}]
    )
    save_workout(session, user.id, workout.id, actual, 1)
    second_id = workout.sets[0].id
    actual.exercises[0].sets.insert(0, SetEntry(number=1, weight_kg=20, reps=10))
    actual = RoutineContent.model_validate(actual.model_dump())
    save_workout(session, user.id, workout.id, actual, 2)
    assert next(item.id for item in workout.sets if item.set_number == 2) == second_id


def test_timed_fields_must_match_catalog_type(session, user):
    seed_app_catalog(session)
    plank = session.scalar(select(ExerciseVariant).where(ExerciseVariant.tracking == "duration"))
    for entry in ({"seconds": 30, "reps": 5}, {"seconds": 30, "distance_km": 1}, {"weight_kg": 10, "reps": 10}):
        content = RoutineContent(name="Inválido", exercises=[{"variant_id": plank.id, "sets": [entry]}])
        with pytest.raises(ValueError, match="tempo"):
            save_routine(session, user.id, uuid.uuid4(), content)


def test_setup_requires_server_key_is_single_use_and_cannot_choose_another_person(session, user):
    settings = Settings(gym_app_setup_key="test-only-server-key", gym_tracker_user_id=user.id)
    session.commit()
    with TestClient(create_app(settings, engine=session.get_bind())) as client:
        body = {"login": "pessoa", "password": "uma senha de teste longa"}
        assert client.get("/auth/setup").status_code == 404
        headers = {"X-App-Setup-Key": "test-only-server-key"}
        assert client.get("/auth/setup", headers=headers).status_code == 200
        assert (
            client.post("/auth/setup", json={**body, "user_id": str(uuid.uuid4())}, headers=headers).status_code == 422
        )
        assert client.post("/auth/setup", json=body, headers=headers).status_code == 201
        assert client.post("/auth/setup", json=body, headers=headers).status_code == 404
        assert client.get("/auth/setup", headers=headers).status_code == 404
        assert client.post("/auth/login", json=body).status_code == 200


def test_guessed_private_variant_cannot_be_used_by_api(session, user):
    exercise = get_or_create_exercise(session, "Privado", "Pernas")
    variant = get_or_create_variant(session, exercise, "Máquina", "total", gym_or_location="Local de outra pessoa")
    provision_account(session, user.id, "pessoa", "uma senha de teste longa")
    session.commit()
    with TestClient(create_app(engine=session.get_bind())) as client:
        token = client.post("/auth/login", json={"login": "pessoa", "password": "uma senha de teste longa"}).json()[
            "access_token"
        ]
        response = client.put(
            f"/routines/{uuid.uuid4()}",
            json={
                "revision": 0,
                "content": {
                    "name": "Teste",
                    "exercises": [{"variant_id": str(variant.id), "sets": [{"reps": 10, "weight_kg": 20}]}],
                },
            },
            headers={"Authorization": f"Bearer {token}"},
        )
        assert response.status_code == 404
