"""Editable events and goals derived from real workouts, never synthetic points."""

import uuid
from datetime import UTC, date, datetime
from typing import Literal
from zoneinfo import ZoneInfo

from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from gym_tracker.models import (
    EventParticipant,
    ExerciseVariant,
    GroupCheckin,
    GroupMember,
    TrainingEvent,
    User,
    Workout,
)
from gym_tracker.services.groups import Forbidden, group_for_member, require_admin, visible_workouts
from gym_tracker.services.workouts import Conflict, NotFound, _check_revision


class EventRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: int = Field(strict=True, ge=0)
    group_id: uuid.UUID | None = None
    title: str = Field(min_length=1, max_length=80)
    description: str | None = Field(default=None, max_length=1000)
    theme: Literal["pr", "light", "cardio", "custom"] = "custom"
    starts_on: date
    ends_on: date
    goal_type: Literal["days", "cardio_minutes"] | None = None
    goal_target: int | None = Field(default=None, strict=True, ge=1)

    @model_validator(mode="after")
    def valid_period_and_goal(self):
        length = (self.ends_on - self.starts_on).days + 1
        if not self.title.strip():
            raise ValueError("Informe o nome do evento.")
        if not 1 <= length <= 366:
            raise ValueError("O evento deve durar de 1 a 366 dias, com o fim após o início.")
        if (self.goal_type is None) != (self.goal_target is None):
            raise ValueError("Informe o tipo e a quantidade da meta, ou deixe ambos vazios.")
        if self.goal_target and self.goal_target > length * (1440 if self.goal_type == "cardio_minutes" else 1):
            raise ValueError("A meta ultrapassa o tempo disponível no período.")
        return self


def today() -> date:
    return datetime.now(ZoneInfo("America/Sao_Paulo")).date()


def accessible(session: Session, person: uuid.UUID, event_id: uuid.UUID) -> TrainingEvent:
    event = session.get(TrainingEvent, event_id)
    if event is None or event.deleted_at:
        raise NotFound("Evento não encontrado.")
    if event.group_id:
        group_for_member(session, person, event.group_id)
    elif event.owner_id != person:
        raise NotFound("Evento não encontrado.")
    event = session.scalar(
        select(TrainingEvent)
        .where(TrainingEvent.id == event_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if event is None or event.deleted_at:
        raise NotFound("Evento não encontrado.")
    return event


def require_editor(session: Session, person: uuid.UUID, event: TrainingEvent):
    if event.group_id:
        require_admin(group_for_member(session, person, event.group_id), person)
    elif event.owner_id != person:
        raise Forbidden("Você só pode editar seus próprios eventos.")


def summary(session: Session, person: uuid.UUID, event: TrainingEvent) -> dict:
    participant = session.get(EventParticipant, (event.id, person))
    return {
        "id": event.id,
        "group_id": event.group_id,
        "title": event.title,
        "description": event.description,
        "theme": event.theme,
        "starts_on": event.starts_on,
        "ends_on": event.ends_on,
        "goal_type": event.goal_type,
        "goal_target": event.goal_target,
        "revision": event.revision,
        "can_edit": event.owner_id == person,
        "participating": event.group_id is None or (participant is not None and participant.left_at is None),
        "status": "planned" if today() < event.starts_on else "finished" if today() > event.ends_on else "active",
    }


def list_events(session: Session, person: uuid.UUID, group_id: uuid.UUID | None = None) -> list[dict]:
    if group_id:
        group_for_member(session, person, group_id)
    query = select(TrainingEvent).where(TrainingEvent.deleted_at.is_(None), TrainingEvent.group_id == group_id)
    if group_id is None:
        query = query.where(TrainingEvent.owner_id == person)
    return [
        summary(session, person, row)
        for row in session.scalars(query.order_by(TrainingEvent.ends_on.desc(), TrainingEvent.id).limit(100))
    ]


def save_event(session: Session, person: uuid.UUID, event_id: uuid.UUID, body: EventRequest) -> dict:
    if body.group_id:
        require_admin(group_for_member(session, person, body.group_id), person)
    event = session.get(TrainingEvent, event_id)
    if event:
        event = accessible(session, person, event_id)
        require_editor(session, person, event)
        if event.group_id != body.group_id:
            raise ValueError("Crie outro evento para mudar entre individual e grupo.")
        _check_revision(event, body.revision)
        event.revision += 1
    else:
        if body.revision != 0:
            raise Conflict("Evento não encontrado para esta revisão.")
        event = TrainingEvent(id=event_id, owner_id=person, group_id=body.group_id)
        session.add(event)
    for key in ("title", "description", "theme", "starts_on", "ends_on", "goal_type", "goal_target"):
        value = getattr(body, key)
        if isinstance(value, str):
            value = value.strip() or None
        setattr(event, key, value)
    session.flush()
    return summary(session, person, event)


def remove_event(session: Session, person: uuid.UUID, event_id: uuid.UUID, revision: int) -> None:
    event = accessible(session, person, event_id)
    require_editor(session, person, event)
    _check_revision(event, revision)
    event.deleted_at, event.revision = datetime.now(UTC), event.revision + 1
    session.flush()


def participate(session: Session, person: uuid.UUID, event_id: uuid.UUID, joining: bool) -> dict:
    event = accessible(session, person, event_id)
    if event.group_id is None:
        raise ValueError("Um evento individual já acompanha seus próprios treinos.")
    if joining and today() > event.ends_on:
        raise Conflict("Este evento já terminou.")
    participant = session.get(EventParticipant, (event_id, person))
    if participant is None and joining:
        session.add(EventParticipant(event_id=event_id, user_id=person))
    elif participant is not None:
        participant.left_at = None if joining else datetime.now(UTC)
    session.flush()
    return summary(session, person, event)


def cardio_seconds(workout: Workout, cardio_variants: set[str]) -> int:
    return sum(
        int(entry.get("seconds") or 0)
        for exercise in workout.content.get("exercises", [])
        if exercise.get("variant_id") in cardio_variants
        for entry in exercise.get("sets", [])
    )


def detail(session: Session, person: uuid.UUID, event_id: uuid.UUID) -> dict:
    event = accessible(session, person, event_id)
    if event.group_id:
        people = list(
            session.scalars(
                select(User)
                .join(EventParticipant, EventParticipant.user_id == User.id)
                .join(GroupMember, (GroupMember.user_id == User.id) & (GroupMember.group_id == event.group_id))
                .where(
                    EventParticipant.event_id == event.id,
                    EventParticipant.left_at.is_(None),
                    GroupMember.left_at.is_(None),
                )
            )
        )
    else:
        people = [session.get(User, person)]
    query = select(Workout).where(
        visible_workouts(),
        Workout.workout_date >= event.starts_on,
        Workout.workout_date <= event.ends_on,
        Workout.user_id.in_([user.id for user in people]),
    )
    if event.group_id:
        query = query.join(GroupCheckin, GroupCheckin.workout_id == Workout.id).where(
            GroupCheckin.group_id == event.group_id
        )
    workouts = list(session.scalars(query)) if event.goal_type else []
    cardio_variants = {
        str(value) for value in session.scalars(select(ExerciseVariant.id).where(ExerciseVariant.tracking == "cardio"))
    }
    values = {}
    for user in people:
        own = [workout for workout in workouts if workout.user_id == user.id]
        if event.goal_type == "cardio_minutes":
            value = sum(cardio_seconds(workout, cardio_variants) for workout in own) / 60
        else:
            value = len(
                {
                    workout.workout_date
                    for workout in own
                    if event.theme != "cardio" or cardio_seconds(workout, cardio_variants) > 0
                }
            )
        values[user.id] = value
    ordered = sorted(people, key=lambda user: (-values[user.id], user.display_name.casefold(), str(user.id)))
    progress, last_value, rank = [], None, 0
    for index, user in enumerate(ordered, 1):
        value = values[user.id]
        if value != last_value:
            rank = index
        progress.append(
            {
                "id": user.id,
                "display_name": user.display_name,
                "value": round(value, 2),
                "rank": rank,
                "reached": event.goal_target is not None and value >= event.goal_target,
            }
        )
        last_value = value
    return {**summary(session, person, event), "progress": progress}
