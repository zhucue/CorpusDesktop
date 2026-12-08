"""Worker process: polls `jobs` with FOR UPDATE SKIP LOCKED and runs one job at a time.

Several workers may run side by side. WORKER_KINDS limits the job kinds one takes (empty = all);
WORKER_SMALL_IMPORTS=1 lets a worker limited by WORKER_KINDS also take small import/index jobs
(services.api.jobs.small_heavy). Every worker takes short-lane jobs first, then the oldest; an index
job waits while another index build of the same corpus runs. A running job's heartbeat_at is refreshed every HEARTBEAT_SECONDS, and jobs whose heartbeat went
stale (their worker died) are failed at startup and by a periodic reaper. At startup a worker also fails
running jobs carrying its own WORKER_ID: a restarted container keeps its hostname, so they are dead.
The compose healthcheck reads DATA_DIR/worker-health/<WORKER_ID> (touch_health).
A cancelled job stops within about CANCEL_POLL_SECONDS + 1 s (Run.cancel). The worker taking small imports
(worker-light) also runs the daily maintenance (services.worker.maintenance)."""

import json
import logging
import os
import socket
import threading
import time
from datetime import UTC, datetime, timedelta

from sqlalchemy import and_, exists, func, or_, select, update
from sqlalchemy.orm import aliased

from services.api.db import data_dir, session, transaction
from services.api.errors import ApiError
from services.api.jobs import (
    HEAVY_KINDS,
    claim_order,
    live_index,
    settle_corpus,
    settle_kb_document,
    settle_layer,
    small_heavy,
)
from services.api.models import JOB_KINDS, Corpus, Job
from services.worker.errors import system_failure

log = logging.getLogger("worker")
POLL_SECONDS = 1.0
HEARTBEAT_SECONDS = 30
REAP_SECONDS = 300
CANCEL_POLL_SECONDS = 2.0  # a running job's state is read at most this often (Run.poll)
MAINTENANCE_CHECK_SECONDS = 3600
STALE_AFTER = timedelta(minutes=10)
LEGACY_STALE_AFTER = timedelta(hours=24)
INDEX_KINDS = ("index", "antconc_index")  # builds of one corpus never run side by side
WORKER_ID = os.environ.get("WORKER_ID") or socket.gethostname()


class Cancelled(Exception):
    pass


class JobFailed(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code, self.message = code, message


class Run:
    """Handle passed to tasks: progress updates double as cancellation checks.

    `cancel` (threading.Event) is set once the job is no longer running (cancelled): by progress(), and while
    the job runs under run_once by a watcher reading Job.state every CANCEL_POLL_SECONDS. check() raises
    Cancelled when it is set (no database round trip); engine calls take the event itself (CQP and CWB tools
    are killed, see engine.stats.cancellable)."""

    def __init__(self, job):
        self.id, self.kind, self.params = job.id, job.kind, job.params
        self.owner_id, self.project_id = job.owner_id, job.project_id
        self.cancel = threading.Event()

    def progress(self, done, total=None, message="", unit=None):
        """unit: what done/total count (字 / 个文件 / 篇), shown next to the numbers."""
        value = {"done": done, "total": total, "message": message}
        if unit:
            value["unit"] = unit
        with transaction() as db:
            state = db.scalar(
                update(Job)
                .where(Job.id == self.id)
                .values(progress=value)
                .returning(Job.state)
            )
        if state != "running":
            self.cancel.set()
            raise Cancelled

    def poll(self):
        """Read Job.state; sets `cancel` when the job is no longer running. Returns whether it is set."""
        with session() as db:
            state = db.scalar(select(Job.state).where(Job.id == self.id))
        if state != "running":
            self.cancel.set()
        return self.cancel.is_set()

    def check(self):
        """Between blocks of work (Stanza chunks, model batches, export pages)."""
        if self.cancel.is_set():
            raise Cancelled

    def lock(self, db):
        """Lock the job row inside the task's final transaction; cancel waits for it."""
        state = db.scalar(select(Job.state).where(Job.id == self.id).with_for_update())
        if state != "running":
            raise Cancelled

    def succeed(self, db, result):
        job = db.get(Job, self.id)
        job.state, job.result, job.finished_at = "succeeded", result, now()
        if job.progress.get("total") is not None:
            job.progress = {
                **job.progress,
                "done": job.progress["total"],
                "message": "",
            }


def now():
    return datetime.now(UTC)


def worker_kinds():
    """WORKER_KINDS: comma list of job kinds this worker takes; empty = all kinds.
    WORKER_HEAVY=0 additionally drops the long-running import/index kinds."""
    kinds = [
        k.strip() for k in os.environ.get("WORKER_KINDS", "").split(",") if k.strip()
    ]
    if os.environ.get("WORKER_HEAVY", "1") == "0":
        kinds = [k for k in kinds or JOB_KINDS if k not in HEAVY_KINDS]
    return kinds


def claim(kinds=None, small_imports=None):
    kinds = worker_kinds() if kinds is None else kinds
    if small_imports is None:
        small_imports = os.environ.get("WORKER_SMALL_IMPORTS", "0") == "1"
    other = aliased(Job)
    with transaction() as db:
        q = select(Job).where(
            Job.state == "queued",
            # one build of a corpus's indexes at a time: the index build also makes the AntConc word
            # sequence, so it and an antconc_index backfill of the same corpus wait for each other
            ~and_(
                Job.kind.in_(INDEX_KINDS),
                exists().where(
                    other.kind.in_(INDEX_KINDS),
                    other.state == "running",
                    other.params["corpus_id"].astext == Job.params["corpus_id"].astext,
                ),
            ),
            # params.not_before (epoch seconds): a delayed job, e.g. a note re-index after the last edit
            or_(
                ~Job.params.has_key("not_before"),
                Job.params["not_before"].as_float()
                <= func.extract("epoch", func.now()),
            ),
        )
        if kinds:
            allowed = Job.kind.in_(kinds)
            q = q.where(or_(allowed, small_heavy()) if small_imports else allowed)
        job = db.scalar(
            q.order_by(*claim_order()).limit(1).with_for_update(skip_locked=True)
        )
        if job is None:
            return None
        if job.kind in INDEX_KINDS and claimed_build(db, job.params["corpus_id"]):
            return None
        job.state, job.started_at = "running", now()
        job.heartbeat_at, job.worker_id = func.now(), WORKER_ID
        return Run(job)


def claimed_build(db, corpus_id) -> bool:
    """Whether another build of the corpus is running, asked under a transaction lock per corpus: the query above
    cannot see a build another worker claimed and has not committed yet, so two claims of one corpus would both
    succeed. The lock makes them take turns (it lasts until this claim commits); the second one asks again, sees
    the first one's build running and leaves its job queued."""
    db.execute(select(func.pg_advisory_xact_lock(func.hashtext(f"index:{corpus_id}"))))
    return bool(
        db.scalar(
            select(
                exists().where(
                    Job.kind.in_(INDEX_KINDS),
                    Job.state == "running",
                    Job.params["corpus_id"].astext == corpus_id,
                )
            )
        )
    )


def heartbeat(job_id):
    with transaction() as db:
        db.execute(
            update(Job)
            .where(Job.id == job_id, Job.state == "running")
            .values(heartbeat_at=func.now())
        )


def touch_health():
    """DATA_DIR/worker-health/<WORKER_ID> mtime = last sign of life; the compose healthcheck wants it
    fresher than 90 s. Touched every main-loop round and, during a job, with each heartbeat. The first write
    holds {"kinds": [...]} (empty = all kinds) for 管理 › 系统."""
    try:
        path = data_dir() / "worker-health" / WORKER_ID
        path.parent.mkdir(parents=True, exist_ok=True)
        if path.is_file() and path.stat().st_size:
            path.touch()
        else:
            path.write_text(json.dumps({"kinds": worker_kinds()}), encoding="utf-8")
    except OSError:
        log.exception("health file update failed")


def _beat(job_id, stop):
    while not stop.wait(HEARTBEAT_SECONDS):
        touch_health()
        try:
            heartbeat(job_id)
        except Exception:
            log.exception("heartbeat for job %s failed", job_id)


def _watch(run, stop):
    """Set run.cancel soon after the job is cancelled, also while a task is inside one long engine call."""
    while not stop.wait(CANCEL_POLL_SECONDS):
        try:
            if run.poll():
                return
        except Exception:
            log.exception("cancel check for job %s failed", run.id)


def recover(own=False):
    """Fail running jobs whose worker is gone: heartbeat older than STALE_AFTER, or (jobs claimed
    before heartbeats existed) no heartbeat and started more than LEGACY_STALE_AFTER ago.
    own=True (worker startup) also fails jobs claimed under this WORKER_ID, whatever their heartbeat.
    Jobs of other live workers are never touched. They cannot resume; the user retries manually."""
    dead = [
        Job.heartbeat_at < func.now() - STALE_AFTER,
        and_(
            Job.heartbeat_at.is_(None),
            Job.started_at < func.now() - LEGACY_STALE_AFTER,
        ),
    ]
    if own:
        dead.append(Job.worker_id == WORKER_ID)
    with transaction() as db:
        jobs = db.scalars(
            select(Job)
            .where(Job.state == "running", or_(*dead))
            .with_for_update(skip_locked=True)
        ).all()
        for job in jobs:
            log.warning(
                "job %s %s stale (worker %s), failing", job.id, job.kind, job.worker_id
            )
            job.state, job.finished_at = "failed", now()
            job.error = {"code": "WORKER_RESTARTED", "message": "执行中断，请重试"}
            if job.kind in ("import", "index"):
                _corpus_failed(db, job, job.error["message"])
            if job.kind == "antconc_index":
                _antconc_failed(db, job, job.error["message"])
            if job.kind == "preannotate":
                settle_layer(db, job, job.error["message"])
            if job.kind == "kb_import":
                settle_kb_document(db, job, job.error["message"])


def _corpus_failed(db, job, message):
    """A corpus with a live index keeps serving it: a failed import changed nothing, a failed index
    build leaves it stale."""
    corpus = db.get(Corpus, job.params["corpus_id"])
    if not corpus:
        return
    corpus.error = message
    if not live_index(corpus):
        corpus.status = "failed"
    elif job.kind == "index":
        corpus.status = "stale"


def _antconc_failed(db, job, message):
    from services.worker.antconc_tasks import antconc_failed

    antconc_failed(db, job, message)


def _fail(run, error):
    with transaction() as db:
        updated = db.execute(
            update(Job)
            .where(Job.id == run.id, Job.state == "running")
            .values(state="failed", error=error, finished_at=now())
        ).rowcount
        if updated and run.kind in ("import", "index"):
            _corpus_failed(db, run, error["message"])
        if updated and run.kind == "antconc_index":
            _antconc_failed(db, run, error["message"])
        if updated and run.kind == "kb_import":
            settle_kb_document(db, run, error["message"])


def execute(run):
    from engine import cwb
    from services.worker import embed_tasks, llm, tasks

    log.info("job %s %s start", run.id, run.kind)
    try:
        with llm.job(run):
            (tasks.HANDLERS | embed_tasks.HANDLERS)[run.kind](run)
    except (Cancelled, cwb.Cancelled):
        log.info("job %s cancelled", run.id)
        if run.kind in ("import", "index"):
            with transaction() as db:
                settle_corpus(db, run.params["corpus_id"], run.id)
        if run.kind == "antconc_index":
            with transaction() as db:
                _antconc_failed(db, run, "AntConc 口径索引补建已取消，请重建索引")
        return
    except (JobFailed, ApiError) as e:
        _fail(run, {"code": e.code, "message": e.message})
        log.info("job %s failed: %s", run.id, e.message)
        return
    except Exception as e:
        log.exception("job %s crashed", run.id)
        # a missing file or full disk reads as such, without the server path; anything else keeps its message
        code, message = system_failure(e, run.kind) or ("INTERNAL", str(e)[:500])
        _fail(run, {"code": code, "message": message})
        return
    log.info("job %s done", run.id)


def run_once():
    run = claim()
    if run:
        stop = threading.Event()
        threads = [
            threading.Thread(target=_beat, args=(run.id, stop), daemon=True),
            threading.Thread(target=_watch, args=(run, stop), daemon=True),
        ]
        for t in threads:
            t.start()
        try:
            execute(run)
        finally:
            stop.set()
            for t in threads:
                t.join()
    return run is not None


def reap():
    while True:
        time.sleep(REAP_SECONDS)
        try:
            recover()
        except Exception:
            log.exception("reaper failed")


def warm_embeddings():
    """Load (on first start: download) the knowledge base embedding model while jobs run."""
    from engine.kb import embed

    started = time.monotonic()
    try:
        embed.load(download=True)
        log.info(
            "embedding model %s ready in %.1f s",
            embed.model_name(),
            time.monotonic() - started,
        )
    except embed.EmbedUnavailable as e:
        log.warning("embedding model unavailable: %s", e)


def maintenance_enabled():
    """WORKER_MAINTENANCE=1/0; by default the worker taking small imports (worker-light) runs maintenance."""
    flag = os.environ.get("WORKER_MAINTENANCE") or os.environ.get(
        "WORKER_SMALL_IMPORTS", "0"
    )
    return flag == "1"


def maintain():
    from services.worker import maintenance

    while True:
        try:
            maintenance.run_if_due()
        except Exception:
            log.exception("maintenance failed")
        time.sleep(MAINTENANCE_CHECK_SECONDS)


def main():
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(message)s")
    recover(own=True)
    threading.Thread(target=reap, daemon=True).start()
    threading.Thread(target=warm_embeddings, daemon=True).start()
    if maintenance_enabled():
        threading.Thread(target=maintain, daemon=True).start()
    log.info("worker %s ready, kinds: %s", WORKER_ID, ",".join(worker_kinds()) or "all")
    while True:
        touch_health()
        if not run_once():
            time.sleep(POLL_SECONDS)


if __name__ == "__main__":
    # `python -m` loads this file as `__main__`; tasks import `services.worker.main`. Run that module so
    # JobFailed / Cancelled raised by tasks are the classes `execute` catches (else every JobFailed
    # was reported as INTERNAL).
    from services.worker import main as worker

    worker.main()
