import uuid
from datetime import datetime

from pgvector.sqlalchemy import Vector
from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    Float,
    ForeignKey,
    Identity,
    Index,
    Integer,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import ARRAY, JSONB, TSVECTOR, UUID
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship

ROLES = ("owner", "editor", "annotator", "viewer")
CORPUS_STATUSES = ("empty", "importing", "indexing", "ready", "stale", "failed")
JOB_KINDS = (
    "antconc_check",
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
REFERENCE_WORDLIST_STATUSES = ("ready", "error")
LABEL_SET_KINDS = ("pos", "dep", "span", "relation")
LAYER_KINDS = ("pos", "dep", "span", "relation", "alignment")
TOKEN_KINDS = ("pos", "dep")
LAYER_MODES = ("single", "multi")
TARGET_KINDS = ("token", "span", "relation", "alignment")
LAYER_STATUSES = ("created", "preannotating", "ready", "failed")
ANNOTATION_STATUSES = ("suggested", "confirmed", "modified", "rejected")
EXCERPT_KINDS = ("example", "table", "figure", "text")
AGENT_STATES = ("idle", "running")
AGENT_ROLES = ("user", "assistant")
JOB_STATES = ("queued", "running", "succeeded", "failed", "cancelled")
KB_KINDS = ("literature", "guideline", "note", "url")
KB_STATUSES = ("queued", "parsing", "embedding", "ready", "failed")
TERM_SOURCES = ("manual", "corpus", "literature", "model")
TERM_STATUSES = ("draft", "confirmed")
NOTE_REF_KINDS = ("search", "stat", "excerpt", "chunk", "term")
FEEDBACK_STATUSES = ("open", "done")
EMBED_DIM = 384  # engine.kb.embed.DIM


def _in(column, values):
    return f"{column} IN ({', '.join(repr(v) for v in values)})"


class Base(DeclarativeBase):
    pass


def _id():
    return mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)


def _created():
    return mapped_column(DateTime(timezone=True), server_default=func.now())


class User(Base):
    __tablename__ = "users"
    id: Mapped[uuid.UUID] = _id()
    email: Mapped[str] = mapped_column(Text, unique=True)
    display_name: Mapped[str] = mapped_column(Text)
    password_hash: Mapped[str] = mapped_column(Text)
    is_admin: Mapped[bool] = mapped_column(Boolean, server_default="false")
    # account lifecycle (0008): disabled accounts cannot log in; temporary passwords force a change
    disabled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    must_change_password: Mapped[bool] = mapped_column(Boolean, server_default="false")
    last_login_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = _created()
    # 0014: the demo visitor (one system account, no password login) and the invite link it was opened with
    is_demo: Mapped[bool] = mapped_column(Boolean, server_default="false")
    invite_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("invites.id", ondelete="SET NULL")
    )


class LoginSession(Base):
    __tablename__ = "login_sessions"
    token_hash: Mapped[str] = mapped_column(Text, primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    created_at: Mapped[datetime] = _created()
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class Project(Base):
    __tablename__ = "projects"
    id: Mapped[uuid.UUID] = _id()
    name: Mapped[str] = mapped_column(Text)
    created_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = _created()
    # soft delete (0010): the project answers 404 everywhere; purged after PROJECT_PURGE_DAYS
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class ProjectMember(Base):
    __tablename__ = "project_members"
    __table_args__ = (CheckConstraint(_in("role", ROLES), name="ck_member_role"),)
    project_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), primary_key=True
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    role: Mapped[str] = mapped_column(Text)


class Corpus(Base):
    __tablename__ = "corpora"
    __table_args__ = (
        CheckConstraint(_in("status", CORPUS_STATUSES), name="ck_corpus_status"),
    )
    id: Mapped[uuid.UUID] = _id()
    project_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), index=True
    )
    name: Mapped[str] = mapped_column(Text)
    language: Mapped[str] = mapped_column(Text)
    description: Mapped[str] = mapped_column(Text, server_default="")
    parallel: Mapped[bool] = mapped_column(Boolean, server_default="false")
    status: Mapped[str] = mapped_column(Text, server_default="empty")
    error: Mapped[str | None] = mapped_column(Text)
    stats: Mapped[dict] = mapped_column(
        JSONB, server_default='{"documents": 0, "sentences": 0, "tokens": 0}'
    )
    index_version: Mapped[str | None] = mapped_column(Text)
    # source and license: {license, attribution, source_url, version} (built-in corpora)
    meta: Mapped[dict] = mapped_column("metadata", JSONB, server_default="{}")
    # semantic index (0011): {status: none|building|ready|stale|failed, sentences, model, built_at, error}
    semantic: Mapped[dict] = mapped_column(JSONB, server_default="{}")
    created_at: Mapped[datetime] = _created()


class Document(Base):
    __tablename__ = "documents"
    __table_args__ = (Index("ix_documents_content_hash", "corpus_id", "content_hash"),)
    id: Mapped[uuid.UUID] = _id()
    corpus_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("corpora.id", ondelete="CASCADE"), index=True
    )
    title: Mapped[str] = mapped_column(Text)
    language: Mapped[str] = mapped_column(Text)
    meta: Mapped[dict] = mapped_column("metadata", JSONB, server_default="{}")
    external_id: Mapped[str | None] = mapped_column(Text)
    text_path: Mapped[str] = mapped_column(Text)
    char_count: Mapped[int] = mapped_column(Integer)
    sentence_count: Mapped[int] = mapped_column(Integer)
    token_count: Mapped[int] = mapped_column(Integer)  # only sizes jobs
    # words as statistics count them (0017); null: not counted yet
    word_count: Mapped[int | None] = mapped_column(Integer)
    # sha256 of the normalized text (engine.parsers.content_hash), for import dedup (0011)
    content_hash: Mapped[str | None] = mapped_column(Text)
    # protected import settings (0015, contracts/p13.md §2.3, §3.2): {format: "conllu"} for CoNLL-U imports;
    # written by the import job only, never by metadata edits
    import_settings: Mapped[dict] = mapped_column(JSONB, server_default="{}")
    created_at: Mapped[datetime] = _created()


class Sentence(Base):
    __tablename__ = "sentences"
    __table_args__ = (UniqueConstraint("document_id", "idx"),)
    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    document_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("documents.id", ondelete="CASCADE")
    )
    idx: Mapped[int] = mapped_column(Integer)
    start_cp: Mapped[int] = mapped_column(Integer)
    end_cp: Mapped[int] = mapped_column(Integer)
    text: Mapped[str] = mapped_column(Text)


class SentenceEmbedding(Base):
    """Sentence vectors of a corpus's semantic index (contracts/p10.md §六); model in Corpus.semantic."""

    __tablename__ = "sentence_embeddings"
    __table_args__ = (
        Index(
            "ix_sentence_embeddings_embedding",
            "embedding",
            postgresql_using="hnsw",
            postgresql_ops={"embedding": "vector_cosine_ops"},
        ),
    )
    sentence_id: Mapped[int] = mapped_column(
        ForeignKey("sentences.id", ondelete="CASCADE"), primary_key=True
    )
    corpus_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("corpora.id", ondelete="CASCADE"), index=True
    )
    embedding = mapped_column(Vector(EMBED_DIM), nullable=False)


class Token(Base):
    __tablename__ = "tokens"
    __table_args__ = (UniqueConstraint("sentence_id", "idx"),)
    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    sentence_id: Mapped[int] = mapped_column(
        ForeignKey("sentences.id", ondelete="CASCADE")
    )
    idx: Mapped[int] = mapped_column(Integer)
    start_cp: Mapped[int] = mapped_column(Integer)
    end_cp: Mapped[int] = mapped_column(Integer)
    form: Mapped[str] = mapped_column(Text)
    pos: Mapped[str | None] = mapped_column(Text)
    lemma: Mapped[str | None] = mapped_column(Text)
    head: Mapped[int | None] = mapped_column(Integer)
    deprel: Mapped[str | None] = mapped_column(Text)


class SentenceAlignment(Base):
    __tablename__ = "sentence_alignments"
    src_sentence_id: Mapped[int] = mapped_column(
        ForeignKey("sentences.id", ondelete="CASCADE"), primary_key=True
    )
    tgt_sentence_id: Mapped[int] = mapped_column(
        ForeignKey("sentences.id", ondelete="CASCADE"), primary_key=True, index=True
    )


class Subcorpus(Base):
    __tablename__ = "subcorpora"
    id: Mapped[uuid.UUID] = _id()
    project_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), index=True
    )
    corpus_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("corpora.id", ondelete="CASCADE"), index=True
    )
    name: Mapped[str] = mapped_column(Text)
    filter: Mapped[dict] = mapped_column(JSONB)
    created_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = _created()


class SavedQuery(Base):
    __tablename__ = "saved_queries"
    id: Mapped[uuid.UUID] = _id()
    project_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), index=True
    )
    name: Mapped[str] = mapped_column(Text)
    query: Mapped[str] = mapped_column(Text)
    scope: Mapped[dict] = mapped_column(JSONB)
    params: Mapped[dict] = mapped_column(JSONB, server_default="{}")
    created_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = _created()


class Job(Base):
    __tablename__ = "jobs"
    __table_args__ = (
        CheckConstraint(_in("kind", JOB_KINDS), name="ck_job_kind"),
        CheckConstraint(_in("state", JOB_STATES), name="ck_job_state"),
        Index("ix_jobs_state_created", "state", "created_at"),
    )
    id: Mapped[uuid.UUID] = _id()
    project_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), index=True
    )
    # null: a system job, in no one's task list (0017: the rebuild of every index)
    owner_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE")
    )
    kind: Mapped[str] = mapped_column(Text)
    params: Mapped[dict] = mapped_column(JSONB)
    state: Mapped[str] = mapped_column(Text, server_default="queued")
    progress: Mapped[dict] = mapped_column(
        JSONB, server_default='{"done": 0, "total": null, "message": ""}'
    )
    result: Mapped[dict | None] = mapped_column(JSONB)
    error: Mapped[dict | None] = mapped_column(JSONB)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.clock_timestamp()
    )
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    heartbeat_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    worker_id: Mapped[str | None] = mapped_column(Text)


class StatResult(Base):
    __tablename__ = "stat_results"
    name: Mapped[str | None] = mapped_column(Text)
    saved_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    saved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    origin: Mapped[str | None] = mapped_column(Text)
    id: Mapped[uuid.UUID] = _id()
    project_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), index=True
    )
    method: Mapped[str] = mapped_column(Text)
    params: Mapped[dict] = mapped_column(JSONB)
    scope: Mapped[dict] = mapped_column(JSONB)
    index_version: Mapped[str | None] = mapped_column(Text)
    totals: Mapped[dict] = mapped_column(JSONB)
    columns: Mapped[list] = mapped_column(JSONB)
    rows_path: Mapped[str] = mapped_column(Text)
    row_count: Mapped[int] = mapped_column(Integer)
    created_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = _created()


class AntconcCheck(Base):
    __tablename__ = "antconc_checks"
    __table_args__ = (
        CheckConstraint(
            "(stat_id IS NULL) <> (search IS NULL)", name="ck_check_target"
        ),
        Index("ix_checks_stat", "stat_id", "created_by"),
        Index("ix_checks_search", "search_key", "created_by"),
    )
    id: Mapped[uuid.UUID] = _id()
    project_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE")
    )
    created_by: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE")
    )
    created_at: Mapped[datetime] = _created()
    stat_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("stat_results.id", ondelete="CASCADE")
    )
    search: Mapped[dict | None] = mapped_column(JSONB(none_as_null=True))
    search_key: Mapped[str | None] = mapped_column(Text)
    name: Mapped[str] = mapped_column(Text)
    file_name: Mapped[str] = mapped_column(Text)
    tool: Mapped[str] = mapped_column(Text)
    job_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("jobs.id", ondelete="CASCADE"))
    summary: Mapped[dict | None] = mapped_column(JSONB(none_as_null=True))


class Excerpt(Base):
    __tablename__ = "excerpts"
    __table_args__ = (
        CheckConstraint(_in("kind", EXCERPT_KINDS), name="ck_excerpts_kind"),
        # one item per example (document + match offsets) and per stat row in a project (migration 0019)
        Index(
            "uq_excerpts_example",
            "project_id",
            text("(ref ->> 'document_id')"),
            text("(ref ->> 'start_cp')"),
            text("(ref ->> 'end_cp')"),
            unique=True,
            postgresql_where=text("kind = 'example'"),
        ),
        Index(
            "uq_excerpts_row",
            "project_id",
            text("(ref ->> 'stat_id')"),
            text("md5(ref ->> 'row_key')"),
            unique=True,
            postgresql_where=text("kind = 'table'"),
        ),
    )
    id: Mapped[uuid.UUID] = _id()
    project_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), index=True
    )
    kind: Mapped[str] = mapped_column(Text)
    title: Mapped[str | None] = mapped_column(Text)
    content: Mapped[dict] = mapped_column(JSONB, server_default="{}")
    updated_at: Mapped[datetime] = _created()
    ref: Mapped[dict] = mapped_column(JSONB)
    text: Mapped[str] = mapped_column(Text)
    source: Mapped[str] = mapped_column(Text)
    note: Mapped[str | None] = mapped_column(Text)
    created_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = _created()


def _server_id():
    return mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
        server_default=func.gen_random_uuid(),
    )


# agent_sessions / agent_messages are written directly by the Node agent service (services/agent).
class AgentSession(Base):
    __tablename__ = "agent_sessions"
    __table_args__ = (
        CheckConstraint(_in("state", AGENT_STATES), name="ck_agent_session_state"),
    )
    id: Mapped[uuid.UUID] = _server_id()
    project_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), index=True
    )
    owner_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    title: Mapped[str] = mapped_column(Text, server_default="")
    scope: Mapped[dict | None] = mapped_column(JSONB)
    state: Mapped[str] = mapped_column(Text, server_default="idle")
    pi_session_path: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = _created()
    updated_at: Mapped[datetime] = _created()


class AgentMessage(Base):
    __tablename__ = "agent_messages"
    __table_args__ = (
        CheckConstraint(_in("role", AGENT_ROLES), name="ck_agent_message_role"),
        Index("ix_agent_messages_session_created", "session_id", "created_at"),
    )
    id: Mapped[uuid.UUID] = _server_id()
    session_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("agent_sessions.id", ondelete="CASCADE")
    )
    role: Mapped[str] = mapped_column(Text)
    content: Mapped[str] = mapped_column(Text, server_default="")
    parts: Mapped[list] = mapped_column(JSONB, server_default="[]")
    tool_calls: Mapped[list] = mapped_column(JSONB, server_default="[]")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.clock_timestamp()
    )
    duration_ms: Mapped[int | None] = mapped_column(Integer)


class AgentToken(Base):
    __tablename__ = "agent_tokens"
    token_hash: Mapped[str] = mapped_column(Text, primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    project_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE")
    )
    created_at: Mapped[datetime] = _created()
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class LabelSet(Base):
    """Built-in sets have project_id null and a unique name (services.api.label_sets.BUILTIN)."""

    __tablename__ = "label_sets"
    __table_args__ = (
        CheckConstraint(_in("kind", LABEL_SET_KINDS), name="ck_label_set_kind"),
        Index(
            "uq_label_sets_builtin_name",
            "name",
            unique=True,
            postgresql_where=text("project_id IS NULL"),
        ),
    )
    id: Mapped[uuid.UUID] = _id()
    project_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), index=True
    )
    name: Mapped[str] = mapped_column(Text)
    kind: Mapped[str] = mapped_column(Text)
    language: Mapped[str | None] = mapped_column(Text)
    labels: Mapped[list] = mapped_column(JSONB)
    created_at: Mapped[datetime] = _created()


class AnnotationLayer(Base):
    __tablename__ = "annotation_layers"
    __table_args__ = (
        CheckConstraint(_in("kind", LAYER_KINDS), name="ck_layer_kind"),
        CheckConstraint(_in("status", LAYER_STATUSES), name="ck_layer_status"),
        CheckConstraint(_in("mode", LAYER_MODES), name="ck_layer_mode"),
        CheckConstraint(
            "level IS NULL OR level IN ('sentence', 'word')", name="ck_layer_level"
        ),
    )
    id: Mapped[uuid.UUID] = _id()
    project_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), index=True
    )
    corpus_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("corpora.id", ondelete="CASCADE"), index=True
    )
    kind: Mapped[str] = mapped_column(Text)
    name: Mapped[str] = mapped_column(Text)
    label_set_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("label_sets.id", ondelete="RESTRICT"), index=True
    )  # null for alignment layers
    source_model: Mapped[str] = mapped_column(Text)
    status: Mapped[str] = mapped_column(Text, server_default="created")
    progress: Mapped[dict] = mapped_column(JSONB)
    document_ids: Mapped[list | None] = mapped_column(JSONB)  # null = whole corpus
    job_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("jobs.id", ondelete="SET NULL")
    )
    error: Mapped[str | None] = mapped_column(Text)
    created_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = _created()
    updated_at: Mapped[datetime] = _created()
    # P5: single = one shared set of annotations (annotator_id = created_by); multi = one set per annotator
    mode: Mapped[str] = mapped_column(Text, server_default="single")
    annotators: Mapped[list] = mapped_column(ARRAY(UUID(as_uuid=True)))
    base_layer_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("annotation_layers.id", ondelete="CASCADE")
    )  # relation layers: the span layer whose spans they connect
    tgt_corpus_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("corpora.id", ondelete="CASCADE")
    )  # alignment layers; corpus_id is the source corpus
    level: Mapped[str | None] = mapped_column(Text)  # alignment: sentence | word
    guideline_document_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("kb_documents.id", ondelete="SET NULL")
    )
    # P8: {"sample": {query, scope, aligned, n, seed, total_hits, created_at}} on sample layers
    meta: Mapped[dict] = mapped_column(JSONB, server_default="{}")


class Annotation(Base):
    """One token of a layer. token_index and head are 1-based (CoNLL-U; head 0 = root), i.e. tokens.idx + 1."""

    __tablename__ = "annotations"
    __table_args__ = (
        CheckConstraint(
            _in("status", ANNOTATION_STATUSES), name="ck_annotation_status"
        ),
        UniqueConstraint(
            "layer_id",
            "document_id",
            "sentence_index",
            "token_index",
            "annotator_id",
            name="uq_annotations_token",
        ),
        Index("ix_annotations_document", "document_id"),
    )
    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    layer_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("annotation_layers.id", ondelete="CASCADE")
    )
    document_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("documents.id", ondelete="CASCADE")
    )
    sentence_index: Mapped[int] = mapped_column(Integer)
    token_index: Mapped[int] = mapped_column(Integer)
    annotator_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE")
    )
    label: Mapped[str | None] = mapped_column(Text)
    head: Mapped[int | None] = mapped_column(Integer)
    source: Mapped[str] = mapped_column(Text)
    status: Mapped[str] = mapped_column(Text, server_default="suggested")
    model_label: Mapped[str | None] = mapped_column(Text)
    model_head: Mapped[int | None] = mapped_column(Integer)
    revision: Mapped[int] = mapped_column(Integer, server_default="0")
    updated_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )


class KbDocument(Base):
    """Literature (file), url, guideline or note; note / guideline Markdown lives in body."""

    __tablename__ = "kb_documents"
    __table_args__ = (
        CheckConstraint(_in("kind", KB_KINDS), name="ck_kb_document_kind"),
        CheckConstraint(_in("status", KB_STATUSES), name="ck_kb_document_status"),
    )
    id: Mapped[uuid.UUID] = _id()
    project_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), index=True
    )
    kind: Mapped[str] = mapped_column(Text)
    title: Mapped[str] = mapped_column(Text)
    source: Mapped[str] = mapped_column(Text, server_default="")
    file_path: Mapped[str | None] = mapped_column(Text)
    text_path: Mapped[str | None] = mapped_column(Text)
    body: Mapped[str | None] = mapped_column(Text)
    meta: Mapped[dict] = mapped_column(JSONB, server_default="{}")
    status: Mapped[str] = mapped_column(Text, server_default="queued")
    error: Mapped[str | None] = mapped_column(Text)
    chunk_count: Mapped[int] = mapped_column(Integer, server_default="0")
    created_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = _created()
    updated_at: Mapped[datetime] = _created()


class KbChunk(Base):
    __tablename__ = "kb_chunks"
    __table_args__ = (
        UniqueConstraint("document_id", "ordinal", name="uq_kb_chunks_ordinal"),
        Index("ix_kb_chunks_tsv", "tsv", postgresql_using="gin"),
        Index(
            "ix_kb_chunks_embedding",
            "embedding",
            postgresql_using="hnsw",
            postgresql_ops={"embedding": "vector_cosine_ops"},
        ),
    )
    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    document_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("kb_documents.id", ondelete="CASCADE")
    )
    ordinal: Mapped[int] = mapped_column(Integer)
    text: Mapped[str] = mapped_column(Text)
    locator: Mapped[dict] = mapped_column(JSONB, server_default="{}")
    embedding = mapped_column(Vector(EMBED_DIM), nullable=True)
    embed_model: Mapped[str | None] = mapped_column(Text)
    tsv = mapped_column(TSVECTOR, nullable=False)


class KbTerm(Base):
    __tablename__ = "kb_terms"
    __table_args__ = (
        UniqueConstraint("project_id", "term", "language", name="uq_kb_terms_term"),
        CheckConstraint(_in("source", TERM_SOURCES), name="ck_kb_term_source"),
        CheckConstraint(_in("status", TERM_STATUSES), name="ck_kb_term_status"),
    )
    id: Mapped[uuid.UUID] = _id()
    project_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE")
    )
    term: Mapped[str] = mapped_column(Text)
    language: Mapped[str] = mapped_column(Text)
    translations: Mapped[list] = mapped_column(JSONB, server_default="[]")
    definition: Mapped[str | None] = mapped_column(Text)
    domain: Mapped[str | None] = mapped_column(Text)
    examples: Mapped[list] = mapped_column(JSONB, server_default="[]")
    source: Mapped[str] = mapped_column(Text, server_default="manual")
    status: Mapped[str] = mapped_column(Text, server_default="draft")
    created_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    confirmed_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = _created()
    updated_at: Mapped[datetime] = _created()


class NoteRef(Base):
    __tablename__ = "note_refs"
    __table_args__ = (
        CheckConstraint(_in("kind", NOTE_REF_KINDS), name="ck_note_ref_kind"),
    )
    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    note_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("kb_documents.id", ondelete="CASCADE"), index=True
    )
    kind: Mapped[str] = mapped_column(Text)
    ref: Mapped[dict] = mapped_column(JSONB)
    created_at: Mapped[datetime] = _created()


def _status_check(name):
    return CheckConstraint(_in("status", ANNOTATION_STATUSES), name=name)


def _layer_fk():
    return mapped_column(ForeignKey("annotation_layers.id", ondelete="CASCADE"))


def _user_fk():
    return mapped_column(ForeignKey("users.id", ondelete="CASCADE"))


class _Reviewed:
    source: Mapped[str] = mapped_column(Text)
    status: Mapped[str] = mapped_column(Text, server_default="suggested")
    revision: Mapped[int] = mapped_column(Integer, server_default="0")
    updated_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )


class SpanAnnotation(_Reviewed, Base):
    """A labelled text span; start_cp / end_cp are document code points, sentence_index null when the span
    crosses sentences."""

    __tablename__ = "span_annotations"
    __table_args__ = (
        _status_check("ck_span_status"),
        CheckConstraint("start_cp >= 0 AND end_cp > start_cp", name="ck_span_range"),
        Index("ix_span_annotations_position", "layer_id", "document_id", "start_cp"),
        Index("ix_span_annotations_document", "document_id"),
    )
    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    layer_id: Mapped[uuid.UUID] = _layer_fk()
    annotator_id: Mapped[uuid.UUID] = _user_fk()
    document_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("documents.id", ondelete="CASCADE")
    )
    sentence_index: Mapped[int | None] = mapped_column(Integer)
    start_cp: Mapped[int] = mapped_column(Integer)
    end_cp: Mapped[int] = mapped_column(Integer)
    label: Mapped[str] = mapped_column(Text)
    attrs: Mapped[dict] = mapped_column(JSONB, server_default="{}")
    model_label: Mapped[str | None] = mapped_column(Text)
    model_attrs: Mapped[dict | None] = mapped_column(JSONB)
    note: Mapped[str | None] = mapped_column(Text)


class RelationAnnotation(_Reviewed, Base):
    __tablename__ = "relation_annotations"
    __table_args__ = (
        _status_check("ck_relation_status"),
        Index("ix_relation_annotations_layer", "layer_id"),
        Index("ix_relation_annotations_from", "from_span_id"),
        Index("ix_relation_annotations_to", "to_span_id"),
    )
    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    layer_id: Mapped[uuid.UUID] = _layer_fk()
    annotator_id: Mapped[uuid.UUID] = _user_fk()
    from_span_id: Mapped[int] = mapped_column(
        ForeignKey("span_annotations.id", ondelete="CASCADE")
    )
    to_span_id: Mapped[int] = mapped_column(
        ForeignKey("span_annotations.id", ondelete="CASCADE")
    )
    label: Mapped[str] = mapped_column(Text)
    model_label: Mapped[str | None] = mapped_column(Text)


class AlignmentAnnotation(_Reviewed, Base):
    """A sentence pair (src_tokens = tgt_tokens = []) or, in word layers, one link between 1-based tokens."""

    __tablename__ = "alignment_annotations"
    __table_args__ = (
        _status_check("ck_alignment_status"),
        Index(
            "ix_alignment_annotations_src",
            "layer_id",
            "src_document_id",
            "src_sentence_index",
        ),
        Index("ix_alignment_annotations_tgt", "tgt_document_id"),
    )
    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    layer_id: Mapped[uuid.UUID] = _layer_fk()
    annotator_id: Mapped[uuid.UUID] = _user_fk()
    src_document_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("documents.id", ondelete="CASCADE")
    )
    src_sentence_index: Mapped[int] = mapped_column(Integer)
    tgt_document_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("documents.id", ondelete="CASCADE")
    )
    tgt_sentence_index: Mapped[int] = mapped_column(Integer)
    src_tokens: Mapped[list] = mapped_column(ARRAY(Integer), server_default="{}")
    tgt_tokens: Mapped[list] = mapped_column(ARRAY(Integer), server_default="{}")
    score: Mapped[float | None] = mapped_column(Float)


class Adjudication(Base):
    """Final value of a disputed target in a multi-annotator layer; it is the effective annotation."""

    __tablename__ = "adjudications"
    __table_args__ = (
        CheckConstraint(_in("target_kind", TARGET_KINDS), name="ck_adjudication_kind"),
        UniqueConstraint(
            "layer_id", "target_kind", "target_key", name="uq_adjudications_target"
        ),
    )
    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    layer_id: Mapped[uuid.UUID] = _layer_fk()
    target_kind: Mapped[str] = mapped_column(Text)
    target_key: Mapped[str] = mapped_column(Text)
    final: Mapped[dict] = mapped_column(JSONB)
    decided_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    decided_at: Mapped[datetime] = _created()


class SentenceReview(Base):
    """An annotator finished a sentence (span / relation layers) or a source sentence (alignment layers)."""

    __tablename__ = "sentence_reviews"
    layer_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("annotation_layers.id", ondelete="CASCADE"), primary_key=True
    )
    annotator_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    document_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("documents.id", ondelete="CASCADE"), primary_key=True
    )
    sentence_index: Mapped[int] = mapped_column(Integer, primary_key=True)
    reviewed_at: Mapped[datetime] = _created()


# ---- operations (0010, contracts/p9.md §一) ----


def _user_fk(**kw):
    return mapped_column(ForeignKey("users.id", ondelete="SET NULL"), **kw)


def _project_fk():
    return mapped_column(ForeignKey("projects.id", ondelete="SET NULL"))


class LlmUsage(Base):
    """One chat-model call: source agent | preannotate | kb_summarize | kb_extract | align | other
    (":estimated" appended when the response had no usage)."""

    __tablename__ = "llm_usage"
    __table_args__ = (
        Index("ix_llm_usage_user_created", "user_id", "created_at"),
        Index("ix_llm_usage_project_created", "project_id", "created_at"),
    )
    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    created_at: Mapped[datetime] = _created()
    user_id: Mapped[uuid.UUID | None] = _user_fk()
    project_id: Mapped[uuid.UUID | None] = _project_fk()
    source: Mapped[str] = mapped_column(Text)
    model: Mapped[str | None] = mapped_column(Text)
    prompt_tokens: Mapped[int] = mapped_column(Integer, server_default="0")
    completion_tokens: Mapped[int] = mapped_column(Integer, server_default="0")
    total_tokens: Mapped[int] = mapped_column(Integer, server_default="0")
    job_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    session_id: Mapped[str | None] = mapped_column(Text)


class AuditLog(Base):
    """Sensitive operations (services/api/audit.py). project_id has no foreign key: entries outlive a purge."""

    __tablename__ = "audit_logs"
    __table_args__ = (
        Index("ix_audit_logs_at", "at"),
        Index("ix_audit_logs_project_at", "project_id", "at"),
        Index("ix_audit_logs_actor_at", "actor_id", "at"),
    )
    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.clock_timestamp()
    )
    actor_id: Mapped[uuid.UUID | None] = _user_fk()
    actor_email: Mapped[str | None] = mapped_column(Text)
    action: Mapped[str] = mapped_column(Text)
    target_type: Mapped[str | None] = mapped_column(Text)
    target_id: Mapped[str | None] = mapped_column(Text)
    target_name: Mapped[str | None] = mapped_column(Text)
    project_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    detail: Mapped[dict] = mapped_column(JSONB, server_default="{}")
    ip: Mapped[str | None] = mapped_column(Text)


class Feedback(Base):
    __tablename__ = "feedback"
    __table_args__ = (
        CheckConstraint(_in("status", FEEDBACK_STATUSES), name="ck_feedback_status"),
    )
    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    created_at: Mapped[datetime] = _created()
    user_id: Mapped[uuid.UUID | None] = _user_fk()
    project_id: Mapped[uuid.UUID | None] = _project_fk()
    page: Mapped[str] = mapped_column(Text, server_default="")
    app_version: Mapped[str] = mapped_column(Text, server_default="")
    text: Mapped[str] = mapped_column(Text)
    status: Mapped[str] = mapped_column(Text, server_default="open")
    admin_note: Mapped[str] = mapped_column(Text, server_default="")
    handled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


# ---- vocabulary level lists (0012, contracts/p10.md §二) ----


class VocabList(Base):
    """A word list with ordered levels; project_id null = built-in (NGSL 1.2, seeded by services/api/vocab.py)."""

    __tablename__ = "vocab_lists"
    id: Mapped[uuid.UUID] = _id()
    project_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), index=True
    )
    name: Mapped[str] = mapped_column(Text)
    language: Mapped[str] = mapped_column(Text)
    levels: Mapped[list] = mapped_column(JSONB)
    source: Mapped[str] = mapped_column(Text, server_default="")
    license: Mapped[str] = mapped_column(Text, server_default="")
    created_by: Mapped[uuid.UUID | None] = _user_fk()
    created_at: Mapped[datetime] = _created()


class VocabEntry(Base):
    __tablename__ = "vocab_entries"
    list_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("vocab_lists.id", ondelete="CASCADE"), primary_key=True
    )
    form: Mapped[str] = mapped_column(Text, primary_key=True)
    level: Mapped[str] = mapped_column(Text)


# ---- demo project and invite links (0014, contracts/p12.md) ----


class Invite(Base):
    """Admin invite link: anyone holding the token opens one account, up to max_uses, until expires_at."""

    __tablename__ = "invites"
    id: Mapped[uuid.UUID] = _id()
    token: Mapped[str] = mapped_column(Text, unique=True)
    note: Mapped[str] = mapped_column(Text)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    max_uses: Mapped[int] = mapped_column(Integer)
    used_count: Mapped[int] = mapped_column(Integer, server_default="0")
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # use_alter: users.invite_id points back here (no create order for the pair)
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey(
            "users.id",
            ondelete="SET NULL",
            use_alter=True,
            name="invites_created_by_fkey",
        )
    )
    created_at: Mapped[datetime] = _created()


class DemoConfig(Base):
    """The one demo row (id 1): project null = demo closed; signup_hint null = default text."""

    __tablename__ = "demo_config"
    __table_args__ = (CheckConstraint("id = 1", name="ck_demo_config_single"),)
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=False)
    project_id: Mapped[uuid.UUID | None] = _project_fk()
    conversation_ids: Mapped[list] = mapped_column(
        ARRAY(UUID(as_uuid=True)), server_default="{}"
    )
    signup_hint: Mapped[str | None] = mapped_column(Text)
    updated_by: Mapped[uuid.UUID | None] = _user_fk()
    updated_at: Mapped[datetime] = _created()


# ---- AntConc profile: stop lists and the BE06 reference word list (0015, contracts/p13.md §五, §六) ----


class Stoplist(Base):
    """A project's stop list: words lower-cased, de-duplicated, in the order given."""

    __tablename__ = "stoplists"
    __table_args__ = (UniqueConstraint("project_id", "name"),)
    id: Mapped[uuid.UUID] = _id()
    project_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), index=True
    )
    name: Mapped[str] = mapped_column(Text)
    words: Mapped[list] = mapped_column(JSONB)
    count: Mapped[int] = mapped_column(Integer)
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = _created()
    updated_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    updated_at: Mapped[datetime] = _created()


class ReferenceWordlist(Base):
    """A built-in reference word list (id "be06"); no row = not imported."""

    __tablename__ = "reference_wordlists"
    __table_args__ = (
        CheckConstraint(
            _in("status", REFERENCE_WORDLIST_STATUSES),
            name="ck_reference_wordlist_status",
        ),
    )
    id: Mapped[str] = mapped_column(Text, primary_key=True)
    name: Mapped[str] = mapped_column(Text)
    files: Mapped[int] = mapped_column(Integer)
    tokens: Mapped[int] = mapped_column(Integer)
    types: Mapped[int] = mapped_column(Integer)
    version: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str] = mapped_column(Text)
    error: Mapped[str | None] = mapped_column(Text)
    # license, citation
    meta: Mapped[dict] = mapped_column("metadata", JSONB, server_default="{}")
    imported_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    imported_at: Mapped[datetime] = _created()


class ReferenceWordlistEntry(Base):
    __tablename__ = "reference_wordlist_entries"
    list_id: Mapped[str] = mapped_column(
        ForeignKey("reference_wordlists.id", ondelete="CASCADE"), primary_key=True
    )
    type_lc: Mapped[str] = mapped_column(Text, primary_key=True)
    freq: Mapped[int] = mapped_column(Integer)
    range: Mapped[int] = mapped_column(Integer)


class HelperDevice(Base):
    __tablename__ = "helper_devices"
    id: Mapped[uuid.UUID] = _id()
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    name: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = _created()
    last_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    token_hash: Mapped[str | None] = mapped_column(Text, unique=True)
    helper_version: Mapped[str] = mapped_column(Text)
    windows: Mapped[str] = mapped_column(Text)
    antconc: Mapped[dict | None] = mapped_column(JSONB(none_as_null=True))
    libraries: Mapped[list] = mapped_column(JSONB, server_default="[]")


class HelperPair(Base):
    __tablename__ = "helper_pairs"
    device_code_hash: Mapped[str] = mapped_column(Text, primary_key=True)
    pair_code: Mapped[str] = mapped_column(Text, unique=True)
    ip: Mapped[str] = mapped_column(Text)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
    device_name: Mapped[str] = mapped_column(Text)
    helper_version: Mapped[str] = mapped_column(Text)
    windows: Mapped[str] = mapped_column(Text)
    device_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("helper_devices.id", ondelete="CASCADE")
    )


class HelperBatch(Base):
    __tablename__ = "helper_batches"
    __table_args__ = (
        CheckConstraint(
            _in(
                "state", ("queued", "running", "paused", "stopping", "stopped", "done")
            ),
            name="ck_helper_batch_state",
        ),
        Index("ix_helper_queue", "device_id", "state", "created_at"),
    )
    id: Mapped[uuid.UUID] = _id()
    device_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("helper_devices.id", ondelete="CASCADE")
    )
    project_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), index=True
    )
    name: Mapped[str] = mapped_column(Text)
    state: Mapped[str] = mapped_column(Text, default="queued")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.clock_timestamp()
    )
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    pause: Mapped[dict | None] = mapped_column(JSONB(none_as_null=True))
    items: Mapped[list["HelperItem"]] = relationship(
        order_by="HelperItem.position",
        cascade="all, delete-orphan",
        passive_deletes=True,
    )


class HelperItem(Base):
    __tablename__ = "helper_items"
    __table_args__ = (
        UniqueConstraint("batch_id", "position"),
        CheckConstraint(
            _in("state", ("queued", "running", "succeeded", "failed", "cancelled")),
            name="ck_helper_item_state",
        ),
    )
    id: Mapped[uuid.UUID] = _id()
    batch_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("helper_batches.id", ondelete="CASCADE")
    )
    position: Mapped[int] = mapped_column(Integer)
    recipe: Mapped[dict] = mapped_column(JSONB)
    # Keep the source id in recipe.source even if the statistic is later deleted.
    search: Mapped[dict | None] = mapped_column(JSONB(none_as_null=True))
    state: Mapped[str] = mapped_column(Text, default="queued")
    step: Mapped[str | None] = mapped_column(Text)
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    failure: Mapped[dict | None] = mapped_column(JSONB(none_as_null=True))
    claim: Mapped[int] = mapped_column(Integer, default=0)
    lease_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    released: Mapped[bool] = mapped_column(Boolean, default=True)
    outcomes: Mapped[dict] = mapped_column(JSONB, default=dict)
    corpus_jobs: Mapped[dict] = mapped_column(JSONB, default=dict)
    success_claim: Mapped[int | None] = mapped_column(Integer)
    manifest: Mapped[dict | None] = mapped_column(JSONB(none_as_null=True))
    check_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("antconc_checks.id", ondelete="SET NULL")
    )
    check_error: Mapped[str | None] = mapped_column(Text)
