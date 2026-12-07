"""AntConc profile (contracts/p13.md §二, §五, §六): projects.stat_profile (every project antconc), corpora.antconc_index,
documents.import_settings (CoNLL-U imports recognised from the import job history), stoplists, the
BE06 reference word list tables, job kind antconc_index, jobs.owner_id nullable (system jobs), and one ownerless
antconc_index job per indexed corpus (built-in corpora included) to build the AntConc word sequence from the stored
texts and tokens."""

import json
import re

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB, UUID

revision = "0015"
down_revision = "0014"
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
CONLLU = {"format": "conllu"}


def _in(column, *values):
    return f"{column} IN (" + ", ".join(f"'{v}'" for v in values) + ")"


def _user_fk(name):
    return sa.Column(
        name, UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL")
    )


def _now(name):
    return sa.Column(
        name, sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
    )


def _conllu_documents(conn):
    """Ids of documents imported from CoNLL-U files. A document belongs to the succeeded import job of its corpus
    whose run (started_at … finished_at) holds its created_at (the earliest such job when runs overlap). All files
    of the job .conllu: every document of it; mixed batches: documents titled after a .conllu file (`stem` or
    `stem #n`)."""
    jobs = {}
    for job_id, corpus_id, files, started, finished in conn.execute(
        sa.text(
            "SELECT id, params->>'corpus_id', params->'files', started_at, finished_at FROM jobs"
            " WHERE kind = 'import' AND state = 'succeeded' AND started_at IS NOT NULL"
            " AND finished_at IS NOT NULL"
        )
    ):
        names = [f for f in (files or []) if isinstance(f, str)]
        stems = [n[: -len(".conllu")] for n in names if n.lower().endswith(".conllu")]
        if stems:
            jobs.setdefault(corpus_id, []).append(
                (finished, started, len(stems) == len(names), stems)
            )
    out = []
    for corpus_id, runs in jobs.items():
        runs.sort()
        for doc_id, title, created in conn.execute(
            sa.text(
                "SELECT id, title, created_at FROM documents WHERE corpus_id = CAST(:c AS uuid)"
            ),
            {"c": corpus_id},
        ):
            run = next((r for r in runs if r[1] <= created <= r[0]), None)
            if run is None:
                continue
            _, _, whole, stems = run
            if whole or any(
                title == s or re.fullmatch(re.escape(s) + r" #\d+", title or "")
                for s in stems
            ):
                out.append(doc_id)
    return out


def _queue_backfill(conn):
    """One antconc_index job per indexed corpus, built-in corpora included: system jobs (no owner, in no one's
    task list). Corpora with an import or index job pending get theirs from that index build."""
    conn.execute(
        sa.text(
            "INSERT INTO jobs (id, project_id, owner_id, kind, params)"
            " SELECT gen_random_uuid(), c.project_id, NULL, 'antconc_index',"
            " jsonb_build_object('corpus_id', c.id::text, 'backfill', true)"
            " FROM corpora c WHERE c.index_version IS NOT NULL"
            " AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.kind IN ('import', 'index')"
            " AND j.state IN ('queued', 'running') AND j.params->>'corpus_id' = c.id::text)"
            " ORDER BY c.created_at, c.id"
        )
    )


def upgrade():
    op.add_column(
        "projects",
        sa.Column("stat_profile", sa.Text, nullable=False, server_default="antconc"),
    )
    op.create_check_constraint(
        "ck_project_stat_profile",
        "projects",
        _in("stat_profile", "antconc", "platform"),
    )
    op.add_column(
        "corpora",
        sa.Column("antconc_index", JSONB, nullable=False, server_default="{}"),
    )
    op.add_column(
        "documents",
        sa.Column("import_settings", JSONB, nullable=False, server_default="{}"),
    )
    op.create_table(
        "stoplists",
        sa.Column("id", UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "project_id",
            UUID(as_uuid=True),
            sa.ForeignKey("projects.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("name", sa.Text, nullable=False),
        sa.Column("words", JSONB, nullable=False),
        sa.Column("count", sa.Integer, nullable=False),
        _user_fk("created_by"),
        _now("created_at"),
        _user_fk("updated_by"),
        _now("updated_at"),
        sa.UniqueConstraint("project_id", "name"),
    )
    op.create_index("ix_stoplists_project_id", "stoplists", ["project_id"])
    op.create_table(
        "reference_wordlists",
        sa.Column("id", sa.Text, primary_key=True),
        sa.Column("name", sa.Text, nullable=False),
        sa.Column("files", sa.Integer, nullable=False),
        sa.Column("tokens", sa.Integer, nullable=False),
        sa.Column("types", sa.Integer, nullable=False),
        sa.Column("version", sa.Text),
        sa.Column("status", sa.Text, nullable=False),
        sa.Column("error", sa.Text),
        sa.Column("metadata", JSONB, nullable=False, server_default="{}"),
        _user_fk("imported_by"),
        _now("imported_at"),
        sa.CheckConstraint(
            _in("status", "ready", "error"), name="ck_reference_wordlist_status"
        ),
    )
    op.create_table(
        "reference_wordlist_entries",
        sa.Column(
            "list_id",
            sa.Text,
            sa.ForeignKey("reference_wordlists.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("type_lc", sa.Text, primary_key=True),
        sa.Column("freq", sa.Integer, nullable=False),
        sa.Column("range", sa.Integer, nullable=False),
    )
    op.drop_constraint("ck_job_kind", "jobs", type_="check")
    op.create_check_constraint(
        "ck_job_kind", "jobs", _in("kind", *JOB_KINDS, "antconc_index")
    )
    # system jobs have no owner (the backfill below, and builds queued by a request, services.api.stats)
    op.alter_column("jobs", "owner_id", nullable=True)
    conn = op.get_bind()
    ids = _conllu_documents(conn)
    for k in range(0, len(ids), 1000):
        conn.execute(
            sa.text(
                "UPDATE documents SET import_settings = CAST(:s AS jsonb) WHERE id = ANY(:ids)"
            ),
            {"s": json.dumps(CONLLU), "ids": ids[k : k + 1000]},
        )
    _queue_backfill(conn)


def downgrade():
    op.execute("DELETE FROM jobs WHERE kind = 'antconc_index' OR owner_id IS NULL")
    op.alter_column("jobs", "owner_id", nullable=False)
    op.drop_constraint("ck_job_kind", "jobs", type_="check")
    op.create_check_constraint("ck_job_kind", "jobs", _in("kind", *JOB_KINDS))
    op.drop_table("reference_wordlist_entries")
    op.drop_table("reference_wordlists")
    op.drop_index("ix_stoplists_project_id", table_name="stoplists")
    op.drop_table("stoplists")
    op.drop_column("documents", "import_settings")
    op.drop_column("corpora", "antconc_index")
    op.drop_constraint("ck_project_stat_profile", "projects", type_="check")
    op.drop_column("projects", "stat_profile")
