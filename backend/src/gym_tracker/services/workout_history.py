"""Explicit edits to completed sessions, including reviewed WhatsApp records."""

import uuid
from copy import deepcopy
from datetime import date

from sqlalchemy.orm import Session

from gym_tracker.models import ExerciseVariant, ParseResult, Workout, WorkoutSet
from gym_tracker.schemas import WorkoutExtraction
from gym_tracker.services.history_corrections import _record
from gym_tracker.services.workouts import (
    Conflict,
    RoutineContent,
    _check_revision,
    _owned,
    _validate_content,
    save_workout,
)


def edit_completed_workout(
    session: Session,
    owner: uuid.UUID,
    workout_id: uuid.UUID,
    content: RoutineContent,
    workout_date: date,
    expected_revision: int,
) -> Workout:
    workout = _owned(session, Workout, workout_id, owner)
    _check_revision(workout, expected_revision)
    if workout.status != "completed":
        raise Conflict("Somente treinos concluídos podem ser corrigidos aqui.")
    if not content.exercises or not all(exercise.sets for exercise in content.exercises):
        raise ValueError("Mantenha ao menos um exercício com séries realizadas.")
    _validate_content(session, content, owner)
    if workout.source == "app":
        save_workout(session, owner, workout.id, content, expected_revision, content.notes)
    elif workout.source == "whatsapp":
        _edit_import(session, workout, content, workout_date)
    else:
        raise Conflict("A origem deste treino exige revisão individual.")
    workout.workout_date = workout_date
    session.flush()
    return workout


def _edit_import(session: Session, workout: Workout, content: RoutineContent, workout_date: date) -> None:
    from gym_tracker.repositories.state import bump_data_revision

    rows = [row for row in workout.sets if row.parse_result and row.parse_result.is_active]
    results = {row.parse_result_id: row.parse_result for row in rows}
    for identifier in workout.routine_snapshot.get("history_edit", {}).get("parse_result_ids", []):
        result = session.get(ParseResult, uuid.UUID(identifier))
        if result is not None:
            results[result.id] = result
    if not results or any(
        result.raw_message.user_id != workout.user_id
        or not result.is_active
        or any(row.workout_id != workout.id for row in result.sets)
        for result in results.values()
    ):
        raise Conflict("As mensagens deste treino exigem revisão individual.")
    primary = min(results.values(), key=lambda result: str(result.id))
    by_variant = {row.exercise_variant_id: row.parse_result for row in rows}
    previous = {(row.exercise_variant_id, row.set_number): row for row in rows}
    corrected = {
        key: {
            "workout_date": workout_date.isoformat(),
            "workout_type": content.name,
            "notes": content.notes,
            "exercises": [],
        }
        for key, result in results.items()
    }
    for exercise in content.exercises:
        variant = session.get(ExerciseVariant, exercise.variant_id)
        if variant.tracking != "strength":
            continue
        result = by_variant.get(variant.id, primary)
        corrected[result.id]["exercises"].append(
            {
                "raw_name": variant.exercise.canonical_name,
                "canonical_name": variant.exercise.canonical_name,
                "muscle_group": variant.exercise.muscle_group,
                "equipment": variant.equipment,
                "load_basis": variant.load_basis,
                "sets": [
                    {
                        "weight_kg": entry.weight_kg,
                        "reps": entry.reps,
                        "rpe": getattr(previous.get((variant.id, entry.number or index)), "rpe", None),
                        "rir": getattr(previous.get((variant.id, entry.number or index)), "rir", None),
                    }
                    for index, entry in enumerate(exercise.sets, 1)
                ],
            }
        )
    # Capture the old payload before changing/deleting materialized rows.
    for key, result in results.items():
        payload = WorkoutExtraction.model_validate(corrected[key]).model_dump(mode="json")
        _record(session, result, "Treino corrigido pelo usuário no app.", payload)
    kept = set()
    for position, exercise in enumerate(content.exercises, 1):
        variant = session.get(ExerciseVariant, exercise.variant_id)
        if variant.tracking != "strength":
            continue
        for index, entry in enumerate(exercise.sets, 1):
            number = entry.number or index
            key = (variant.id, number)
            kept.add(key)
            row = previous.get(key)
            if row is None:
                row = WorkoutSet(
                    workout=workout,
                    exercise_variant_id=variant.id,
                    set_number=number,
                    parse_result=by_variant.get(variant.id, primary),
                    raw_message_id=by_variant.get(variant.id, primary).raw_message_id,
                    parse_method="manual",
                    parser_version="app-history-v1",
                )
                session.add(row)
            row.weight_kg, row.reps, row.exercise_position = entry.weight_kg, entry.reps, position
            row.parse_method = "manual"
    for key, row in previous.items():
        if key not in kept:
            session.delete(row)
    workout.workout_type, workout.notes = content.name, content.notes
    workout.content = content.model_dump(mode="json")
    workout.routine_snapshot = {
        **deepcopy(workout.routine_snapshot),
        "history_edit": {"edited": True, "parse_result_ids": [str(key) for key in results]},
    }
    workout.revision += 1
    bump_data_revision(session)
    session.flush()
    session.expire(workout, ["sets"])
