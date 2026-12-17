"""Private workout API. All owners come from authentication, never request JSON."""

import secrets
import uuid
from collections import deque
from datetime import UTC, date
from threading import Lock
from time import monotonic
from typing import Annotated, Literal

from fastapi import Depends, FastAPI, Header, HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, SecretStr, model_validator
from sqlalchemy import and_, create_engine, func, or_, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, selectinload

from gym_tracker.config import Settings, get_settings
from gym_tracker.models import AccessSession, ExerciseVariant, LoginAccount, Routine, User, Workout, WorkoutSet
from gym_tracker.repositories.dashboard import DashboardRepository
from gym_tracker.services import accounts, events, personal_records, profile, rest_notifications, social_activity
from gym_tracker.services import groups as social
from gym_tracker.services import schedule as scheduling
from gym_tracker.services.week_copy import CopyWeekRequest, copy_week
from gym_tracker.services.workout_history import edit_completed_workout
from gym_tracker.services.workouts import (
    Conflict,
    NotFound,
    RoutineContent,
    delete_workout,
    save_routine,
    save_workout,
    start_workout,
    transition_workout,
)


class LoginRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    login: str = Field(min_length=1, max_length=120)
    password: SecretStr = Field(min_length=1, max_length=256)


class ChangePasswordRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    current_password: SecretStr = Field(min_length=1, max_length=256)
    new_password: SecretStr = Field(min_length=8, max_length=256)


class RegisterRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    display_name: str = Field(min_length=1, max_length=120)
    login: str = Field(min_length=3, max_length=120)
    password: SecretStr = Field(min_length=8, max_length=256)


class StartRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: uuid.UUID
    workout_date: date
    routine_id: uuid.UUID | None = None
    planned_content: RoutineContent | None = None
    routine_revision: int | None = Field(default=None, strict=True, ge=1)
    started_at: AwareDatetime | None = None

    @model_validator(mode="after")
    def offline_snapshot(self):
        if self.planned_content is not None and (self.routine_id is None or self.routine_revision is None):
            raise ValueError("Informe a ficha e sua revisão junto das séries alvo.")
        return self


class SaveRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: int = Field(strict=True, ge=0)
    content: RoutineContent
    planned_content: RoutineContent | None = None
    notes: str | None = Field(default=None, max_length=4000)


class DeleteRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: int = Field(strict=True, ge=1)


class HistoryEditRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: int = Field(strict=True, ge=1)
    workout_date: date
    content: RoutineContent


class ScheduleRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: int = Field(strict=True, ge=0)
    day: date
    kind: Literal["routine", "cardio", "rest"]
    routine_id: uuid.UUID | None = None
    notes: str | None = Field(default=None, max_length=500)


class GroupRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: uuid.UUID
    name: str = Field(min_length=1, max_length=80)
    description: str | None = Field(default=None, max_length=500)


class JoinGroupRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    code: SecretStr = Field(min_length=20, max_length=80)


class CheckinRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    note: str | None = Field(default=None, max_length=500)


class ProfileRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: int = Field(strict=True, ge=0)
    display_name: str = Field(min_length=1, max_length=120)
    weekly_goal: int = Field(strict=True, ge=1, le=7)
    share_workout_name: bool = Field(strict=True)


def workout_json(item: Workout) -> dict:
    return {
        "id": item.id,
        "workout_date": item.workout_date,
        "name": item.workout_type,
        "status": item.status,
        "source": item.source,
        "revision": item.revision,
        "notes": item.notes,
        "started_at": item.started_at.replace(tzinfo=UTC)
        if item.started_at and not item.started_at.tzinfo
        else item.started_at,
        "completed_at": item.completed_at.replace(tzinfo=UTC)
        if item.completed_at and not item.completed_at.tzinfo
        else item.completed_at,
        "routine_snapshot": item.routine_snapshot,
        "content": item.content,
        "sets": [
            {
                "id": row.id,
                "variant_id": row.exercise_variant_id,
                "number": row.set_number,
                "position": row.exercise_position,
                "weight_kg": str(row.weight_kg),
                "reps": row.reps,
            }
            for row in sorted(
                (row for row in item.sets if row.parse_result is None or row.parse_result.is_active),
                key=lambda row: (row.exercise_position or 0, str(row.exercise_variant_id), row.set_number),
            )
        ],
    }


def validate_visible_variants(session: Session, owner: uuid.UUID, content: RoutineContent) -> None:
    for exercise in content.exercises:
        variant = session.get(ExerciseVariant, exercise.variant_id)
        if variant is None:
            raise NotFound("Variante de exercício não encontrada.")
        if variant.gym_or_location and not session.scalar(
            select(WorkoutSet.id)
            .join(Workout)
            .where(WorkoutSet.exercise_variant_id == variant.id, Workout.user_id == owner)
            .limit(1)
        ):
            raise NotFound("Variante de exercício não encontrada.")


def create_app(settings: Settings | None = None, *, engine=None) -> FastAPI:
    settings = settings or get_settings()
    engine = engine if engine is not None else create_engine(settings.database_url, pool_pre_ping=True)
    app = FastAPI(title="Academia", version="0.1.0")
    bearer = HTTPBearer(auto_error=False)
    registration_attempts: deque[float] = deque()
    registration_lock = Lock()

    def database():
        with Session(engine) as session:
            try:
                yield session
                session.commit()
            except (accounts.Unauthorized, accounts.PasswordRejected):
                # Persist failed-login counters, without accepting workout writes.
                session.commit()
                raise
            except Exception:
                session.rollback()
                raise

    DB = Annotated[Session, Depends(database)]

    def current_user(
        request: Request, session: DB, credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)]
    ):
        if credentials is None:
            raise accounts.Unauthorized("Entre para acessar seus treinos.")
        user_id = accounts.authenticate(session, credentials.credentials)
        if engine.dialect.name == "postgresql":
            # Readers can run together; writes and the importer remain exclusive.
            # Both modes use the same key, preserving the write/read boundary.
            lock = "pg_advisory_xact_lock_shared" if request.method in {"GET", "HEAD"} else "pg_advisory_xact_lock"
            session.execute(
                text(f"SELECT {lock}(:key)"),
                {"key": int.from_bytes(user_id.bytes[:8], "big", signed=True)},
            )
        return user_id

    Owner = Annotated[uuid.UUID, Depends(current_user)]

    @app.exception_handler(accounts.Unauthorized)
    async def unauthorized(_request, error):
        return JSONResponse({"detail": str(error)}, status_code=401, headers={"WWW-Authenticate": "Bearer"})

    @app.exception_handler(NotFound)
    async def not_found(_request, error):
        return JSONResponse({"detail": str(error)}, status_code=404)

    @app.exception_handler(Conflict)
    async def conflict(_request, error):
        return JSONResponse({"detail": str(error)}, status_code=409)

    @app.exception_handler(social.Forbidden)
    async def forbidden(_request, error):
        return JSONResponse({"detail": str(error)}, status_code=403)

    @app.exception_handler(accounts.RegistrationConflict)
    async def registration_conflict(_request, error):
        return JSONResponse({"detail": str(error)}, status_code=409)

    @app.exception_handler(ValueError)
    async def bad_input(_request, error):
        return JSONResponse({"detail": str(error)}, status_code=422)

    @app.exception_handler(IntegrityError)
    async def duplicate(_request, _error):
        return JSONResponse({"detail": "Conflito ao salvar. Atualize e tente novamente."}, status_code=409)

    @app.exception_handler(RequestValidationError)
    async def invalid_body(_request, error):
        # FastAPI's default includes submitted values, including login secrets.
        return JSONResponse(
            {"detail": [{"loc": list(item["loc"]), "msg": item["msg"]} for item in error.errors()]}, status_code=422
        )

    @app.middleware("http")
    async def private_responses(request, call_next):
        response = await call_next(request)
        response.headers["Cache-Control"] = "no-store"
        return response

    @app.post("/auth/login")
    def login(body: LoginRequest, session: DB):
        return {
            "access_token": accounts.login(session, body.login, body.password.get_secret_value()),
            "token_type": "bearer",
            "expires_in": 86400,
        }

    @app.post("/auth/register", status_code=201)
    def register(body: RegisterRequest, session: DB):
        # This single-PC service caps anonymous signup work without trusting
        # client-supplied proxy IP headers. Validation errors never expose input.
        now = monotonic()
        with registration_lock:
            while registration_attempts and registration_attempts[0] <= now - 60:
                registration_attempts.popleft()
            if len(registration_attempts) >= 10:
                raise HTTPException(
                    429,
                    "Muitas tentativas de cadastro. Aguarde um minuto e tente novamente.",
                    headers={"Retry-After": "60"},
                )
            registration_attempts.append(now)
        return {
            "access_token": accounts.register_account(
                session, body.display_name, body.login, body.password.get_secret_value()
            ),
            "token_type": "bearer",
            "expires_in": 86400,
        }

    @app.get("/health")
    def health(session: DB):
        session.execute(select(ExerciseVariant).limit(1))
        return {"ok": True}

    @app.get("/notifications/config")
    def notification_config(session: DB, owner: Owner):
        return rest_notifications.notification_config(session)

    @app.put("/notifications/subscriptions/{client_id}")
    def notification_subscribe(
        client_id: uuid.UUID, body: rest_notifications.SubscriptionRequest, session: DB, owner: Owner
    ):
        return {"id": rest_notifications.register(session, owner, client_id, body)}

    @app.put("/notifications/rest/{client_id}", status_code=204)
    def notification_rest(
        client_id: uuid.UUID,
        body: rest_notifications.ReminderRequest,
        session: DB,
        owner: Owner,
        credentials: Annotated[HTTPAuthorizationCredentials, Depends(bearer)],
    ):
        rest_notifications.schedule(session, owner, client_id, credentials.credentials, body)

    @app.delete("/notifications/subscriptions/{client_id}", status_code=204)
    def notification_unsubscribe(client_id: uuid.UUID, session: DB, owner: Owner):
        rest_notifications.unregister(session, owner, client_id)

    def setup_owner(session: DB, x_app_setup_key: Annotated[str | None, Header()] = None):
        if not settings.gym_app_setup_key or not secrets.compare_digest(
            x_app_setup_key or "", settings.gym_app_setup_key
        ):
            raise NotFound("Configuração inicial indisponível.")
        # Serialize provisioning even when two browser tabs submit together.
        if engine.dialect.name == "postgresql":
            session.execute(text("SELECT pg_advisory_xact_lock(1827712345)"))
        if session.scalar(select(LoginAccount.user_id).limit(1)):
            raise NotFound("O acesso inicial já foi configurado.")
        users = list(session.scalars(select(User).limit(2)))
        owner = settings.gym_tracker_user_id or (users[0].id if len(users) == 1 else None)
        if owner is None or session.get(User, owner) is None:
            raise NotFound("Configure a pessoa do app antes de criar o acesso.")
        return owner

    @app.get("/auth/setup")
    def setup_available(owner: Annotated[uuid.UUID, Depends(setup_owner)]):
        return {"available": True}

    @app.post("/auth/setup", status_code=201)
    def setup(body: LoginRequest, session: DB, owner: Annotated[uuid.UUID, Depends(setup_owner)]):
        accounts.provision_account(session, owner, body.login, body.password.get_secret_value())
        return {"created": True}

    @app.post("/auth/logout", status_code=204)
    def logout(session: DB, owner: Owner, credentials: Annotated[HTTPAuthorizationCredentials, Depends(bearer)]):
        accounts.logout(session, credentials.credentials)
        return Response(status_code=204)

    @app.post("/auth/password", status_code=204)
    def password(body: ChangePasswordRequest, session: DB, owner: Owner):
        accounts.change_password(
            session, owner, body.current_password.get_secret_value(), body.new_password.get_secret_value()
        )
        return Response(status_code=204)

    @app.get("/me")
    def me(session: DB, owner: Owner, credentials: Annotated[HTTPAuthorizationCredentials, Depends(bearer)]):
        import hashlib

        user = session.get(User, owner)
        access = session.get(AccessSession, hashlib.sha256(credentials.credentials.encode()).hexdigest())
        expires = access.expires_at
        return {
            "id": user.id,
            "display_name": user.display_name,
            **profile.values(session, owner),
            "session_expires_at": expires.replace(tzinfo=UTC) if not expires.tzinfo else expires,
        }

    @app.put("/me")
    def put_profile(
        body: ProfileRequest,
        session: DB,
        owner: Owner,
        credentials: Annotated[HTTPAuthorizationCredentials, Depends(bearer)],
    ):
        profile.save(session, owner, body.revision, body.display_name, body.weekly_goal, body.share_workout_name)
        return me(session, owner, credentials)

    @app.get("/records")
    def get_records(session: DB, owner: Owner):
        return personal_records.records(session, owner)

    @app.get("/social/activity")
    def get_social_activity(session: DB, owner: Owner):
        return social_activity.activity(session, owner)

    @app.get("/events")
    def personal_events(session: DB, owner: Owner):
        return events.list_events(session, owner)

    @app.get("/groups/{group_id}/events")
    def group_events(group_id: uuid.UUID, session: DB, owner: Owner):
        return events.list_events(session, owner, group_id)

    @app.get("/events/{event_id}")
    def get_event(event_id: uuid.UUID, session: DB, owner: Owner):
        return events.detail(session, owner, event_id)

    @app.put("/events/{event_id}")
    def put_event(event_id: uuid.UUID, body: events.EventRequest, session: DB, owner: Owner):
        return events.save_event(session, owner, event_id, body)

    @app.delete("/events/{event_id}", status_code=204)
    def remove_event(event_id: uuid.UUID, body: DeleteRequest, session: DB, owner: Owner):
        events.remove_event(session, owner, event_id, body.revision)
        return Response(status_code=204)

    @app.post("/events/{event_id}/join")
    def join_event(event_id: uuid.UUID, session: DB, owner: Owner):
        return events.participate(session, owner, event_id, True)

    @app.post("/events/{event_id}/leave")
    def leave_event(event_id: uuid.UUID, session: DB, owner: Owner):
        return events.participate(session, owner, event_id, False)

    @app.get("/catalog")
    def catalog(session: DB, owner: Owner):
        used_by_owner = (
            select(WorkoutSet.id)
            .join(Workout)
            .where(WorkoutSet.exercise_variant_id == ExerciseVariant.id, Workout.user_id == owner)
            .exists()
        )
        variants = session.scalars(
            select(ExerciseVariant)
            .options(selectinload(ExerciseVariant.exercise))
            .where(or_(ExerciseVariant.gym_or_location == "", used_by_owner))
            .order_by(ExerciseVariant.id)
        )
        return [
            {
                "id": row.id,
                "exercise": row.exercise.canonical_name,
                "muscle_group": row.exercise.muscle_group,
                "equipment": row.equipment,
                "load_basis": row.load_basis,
                "location": row.gym_or_location,
                "tracking": row.tracking,
                "supports_distance": row.supports_distance,
            }
            for row in variants
        ]

    @app.get("/routines")
    def routines(session: DB, owner: Owner):
        return [
            {"id": row.id, "revision": row.revision, "content": row.content}
            for row in session.scalars(select(Routine).where(Routine.user_id == owner).order_by(Routine.created_at))
        ]

    @app.put("/routines/{routine_id}")
    def put_routine(routine_id: uuid.UUID, body: SaveRequest, session: DB, owner: Owner):
        validate_visible_variants(session, owner, body.content)
        row = save_routine(session, owner, routine_id, body.content, body.revision)
        return {"id": row.id, "revision": row.revision, "content": row.content}

    @app.get("/workouts")
    def workouts(session: DB, owner: Owner, limit: int = 50, before: uuid.UUID | None = None):
        if not 1 <= limit <= 200:
            raise HTTPException(422, "O limite deve ser de 1 a 200.")
        # Inactive imported versions remain in the database for audit only.
        from gym_tracker.models import ParseResult

        visible_import = (
            select(WorkoutSet.id)
            .join(ParseResult)
            .where(WorkoutSet.workout_id == Workout.id, ParseResult.is_active.is_(True))
            .exists()
        )
        page_filter = []
        if before is not None:
            cursor = session.scalar(select(Workout).where(Workout.id == before, Workout.user_id == owner))
            if cursor is None:
                raise NotFound("Treino não encontrado.")
            timestamp = func.coalesce(Workout.started_at, Workout.created_at)
            cursor_timestamp = cursor.started_at or cursor.created_at
            page_filter.append(
                or_(
                    Workout.workout_date < cursor.workout_date,
                    and_(Workout.workout_date == cursor.workout_date, timestamp < cursor_timestamp),
                    and_(
                        Workout.workout_date == cursor.workout_date,
                        timestamp == cursor_timestamp,
                        Workout.id > cursor.id,
                    ),
                )
            )
        rows = session.scalars(
            select(Workout)
            .options(selectinload(Workout.sets).selectinload(WorkoutSet.parse_result))
            .where(
                Workout.user_id == owner,
                Workout.deleted_at.is_(None),
                (Workout.source == "app")
                | visible_import
                | Workout.routine_snapshot["history_edit"]["edited"].as_boolean().is_(True),
                *page_filter,
            )
            .order_by(
                Workout.workout_date.desc(), func.coalesce(Workout.started_at, Workout.created_at).desc(), Workout.id
            )
            .limit(limit)
        )
        return [workout_json(row) for row in rows]

    @app.post("/workouts")
    def post_workout(body: StartRequest, session: DB, owner: Owner):
        if body.planned_content is not None:
            validate_visible_variants(session, owner, body.planned_content)
        return workout_json(
            start_workout(
                session,
                owner,
                body.id,
                body.workout_date,
                body.routine_id,
                planned_content=body.planned_content,
                routine_revision=body.routine_revision,
                started_at=body.started_at,
            )
        )

    @app.get("/workouts/{workout_id}")
    def get_workout(workout_id: uuid.UUID, session: DB, owner: Owner):
        row = session.scalar(
            select(Workout).where(Workout.id == workout_id, Workout.user_id == owner, Workout.deleted_at.is_(None))
        )
        if row is None:
            raise NotFound("Treino não encontrado.")
        return workout_json(row)

    @app.put("/workouts/{workout_id}")
    def put_workout(workout_id: uuid.UUID, body: SaveRequest, session: DB, owner: Owner):
        validate_visible_variants(session, owner, body.content)
        return workout_json(
            save_workout(
                session,
                owner,
                workout_id,
                body.content,
                body.revision,
                body.notes,
                planned_content=body.planned_content,
            )
        )

    @app.delete("/workouts/{workout_id}", status_code=204)
    def remove_workout(workout_id: uuid.UUID, body: DeleteRequest, session: DB, owner: Owner):
        delete_workout(session, owner, workout_id, body.revision)
        return Response(status_code=204)

    @app.put("/workouts/{workout_id}/history")
    def edit_history(workout_id: uuid.UUID, body: HistoryEditRequest, session: DB, owner: Owner):
        validate_visible_variants(session, owner, body.content)
        return workout_json(
            edit_completed_workout(session, owner, workout_id, body.content, body.workout_date, body.revision)
        )

    @app.post("/workouts/{workout_id}/{action}")
    def finish(workout_id: uuid.UUID, action: str, session: DB, owner: Owner):
        statuses = {"complete": "completed", "cancel": "cancelled"}
        if action not in statuses:
            raise NotFound("Ação não encontrada.")
        return workout_json(transition_workout(session, owner, workout_id, statuses[action]))

    @app.get("/groups")
    def groups(session: DB, owner: Owner):
        return social.list_groups(session, owner)

    @app.post("/groups", status_code=201)
    def create_group(body: GroupRequest, session: DB, owner: Owner):
        return social.create_group(session, owner, body.id, body.name, body.description)

    @app.post("/groups/join")
    def join_group(body: JoinGroupRequest, session: DB, owner: Owner):
        return social.join_group(session, owner, body.code.get_secret_value())

    @app.get("/groups/{group_id}")
    def group(group_id: uuid.UUID, session: DB, owner: Owner):
        return social.group_detail(session, owner, group_id)

    @app.post("/groups/{group_id}/invite")
    def group_invite(group_id: uuid.UUID, session: DB, owner: Owner):
        return social.invite(session, owner, group_id)

    @app.post("/groups/{group_id}/leave", status_code=204)
    def leave_group(group_id: uuid.UUID, session: DB, owner: Owner):
        social.leave_group(session, owner, group_id)
        return Response(status_code=204)

    @app.delete("/groups/{group_id}", status_code=204)
    def archive_group(group_id: uuid.UUID, body: DeleteRequest, session: DB, owner: Owner):
        social.archive_group(session, owner, group_id, body.revision)
        return Response(status_code=204)

    @app.put("/groups/{group_id}/checkins/{workout_id}")
    def post_checkin(group_id: uuid.UUID, workout_id: uuid.UUID, body: CheckinRequest, session: DB, owner: Owner):
        return social.checkin(session, owner, group_id, workout_id, body.note)

    @app.delete("/groups/{group_id}/checkins/{checkin_id}", status_code=204)
    def remove_checkin(group_id: uuid.UUID, checkin_id: uuid.UUID, session: DB, owner: Owner):
        social.remove_checkin(session, owner, group_id, checkin_id)
        return Response(status_code=204)

    @app.get("/history")
    def history(session: DB, owner: Owner):
        return DashboardRepository(session).workout_records(owner)

    @app.post("/schedule/copy-week")
    def post_week_copy(body: CopyWeekRequest, session: DB, owner: Owner):
        return copy_week(session, owner, body)

    @app.get("/schedule/week/{week_start}")
    def get_week(week_start: date, session: DB, owner: Owner):
        days, sessions = scheduling.week_records(session, owner, week_start)
        return {
            "week_start": week_start,
            "days": [scheduling.schedule_json(row) for row in days],
            "workouts": [workout_json(row) for row in sessions],
        }

    @app.get("/schedule/{scheduled_id}")
    def get_day(scheduled_id: uuid.UUID, session: DB, owner: Owner):
        return scheduling.schedule_json(scheduling.owned_day(session, owner, scheduled_id))

    @app.put("/schedule/{scheduled_id}")
    def put_day(scheduled_id: uuid.UUID, body: ScheduleRequest, session: DB, owner: Owner):
        return scheduling.schedule_json(
            scheduling.save_day(
                session, owner, scheduled_id, body.day, body.kind, body.routine_id, body.notes, body.revision
            )
        )

    @app.delete("/schedule/{scheduled_id}", status_code=204)
    def delete_day(scheduled_id: uuid.UUID, body: DeleteRequest, session: DB, owner: Owner):
        scheduling.remove_day(session, owner, scheduled_id, body.revision)
        return Response(status_code=204)

    return app
