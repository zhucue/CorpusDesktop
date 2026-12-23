"""Private comparisons against an uploaded tab-separated export."""

import json
import shutil
from itertools import islice
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Form, Query, Response, UploadFile
from fastapi.responses import FileResponse
from pydantic import AwareDatetime, ValidationError
from sqlalchemy import func, select

from engine import replicate
from engine.methods import METHODS
from services.api import jobs, search
from services.api.access import human_only, require_project
from services.api.auth import CurrentUser, Db
from services.api.db import data_dir
from services.api.errors import ApiError, forbidden, not_found
from services.api.models import AntconcCheck, Job, StatResult, Subcorpus
from services.api.replicate import SearchRecipeInput, search_recipe, stat_recipe
from services.api.views import job_view

router = APIRouter(prefix="/api")
MAX_BYTES = 50 * 1024 * 1024


class Upload(search.StrictInput):
    file: UploadFile
    stat_id: UUID | None = None
    search: str | None = None


class CheckSearch(search.SearchDefinition, search.Order):
    index_version: str
    doc_sig: str
    created_at: AwareDatetime


def check_dir(cid):
    return data_dir() / "antconc-checks" / str(cid)


def _browser(user):
    human_only(user)
    if user.is_demo:
        raise forbidden()


def _load(db, user, cid, *, lock=False):
    _browser(user)
    stmt = select(AntconcCheck).where(
        AntconcCheck.id == cid, AntconcCheck.created_by == user.id
    )
    check = db.scalar(stmt.with_for_update() if lock else stmt)
    if check is None:
        raise ApiError(404, "NOT_FOUND", "核对记录不存在或已删除")
    require_project(db, check.project_id, user)
    return check


def _summary(check, job):
    result = {
        "id": check.id,
        "created_at": check.created_at,
        "file_name": check.file_name,
        "tool": check.tool,
        "state": job.state,
        "summary": check.summary,
    }
    if check.search:
        result.update(sort=check.search["sort"], sort_mode=check.search["sort_mode"])
    return result


def _view(check, job):
    target = (
        {"kind": "stat", "stat_id": check.stat_id}
        if check.stat_id
        else {"kind": "search", "search_key": check.search_key, "search": check.search}
    )
    return {
        **_summary(check, job),
        "target": {**target, "name": check.name},
        "error": job.error,
        "job": job_view(job),
    }


def _enqueue(db, check):
    params = {"check_id": str(check.id)}
    if check.search:
        params.update(
            rows_index_version=check.search["index_version"],
            rows_doc_sig=check.search["doc_sig"],
        )
    job = jobs.enqueue(db, "antconc_check", params, check.created_by, check.project_id)
    check.job_id = job.id
    return job


def _target(db, user, project_id, upload):
    if (upload.stat_id is None) == (upload.search is None):
        raise ApiError(422, "VALIDATION_ERROR", "请选择一条统计结果或检索")
    if upload.stat_id is not None:
        stat = db.get(StatResult, upload.stat_id)
        if stat is None or stat.project_id != project_id:
            raise ApiError(404, "NOT_FOUND", "统计结果不存在或已删除")
        return stat_recipe(db, user, stat.id), None
    try:
        body = CheckSearch.model_validate_json(upload.search)
    except ValidationError:
        raise ApiError(422, "VALIDATION_ERROR", "检索定义或版本无效") from None
    if body.scope.subcorpus_id:
        sub = db.get(Subcorpus, body.scope.subcorpus_id)
        if sub is None or sub.project_id != project_id:
            raise not_found("子库")
    request = SearchRecipeInput.model_validate(body.model_dump(exclude={"created_at"}))
    request.project_id = project_id
    saved = body.model_dump(mode="json", exclude_none=True)
    saved["created_at"] = json.loads(upload.search)["created_at"]
    data = search_recipe(db, user, request)
    if data["supported"] and not data["checkable"]:
        raise ApiError(409, "CHECK_TOO_MANY_HITS", data["check_reason"])
    return data, saved


@router.post("/projects/{project_id}/antconc-checks")
def upload_check(
    project_id: UUID,
    upload: Annotated[Upload, Form(media_type="multipart/form-data")],
    user: CurrentUser,
    db: Db,
):
    _browser(user)
    require_project(db, project_id, user)
    check, job = create_check(db, user, project_id, upload)
    try:
        db.commit()
    except Exception:
        shutil.rmtree(check_dir(check.id), ignore_errors=True)
        raise
    return _view(check, job)


def create_check(db, user, project_id, upload):
    """Validate, parse and enqueue. The caller commits the whole operation."""
    file = upload.file
    name = (file.filename or "").replace("\\", "/").rsplit("/", 1)[-1]
    if not name.lower().endswith(".txt"):
        raise ApiError(422, "CHECK_UNRECOGNIZED", replicate.UNRECOGNIZED)
    if file.size is not None and file.size > MAX_BYTES:
        raise ApiError(
            413, "CHECK_TOO_LARGE", "文件超过 50 MB，请缩小语料范围后重新运行和导出"
        )
    data, saved = _target(db, user, project_id, upload)
    if not data["checkable"]:
        raise ApiError(409, "NOT_REPRODUCIBLE", data["check_reason"])
    source = data["source"]
    check = AntconcCheck(
        id=uuid4(),
        created_by=user.id,
        project_id=project_id,
        stat_id=upload.stat_id,
        search=saved,
        search_key=source.get("search_key"),
        name=source["name"],
        file_name=name,
        tool=data["tool"],
    )
    folder = check_dir(check.id)
    # Maintenance must not classify a partially parsed upload as an orphan.
    db.execute(select(func.pg_advisory_xact_lock(func.hashtext(f"check:{check.id}"))))
    folder.mkdir(parents=True)
    try:
        with (folder / "antconc.jsonl").open("w", encoding="utf-8") as out:
            for record in replicate.parse_upload(
                file.file.read(), check.tool, METHODS.get(data["method"], "KWIC")
            ):
                out.write(json.dumps(record, ensure_ascii=False) + "\n")
        job = _enqueue(db, check)
        db.add(check)
        db.flush()
    except Exception as exc:
        shutil.rmtree(folder, ignore_errors=True)
        if isinstance(exc, replicate.CheckError):
            raise ApiError(422, exc.code, str(exc)) from None
        raise
    return check, job


@router.get("/projects/{project_id}/antconc-checks")
def list_checks(
    project_id: UUID,
    user: CurrentUser,
    db: Db,
    stat_id: UUID | None = None,
    search_key: str | None = None,
):
    _browser(user)
    require_project(db, project_id, user)
    if (stat_id is None) == (search_key is None):
        raise ApiError(422, "VALIDATION_ERROR", "请选择一条统计结果或检索")
    stmt = (
        select(AntconcCheck, Job)
        .join(Job, Job.id == AntconcCheck.job_id)
        .where(
            AntconcCheck.project_id == project_id,
            AntconcCheck.created_by == user.id,
            AntconcCheck.stat_id == stat_id
            if stat_id
            else AntconcCheck.search_key == search_key,
        )
        .order_by(AntconcCheck.created_at.desc(), AntconcCheck.id.desc())
    )
    return [_summary(c, j) for c, j in db.execute(stmt)]


@router.get("/antconc-checks/{check_id}")
def get_check(check_id: UUID, user: CurrentUser, db: Db):
    check = _load(db, user, check_id)
    return _view(check, db.get(Job, check.job_id))


def _result(db, user, cid, filename):
    check = _load(db, user, cid)
    job = db.get(Job, check.job_id)
    path = check_dir(cid) / filename
    if job.state != "succeeded" or not path.is_file():
        raise not_found("核对结果")
    return path, check, job


@router.get("/antconc-checks/{check_id}/rows")
def rows(
    check_id: UUID,
    user: CurrentUser,
    db: Db,
    filter: Literal["all", "same", "diff", "antconc_only", "platform_only"] = "all",
    cause: str | None = None,
    page: int = Query(1, ge=1),
    page_size: int = Query(100, ge=1, le=500),
):
    path, _, job = _result(db, user, check_id, "rows.jsonl")
    items, total = [], 0
    start = (page - 1) * page_size
    with path.open(encoding="utf-8") as stream:
        if filter == "all" and not cause:
            items = [
                json.loads(line) for line in islice(stream, start, start + page_size)
            ]
            return {
                "items": items,
                "total": job.result["rows"],
                "page": page,
                "page_size": page_size,
            }
        for line in stream:
            row = json.loads(line)
            if cause and row["cause"] != cause:
                continue
            if filter == "diff" and row["status"] == "same":
                continue
            if filter not in {"all", "diff"} and row["status"] != filter:
                continue
            if start <= total < start + page_size:
                items.append(row)
            total += 1
    return {"items": items, "total": total, "page": page, "page_size": page_size}


@router.get("/antconc-checks/{check_id}/report")
def report(check_id: UUID, user: CurrentUser, db: Db):
    path, check, job = _result(db, user, check_id, "report.xlsx")
    name = replicate.clean_name(check.name)
    return FileResponse(
        path,
        filename=f"核对 AntConc-{name}-{job.finished_at.astimezone():%Y%m%d-%H%M}.xlsx",
        media_type=jobs.EXPORT_TYPES["xlsx"],
    )


def retry_check(db, user, cid, job_id=None):
    check = _load(db, user, cid, lock=True)
    job = db.get(Job, check.job_id, populate_existing=True)
    if (job_id and job.id != job_id) or job.state not in {"failed", "cancelled"}:
        raise ApiError(409, "JOB_NOT_RETRYABLE", "只能重试失败或已取消的任务")
    new = _enqueue(db, check)
    db.commit()
    return new


@router.post("/antconc-checks/{check_id}/retry")
def retry(check_id: UUID, user: CurrentUser, db: Db):
    job = retry_check(db, user, check_id)
    return _view(db.get(AntconcCheck, check_id), job)


@router.delete("/antconc-checks/{check_id}", status_code=204)
def delete(check_id: UUID, user: CurrentUser, db: Db):
    check = _load(db, user, check_id, lock=True)
    if db.get(Job, check.job_id).state in jobs.ACTIVE:
        raise ApiError(409, "CHECK_RUNNING", "核对进行中，完成或取消后才能删除")
    db.delete(check)
    db.commit()
    shutil.rmtree(check_dir(check_id), ignore_errors=True)
    return Response(status_code=204)
