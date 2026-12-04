"""Explicit human corrections to imported sessions, retaining messages and set IDs.

The caller makes a backup and owns the transaction. Marking the affected active
results as manual keeps the normal importer from undoing these decisions.
"""

import uuid
from copy import deepcopy
from datetime import UTC, date, datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from gym_tracker.models import ParseResult, ParseReview, Workout, WorkoutSet
from gym_tracker.repositories.state import bump_data_revision
from gym_tracker.schemas import WorkoutExtraction
from gym_tracker.services.workouts import Conflict, NotFound


def _imported(session: Session, owner: uuid.UUID, workout_id: uuid.UUID) -> Workout:
    workout = session.scalar(
        select(Workout)
        .where(Workout.id == workout_id, Workout.user_id == owner, Workout.deleted_at.is_(None))
        .with_for_update()
    )
    if workout is None:
        raise NotFound("Treino nao encontrado para esta pessoa.")
    if workout.source != "whatsapp" or workout.status != "completed":
        raise Conflict("Esta correcao exige um treino importado e concluido.")
    return workout


def _active_sets(workout: Workout) -> list[WorkoutSet]:
    rows = [row for row in workout.sets if row.parse_result and row.parse_result.is_active]
    if not rows or len(rows) != len(workout.sets):
        raise Conflict("A correcao exige series de resultados ativos, sem versoes antigas misturadas.")
    return rows


def _record(session: Session, result: ParseResult, reason: str, corrected: dict) -> None:
    session.add(
        ParseReview(
            raw_message_id=result.raw_message_id,
            parse_result_id=result.id,
            reason=reason,
            proposed_payload=deepcopy(result.payload) if result.payload is not None else _payload(result),
            corrected_payload=deepcopy(corrected),
            status="accepted",
            reviewed_at=datetime.now(UTC),
        )
    )
    result.payload = deepcopy(corrected)
    result.parse_method = "manual"


def _payload(result: ParseResult) -> dict:
    if result.payload is not None:
        return deepcopy(result.payload)
    # The legacy CSV migration kept the actual sets but not the extraction JSON.
    # Reconstruct that snapshot from stored values, without parsing or guessing.
    rows = sorted(
        result.sets, key=lambda row: (row.exercise_position or 0, str(row.exercise_variant_id), row.set_number)
    )
    if not rows or len({row.workout_id for row in rows}) != 1:
        raise Conflict("As series antigas exigem uma revisao individual.")
    exercises = {}
    for row in rows:
        variant = row.exercise_variant
        entry = exercises.setdefault(
            variant.id,
            {
                "raw_name": variant.exercise.canonical_name,
                "canonical_name": variant.exercise.canonical_name,
                "muscle_group": variant.exercise.muscle_group,
                "equipment": variant.equipment,
                "load_basis": variant.load_basis,
                "sets": [],
            },
        )
        entry["sets"].append({"weight_kg": row.weight_kg, "reps": row.reps, "rpe": row.rpe, "rir": row.rir})
    workout = rows[0].workout
    return WorkoutExtraction.model_validate(
        {
            "workout_date": workout.workout_date,
            "workout_type": workout.workout_type,
            "notes": workout.notes,
            "exercises": list(exercises.values()),
        }
    ).model_dump(mode="json")


def merge_imported_sessions(
    session: Session, owner: uuid.UUID, target_id: uuid.UUID, supplement_id: uuid.UUID
) -> Workout:
    """Join confirmed complementary messages; overlapping exercises need review."""
    if target_id == supplement_id:
        raise Conflict("Selecione dois registros distintos.")
    target = _imported(session, owner, target_id)
    supplement = _imported(session, owner, supplement_id)
    reason = f"Sessao reunida por confirmacao humana: {supplement_id} -> {target_id}."
    if not supplement.sets and session.scalar(select(ParseReview.id).where(ParseReview.reason == reason).limit(1)):
        return target
    if target.workout_date != supplement.workout_date:
        raise Conflict("Os registros precisam pertencer ao mesmo dia.")
    main_rows, extra_rows = _active_sets(target), _active_sets(supplement)
    if {row.exercise_variant_id for row in main_rows} & {row.exercise_variant_id for row in extra_rows}:
        raise Conflict("Os registros repetem exercicios. Revise as series antes de juntar.")
    results = {row.parse_result.id: row.parse_result for row in [*main_rows, *extra_rows]}
    for result in results.values():
        if result.raw_message.user_id != owner:
            raise Conflict("A origem das series nao corresponde a pessoa.")
    payloads = {key: _payload(result) for key, result in results.items()}
    for row in extra_rows:
        row.workout = target
    for result in results.values():
        _record(session, result, reason, payloads[result.id])
    if supplement.notes:
        target.notes = "\n".join(filter(None, (target.notes, supplement.notes)))
    target.revision += 1
    supplement.revision += 1
    # The empty imported row remains for audit; the normal active-set query hides it.
    bump_data_revision(session)
    session.flush()
    return target


def correct_imported_date(session: Session, owner: uuid.UUID, workout_id: uuid.UUID, new_date: date) -> Workout:
    """Correct the workout and its accepted extraction, leaving sent_at untouched."""
    workout = _imported(session, owner, workout_id)
    if workout.workout_date == new_date:
        return workout
    rows = _active_sets(workout)
    results = {row.parse_result.id: row.parse_result for row in rows}
    for result in results.values():
        if result.raw_message.user_id != owner:
            raise Conflict("A origem das series nao corresponde a pessoa.")
    reason = f"Data corrigida por confirmacao humana: {workout.workout_date} -> {new_date}."
    for result in results.values():
        _record(session, result, reason, {**_payload(result), "workout_date": new_date.isoformat()})
    workout.workout_date = new_date
    workout.revision += 1
    bump_data_revision(session)
    session.flush()
    return workout
