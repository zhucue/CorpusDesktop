"""Saved query parameters for AntConc profile compatibility (contracts/p13.md §2.4, §4.7): saved_queries.params
records profile, match, sort, sort_mode, seed and collocate; pre-existing rows have {} and open as platform."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0016"
down_revision = "0015"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column(
        "saved_queries",
        sa.Column("params", JSONB, nullable=False, server_default="{}"),
    )


def downgrade():
    op.drop_column("saved_queries", "params")
