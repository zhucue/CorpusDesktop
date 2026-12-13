"""One way of counting words (contracts/p15.md §7.1, §7.3): documents.word_count (null until a document's words are
counted), no projects.stat_profile, corpora.antconc_index and antconc_index jobs. The indexes built so far count other
words: every indexed corpus loses its index_version, and one ownerless index job per corpus builds the new one, project
corpora before the built-in ones."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0017"
down_revision = "0016"
branch_labels = None
depends_on = None

JOB_KINDS = (
    "import",
    "index",
    "export",
    "stats",
    "preannotate",
    "kb_import",
    "kb_summarize",
    "kb_extract",
    "embed_corpus",
)


def _in(column, *values):
    return f"{column} IN (" + ", ".join(f"'{v}'" for v in values) + ")"


def _job_kinds(*kinds):
    op.drop_constraint("ck_job_kind", "jobs", type_="check")
    op.create_check_constraint("ck_job_kind", "jobs", _in("kind", *kinds))


def _queue_rebuild():
    """A running index job does not count: it stops with the old worker."""
    op.execute(
        "INSERT INTO jobs (id, project_id, owner_id, kind, params)"
        " SELECT gen_random_uuid(), c.project_id, NULL, 'index',"
        " jsonb_build_object('corpus_id', c.id::text, 'tokens', coalesce((SELECT"
        " sum(d.token_count) FROM documents d WHERE d.corpus_id = c.id), 0))"
        " FROM corpora c WHERE c.index_version IS NOT NULL"
        " AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.kind = 'index'"
        " AND j.state = 'queued' AND j.params->>'corpus_id' = c.id::text)"
        " ORDER BY c.project_id IS NULL, c.created_at, c.id"
    )
    op.execute(
        "UPDATE corpora SET index_version = NULL, status = 'indexing', error = NULL,"
        " stats = jsonb_set(stats, '{tokens}', 'null') WHERE index_version IS NOT NULL"
    )


def upgrade():
    op.add_column("documents", sa.Column("word_count", sa.Integer))
    op.drop_constraint("ck_project_stat_profile", "projects", type_="check")
    op.drop_column("projects", "stat_profile")
    op.drop_column("corpora", "antconc_index")
    op.execute("DELETE FROM jobs WHERE kind = 'antconc_index'")
    _job_kinds(*JOB_KINDS)
    _queue_rebuild()


def downgrade():
    """The indexes are not turned back: rebuild them with the old version."""
    _job_kinds(*JOB_KINDS, "antconc_index")
    op.add_column(
        "corpora",
        sa.Column("antconc_index", JSONB, nullable=False, server_default="{}"),
    )
    op.add_column(
        "projects",
        sa.Column("stat_profile", sa.Text, nullable=False, server_default="antconc"),
    )
    op.create_check_constraint(
        "ck_project_stat_profile",
        "projects",
        _in("stat_profile", "antconc", "platform"),
    )
    op.drop_column("documents", "word_count")
