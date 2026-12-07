"""Stop lists (contracts/p13.md §五): project stop lists for frequency and keywords, both profiles. A statistic hides
the rows whose lower-cased type is in the list; totals, ranks and measures stay as they are. Results keep a
snapshot of the words (params.stoplist), so editing or deleting a list changes no saved result."""

import re
from datetime import datetime
from typing import Annotated
from urllib.parse import quote
from uuid import UUID

from fastapi import APIRouter, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.exceptions import RequestValidationError
from fastapi.responses import Response
from pydantic import BaseModel, Field, ValidationError
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from starlette.datastructures import UploadFile  # what request.form() returns

from services.api.access import READ, WRITE, human_only, require_project
from services.api.auth import CurrentUser, Db
from services.api.errors import ApiError, not_found
from services.api.models import Stoplist, User

router = APIRouter(prefix="/api")

MAX_WORDS = 10_000
MAX_WORD = 100
MAX_FILE = 1024 * 1024
FILE_TYPES = (".txt", ".csv")
_SPLIT = re.compile(r"[\s,，]+")

Name = Annotated[str, Field(min_length=1, max_length=60)]


class StoplistInput(BaseModel):
    name: Name
    words: str


class StoplistPatch(BaseModel):
    name: Name | None = None
    words: str | None = None


def parse_words(text: str) -> list[str]:
    """Entries split at line breaks, commas (半角 or 全角), tabs and spaces; trimmed, lower-cased, de-duplicated in
    order, empty entries dropped. Raises ApiError on an empty or oversized list."""
    words = list(dict.fromkeys(w.lower() for w in _SPLIT.split(text) if w))
    if not words:
        raise ApiError(422, "STOPLIST_EMPTY", "文件为空或没有有效词条")
    if len(words) > MAX_WORDS:
        raise ApiError(413, "STOPLIST_TOO_LARGE", "停用词表最多 10,000 个词")
    long = next((w for w in words if len(w) > MAX_WORD), None)
    if long is not None:
        raise ApiError(422, "VALIDATION_ERROR", f"停用词每条最多 100 字：{long[:20]}…")
    return words


def _name(value: str) -> str:
    name = (value or "").strip()
    if not 1 <= len(name) <= 60:
        raise ApiError(422, "VALIDATION_ERROR", "停用词表名称须为 1–60 字")
    return name


def summary_view(s: Stoplist, db) -> dict:
    user = db.get(User, s.updated_by) if s.updated_by else None
    return {
        "id": s.id,
        "project_id": s.project_id,
        "name": s.name,
        "count": s.count,
        "updated_at": s.updated_at,
        "updated_by": (
            {"id": user.id, "display_name": user.display_name} if user else None
        ),
    }


def stoplist_view(s: Stoplist, db) -> dict:
    return {**summary_view(s, db), "words": list(s.words)}


def load_stoplist(db, stoplist_id, user, roles=READ) -> Stoplist:
    s = db.get(Stoplist, stoplist_id)
    if s is None:
        raise not_found("停用词表")
    require_project(db, s.project_id, user, roles)
    return s


def snapshot(db, stoplist_id, project_id, user) -> dict:
    """params.stoplist of a statistic: {id, name, words, count}. The list must belong to the statistic's project
    (404 otherwise)."""
    s = db.get(Stoplist, stoplist_id)
    if s is None or s.project_id != project_id:
        raise not_found("停用词表")
    require_project(db, s.project_id, user)
    return {"id": str(s.id), "name": s.name, "words": list(s.words), "count": s.count}


def _save(db, s: Stoplist):
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise ApiError(409, "STOPLIST_NAME_TAKEN", "已有同名停用词表") from None


def _taken(db, project_id, name, exclude=None) -> bool:
    stmt = select(func.count()).where(
        Stoplist.project_id == project_id, Stoplist.name == name
    )
    if exclude is not None:
        stmt = stmt.where(Stoplist.id != exclude)
    return bool(db.scalar(stmt))


def _create(db, project_id, user, name, text):
    require_project(db, project_id, user, WRITE)
    name, words = _name(name), parse_words(text)
    if _taken(db, project_id, name):
        raise ApiError(409, "STOPLIST_NAME_TAKEN", "已有同名停用词表")
    s = Stoplist(
        project_id=project_id,
        name=name,
        words=words,
        count=len(words),
        created_by=user.id,
        updated_by=user.id,
    )
    db.add(s)
    _save(db, s)
    return stoplist_view(s, db)


def _file_text(raw: bytes) -> str:
    try:
        return raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise ApiError(422, "STOPLIST_ENCODING", "文件不是 UTF-8 文本") from None


@router.get("/projects/{project_id}/stoplists")
def list_stoplists(project_id: UUID, user: CurrentUser, db: Db):
    require_project(db, project_id, user)
    rows = db.scalars(
        select(Stoplist)
        .where(Stoplist.project_id == project_id)
        .order_by(Stoplist.name, Stoplist.id)
    ).all()
    return {"items": [summary_view(s, db) for s in rows]}


@router.post("/projects/{project_id}/stoplists")
async def create_stoplist(
    project_id: UUID, request: Request, user: CurrentUser, db: Db
):
    """JSON {name, words: text} or multipart name + file (UTF-8 .txt / .csv, at most 1 MB)."""
    human_only(user)
    if request.headers.get("content-type", "").startswith("multipart/form-data"):
        if int(request.headers.get("content-length") or 0) > MAX_FILE + 64 * 1024:
            raise ApiError(413, "STOPLIST_TOO_LARGE", "文件超过 1 MB")
        form = await request.form(max_files=1, max_fields=5)
        try:
            upload = form.get("file")
            if not isinstance(upload, UploadFile) or not upload.filename:
                raise ApiError(422, "VALIDATION_ERROR", "请选择 .txt 或 .csv 文件")
            if not upload.filename.lower().endswith(FILE_TYPES):
                raise ApiError(422, "VALIDATION_ERROR", "停用词表文件须为 .txt 或 .csv")
            raw = await upload.read(MAX_FILE + 1)
            if len(raw) > MAX_FILE:
                raise ApiError(413, "STOPLIST_TOO_LARGE", "文件超过 1 MB")
            name = str(form.get("name") or "")
        finally:
            await form.close()
        text = _file_text(raw)
        return await run_in_threadpool(_create, db, project_id, user, name, text)
    try:
        data = StoplistInput.model_validate(await request.json())
    except ValidationError as e:
        raise RequestValidationError(e.errors()) from None
    except ValueError:
        raise ApiError(
            422, "VALIDATION_ERROR", "请求体须为 JSON 或 multipart"
        ) from None
    return await run_in_threadpool(_create, db, project_id, user, data.name, data.words)


@router.get("/stoplists/{stoplist_id}")
def get_stoplist(stoplist_id: UUID, user: CurrentUser, db: Db):
    return stoplist_view(load_stoplist(db, stoplist_id, user), db)


@router.get("/stoplists/{stoplist_id}/download")
def download_stoplist(stoplist_id: UUID, user: CurrentUser, db: Db):
    s = load_stoplist(db, stoplist_id, user)
    body = "".join(f"{w}\n" for w in s.words)
    filename = quote(f"{s.name}.txt")
    return Response(
        body.encode("utf-8"),
        media_type="text/plain; charset=utf-8",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{filename}"},
    )


@router.patch("/stoplists/{stoplist_id}")
def update_stoplist(stoplist_id: UUID, body: StoplistPatch, user: CurrentUser, db: Db):
    human_only(user)
    s = load_stoplist(db, stoplist_id, user, WRITE)
    if body.name is not None:
        name = _name(body.name)
        if _taken(db, s.project_id, name, exclude=s.id):
            raise ApiError(409, "STOPLIST_NAME_TAKEN", "已有同名停用词表")
        s.name = name
    if body.words is not None:
        words = parse_words(body.words)
        s.words, s.count = words, len(words)
    s.updated_by, s.updated_at = user.id, datetime.now().astimezone()
    _save(db, s)
    return stoplist_view(s, db)


@router.delete("/stoplists/{stoplist_id}", status_code=204)
def delete_stoplist(stoplist_id: UUID, user: CurrentUser, db: Db):
    human_only(user)
    s = load_stoplist(db, stoplist_id, user, WRITE)
    db.delete(s)
    db.commit()
