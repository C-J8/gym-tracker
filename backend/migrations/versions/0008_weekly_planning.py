"""Private daily planning, without changing recorded workouts."""

import sqlalchemy as sa
from alembic import op

revision = "0008"
down_revision = "0007"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "scheduled_days",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("day", sa.Date(), nullable=False),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("routine_id", sa.Uuid(), nullable=True),
        sa.Column("notes", sa.String(500), nullable=True),
        sa.Column("revision", sa.Integer(), server_default="1", nullable=False),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.CheckConstraint("kind IN ('routine', 'cardio', 'rest')", name="ck_scheduled_day_kind"),
        sa.CheckConstraint("revision > 0", name="ck_scheduled_day_revision"),
        sa.CheckConstraint(
            "(kind = 'routine' AND routine_id IS NOT NULL) OR kind = 'cardio' OR (kind = 'rest' AND routine_id IS NULL)",
            name="ck_scheduled_day_routine",
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["routine_id"], ["workout_routines.id"], ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_scheduled_days_user_id", "scheduled_days", ["user_id"])
    op.create_index(
        "uq_scheduled_day_owner_day",
        "scheduled_days",
        ["user_id", "day"],
        unique=True,
        postgresql_where=sa.text("deleted_at IS NULL"),
        sqlite_where=sa.text("deleted_at IS NULL"),
    )


def downgrade() -> None:
    op.drop_table("scheduled_days")
