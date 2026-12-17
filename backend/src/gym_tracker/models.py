import enum
import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    Uuid,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship

JSON_TYPE = JSON().with_variant(JSONB(), "postgresql")


class ImportStatus(enum.StrEnum):
    PROCESSING = "processing"
    COMPLETED = "completed"
    COMPLETED_WITH_REVIEWS = "completed_with_reviews"
    FAILED = "failed"


class ParseStatus(enum.StrEnum):
    ACCEPTED = "accepted"
    REVIEW = "review"
    SKIPPED = "skipped"
    DUPLICATE = "duplicate"


class ParseMethod(enum.StrEnum):
    RULE = "rule"
    LLM = "llm"
    MANUAL = "manual"


class ReviewStatus(enum.StrEnum):
    PENDING = "pending"
    ACCEPTED = "accepted"
    REJECTED = "rejected"


class ParseRunStatus(enum.StrEnum):
    PROCESSING = "processing"
    COMPLETED = "completed"
    COMPLETED_WITH_REVIEWS = "completed_with_reviews"
    FAILED = "failed"


class ParseResultStatus(enum.StrEnum):
    ACCEPTED = "accepted"
    REVIEW = "review"
    SKIPPED = "skipped"
    REUSED = "reused"
    REJECTED = "rejected"


class Base(DeclarativeBase):
    pass


class TimestampMixin:
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class User(TimestampMixin, Base):
    __tablename__ = "users"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    display_name: Mapped[str] = mapped_column(String(120), nullable=False)

    imports: Mapped[list["Import"]] = relationship(back_populates="user")
    workouts: Mapped[list["Workout"]] = relationship(back_populates="user")


class Import(Base):
    __tablename__ = "imports"
    __table_args__ = (
        UniqueConstraint("user_id", "source_sha256", name="uq_import_user_source_hash"),
        CheckConstraint(
            "status IN ('processing','completed','completed_with_reviews','failed')",
            name="ck_import_status",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    source_filename: Mapped[str] = mapped_column(String(255), nullable=False)
    source_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    parser_version: Mapped[str] = mapped_column(String(40), nullable=False)
    status: Mapped[str] = mapped_column(String(40), nullable=False, default=ImportStatus.PROCESSING.value)
    imported_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    metadata_: Mapped[dict[str, Any]] = mapped_column("metadata", JSON_TYPE, nullable=False, default=dict)

    user: Mapped[User] = relationship(back_populates="imports")
    raw_messages: Mapped[list["RawMessage"]] = relationship(back_populates="first_import")
    message_occurrences: Mapped[list["ImportMessageOccurrence"]] = relationship(
        back_populates="import_record", cascade="all, delete-orphan"
    )
    parse_runs: Mapped[list["ParseRun"]] = relationship(back_populates="import_record", cascade="all, delete-orphan")


class RawMessage(TimestampMixin, Base):
    __tablename__ = "raw_messages"
    __table_args__ = (
        UniqueConstraint("import_id", "source_index", name="uq_raw_message_source_index"),
        UniqueConstraint("user_id", "identity_sha256", name="uq_raw_message_user_identity"),
        CheckConstraint(
            "parse_status IN ('accepted','review','skipped','duplicate')",
            name="ck_raw_message_parse_status",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    import_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("imports.id", ondelete="CASCADE"), nullable=False)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    source_index: Mapped[int] = mapped_column(Integer, nullable=False)
    source_offset: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    sent_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    timestamp_precision: Mapped[str] = mapped_column(String(10), nullable=False, default="minute")
    sender_raw: Mapped[str] = mapped_column(String(255), nullable=False)
    sender_normalized: Mapped[str] = mapped_column(String(255), nullable=False)
    raw_content: Mapped[str] = mapped_column(Text, nullable=False)
    content_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    normalized_content_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    identity_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    occurrence_ordinal: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    is_edited: Mapped[bool] = mapped_column(default=False, nullable=False)
    is_deleted: Mapped[bool] = mapped_column(default=False, nullable=False)
    parse_status: Mapped[str] = mapped_column(String(20), nullable=False, default=ParseStatus.SKIPPED.value)

    first_import: Mapped[Import] = relationship(back_populates="raw_messages")
    user: Mapped[User] = relationship()
    occurrences: Mapped[list["ImportMessageOccurrence"]] = relationship(
        back_populates="raw_message", cascade="all, delete-orphan"
    )
    parse_results: Mapped[list["ParseResult"]] = relationship(back_populates="raw_message")
    sets: Mapped[list["WorkoutSet"]] = relationship(back_populates="raw_message")
    reviews: Mapped[list["ParseReview"]] = relationship(back_populates="raw_message")

    @property
    def import_record(self) -> Import:
        """Compatibility alias for code that still needs the first import."""
        return self.first_import

    @import_record.setter
    def import_record(self, value: Import) -> None:
        self.first_import = value


class ImportMessageOccurrence(TimestampMixin, Base):
    __tablename__ = "import_message_occurrences"
    __table_args__ = (
        UniqueConstraint("import_id", "source_index", name="uq_occurrence_import_source_index"),
        UniqueConstraint(
            "import_id",
            "raw_message_id",
            "occurrence_ordinal",
            name="uq_occurrence_import_message_ordinal",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    import_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("imports.id", ondelete="CASCADE"), nullable=False)
    raw_message_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("raw_messages.id", ondelete="CASCADE"), nullable=False)
    source_index: Mapped[int] = mapped_column(Integer, nullable=False)
    source_offset: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    occurrence_ordinal: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    timestamp_precision: Mapped[str] = mapped_column(String(10), nullable=False, default="minute")

    import_record: Mapped[Import] = relationship(back_populates="message_occurrences")
    raw_message: Mapped[RawMessage] = relationship(back_populates="occurrences")


class ParseRun(Base):
    __tablename__ = "parse_runs"
    __table_args__ = (
        UniqueConstraint("import_id", "parser_version", name="uq_parse_run_import_parser_version"),
        CheckConstraint(
            "status IN ('processing','completed','completed_with_reviews','failed')",
            name="ck_parse_run_status",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    import_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("imports.id", ondelete="CASCADE"), nullable=False)
    parser_version: Mapped[str] = mapped_column(String(40), nullable=False)
    prompt_version: Mapped[str | None] = mapped_column(String(80))
    llm_model: Mapped[str | None] = mapped_column(String(100))
    llm_shadow_mode: Mapped[bool] = mapped_column(nullable=False, default=True)
    status: Mapped[str] = mapped_column(String(40), nullable=False, default=ParseRunStatus.PROCESSING.value)
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    metadata_: Mapped[dict[str, Any]] = mapped_column("metadata", JSON_TYPE, nullable=False, default=dict)

    import_record: Mapped[Import] = relationship(back_populates="parse_runs")
    results: Mapped[list["ParseResult"]] = relationship(back_populates="parse_run", cascade="all, delete-orphan")


class ParseResult(TimestampMixin, Base):
    __tablename__ = "parse_results"
    __table_args__ = (
        UniqueConstraint("parse_run_id", "raw_message_id", name="uq_parse_result_run_message"),
        CheckConstraint(
            "status IN ('accepted','review','skipped','reused','rejected')",
            name="ck_parse_result_status",
        ),
        CheckConstraint("parse_method IN ('rule','llm','manual')", name="ck_parse_result_method"),
        Index(
            "uq_parse_result_active_message",
            "raw_message_id",
            unique=True,
            postgresql_where=text("is_active"),
            sqlite_where=text("is_active = 1"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    parse_run_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("parse_runs.id", ondelete="CASCADE"), nullable=False)
    raw_message_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("raw_messages.id", ondelete="CASCADE"), nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False)
    parse_method: Mapped[str] = mapped_column(String(20), nullable=False, default=ParseMethod.RULE.value)
    payload: Mapped[dict[str, Any] | None] = mapped_column(JSON_TYPE)
    reasons: Mapped[list[str]] = mapped_column(JSON_TYPE, nullable=False, default=list)
    is_active: Mapped[bool] = mapped_column(nullable=False, default=False)
    activated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    parse_run: Mapped[ParseRun] = relationship(back_populates="results")
    raw_message: Mapped[RawMessage] = relationship(back_populates="parse_results")
    sets: Mapped[list["WorkoutSet"]] = relationship(back_populates="parse_result")
    reviews: Mapped[list["ParseReview"]] = relationship(back_populates="parse_result")


class Workout(TimestampMixin, Base):
    __tablename__ = "workouts"
    __table_args__ = (
        CheckConstraint("status IN ('draft','in_progress','completed','cancelled')", name="ck_workout_status"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    workout_date: Mapped[date] = mapped_column(Date, nullable=False)
    workout_type: Mapped[str | None] = mapped_column(String(120))
    notes: Mapped[str | None] = mapped_column(Text)
    source: Mapped[str] = mapped_column(String(40), nullable=False, default="whatsapp")
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="completed", server_default="completed")
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    routine_snapshot: Mapped[dict[str, Any]] = mapped_column(
        JSON_TYPE, nullable=False, default=dict, server_default="{}"
    )
    content: Mapped[dict[str, Any]] = mapped_column(JSON_TYPE, nullable=False, default=dict, server_default="{}")

    user: Mapped[User] = relationship(back_populates="workouts")
    sets: Mapped[list["WorkoutSet"]] = relationship(back_populates="workout", cascade="all, delete-orphan")


class Exercise(TimestampMixin, Base):
    __tablename__ = "exercises"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    canonical_name: Mapped[str] = mapped_column(String(160), unique=True, nullable=False)
    muscle_group: Mapped[str] = mapped_column(String(80), nullable=False)

    variants: Mapped[list["ExerciseVariant"]] = relationship(back_populates="exercise")
    aliases: Mapped[list["ExerciseAlias"]] = relationship(back_populates="exercise")


class ExerciseVariant(TimestampMixin, Base):
    __tablename__ = "exercise_variants"
    __table_args__ = (
        UniqueConstraint(
            "exercise_id",
            "equipment",
            "gym_or_location",
            "load_basis",
            name="uq_exercise_variant_identity",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    exercise_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("exercises.id", ondelete="CASCADE"), nullable=False)
    equipment: Mapped[str] = mapped_column(String(80), nullable=False)
    gym_or_location: Mapped[str] = mapped_column(String(120), nullable=False, default="")
    load_basis: Mapped[str] = mapped_column(String(40), nullable=False, default="total")
    tracking: Mapped[str] = mapped_column(String(20), nullable=False, default="strength", server_default="strength")
    supports_distance: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )

    exercise: Mapped[Exercise] = relationship(back_populates="variants")
    sets: Mapped[list["WorkoutSet"]] = relationship(back_populates="exercise_variant")


class ExerciseAlias(TimestampMixin, Base):
    __tablename__ = "exercise_aliases"
    __table_args__ = (
        UniqueConstraint("user_id", "raw_alias", name="uq_exercise_alias_user_raw"),
        Index(
            "uq_exercise_alias_global_raw",
            "raw_alias",
            unique=True,
            postgresql_where=text("user_id IS NULL"),
            sqlite_where=text("user_id IS NULL"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    raw_alias: Mapped[str] = mapped_column(String(180), nullable=False)
    exercise_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("exercises.id", ondelete="CASCADE"), nullable=False)
    suggested_equipment: Mapped[str | None] = mapped_column(String(80))

    exercise: Mapped[Exercise] = relationship(back_populates="aliases")


class WorkoutSet(TimestampMixin, Base):
    __tablename__ = "sets"
    __table_args__ = (
        UniqueConstraint(
            "parse_result_id",
            "exercise_variant_id",
            "set_number",
            name="uq_set_result_variant_number",
        ),
        UniqueConstraint("workout_id", "exercise_variant_id", "set_number", name="uq_set_workout_variant_number"),
        CheckConstraint("set_number > 0", name="ck_set_number_positive"),
        CheckConstraint("weight_kg >= 0 AND weight_kg <= 500", name="ck_set_weight_range"),
        CheckConstraint("reps > 0 AND reps <= 200", name="ck_set_reps_range"),
        CheckConstraint("rpe IS NULL OR (rpe >= 0 AND rpe <= 10)", name="ck_set_rpe_range"),
        CheckConstraint("rir IS NULL OR (rir >= 0 AND rir <= 20)", name="ck_set_rir_range"),
        CheckConstraint("parse_method IN ('rule','llm','manual')", name="ck_set_parse_method"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    workout_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("workouts.id", ondelete="CASCADE"), nullable=False)
    exercise_variant_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("exercise_variants.id", ondelete="RESTRICT"), nullable=False
    )
    raw_message_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("raw_messages.id", ondelete="SET NULL"))
    parse_result_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("parse_results.id", ondelete="CASCADE"), nullable=True
    )
    exercise_position: Mapped[int | None] = mapped_column(Integer)
    set_number: Mapped[int] = mapped_column(Integer, nullable=False)
    weight_kg: Mapped[Decimal] = mapped_column(Numeric(7, 2), nullable=False)
    reps: Mapped[int] = mapped_column(Integer, nullable=False)
    rpe: Mapped[Decimal | None] = mapped_column(Numeric(3, 1))
    rir: Mapped[Decimal | None] = mapped_column(Numeric(3, 1))
    parse_method: Mapped[str] = mapped_column(String(20), nullable=False)
    parser_version: Mapped[str] = mapped_column(String(40), nullable=False)
    llm_model: Mapped[str | None] = mapped_column(String(100))

    workout: Mapped[Workout] = relationship(back_populates="sets")
    exercise_variant: Mapped[ExerciseVariant] = relationship(back_populates="sets")
    raw_message: Mapped[RawMessage | None] = relationship(back_populates="sets")
    parse_result: Mapped[ParseResult | None] = relationship(back_populates="sets")


class ParseReview(TimestampMixin, Base):
    __tablename__ = "parse_reviews"
    __table_args__ = (CheckConstraint("status IN ('pending','accepted','rejected')", name="ck_parse_review_status"),)

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    raw_message_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("raw_messages.id", ondelete="CASCADE"), nullable=False)
    parse_result_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("parse_results.id", ondelete="CASCADE"), nullable=False
    )
    reason: Mapped[str] = mapped_column(Text, nullable=False)
    proposed_payload: Mapped[dict[str, Any] | None] = mapped_column(JSON_TYPE)
    corrected_payload: Mapped[dict[str, Any] | None] = mapped_column(JSON_TYPE)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default=ReviewStatus.PENDING.value)
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    raw_message: Mapped[RawMessage] = relationship(back_populates="reviews")
    parse_result: Mapped[ParseResult] = relationship(back_populates="reviews")


class DataRevision(Base):
    __tablename__ = "data_revisions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    version: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )


class Routine(TimestampMixin, Base):
    __tablename__ = "workout_routines"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    content: Mapped[dict[str, Any]] = mapped_column(JSON_TYPE, nullable=False)
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")


class ScheduledDay(TimestampMixin, Base):
    __tablename__ = "scheduled_days"
    __table_args__ = (
        CheckConstraint("kind IN ('routine', 'cardio', 'rest')", name="ck_scheduled_day_kind"),
        CheckConstraint("revision > 0", name="ck_scheduled_day_revision"),
        CheckConstraint(
            "(kind = 'routine' AND routine_id IS NOT NULL) OR kind = 'cardio' "
            "OR (kind = 'rest' AND routine_id IS NULL)",
            name="ck_scheduled_day_routine",
        ),
        Index(
            "uq_scheduled_day_owner_day",
            "user_id",
            "day",
            unique=True,
            postgresql_where=text("deleted_at IS NULL"),
            sqlite_where=text("deleted_at IS NULL"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    day: Mapped[date] = mapped_column(Date, nullable=False)
    kind: Mapped[str] = mapped_column(String(20), nullable=False)
    routine_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("workout_routines.id", ondelete="RESTRICT"))
    notes: Mapped[str | None] = mapped_column(String(500))
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class TrainingGroup(TimestampMixin, Base):
    __tablename__ = "training_groups"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    owner_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"), nullable=False)
    name: Mapped[str] = mapped_column(String(80), nullable=False)
    description: Mapped[str | None] = mapped_column(String(500))
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    invite_hash: Mapped[str | None] = mapped_column(String(64), unique=True)
    invite_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    archived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class GroupMember(Base):
    __tablename__ = "group_members"

    group_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("training_groups.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, index=True)
    joined_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    left_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class GroupCheckin(TimestampMixin, Base):
    __tablename__ = "group_checkins"
    __table_args__ = (UniqueConstraint("group_id", "workout_id", name="uq_group_workout_checkin"),)

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    group_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("training_groups.id", ondelete="CASCADE"), nullable=False, index=True
    )
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    workout_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("workouts.id", ondelete="CASCADE"), nullable=False)
    note: Mapped[str | None] = mapped_column(String(500))


class TrainingEvent(TimestampMixin, Base):
    __tablename__ = "training_events"
    __table_args__ = (
        CheckConstraint("ends_on >= starts_on", name="ck_training_event_dates"),
        CheckConstraint("theme IN ('pr','light','cardio','custom')", name="ck_training_event_theme"),
        CheckConstraint(
            "(goal_type IS NULL AND goal_target IS NULL) OR "
            "(goal_type IS NOT NULL AND goal_target IS NOT NULL "
            "AND goal_type IN ('days','cardio_minutes') AND goal_target > 0)",
            name="ck_training_event_goal",
        ),
        CheckConstraint("revision > 0", name="ck_training_event_revision"),
    )
    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    owner_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"), nullable=False, index=True)
    group_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("training_groups.id", ondelete="CASCADE"), index=True)
    title: Mapped[str] = mapped_column(String(80), nullable=False)
    description: Mapped[str | None] = mapped_column(String(1000))
    theme: Mapped[str] = mapped_column(String(20), nullable=False)
    starts_on: Mapped[date] = mapped_column(Date, nullable=False)
    ends_on: Mapped[date] = mapped_column(Date, nullable=False)
    goal_type: Mapped[str | None] = mapped_column(String(20))
    goal_target: Mapped[int | None] = mapped_column(Integer)
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class EventParticipant(Base):
    __tablename__ = "event_participants"
    event_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("training_events.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    joined_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    left_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class UserPreferences(Base):
    __tablename__ = "user_preferences"
    __table_args__ = (CheckConstraint("weekly_goal BETWEEN 1 AND 7", name="ck_preferences_weekly_goal"),)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    weekly_goal: Mapped[int] = mapped_column(Integer, nullable=False, default=3, server_default="3")
    share_workout_name: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default=text("true"))
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")


class ScheduleCopy(TimestampMixin, Base):
    __tablename__ = "schedule_copies"
    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    request_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    result: Mapped[dict[str, Any]] = mapped_column(JSON_TYPE, nullable=False)


class LoginAccount(TimestampMixin, Base):
    __tablename__ = "login_accounts"

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    login: Mapped[str] = mapped_column(String(120), unique=True, nullable=False)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    failed_attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    locked_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class AccessSession(TimestampMixin, Base):
    __tablename__ = "access_sessions"

    token_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class NotificationSettings(Base):
    __tablename__ = "notification_settings"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    public_key: Mapped[str] = mapped_column(Text, nullable=False)
    private_key: Mapped[str] = mapped_column(Text, nullable=False)
    dispatch_secret: Mapped[str] = mapped_column(Text, nullable=False)
    edge_url: Mapped[str] = mapped_column(Text, nullable=False)
    ready: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=text("false"))


class PushSubscription(TimestampMixin, Base):
    __tablename__ = "push_subscriptions"
    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    endpoint: Mapped[str] = mapped_column(Text, nullable=False, unique=True)
    p256dh: Mapped[str] = mapped_column(Text, nullable=False)
    auth: Mapped[str] = mapped_column(Text, nullable=False)


class RestReminder(Base):
    __tablename__ = "rest_reminders"
    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    subscription_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("push_subscriptions.id", ondelete="CASCADE"), nullable=False, unique=True
    )
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    session_hash: Mapped[str] = mapped_column(
        ForeignKey("access_sessions.token_hash", ondelete="CASCADE"), nullable=False
    )
    workout_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("workouts.id", ondelete="CASCADE"))
    generation: Mapped[int] = mapped_column(BigInteger, nullable=False)
    rest_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), index=True)
    cancelled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=text("false"))
    delivered_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    attempted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
