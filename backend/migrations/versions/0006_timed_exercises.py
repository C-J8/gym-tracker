"""Timed catalog variants; completed timed records remain in workout content."""

import sqlalchemy as sa
from alembic import op

revision = "0006"
down_revision = "0005"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("exercise_variants") as batch:
        batch.add_column(sa.Column("tracking", sa.String(20), nullable=False, server_default="strength"))
        batch.add_column(sa.Column("supports_distance", sa.Boolean(), nullable=False, server_default=sa.false()))


def downgrade() -> None:
    connection = op.get_bind()
    if connection.scalar(sa.text("SELECT count(*) FROM exercise_variants WHERE tracking != 'strength'")):
        raise RuntimeError("Há exercícios por tempo. Restaure um backup compatível antes de retornar à 0005.")
    with op.batch_alter_table("exercise_variants") as batch:
        batch.drop_column("supports_distance")
        batch.drop_column("tracking")
