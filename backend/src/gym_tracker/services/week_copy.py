"""Atomic, revision-checked calendar copies. Never creates or changes workouts."""

import hashlib
import json
import uuid
from datetime import date, timedelta

from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from gym_tracker.models import ScheduleCopy, ScheduledDay
from gym_tracker.services.schedule import owned_day, save_day, schedule_json
from gym_tracker.services.workouts import Conflict, NotFound, _check_revision


class CopyDay(BaseModel):
    model_config = ConfigDict(extra="forbid")
    source_id: uuid.UUID
    source_revision: int = Field(strict=True, ge=1)
    destination_id: uuid.UUID | None = None
    destination_revision: int = Field(strict=True, ge=0)

    @model_validator(mode="after")
    def destination_version(self):
        if (self.destination_id is None) != (self.destination_revision == 0):
            raise ValueError("Informe a revisão do planejamento que deseja substituir.")
        return self


class CopyWeekRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: uuid.UUID
    source_week: date
    destination_week: date
    days: list[CopyDay] = Field(min_length=1, max_length=7)

    @model_validator(mode="after")
    def valid_weeks(self):
        for value in (self.source_week, self.destination_week):
            if value.weekday() != 0 or value > date.max - timedelta(days=6):
                raise ValueError("Selecione semanas válidas começando na segunda-feira.")
        if self.source_week == self.destination_week:
            raise ValueError("Escolha uma semana de destino diferente da origem.")
        if len({day.source_id for day in self.days}) != len(self.days):
            raise ValueError("Cada dia pode ser copiado uma vez por operação.")
        return self


def copy_week(session: Session, owner: uuid.UUID, body: CopyWeekRequest) -> dict:
    fingerprint = hashlib.sha256(json.dumps(body.model_dump(mode="json"), sort_keys=True).encode()).hexdigest()
    operation = session.get(ScheduleCopy, body.id)
    if operation:
        if operation.user_id != owner:
            raise NotFound("Cópia não encontrada.")
        if operation.request_hash != fingerprint:
            raise Conflict("Esta tentativa já foi confirmada com outras escolhas. Atualize a prévia.")
        return operation.result
    prepared = []
    for choice in body.days:
        source = owned_day(session, owner, choice.source_id)
        _check_revision(source, choice.source_revision)
        offset = (source.day - body.source_week).days
        if not 0 <= offset < 7:
            raise ValueError("Um dos dias não pertence à semana de origem.")
        day = body.destination_week + timedelta(days=offset)
        destination = session.scalar(
            select(ScheduledDay)
            .where(ScheduledDay.user_id == owner, ScheduledDay.day == day, ScheduledDay.deleted_at.is_(None))
            .with_for_update()
        )
        if destination is None:
            if choice.destination_id is not None:
                raise Conflict("Um planejamento de destino foi removido ou reagendado. Atualize a prévia.")
        elif destination.id != choice.destination_id or destination.revision != choice.destination_revision:
            raise Conflict("A semana de destino mudou. Atualize a prévia antes de copiar.")
        prepared.append((source, destination, day))
    copied = []
    for source, destination, day in prepared:
        saved = save_day(
            session,
            owner,
            destination.id if destination else uuid.uuid4(),
            day,
            source.kind,
            source.routine_id,
            source.notes,
            destination.revision if destination else 0,
        )
        row = schedule_json(saved)
        copied.append(
            {
                **row,
                "id": str(saved.id),
                "day": saved.day.isoformat(),
                "routine_id": str(saved.routine_id) if saved.routine_id else None,
            }
        )
    result = {"week_start": body.destination_week.isoformat(), "days": copied, "copied_count": len(copied)}
    session.add(ScheduleCopy(id=body.id, user_id=owner, request_hash=fingerprint, result=result))
    session.flush()
    return result
