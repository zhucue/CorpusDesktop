"""Private comparisons of uploaded results."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0022"
down_revision = "0021"
branch_labels = None
depends_on = None

KINDS = "'import','index','export','stats','preannotate','kb_import','kb_summarize','kb_extract','embed_corpus'"


def _kinds(values):
    op.drop_constraint("ck_job_kind", "jobs", type_="check")
    op.create_check_constraint("ck_job_kind", "jobs", f"kind IN ({values})")


def upgrade():
    _kinds(KINDS + ",'antconc_check'")
    op.create_table(
        "antconc_checks",
        sa.Column("id", sa.UUID(), primary_key=True),
        sa.Column(
            "project_id",
            sa.UUID(),
            sa.ForeignKey("projects.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "created_by",
            sa.UUID(),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.Column(
            "stat_id", sa.UUID(), sa.ForeignKey("stat_results.id", ondelete="CASCADE")
        ),
        sa.Column("search", JSONB()),
        sa.Column("search_key", sa.Text()),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("file_name", sa.Text(), nullable=False),
        sa.Column("tool", sa.Text(), nullable=False),
        sa.Column(
            "job_id",
            sa.UUID(),
            sa.ForeignKey("jobs.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("summary", JSONB()),
        sa.CheckConstraint(
            "(stat_id IS NULL) <> (search IS NULL)", name="ck_check_target"
        ),
    )
    op.create_index("ix_checks_stat", "antconc_checks", ["stat_id", "created_by"])
    op.create_index("ix_checks_search", "antconc_checks", ["search_key", "created_by"])


def downgrade():
    op.drop_table("antconc_checks")
    op.execute("DELETE FROM jobs WHERE kind = 'antconc_check'")
    _kinds(KINDS)
