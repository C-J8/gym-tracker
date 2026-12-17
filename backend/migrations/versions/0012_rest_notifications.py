"""rest_notifications

Revision ID: 0012
Revises: 0011
Create Date: 2026-12-17 13:54:33.760077
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0012"
down_revision: str | None = "0011"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "notification_settings",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("public_key", sa.Text(), nullable=False),
        sa.Column("private_key", sa.Text(), nullable=False),
        sa.Column("dispatch_secret", sa.Text(), nullable=False),
        sa.Column("edge_url", sa.Text(), nullable=False),
        sa.Column("ready", sa.Boolean(), nullable=False, server_default=sa.text("false")),
    )
    op.create_table(
        "push_subscriptions",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("endpoint", sa.Text(), nullable=False, unique=True),
        sa.Column("p256dh", sa.Text(), nullable=False),
        sa.Column("auth", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_index("ix_push_subscriptions_user_id", "push_subscriptions", ["user_id"])
    op.create_table(
        "rest_reminders",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "subscription_id",
            sa.Uuid(),
            sa.ForeignKey("push_subscriptions.id", ondelete="CASCADE"),
            nullable=False,
            unique=True,
        ),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column(
            "session_hash",
            sa.String(64),
            sa.ForeignKey("access_sessions.token_hash", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("workout_id", sa.Uuid(), sa.ForeignKey("workouts.id", ondelete="CASCADE")),
        sa.Column("generation", sa.BigInteger(), nullable=False),
        sa.Column("rest_until", sa.DateTime(timezone=True)),
        sa.Column("cancelled", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("delivered_at", sa.DateTime(timezone=True)),
        sa.Column("attempted_at", sa.DateTime(timezone=True)),
        sa.Column("attempts", sa.Integer(), nullable=False, server_default="0"),
    )
    op.create_index("ix_rest_reminders_user_id", "rest_reminders", ["user_id"])
    op.create_index("ix_rest_reminders_rest_until", "rest_reminders", ["rest_until"])
    if op.get_bind().dialect.name == "postgresql":
        for table in ("notification_settings", "push_subscriptions", "rest_reminders"):
            op.execute(f'ALTER TABLE public."{table}" ENABLE ROW LEVEL SECURITY')
            op.execute(f'REVOKE ALL ON TABLE public."{table}" FROM PUBLIC')
            for role in ("anon", "authenticated"):
                op.execute(
                    f"DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='{role}') THEN REVOKE ALL ON TABLE public.{table} FROM {role}; END IF; END $$"
                )


def downgrade() -> None:
    op.drop_table("rest_reminders")
    op.drop_table("push_subscriptions")
    op.drop_table("notification_settings")
