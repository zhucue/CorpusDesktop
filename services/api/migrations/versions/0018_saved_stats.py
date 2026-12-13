"""Optional names, savers and origins of statistics (P16)."""

import sqlalchemy as sa
from alembic import op

revision = "0018"
down_revision = "0017"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("stat_results", sa.Column("name", sa.Text()))
    op.add_column(
        "stat_results", sa.Column("saved_by", sa.Uuid(), sa.ForeignKey("users.id"))
    )
    op.add_column("stat_results", sa.Column("saved_at", sa.DateTime(timezone=True)))
    op.add_column("stat_results", sa.Column("origin", sa.Text()))


def downgrade():
    for column in ("origin", "saved_at", "saved_by", "name"):
        op.drop_column("stat_results", column)
