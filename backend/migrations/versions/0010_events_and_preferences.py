"""Personal and group events, optional goals and private profile preferences."""

import sqlalchemy as sa
from alembic import op

revision = "0010"
down_revision = "0009"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "training_events",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("owner_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("group_id", sa.Uuid(), sa.ForeignKey("training_groups.id", ondelete="CASCADE")),
        sa.Column("title", sa.String(80), nullable=False),
        sa.Column("description", sa.String(1000)),
        sa.Column("theme", sa.String(20), nullable=False),
        sa.Column("starts_on", sa.Date(), nullable=False),
        sa.Column("ends_on", sa.Date(), nullable=False),
        sa.Column("goal_type", sa.String(20)),
        sa.Column("goal_target", sa.Integer()),
        sa.Column("revision", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("deleted_at", sa.DateTime(timezone=True)),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.CheckConstraint("ends_on >= starts_on", name="ck_training_event_dates"),
        sa.CheckConstraint("theme IN ('pr','light','cardio','custom')", name="ck_training_event_theme"),
        sa.CheckConstraint(
            "(goal_type IS NULL AND goal_target IS NULL) OR "
            "(goal_type IS NOT NULL AND goal_target IS NOT NULL "
            "AND goal_type IN ('days','cardio_minutes') AND goal_target > 0)",
            name="ck_training_event_goal",
        ),
        sa.CheckConstraint("revision > 0", name="ck_training_event_revision"),
    )
    op.create_index("ix_training_events_owner_id", "training_events", ["owner_id"])
    op.create_index("ix_training_events_group_id", "training_events", ["group_id"])
    op.create_table(
        "event_participants",
        sa.Column("event_id", sa.Uuid(), sa.ForeignKey("training_events.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("joined_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("left_at", sa.DateTime(timezone=True)),
    )
    op.create_table(
        "user_preferences",
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("weekly_goal", sa.Integer(), nullable=False, server_default="3"),
        sa.Column("share_workout_name", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("revision", sa.Integer(), nullable=False, server_default="1"),
        sa.CheckConstraint("weekly_goal BETWEEN 1 AND 7", name="ck_preferences_weekly_goal"),
    )


def downgrade() -> None:
    op.drop_table("user_preferences")
    op.drop_table("event_participants")
    op.drop_table("training_events")
