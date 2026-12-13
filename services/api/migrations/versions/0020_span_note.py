"""Optional notes on sampled spans."""

import sqlalchemy as sa
from alembic import op

revision = "0020"
down_revision = "0019"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("span_annotations", sa.Column("note", sa.Text()))


def downgrade():
    op.drop_column("span_annotations", "note")
