"""Authenticated per-device reminders. Delivery is independent of the app server."""

import base64
import hashlib
import uuid
from datetime import UTC, datetime
from urllib.parse import urlsplit

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from gym_tracker.models import NotificationSettings, PushSubscription, RestReminder, Workout
from gym_tracker.services.workouts import Conflict, NotFound


def valid_push_endpoint(value: str) -> bool:
    url = urlsplit(value)
    host = (url.hostname or "").lower()
    trusted = (
        host == "fcm.googleapis.com"
        or host == "updates.push.services.mozilla.com"
        or host.endswith(".push.services.mozilla.com")
        or host == "web.push.apple.com"
        or host.endswith(".notify.windows.com")
    )
    return bool(
        trusted
        and url.scheme == "https"
        and url.port in (None, 443)
        and not url.username
        and not url.password
        and not url.fragment
    )


class SubscriptionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    endpoint: str = Field(max_length=2048)
    p256dh: str = Field(max_length=100)
    auth: str = Field(max_length=30)

    @model_validator(mode="after")
    def check_keys(self):
        try:
            public = base64.urlsafe_b64decode(self.p256dh + "=" * (-len(self.p256dh) % 4))
            auth = base64.urlsafe_b64decode(self.auth + "=" * (-len(self.auth) % 4))
            if len(public) != 65 or public[0] != 4 or len(auth) != 16 or not valid_push_endpoint(self.endpoint):
                raise ValueError
        except (ValueError, TypeError):
            raise ValueError("Assinatura de notificações inválida.") from None
        return self


class ReminderRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: uuid.UUID
    generation: int = Field(strict=True, ge=1, le=9007199254740991)
    workout_id: uuid.UUID | None = None
    rest_until: AwareDatetime | None = None


def notification_config(session: Session) -> dict:
    settings = session.get(NotificationSettings, 1)
    return {
        "available": bool(settings and settings.ready),
        "public_key": settings.public_key if settings and settings.ready else None,
    }


def register(session: Session, owner: uuid.UUID, client_id: uuid.UUID, body: SubscriptionRequest) -> uuid.UUID:
    if not notification_config(session)["available"]:
        raise Conflict("As notificações estão sendo preparadas. Tente novamente em instantes.")
    current = session.scalar(select(PushSubscription).where(PushSubscription.endpoint == body.endpoint))
    by_id = session.get(PushSubscription, client_id)
    if by_id and by_id.endpoint != body.endpoint:
        if by_id.user_id != owner:
            raise NotFound("Dispositivo não encontrado.")
        session.execute(delete(RestReminder).where(RestReminder.subscription_id == by_id.id))
        session.delete(by_id)
        session.flush()
    if current is None:
        count = session.scalar(
            select(func.count()).select_from(PushSubscription).where(PushSubscription.user_id == owner)
        )
        if count >= 10:
            raise ValueError("Limite de dispositivos atingido para esta conta.")
        current = PushSubscription(id=client_id, user_id=owner, **body.model_dump())
        session.add(current)
    else:
        if current.user_id != owner:
            if current.p256dh != body.p256dh or current.auth != body.auth:
                raise NotFound("Dispositivo não encontrado.")
            session.execute(delete(RestReminder).where(RestReminder.subscription_id == current.id))
        current.user_id, current.p256dh, current.auth = owner, body.p256dh, body.auth
    session.flush()
    return current.id


def schedule(session: Session, owner: uuid.UUID, client_id: uuid.UUID, token: str, body: ReminderRequest) -> None:
    subscription = session.get(PushSubscription, client_id)
    if subscription is None or subscription.user_id != owner:
        raise NotFound("Dispositivo não encontrado.")
    reminder = session.scalar(select(RestReminder).where(RestReminder.subscription_id == client_id))
    if reminder and body.generation <= reminder.generation:
        return  # Retries and delayed older requests cannot reinstate a cancelled timer.
    if body.rest_until:
        seconds = (body.rest_until - datetime.now(UTC)).total_seconds()
        if not 0 < seconds <= 3605:
            raise ValueError("O descanso deve terminar na próxima hora.")
        workout = session.get(Workout, body.workout_id)
        if not workout or workout.user_id != owner or workout.deleted_at or workout.status != "in_progress":
            raise NotFound("Treino em andamento não encontrado.")
    if reminder is None:
        reminder = RestReminder(subscription_id=client_id, user_id=owner)
        session.add(reminder)
    reminder.id, reminder.generation = body.id, body.generation
    reminder.session_hash = hashlib.sha256(token.encode()).hexdigest()
    reminder.workout_id, reminder.rest_until = body.workout_id, body.rest_until
    reminder.cancelled = body.rest_until is None
    reminder.delivered_at, reminder.attempted_at, reminder.attempts = None, None, 0
    session.flush()


def unregister(session: Session, owner: uuid.UUID, client_id: uuid.UUID) -> None:
    subscription = session.get(PushSubscription, client_id)
    if subscription is None or subscription.user_id != owner:
        raise NotFound("Dispositivo não encontrado.")
    session.execute(delete(RestReminder).where(RestReminder.subscription_id == client_id))
    session.delete(subscription)
