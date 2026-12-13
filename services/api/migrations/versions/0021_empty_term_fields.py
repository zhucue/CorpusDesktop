"""Store missing term domains and definitions as NULL."""

from alembic import op

revision = "0021"
down_revision = "0020"
branch_labels = None
depends_on = None


def upgrade():
    op.execute(
        """UPDATE kb_terms
           SET domain = NULLIF(domain, ''), definition = NULLIF(definition, '')
           WHERE domain = '' OR definition = ''"""
    )


def downgrade():
    # NULL was already valid in 0020. Original empty strings cannot be distinguished.
    pass
