"""Built-in reference word lists (contracts/p13.md §六): BE06, imported by a platform admin from the AntConc export
placed on the server (scripts/import_builtin.py be06). Only the lower-cased word list (type, frequency, files) and
its totals are stored; the data never enters the repository and is never offered for download."""

import csv
import hashlib
import io

from fastapi import APIRouter, Request
from fastapi.concurrency import run_in_threadpool
from sqlalchemy import delete, insert, select
from starlette.datastructures import UploadFile  # what request.form() returns

from services.api.access import require_admin
from services.api.auth import CurrentUser, Db
from services.api.errors import ApiError
from services.api.models import ReferenceWordlist, ReferenceWordlistEntry

router = APIRouter(prefix="/api")

BE06 = {
    "id": "be06",
    "name": "BE06",
    "full_name": "BE06 英国英语书面语料库（2006）",
    "language": "en",
    "files": 500,
    "tokens": 1_181_501,  # AntConc's count, punctuation included
    "types": 48_048,  # lower-cased types, punctuation types included
    "license": "Free for research purposes",
    "citation": (
        "Baker, P. (2009). The BE06 Corpus of British English and recent language change. "
        "International Journal of Corpus Linguistics, 14(3), 312–337."
    ),
}
LISTS = {"be06": BE06}
MAX_FILE = 8 * 1024 * 1024
NOT_READY = "内置 BE06 参照词表尚未导入，请联系管理员，或先选择本项目其他语料作参照"


def wordlist_view(spec: dict, row: ReferenceWordlist | None) -> dict:
    view = {
        "id": spec["id"],
        "name": spec["name"],
        "full_name": spec["full_name"],
        "language": spec["language"],
        "files": spec["files"],
        "tokens": spec["tokens"],
        "types": spec["types"],
        "license": spec["license"],
        "citation": spec["citation"],
        "status": row.status if row else "not_imported",
    }
    if row is not None and row.status == "error":
        view["error"] = row.error
    if row is not None and row.status == "ready":
        view["version"] = row.version
    return view


def ready_list(db, list_id: str) -> ReferenceWordlist:
    """The imported list, or 409 BE06_NOT_READY."""
    row = db.get(ReferenceWordlist, list_id)
    if row is None or row.status != "ready":
        raise ApiError(409, "BE06_NOT_READY", NOT_READY)
    return row


def entries(db, list_id: str) -> dict:
    """{type: [freq, range]} of an imported list."""
    return {
        t: [f, r]
        for t, f, r in db.execute(
            select(
                ReferenceWordlistEntry.type_lc,
                ReferenceWordlistEntry.freq,
                ReferenceWordlistEntry.range,
            ).where(ReferenceWordlistEntry.list_id == list_id)
        )
    }


@router.get("/stats/reference-wordlists")
def list_reference_wordlists(user: CurrentUser, db: Db):
    rows = {r.id: r for r in db.scalars(select(ReferenceWordlist))}
    return [wordlist_view(spec, rows.get(k)) for k, spec in LISTS.items()]


def parse_wordlist(raw: bytes) -> list[tuple[str, int, int]]:
    """wordlist_lc.tsv of the AntConc export: header type_lc, freq, range; tab-separated, no quoting."""
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise ApiError(422, "VALIDATION_ERROR", "词表文件不是 UTF-8 文本") from None
    reader = csv.reader(
        io.StringIO(text, newline=""), delimiter="\t", quoting=csv.QUOTE_NONE
    )
    header = next(reader, None)
    if header != ["type_lc", "freq", "range"]:
        raise ApiError(
            422, "VALIDATION_ERROR", "词表文件须以 type_lc、freq、range 为表头"
        )
    rows, seen = [], set()
    for n, row in enumerate(reader, 2):
        if not row:
            continue
        try:
            word, freq, rng = row[0], int(row[1]), int(row[2])
        except (IndexError, ValueError):
            raise ApiError(422, "VALIDATION_ERROR", f"词表第 {n} 行格式不对") from None
        if word in seen or freq < 1 or rng < 1:
            raise ApiError(422, "VALIDATION_ERROR", f"词表第 {n} 行重复或数值不对")
        seen.add(word)
        rows.append((word, freq, rng))
    return rows


def differences(spec: dict, rows, files: int) -> list[str]:
    """What differs from AntConc's counts of the list, as text."""
    got = {
        "tokens": sum(f for _, f, _ in rows),
        "types": len(rows),
        "files": files,
    }
    labels = {"tokens": "总词数", "types": "小写词种", "files": "文档数"}
    out = [
        f"{labels[k]} {got[k]:,}（应为 {spec[k]:,}）" for k in got if got[k] != spec[k]
    ]
    widest = max((r for _, _, r in rows), default=0)
    if widest > spec["files"]:
        out.append(f"文档数最大值 {widest:,} 超过 {spec['files']:,}")
    return out


def _import(db, user, list_id: str, raw: bytes, files: int) -> dict:
    spec = LISTS[list_id]
    rows = parse_wordlist(raw)
    diff = differences(spec, rows, files)
    current = db.get(ReferenceWordlist, list_id)
    if diff:
        message = f"{spec['name']} 词表与 AntConc 计数不一致：" + "；".join(diff)
        if current is None or current.status != "ready":  # a usable list stays as it is
            if current is None:
                current = ReferenceWordlist(id=list_id)
                db.add(current)
            current.name, current.files = spec["name"], spec["files"]
            current.tokens, current.types = spec["tokens"], spec["types"]
            current.status, current.error, current.version = "error", message, None
            current.imported_by = user.id
            db.execute(
                delete(ReferenceWordlistEntry).where(
                    ReferenceWordlistEntry.list_id == list_id
                )
            )
            db.commit()
        raise ApiError(422, "WORDLIST_MISMATCH", message)
    if current is None:
        current = ReferenceWordlist(id=list_id)
        db.add(current)
    current.name, current.files = spec["name"], spec["files"]
    current.tokens, current.types = spec["tokens"], spec["types"]
    current.status, current.error = "ready", None
    current.version = hashlib.sha256(raw).hexdigest()[:16]
    current.meta = {"license": spec["license"], "citation": spec["citation"]}
    current.imported_by = user.id
    db.flush()
    db.execute(
        delete(ReferenceWordlistEntry).where(ReferenceWordlistEntry.list_id == list_id)
    )
    for k in range(0, len(rows), 5000):
        db.execute(
            insert(ReferenceWordlistEntry),
            [
                {"list_id": list_id, "type_lc": w, "freq": f, "range": r}
                for w, f, r in rows[k : k + 5000]
            ],
        )
    db.commit()
    return wordlist_view(spec, current)


@router.post("/admin/reference-wordlists/{list_id}")
async def import_reference_wordlist(
    list_id: str, request: Request, user: CurrentUser, db: Db
):
    """multipart: file = wordlist_lc.tsv of the export, files = number of files of the export (files.tsv rows).
    The counts must equal AntConc's (BE06); a mismatch fails with the differences and keeps a usable list."""
    require_admin(user)
    if list_id not in LISTS:
        raise ApiError(404, "NOT_FOUND", "参照词表不存在")
    if not request.headers.get("content-type", "").startswith("multipart/form-data"):
        raise ApiError(422, "VALIDATION_ERROR", "请以 multipart 上传 file 与 files")
    form = await request.form(max_files=1, max_fields=5)
    try:
        upload = form.get("file")
        if not isinstance(upload, UploadFile):
            raise ApiError(422, "VALIDATION_ERROR", "缺少词表文件 file")
        raw = await upload.read(MAX_FILE + 1)
        try:
            files = int(str(form.get("files") or ""))
        except ValueError:
            raise ApiError(422, "VALIDATION_ERROR", "files 须为整数") from None
    finally:
        await form.close()
    if len(raw) > MAX_FILE:
        raise ApiError(413, "TOO_LARGE", "词表文件过大")
    return await run_in_threadpool(_import, db, user, list_id, raw, files)
