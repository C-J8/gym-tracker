"""Workout operations shared by imports, reviews and the authenticated API.

The caller owns the transaction. Historical imports keep their parse provenance;
app sessions have no fabricated import, message, result or historical duration.
"""

import uuid
from copy import deepcopy
from datetime import UTC, date, datetime
from decimal import Decimal

from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from gym_tracker.models import ExerciseVariant, ParseResult, ParseReview, Routine, User, Workout, WorkoutSet
from gym_tracker.repositories.state import bump_data_revision
from gym_tracker.services.loads import validate_materializable_load


class NotFound(ValueError):
    pass


class Conflict(ValueError):
    pass


class SetEntry(BaseModel):
    model_config = ConfigDict(extra="forbid")
    weight_kg: Decimal | None = Field(default=None, ge=0, le=500, decimal_places=2)
    reps: int | None = Field(default=None, strict=True, gt=0, le=200)
    seconds: int | None = Field(default=None, strict=True, gt=0, le=86400)
    distance_km: Decimal | None = Field(default=None, ge=0, le=1000, decimal_places=3)
    number: int | None = Field(default=None, strict=True, ge=1, le=50)


class ExerciseEntry(BaseModel):
    model_config = ConfigDict(extra="forbid")
    variant_id: uuid.UUID
    sets: list[SetEntry] = Field(default_factory=list, max_length=50)
    rest_seconds: int = Field(default=90, strict=True, ge=0, le=3600)

    @model_validator(mode="after")
    def unique_numbers(self):
        numbers = [entry.number or index for index, entry in enumerate(self.sets, 1)]
        if len(set(numbers)) != len(numbers):
            raise ValueError("Cada série deve ter um número único dentro do exercício.")
        return self


class RoutineContent(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=120)
    notes: str | None = Field(default=None, max_length=4000)
    exercises: list[ExerciseEntry] = Field(default_factory=list, max_length=50)

    @model_validator(mode="after")
    def unique_variants(self):
        if len({item.variant_id for item in self.exercises}) != len(self.exercises):
            raise ValueError("Cada variante deve aparecer uma vez; agrupe suas séries.")
        if not self.name.strip():
            raise ValueError("Informe o nome da ficha.")
        return self


def _owned(session: Session, model, item_id: uuid.UUID, user_id: uuid.UUID):
    statement = select(model).where(model.id == item_id, model.user_id == user_id)
    if model is Workout:
        statement = statement.where(Workout.deleted_at.is_(None))
    item = session.scalar(statement.with_for_update())
    if item is None:
        raise NotFound("Registro não encontrado.")
    return item


def _check_revision(item, expected_revision: int) -> None:
    if item.revision != expected_revision:
        raise Conflict("Este registro mudou. Atualize antes de salvar.")


def _validate_content(session: Session, content: RoutineContent, user_id: uuid.UUID, *, planned: bool = False) -> None:
    for exercise in content.exercises:
        variant = session.get(ExerciseVariant, exercise.variant_id)
        if variant is None:
            raise ValueError("Variante de exercício não encontrada.")
        for entry in exercise.sets:
            if variant.tracking == "strength":
                if entry.reps is None or entry.seconds is not None or entry.distance_km is not None:
                    raise ValueError("Informe repetições para o exercício de força.")
                if entry.weight_kg is None:
                    if planned:
                        continue
                    raise ValueError("Informe a carga realizada.")
                validate_materializable_load(
                    entry.weight_kg, equipment=variant.equipment, load_basis=variant.load_basis
                )
            elif (
                entry.seconds is None
                or entry.weight_kg is not None
                or entry.reps is not None
                or (entry.distance_km is not None and not variant.supports_distance)
            ):
                raise ValueError("Informe tempo válido e distância somente quando aplicável.")


def save_routine(
    session: Session, user_id: uuid.UUID, routine_id: uuid.UUID, content: RoutineContent, expected_revision: int = 0
) -> Routine:
    if session.get(User, user_id) is None:
        raise NotFound("Pessoa não encontrada.")
    _validate_content(session, content, user_id, planned=True)
    if not content.exercises or not all(exercise.sets for exercise in content.exercises):
        raise ValueError("Adicione exercícios com ao menos uma série ou etapa.")
    existing = session.get(Routine, routine_id)
    if existing is None:
        if expected_revision != 0:
            raise Conflict("Ficha não encontrada para esta revisão.")
        existing = Routine(id=routine_id, user_id=user_id, name=content.name, content=content.model_dump(mode="json"))
        session.add(existing)
    else:
        existing = _owned(session, Routine, routine_id, user_id)
        _check_revision(existing, expected_revision)
        existing.name = content.name
        existing.content = content.model_dump(mode="json")
        existing.revision += 1
    session.flush()
    return existing


def start_workout(
    session: Session,
    user_id: uuid.UUID,
    workout_id: uuid.UUID,
    workout_date: date,
    routine_id: uuid.UUID | None = None,
    *,
    planned_content: RoutineContent | None = None,
    routine_revision: int | None = None,
    started_at: datetime | None = None,
) -> Workout:
    if session.get(User, user_id) is None:
        raise NotFound("Pessoa não encontrada.")
    existing = session.get(Workout, workout_id)
    if existing is not None:
        existing = _owned(session, Workout, workout_id, user_id)
        if (
            existing.source != "app"
            or existing.workout_date != workout_date
            or existing.routine_snapshot.get("routine_id") != (str(routine_id) if routine_id else None)
        ):
            raise Conflict("Este identificador já pertence a outro treino.")
        return existing
    snapshot = {}
    if routine_id:
        routine = _owned(session, Routine, routine_id, user_id)
        snapshot = {"routine_id": str(routine.id), "revision": routine.revision, "content": deepcopy(routine.content)}
        if planned_content is not None:
            if routine_revision is None or not 1 <= routine_revision <= routine.revision:
                raise Conflict("Revisão da ficha inválida para iniciar o treino.")
            _validate_content(session, planned_content, user_id, planned=True)
            if not planned_content.exercises or not all(exercise.sets for exercise in planned_content.exercises):
                raise ValueError("Adicione exercícios com séries alvo ao treino.")
            snapshot.update(revision=routine_revision, content=planned_content.model_dump(mode="json"))
    workout = Workout(
        id=workout_id,
        user_id=user_id,
        workout_date=workout_date,
        source="app",
        status="in_progress",
        started_at=started_at or datetime.now(UTC),
        routine_snapshot=snapshot,
        workout_type=snapshot.get("content", {}).get("name"),
        content={
            "name": snapshot.get("content", {}).get("name", "Treino"),
            "exercises": [{**exercise, "sets": []} for exercise in snapshot.get("content", {}).get("exercises", [])],
        },
    )
    session.add(workout)
    session.flush()
    return workout


def save_workout(
    session: Session,
    user_id: uuid.UUID,
    workout_id: uuid.UUID,
    content: RoutineContent,
    expected_revision: int,
    notes: str | None = None,
    *,
    planned_content: RoutineContent | None = None,
) -> Workout:
    workout = _owned(session, Workout, workout_id, user_id)
    _check_revision(workout, expected_revision)
    if workout.source != "app" or workout.status == "cancelled":
        raise Conflict("Este treino não aceita edição direta.")
    if workout.status == "completed" and not any(exercise.sets for exercise in content.exercises):
        raise ValueError("Um treino concluído precisa manter ao menos uma série.")
    _validate_content(session, content, user_id)
    if planned_content is not None:
        if workout.status != "in_progress":
            raise Conflict("O planejamento só pode ser editado durante o treino.")
        _validate_content(session, planned_content, user_id, planned=True)
        if not planned_content.exercises or not all(item.sets for item in planned_content.exercises):
            raise ValueError("Mantenha ao menos um exercício com séries no treino.")
        if (
            content.name != planned_content.name
            or content.notes != planned_content.notes
            or [item.variant_id for item in content.exercises]
            != [item.variant_id for item in planned_content.exercises]
        ):
            raise ValueError("As séries realizadas devem corresponder ao planejamento do treino.")
        for actual, planned in zip(content.exercises, planned_content.exercises, strict=True):
            targets = {entry.number or index: entry for index, entry in enumerate(planned.sets, 1)}
            if actual.rest_seconds != planned.rest_seconds or any(
                targets.get(entry.number or index) != entry for index, entry in enumerate(actual.sets, 1)
            ):
                raise ValueError("As séries realizadas devem corresponder ao planejamento do treino.")
        workout.routine_snapshot = {
            **workout.routine_snapshot,
            "session_content": planned_content.model_dump(mode="json"),
        }
    existing = {(item.exercise_variant_id, item.set_number): item for item in workout.sets}
    kept = set()
    for position, exercise in enumerate(content.exercises, start=1):
        if session.get(ExerciseVariant, exercise.variant_id).tracking != "strength":
            continue  # Timed entries are durable in content; never invent kg/reps.
        for number, entry in enumerate(exercise.sets, start=1):
            number = entry.number or number
            key = (exercise.variant_id, number)
            kept.add(key)
            item = existing.get(key)
            if item is None:
                item = WorkoutSet(
                    workout=workout,
                    exercise_variant_id=exercise.variant_id,
                    set_number=number,
                    parse_method="manual",
                    parser_version="app-v1",
                )
                session.add(item)
            item.weight_kg, item.reps, item.exercise_position = entry.weight_kg, entry.reps, position
    for key, item in existing.items():
        if key not in kept:
            session.delete(item)
    workout.workout_type, workout.notes = content.name, notes if notes is not None else content.notes
    workout.content = content.model_dump(mode="json")
    workout.revision += 1
    bump_data_revision(session)
    session.flush()
    session.expire(workout, ["sets"])
    return workout


def transition_workout(session: Session, user_id: uuid.UUID, workout_id: uuid.UUID, status: str) -> Workout:
    if status not in {"completed", "cancelled"}:
        raise ValueError("Estado de destino inválido.")
    workout = _owned(session, Workout, workout_id, user_id)
    if workout.source != "app":
        raise Conflict("Treino importado deve ser corrigido pela revisão.")
    if workout.status == status:
        return workout
    if workout.status not in {"draft", "in_progress"}:
        raise Conflict("Este treino já foi finalizado.")
    if (
        status == "completed"
        and not workout.sets
        and not any(exercise.get("sets") for exercise in workout.content.get("exercises", []))
    ):
        raise ValueError("Registre ao menos uma série antes de concluir.")
    workout.status = status
    workout.completed_at = datetime.now(UTC) if status == "completed" else None
    workout.revision += 1
    bump_data_revision(session)
    session.flush()
    return workout


def delete_workout(session: Session, user_id: uuid.UUID, workout_id: uuid.UUID, expected_revision: int) -> None:
    workout = session.scalar(
        select(Workout).where(Workout.id == workout_id, Workout.user_id == user_id).with_for_update()
    )
    if workout is None:
        raise NotFound("Treino nao encontrado.")
    if workout.deleted_at is not None:
        return  # A retry after a lost response must not recreate or fail the deletion.
    _check_revision(workout, expected_revision)
    if workout.status != "completed":
        raise Conflict("Somente treinos concluidos podem ser excluidos do historico.")
    results = {
        row.parse_result_id: row.parse_result for row in workout.sets if row.parse_result and row.parse_result.is_active
    }
    for identifier in workout.routine_snapshot.get("history_edit", {}).get("parse_result_ids", []):
        result = session.get(ParseResult, uuid.UUID(identifier))
        if result is not None and result.is_active:
            results[result.id] = result
    for result in results.values():
        if result.raw_message.user_id != user_id or any(row.workout_id != workout.id for row in result.sets):
            raise Conflict("Este treino importado exige uma revisao individual.")
    now = datetime.now(UTC)
    for result in results.values():
        session.add(
            ParseReview(
                raw_message_id=result.raw_message_id,
                parse_result_id=result.id,
                reason="Treino excluido pelo usuario no app.",
                proposed_payload=deepcopy(result.payload),
                status="rejected",
                reviewed_at=now,
            )
        )
        result.is_active = False
        result.status = "rejected"
        result.raw_message.parse_status = "skipped"
    workout.deleted_at = now
    workout.revision += 1
    bump_data_revision(session)
    session.flush()
