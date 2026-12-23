import os
import shutil
import uuid
from datetime import UTC, datetime, timedelta
from uuid import UUID

from fastapi import APIRouter
from fastapi.responses import FileResponse
from sqlalchemy import and_, case, exists, func, not_, or_, select

from services.api.access import (
    WRITE,
    Paging,
    check_token_project,
    project_role,
    require_project,
    token_project,
)
from services.api.auth import CurrentUser, Db
from services.api.errors import ApiError, forbidden, not_found
from services.api.models import (
    JOB_STATES,
    AnnotationLayer,
    AntconcCheck,
    Corpus,
    Document,
    Job,
    KbDocument,
    StatResult,
    Subcorpus,
    User,
)
from services.api.storage import corpus_key, export_path, index_dir, index_stage
from services.api.usage import check_quota
from services.api.views import job_view

router = APIRouter(prefix="/api")

ACTIVE = ("queued", "running")
CORPUS_STATUS_FOR_KIND = {"import": "importing", "index": "indexing"}
HEAVY_KINDS = ("import", "index", "embed_corpus")  # long lane (embed_corpus: always)
_HUGE = 2**62


def light_limits() -> tuple[int, int]:
    """(LIGHT_IMPORT_BYTES, LIGHT_INDEX_TOKENS): imports with a smaller upload and index builds of
    corpora with fewer tokens are short jobs (worker-light takes them too; every worker takes short
    jobs first)."""
    return (
        int(os.environ.get("LIGHT_IMPORT_BYTES") or 5 * 1024 * 1024),
        int(os.environ.get("LIGHT_INDEX_TOKENS") or 1_000_000),
    )


def small_heavy():
    """SQL condition: an import/index job small enough to be a short job. Jobs without a recorded
    size (older jobs, admin scripts) are long."""
    max_bytes, max_tokens = light_limits()
    return or_(
        and_(
            Job.kind == "import",
            func.coalesce(Job.params["bytes"].as_integer(), _HUGE) < max_bytes,
        ),
        and_(
            Job.kind == "index",
            func.coalesce(Job.params["tokens"].as_integer(), _HUGE) < max_tokens,
        ),
    )


def short_lane():
    """SQL condition: the job is in the short lane (anything but a long import/index)."""
    return or_(not_(Job.kind.in_(HEAVY_KINDS)), small_heavy())


def claim_order():
    """Order in which workers take queued jobs: short lane first, then oldest first."""
    return case((short_lane(), 0), else_=1), Job.created_at, Job.id


def queue_ahead(db, job) -> int | None:
    """Queued job: jobs of its lane that run before it (running, or queued earlier). None otherwise.
    Inside job_views the positions come from one query for the whole page."""
    if job.state != "queued":
        return None
    cached = db.info.get("queue_ahead")
    if cached is not None and job.id in cached:
        return cached[job.id]
    lane = short_lane()
    same = lane if db.scalar(select(lane).where(Job.id == job.id)) else not_(lane)
    return db.scalar(
        select(func.count())
        .select_from(Job)
        .where(
            same,
            or_(
                Job.state == "running",
                and_(
                    Job.state == "queued",
                    or_(
                        Job.created_at < job.created_at,
                        and_(Job.created_at == job.created_at, Job.id < job.id),
                    ),
                ),
            ),
        )
    )


def live_index(corpus) -> bool:
    """The corpus has a searchable index: imports and rebuilds keep it serving (status stays
    ready/stale, the corpus view shows `updating`) until the new index replaces it."""
    return bool(corpus.index_version) and corpus.status in ("ready", "stale")


def index_progress(db, corpus_id) -> dict | None:
    """The running or else queued index build of a corpus, whoever started it: {state, done, total, unit}."""
    job = db.scalar(
        select(Job)
        .where(
            Job.kind == "index",
            Job.state.in_(ACTIVE),
            Job.params["corpus_id"].astext == str(corpus_id),
        )
        .order_by(Job.state == "queued", Job.created_at)
        .limit(1)
    )
    if job is None:
        return None
    progress = {key: job.progress.get(key) for key in ("done", "total", "unit")}
    return {"state": job.state, **progress}


def check_ready(db, corpus) -> None:
    """409 CORPUS_NOT_READY with what the corpus is waiting for (contracts/p15.md §4.5, §7.3) unless it has a
    searchable index."""
    if not live_index(corpus):
        reason = f"「{corpus.name}」{_missing_index(db, corpus)}"
        raise ApiError(409, "CORPUS_NOT_READY", reason)


def index_missing(name: str) -> ApiError:
    """409 for a corpus whose index files are gone although the database says it has an index."""
    message = f"「{name}」的索引文件缺失，请重建索引"
    return ApiError(409, "CORPUS_NOT_READY", message)


def _missing_index(db, corpus) -> str:
    later = "，完成后可检索和计算"
    if build := index_progress(db, corpus.id):
        if build["state"] == "queued":
            return "等待建索引" + later
        if not build["total"]:
            return "正在建索引" + later
        done = f"（{build['done']} / {build['total']} {build['unit'] or '篇'}）"
        return "正在建索引" + done + later
    if corpus.status == "importing":
        return "正在导入" + later
    if corpus.status == "empty":
        return "还没有文档"
    if not corpus.error:  # a cancelled build
        return "还没有索引，请重建索引"
    last = db.scalar(
        select(Job.kind)
        .where(
            Job.kind.in_(CORPUS_STATUS_FOR_KIND),
            Job.params["corpus_id"].astext == str(corpus.id),
        )
        .order_by(Job.created_at.desc())
        .limit(1)
    )
    return f"{'导入' if last == 'import' else '建索引'}失败：{corpus.error}"


def corpus_tokens(db, corpus_id) -> int:
    return int(
        db.scalar(
            select(func.coalesce(func.sum(Document.token_count), 0)).where(
                Document.corpus_id == corpus_id
            )
        )
    )


EXPORT_TYPES = {
    "csv": "text/csv",
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "conllu": "text/plain; charset=utf-8",
    "tbx": "application/xml",
    "md": "text/markdown; charset=utf-8",
    "brat": "application/zip",
    "qdpx": "application/zip",
    "json": "application/json",
    "tmx": "application/xml",
    "zip": "application/zip",  # tidy data as CSV: table and codebook
}


def enqueue(db, kind, params, owner_id, project_id, job_id=None):
    job = Job(
        id=job_id or uuid.uuid4(),
        kind=kind,
        params=params,
        owner_id=owner_id,
        project_id=project_id,
        state="queued",
        progress={"done": 0, "total": None, "message": ""},
    )
    db.add(job)
    db.flush()
    return job


def has_active_job(db, corpus_id, kinds, exclude=None):
    stmt = select(Job.id).where(
        Job.state.in_(ACTIVE),
        Job.kind.in_(kinds),
        Job.params["corpus_id"].astext == str(corpus_id),
    )
    if exclude:
        stmt = stmt.where(Job.id != exclude)
    return db.scalar(select(exists(stmt))) or False


def recover_index(db, corpus, job):
    """Called with the stopped job locked, before another build may publish."""
    from engine import cwb

    stage = index_stage(corpus.id, job.id)
    if not stage.exists():
        return False
    rebuild = cwb.rollback_publish(
        index_dir(corpus.id), corpus_key(corpus.id), stage, corpus.index_version
    )
    if rebuild:
        if not has_active_job(db, corpus.id, ["index"], job.id):
            enqueue(db, "index", job.params, job.owner_id, job.project_id)
        corpus.status, corpus.error = "indexing", None
    shutil.rmtree(stage, ignore_errors=True)
    return rebuild


def settle_corpus(db, corpus_id, stopped_job_id):
    """Corpus status after an import/index job stops without success."""
    corpus = db.get(Corpus, corpus_id)
    if not corpus:
        return
    stopped = db.get(Job, stopped_job_id)
    index = stopped is not None and stopped.kind == "index"
    if index and recover_index(db, corpus, stopped):
        return
    if live_index(corpus):  # the old index keeps serving
        if index:
            corpus.status = "stale"  # documents may have changed since it was built
        return
    if has_active_job(db, corpus_id, ["import"], stopped_job_id):
        corpus.status = "importing"
    elif has_active_job(db, corpus_id, ["index"], stopped_job_id):
        corpus.status = "indexing"
    elif db.scalar(select(exists().where(Document.corpus_id == corpus_id))):
        corpus.status = "stale"
    else:
        corpus.status = "empty"


def settle_layer(db, job, message):
    """Layer state after its pre-annotation job stops without success."""
    layer = db.get(AnnotationLayer, job.params["layer_id"])
    if (
        layer
        and layer.job_id == job.id
        and layer.status in ("created", "preannotating")
    ):
        if (
            job.state == "cancelled"
            and job.started_at is None
            and "previous_status" in job.params
        ):
            layer.status = job.params["previous_status"]
            layer.error = job.params["previous_error"]
        else:
            layer.status, layer.error = "failed", message


def settle_kb_document(db, job, message):
    """Document state after its kb_import job stops without success: earlier chunks stay searchable."""
    doc = db.get(KbDocument, job.params["document_id"])
    if doc and doc.status != "ready":
        doc.status = "ready" if doc.chunk_count else "failed"
        doc.error = message


def export_retention_days() -> int:
    """EXPORT_RETENTION_DAYS: the worker maintenance job deletes export files older than this."""
    return int(os.environ.get("EXPORT_RETENTION_DAYS") or 30)


def uses_llm(db, job) -> bool:
    """Jobs that call the chat model (quota-checked when started, services.api.usage)."""
    p = job.params or {}
    if job.kind == "kb_summarize":
        return True
    if job.kind == "kb_extract":
        return p.get("source") == "literature" or p.get("method") == "model"
    if job.kind == "preannotate":
        layer = (
            db.get(AnnotationLayer, UUID(p["layer_id"])) if p.get("layer_id") else None
        )
        return layer is not None and layer_uses_llm(layer)
    return False


def layer_uses_llm(layer) -> bool:
    """Pre-annotation by the chat model: span and relation layers, word-level alignment."""
    return layer.kind in ("span", "relation") or (
        layer.kind == "alignment" and layer.level == "word"
    )


def _owner_only():
    """These jobs are private to the browser session's user, even for project owners."""
    return or_(
        Job.kind == "antconc_check",
        and_(Job.kind == "export", Job.params["source"].astext == "corpus_text"),
    )


def _load(db, job_id, user, manage=False) -> Job:
    row = db.execute(select(Job, _owner_only()).where(Job.id == job_id)).one_or_none()
    if not row or row[0].params.get("helper_item_id"):
        raise not_found("任务")
    job, private = row
    check_token_project(user, job.project_id)
    if private:
        if token_project(user):
            raise forbidden()
        if job.owner_id != user.id:
            raise not_found("任务")
    role = project_role(db, job.project_id, user) if job.project_id else None
    if job.project_id is not None and role is None:
        raise not_found("任务")  # also for its creator once removed from the project
    if job.owner_id == user.id:
        return job
    if job.project_id is None and not user.is_admin:
        raise not_found("任务")
    if manage and role not in WRITE and job.project_id is not None:
        raise forbidden()
    return job


def _uuid(value):
    try:
        return UUID(str(value)) if value else None
    except ValueError:
        return None


def _summary_refs(params) -> dict:
    """{model: ids} that job_summary looks up for one job's params."""
    refs = {Corpus: set(), Subcorpus: set(), AnnotationLayer: set()}
    refs.update({KbDocument: set(), StatResult: set(), AntconcCheck: set()})
    p = params or {}
    for key, model in (
        ("corpus_id", Corpus),
        ("layer_id", AnnotationLayer),
        ("document_id", KbDocument),
        ("stat_id", StatResult),
        ("check_id", AntconcCheck),
    ):
        refs[model].add(_uuid(p.get(key)))
    request = p.get("request") or {}  # search exports
    for scope in (*map(p.get, ("scope", "target", "reference")), request.get("scope")):
        if isinstance(scope, dict):
            refs[Corpus].add(_uuid(scope.get("corpus_id")))
            refs[Subcorpus].add(_uuid(scope.get("subcorpus_id")))
    return refs


def _queue_positions(db, jobs) -> dict:
    """{job id: queue_ahead} for the queued jobs, from one query over the running and queued jobs."""
    queued = [j for j in jobs if j.state == "queued"]
    if not queued:
        return {}
    active = db.execute(
        select(Job.id, Job.state, Job.created_at, short_lane()).where(
            Job.state.in_(ACTIVE)
        )
    ).all()
    lane = {row[0]: row[3] for row in active}
    out = {}
    for j in queued:
        mine = lane.get(j.id)
        out[j.id] = sum(
            1
            for jid, state, created, short in active
            if short == mine
            and (state == "running" or (created, jid) < (j.created_at, j.id))
        )
    return out


def job_views(db, jobs) -> list[dict]:
    """job_view of many jobs with batched lookups: owners and the corpora, subcorpora, layers, documents and
    statistics their summaries name are loaded one query per table into the session (job_view's db.get then
    finds them without a query), and the queue positions come from one query."""
    ids = {User: {j.owner_id for j in jobs}}
    for j in jobs:
        for model, found in _summary_refs(j.params).items():
            ids.setdefault(model, set()).update(found)
    keep = []  # the session's identity map holds objects weakly
    for model, wanted in ids.items():
        wanted.discard(None)
        if wanted:
            keep += db.scalars(select(model).where(model.id.in_(wanted))).all()
    db.info["queue_ahead"] = _queue_positions(db, jobs)
    try:
        return [job_view(j) for j in jobs]
    finally:
        db.info.pop("queue_ahead", None)
        del keep


def page_of_jobs(db, paging, stmt):
    page = paging.run(db, stmt, lambda job: job)
    page["items"] = job_views(db, page["items"])
    return page


def job_counts(db, stmt) -> dict:
    """概况 of the jobs page over every job of the list (not one page), so 失败 matches the 失败 view's total:
    running, queued, failed, and succeeded since local midnight (server TZ)."""
    jobs = stmt.order_by(None).subquery()
    by_state = dict(
        db.execute(select(jobs.c.state, func.count()).group_by(jobs.c.state)).all()
    )
    midnight = (
        datetime.now().astimezone().replace(hour=0, minute=0, second=0, microsecond=0)
    )
    today = db.scalar(
        select(func.count())
        .select_from(jobs)
        .where(jobs.c.state == "succeeded", jobs.c.finished_at >= midnight)
    )
    return {
        "running": by_state.get("running", 0),
        "queued": by_state.get("queued", 0),
        "failed": by_state.get("failed", 0),
        "succeeded_today": today or 0,
    }


def _listed(of):
    """The jobs people started, those not finished first, then newest first: a long import stays in sight however many
    short jobs follow it. System jobs are in no list (contracts/p15.md §7.3)."""
    stmt = select(Job).where(
        of, Job.owner_id.is_not(None), Job.params["helper_item_id"].astext.is_(None)
    )
    return stmt.order_by(Job.state.in_(ACTIVE).desc(), Job.created_at.desc(), Job.id)


def _filtered(stmt, user, state, mine):
    """The 运行中 / 失败 / 我发起的 views of the jobs page: filtered before paging, so the total counts them."""
    if state is not None:
        if state not in JOB_STATES:
            raise ApiError(422, "VALIDATION_ERROR", "未知任务状态")
        stmt = stmt.where(Job.state == state)
    if mine:
        stmt = stmt.where(Job.owner_id == user.id)
    return stmt


@router.get("/projects/{project_id}/jobs")
def list_jobs(
    project_id: UUID,
    user: CurrentUser,
    db: Db,
    paging: Paging,
    state: str | None = None,
    mine: bool = False,
):
    require_project(db, project_id, user)
    visible = _owner_only().is_not(True)
    if not token_project(user):
        visible = or_(visible, Job.owner_id == user.id)
    stmt = _listed(Job.project_id == project_id).where(visible)
    page = page_of_jobs(db, paging, _filtered(stmt, user, state, mine))
    return {**page, "counts": job_counts(db, stmt)}


@router.get("/jobs")
def list_builtin_jobs(
    user: CurrentUser,
    db: Db,
    paging: Paging,
    builtin: bool = False,
    state: str | None = None,
    mine: bool = False,
):
    """Jobs of built-in corpora (project_id null), for platform admins."""
    if not user.is_admin or token_project(user):
        raise forbidden()
    if not builtin:
        raise ApiError(422, "VALIDATION_ERROR", "请选择内置语料的任务")
    stmt = _listed(Job.project_id.is_(None))
    page = page_of_jobs(db, paging, _filtered(stmt, user, state, mine))
    return {**page, "counts": job_counts(db, stmt)}


@router.get("/jobs/{job_id}")
def get_job(job_id: UUID, user: CurrentUser, db: Db):
    return job_view(_load(db, job_id, user))


@router.post("/jobs/{job_id}/cancel")
def cancel_job(job_id: UUID, user: CurrentUser, db: Db):
    job = _load(db, job_id, user, manage=True)
    cancel_active(db, job)
    db.commit()
    return job_view(job)


def cancel_active(db, job):
    db.refresh(job, with_for_update=True)
    if job.state not in ACTIVE:
        raise ApiError(409, "JOB_FINISHED", "任务已结束")
    stop(db, job)


def stop(db, job):
    """Mark an active job cancelled (the worker's cancel watcher stops it) and settle what it worked on."""
    job.state = "cancelled"
    job.finished_at = datetime.now(UTC)
    if job.kind in CORPUS_STATUS_FOR_KIND:
        settle_corpus(db, job.params["corpus_id"], job.id)
    if job.kind == "preannotate":
        settle_layer(db, job, "预标已取消")
    if job.kind == "kb_import":
        settle_kb_document(db, job, "导入已取消")


@router.post("/jobs/{job_id}/retry")
def retry_job(job_id: UUID, user: CurrentUser, db: Db):
    job = _load(db, job_id, user, manage=True)
    if job.kind == "antconc_check":
        from services.api.antconc_checks import retry_check

        return job_view(retry_check(db, user, UUID(job.params["check_id"]), job.id))
    if job.state not in ("failed", "cancelled"):
        raise ApiError(409, "JOB_NOT_RETRYABLE", "只能重试失败或已取消的任务")
    if job.kind == "export" and job.params.get("source") == "stats":
        from services.api.stats import ExportInput, export_stat

        return export_stat(
            UUID(job.params["stat_id"]),
            ExportInput(format=job.params["format"]),
            user,
            db,
        )
    if uses_llm(db, job):
        check_quota(db, user)
    if job.kind == "import" and db.scalar(
        select(
            exists().where(
                Job.state.in_(ACTIVE), Job.params["dir"].astext == job.params["dir"]
            )
        )
    ):
        raise ApiError(409, "JOB_IN_PROGRESS", "这批文件已在导入")
    if job.kind in CORPUS_STATUS_FOR_KIND:
        corpus = db.get(Corpus, job.params["corpus_id"])
        if not corpus:
            raise not_found("语料库")
        if not live_index(corpus):
            corpus.status = CORPUS_STATUS_FOR_KIND[job.kind]
        corpus.error = None
    if job.kind == "kb_import":
        doc = db.get(KbDocument, job.params["document_id"])
        if not doc:
            raise not_found("文档")
        doc.status, doc.error = "queued", None
    new = enqueue(db, job.kind, job.params, user.id, job.project_id)
    db.commit()
    return job_view(new)


@router.get("/jobs/{job_id}/download")
def download(job_id: UUID, user: CurrentUser, db: Db):
    job = _load(db, job_id, user)
    if job.kind != "export" or job.state != "succeeded":
        raise ApiError(409, "NO_FILE", "任务没有可下载的文件")
    fmt = job.params["format"]
    path = export_path(job.id, fmt)
    if not path.exists():
        expired = job.finished_at and job.finished_at <= datetime.now(UTC) - timedelta(
            days=export_retention_days()
        )
        if expired:
            raise ApiError(410, "EXPORT_EXPIRED", "导出文件已过期，请重新导出")
        raise not_found("导出文件")
    return FileResponse(
        path, media_type=EXPORT_TYPES[fmt], filename=job.result["filename"]
    )
