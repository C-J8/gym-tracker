"""Per-person calendar. Changes to planning never alter actual workouts."""

import uuid
from datetime import UTC, date, datetime, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from gym_tracker.models import ExerciseVariant, ParseResult, Routine, ScheduledDay, Workout, WorkoutSet
from gym_tracker.services.workouts import Conflict, NotFound, _check_revision


def schedule_json(row: ScheduledDay) -> dict:
    return {
        "id": row.id,
        "day": row.day,
        "kind": row.kind,
        "routine_id": row.routine_id,
        "notes": row.notes,
        "revision": row.revision,
    }


def owned_day(session: Session, owner: uuid.UUID, item_id: uuid.UUID, *, include_deleted: bool = False) -> ScheduledDay:
    row = session.scalar(
        select(ScheduledDay).where(ScheduledDay.id == item_id, ScheduledDay.user_id == owner).with_for_update()
    )
    if row is None or (row.deleted_at is not None and not include_deleted):
        raise NotFound("Planejamento não encontrado.")
    return row


def save_day(
    session: Session,
    owner: uuid.UUID,
    item_id: uuid.UUID,
    day: date,
    kind: str,
    routine_id: uuid.UUID | None,
    notes: str | None,
    expected_revision: int,
) -> ScheduledDay:
    if (
        kind not in {"routine", "cardio", "rest"}
        or (kind == "routine" and routine_id is None)
        or (kind == "rest" and routine_id is not None)
    ):
        raise ValueError("Escolha uma ficha, cardio ou descanso válido.")
    if routine_id is not None:
        routine = session.scalar(select(Routine).where(Routine.id == routine_id, Routine.user_id == owner))
        if routine is None:
            raise NotFound("Ficha não encontrada.")
        if kind == "cardio":
            variants = [item["variant_id"] for item in routine.content.get("exercises", [])]
            if not session.scalar(
                select(ExerciseVariant.id)
                .where(
                    ExerciseVariant.id.in_([uuid.UUID(value) for value in variants]),
                    ExerciseVariant.tracking == "cardio",
                )
                .limit(1)
            ):
                raise ValueError("Escolha uma ficha que inclua cardio.")
    row = session.get(ScheduledDay, item_id)
    if row is not None:
        row = owned_day(session, owner, item_id, include_deleted=True)
        if row.deleted_at is not None:
            raise Conflict("Este planejamento já foi removido.")
        _check_revision(row, expected_revision)
    elif expected_revision != 0:
        raise Conflict("Planejamento não encontrado para esta revisão.")
    occupied = session.scalar(
        select(ScheduledDay.id).where(
            ScheduledDay.user_id == owner,
            ScheduledDay.day == day,
            ScheduledDay.deleted_at.is_(None),
            ScheduledDay.id != item_id,
        )
    )
    if occupied:
        raise Conflict("Já existe um planejamento neste dia. Escolha outro dia ou edite o que já está lá.")
    if row is None:
        row = ScheduledDay(id=item_id, user_id=owner, day=day, kind=kind)
        session.add(row)
    else:
        row.revision += 1
    row.day, row.kind, row.routine_id, row.notes = day, kind, routine_id, notes
    session.flush()
    return row


def remove_day(session: Session, owner: uuid.UUID, item_id: uuid.UUID, expected_revision: int) -> None:
    row = owned_day(session, owner, item_id, include_deleted=True)
    if row.deleted_at is not None:
        return
    _check_revision(row, expected_revision)
    row.deleted_at = datetime.now(UTC)
    row.revision += 1
    session.flush()


def week_records(session: Session, owner: uuid.UUID, start: date) -> tuple[list[ScheduledDay], list[Workout]]:
    if start.weekday() != 0:
        raise ValueError("A semana deve começar na segunda-feira.")
    end = start + timedelta(days=7)
    plans = list(
        session.scalars(
            select(ScheduledDay)
            .where(
                ScheduledDay.user_id == owner,
                ScheduledDay.day >= start,
                ScheduledDay.day < end,
                ScheduledDay.deleted_at.is_(None),
            )
            .order_by(ScheduledDay.day)
        )
    )
    visible_import = (
        select(WorkoutSet.id)
        .join(ParseResult)
        .where(WorkoutSet.workout_id == Workout.id, ParseResult.is_active.is_(True))
        .exists()
    )
    workouts = list(
        session.scalars(
            select(Workout)
            .options(selectinload(Workout.sets).selectinload(WorkoutSet.parse_result))
            .where(
                Workout.user_id == owner,
                Workout.workout_date >= start,
                Workout.workout_date < end,
                Workout.status == "completed",
                Workout.deleted_at.is_(None),
                (Workout.source == "app")
                | visible_import
                | Workout.routine_snapshot["history_edit"]["edited"].as_boolean().is_(True),
            )
            .order_by(Workout.workout_date, Workout.started_at, Workout.id)
        )
    )
    return plans, workouts
