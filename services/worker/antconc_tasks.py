"""AntConc profile jobs (contracts/p13.md §二, §4.1–4.3, §五–§七): the AntConc word sequence built with every index
build (IndexWords) or backfilled for corpora indexed before it existed (antconc_index jobs), the Word and Keyword
statistics computed on it, and their exports.

Scope membership comes from the database (the same filter clauses as the P10 statistics); counts come only from
the AntConc index (engine.antconc.word_list). Results record params.profile = antconc and params.snapshot: per side
the scope, the platform index version and the AntConc word sequence version actually read, and for BE06 the
imported word list version (contracts/p13.md §2.5)."""

import csv
import json
import uuid
from datetime import UTC, datetime
from pathlib import Path

from openpyxl import Workbook
from openpyxl.cell import WriteOnlyCell
from openpyxl.styles import Font
from sqlalchemy import select

from engine import antconc, nlp
from services.api import reference_wordlists
from services.api.db import session, transaction
from services.api.jobs import has_active_job
from services.api.models import (
    Corpus,
    Document,
    ReferenceWordlist,
    StatResult,
    Subcorpus,
    User,
)
from services.api.search import Scope, resolve_scope
from services.api.storage import corpus_key, export_path, index_dir, stats_path
from services.worker.main import JobFailed, log

CONLLU = {"format": "conllu"}
PENDING = "该语料的 AntConc 口径索引尚未生成"
SIDES = {"target": "目标", "reference": "参照"}
LIKELIHOOD_NAMES = {"ll4": "四项式对数似然", "ll2": "二项式对数似然"}
EFFECT_NAMES = {"dice": "Dice", "log_ratio": "Log Ratio"}
THRESHOLD_NAMES = {
    "all": "全部显示",
    "p05": "p < 0.05",
    "p01": "p < 0.01",
    "p001": "p < 0.001",
    "p0001": "p < 0.0001",
}


def source_of(doc) -> str:
    """Word source of a stored document (engine.antconc.word_source)."""
    return antconc.word_source(
        doc.language, getattr(doc, "import_settings", None), nlp.lang_code
    )


def _now():
    return datetime.now(UTC).isoformat()


def built_state(info: antconc.Info) -> dict:
    return {
        "version": info.version,
        "tokens": info.tokens,
        "documents": info.documents,
        "built_at": _now(),
    }


# ---------------------------------------------------------------- word sequence


class IndexWords:
    """The AntConc word sequence built alongside an index build (services.worker.tasks.run_index). A failure here
    does not fail the index build: the corpus keeps its usable version, if any, and records the error."""

    def __init__(self, corpus_id):
        self.builder, self.info, self.error = None, None, None
        try:
            self.builder = antconc.Builder(index_dir(corpus_id), corpus_key(corpus_id))
        except Exception as e:  # noqa: BLE001 (recorded; the index build goes on)
            self._failed(e)

    def _failed(self, e):
        log.exception("AntConc word sequence build failed")
        self.error = str(e)[:500] or type(e).__name__
        if self.builder is not None:
            self.builder.abort()
            self.builder = None

    def wrap(self, stream):
        """Pass (document id, Document) through, adding each document's words; encodes at the end."""
        for doc_id, doc in stream:
            if self.builder is not None:
                try:
                    self.builder.add(
                        doc_id, antconc.document_words(doc, source_of(doc))
                    )
                except Exception as e:  # noqa: BLE001 (recorded; the index build goes on)
                    self._failed(e)
            yield doc_id, doc
        if self.builder is not None:
            try:
                self.builder.encode()
            except Exception as e:  # noqa: BLE001 (recorded; the index build goes on)
                self._failed(e)

    def switch(self):
        if self.builder is not None:
            try:
                self.info = self.builder.switch()
            except Exception as e:  # noqa: BLE001 (recorded; the index build goes on)
                self._failed(e)

    def abort(self):
        if self.builder is not None:
            self.builder.abort()

    def state(self, old: dict | None) -> dict:
        """Corpus.antconc_index after the build."""
        if self.info is not None:
            return built_state(self.info)
        return {**(old or {}), "error": self.error or "AntConc 口径索引生成失败"}


def run_antconc_index(run):
    """Build the AntConc word sequence of a corpus from its stored texts and tokens (no re-annotation); the
    platform index version stays as it is. An index build queued or running for the corpus makes it anyway."""
    from services.worker.tasks import _load_documents

    corpus_id = uuid.UUID(run.params["corpus_id"])
    with session() as db:
        corpus = db.get(Corpus, corpus_id)
        if corpus is None:
            raise JobFailed("CORPUS_DELETED", "语料库已删除")
        if has_active_job(db, corpus_id, ["import", "index"]):
            skipped = True
        else:
            skipped = False
            docs = db.execute(
                select(Document.id, Document.token_count)
                .where(Document.corpus_id == corpus_id)
                .order_by(Document.created_at, Document.id)
            ).all()
    if skipped:
        with transaction() as db:
            run.lock(db)
            run.succeed(db, {"skipped": "索引任务会一并生成 AntConc 口径索引"})
        return
    builder = antconc.Builder(index_dir(corpus_id), corpus_key(corpus_id))
    try:
        for doc_id, doc in _load_documents(docs, run):
            builder.add(doc_id, antconc.document_words(doc, source_of(doc)))
        builder.encode()
        with transaction() as db:
            run.lock(db)
            corpus = db.get(Corpus, corpus_id, with_for_update=True)
            if corpus is None:
                raise JobFailed("CORPUS_DELETED", "语料库已删除")
            info = builder.switch()
            corpus.antconc_index = built_state(info)
            run.succeed(db, {"version": info.version, "tokens": info.tokens})
    except BaseException:
        builder.abort()
        raise


def antconc_failed(db, job, message):
    """antconc_index job failed or cancelled: a usable version keeps serving; the error is shown."""
    corpus = db.get(Corpus, uuid.UUID(job.params["corpus_id"]))
    if corpus is not None:
        corpus.antconc_index = {**(corpus.antconc_index or {}), "error": message}


# ---------------------------------------------------------------- statistics


def _side(db, user, scope: Scope) -> dict:
    """A scope's documents (from the database), its result info and its snapshot."""
    from services.worker.tasks import _scope_docs, _scope_info

    corpus, _ = resolve_scope(db, scope, user)
    info = _scope_info(db, scope, corpus)
    snapshot = {**info, "index_version": corpus.index_version}
    if scope.subcorpus_id:
        snapshot["subcorpus_filter"] = db.get(Subcorpus, scope.subcorpus_id).filter
    return {
        "corpus_id": corpus.id,
        "docs": list(_scope_docs(db, corpus, scope)),
        "info": info,
        "snapshot": snapshot,
        "language": nlp.lang_code(corpus.language),
        "search_scope": scope.model_dump(mode="json", exclude_none=True),
    }


def _wordlist_side(db, list_id) -> dict:
    row = db.get(ReferenceWordlist, list_id)
    if row is None or row.status != "ready":
        raise JobFailed("BE06_NOT_READY", reference_wordlists.NOT_READY)
    spec = reference_wordlists.LISTS[list_id]
    wl = antconc.WordList(
        reference_wordlists.entries(db, list_id),
        row.tokens,
        row.files,
        None,
        row.version,
    )
    info = {"wordlist": list_id, "name": row.name}
    return {
        "word_list": wl,
        "info": info,
        "snapshot": {**info, "version": row.version},
        "language": spec["language"],
    }


def _word_list(side) -> antconc.WordList:
    if "word_list" in side:
        return side["word_list"]
    try:
        wl = antconc.word_list(
            index_dir(side["corpus_id"]), corpus_key(side["corpus_id"]), side["docs"]
        )
    except antconc.NotBuilt:
        raise JobFailed("ANTCONC_INDEX_PENDING", PENDING) from None
    side["snapshot"]["antconc_version"] = wl.version
    return wl


def _changed(recorded, actual) -> bool:
    """Recompute: a side counts as changed when nothing was recorded or a recorded version differs."""
    if not recorded:
        return True
    return any(actual.get(k) != v for k, v in recorded.items())


def recompute_note(recompute, target, reference) -> str | None:
    """contracts/p13.md §七: the line on a recomputed result when versions differ or were not recorded."""
    if not recompute:
        return None
    t = _changed(recompute.get("target"), target["snapshot"])
    r = reference is not None and _changed(
        recompute.get("reference"), reference["snapshot"]
    )
    if t and r:
        return "语料与参照库已更新，按当前版本重算"
    if t:
        return "语料已更新，按当前版本重算"
    if r:
        return "参照库按当前版本重算"
    return None


def run_antconc_stats(run):
    p = run.params
    method = p["method"]
    with session() as db:
        user = db.get(User, run.owner_id)
        key = "scope" if method == "frequency" else "target"
        target = _side(db, user, Scope.model_validate(p[key]))
        reference = None
        if method == "keywords":
            ref = p["reference"]
            if ref.get("wordlist"):
                reference = _wordlist_side(db, ref["wordlist"])
            else:
                reference = _side(db, user, Scope.model_validate(ref))
    run.progress(0, None, "计算")
    stop = (p.get("stoplist") or {}).get("words")
    target_wl = _word_list(target)
    try:
        if method == "frequency":
            table = antconc.frequency(target_wl, p["min_freq"], p["min_range"], stop)
        else:
            table = antconc.keywords(
                target_wl,
                _word_list(reference),
                likelihood=p["likelihood"],
                threshold=p["threshold"],
                effect=p["effect"],
                show_negative=p["show_negative"],
                min_freq=p["min_freq"],
                min_range=p["min_range"],
                stopwords=stop,
            )
    except antconc.EmptyWords as e:
        side = target if e.side == "target" else reference
        raise JobFailed(
            "EMPTY_WORDS",
            f"{SIDES[e.side]}「{side['info']['name']}」中没有可计数的词（AntConc 口径只计字母组成的词）",
        ) from None
    except ValueError as e:
        raise JobFailed("STATS_INVALID", str(e)) from e
    notes = []
    note = recompute_note(p.get("recompute"), target, reference)
    if note:
        notes.append(note)
    languages = (target["language"], reference and reference["language"])
    if all(languages) and languages[0] != languages[1]:
        notes.append(f"目标（{languages[0]}）与参照（{languages[1]}）语言不同")
    if notes:
        table.totals["notes"] = notes
    for row in table.rows:
        row["search_scope"] = target["search_scope"]
    params = {k: v for k, v in p.items() if k not in ("method", "recompute")}
    params["profile"] = "antconc"
    if reference is not None:
        params["reference"] = reference["info"]
    params["snapshot"] = {"target": target["snapshot"]}
    if reference is not None:
        params["snapshot"]["reference"] = reference["snapshot"]
    if p.get("recompute"):
        params["recomputed_from"] = p["recompute"]["from"]
    stat_id = uuid.uuid4()
    path = stats_path(stat_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps({"rows": table.rows}, ensure_ascii=False), encoding="utf-8"
    )
    try:
        with transaction() as db:
            run.lock(db)
            db.add(
                StatResult(
                    id=stat_id,
                    project_id=run.project_id,
                    method=method,
                    params=params,
                    scope=target["info"],
                    index_version=target["snapshot"]["index_version"],
                    totals=table.totals,
                    columns=table.columns,
                    rows_path=str(path),
                    row_count=table.row_count,
                    created_by=run.owner_id,
                )
            )
            run.succeed(db, {"stat_id": str(stat_id)})
    except BaseException:
        path.unlink(missing_ok=True)
        raise


# ---------------------------------------------------------------- export (contracts/p13.md §4.1)


def number_text(v) -> str:
    """CSV / Word text of a decimal: 3 places, zero-padded, ASCII minus."""
    return f"{v:.3f}"


def _head(stat, totals) -> list[str]:
    p = stat.params or {}
    method = stat.method
    parts = ["AntConc 口径"]
    if method == "keywords":
        parts.append(LIKELIHOOD_NAMES.get(p.get("likelihood"), p.get("likelihood")))
        threshold = p.get("threshold") or ""
        name = THRESHOLD_NAMES.get(threshold.removesuffix("_bonf"), threshold)
        if threshold.endswith("_bonf"):
            name += "（Bonferroni）"
        critical = totals.get("critical")
        extra = f"，m = {totals.get('m', 0):,}"
        if critical is not None:
            extra += f"，临界值 {critical:.3f}"
        parts.append(f"门槛 {name}{extra}")
        parts.append(f"效应量 {EFFECT_NAMES.get(p.get('effect'), p.get('effect'))}")
        if p.get("show_negative"):
            parts.append("负关键词")
    parts.append(f"最低频次 {p.get('min_freq', 1)}")
    parts.append(f"最低文档数 {p.get('min_range', 1)}")
    label = "频次" if method == "frequency" else "关键词"
    head = [f"统计：{label}（{'；'.join(parts)}）"]
    name = (stat.scope or {}).get("name", "")
    if method == "frequency":
        ttr = totals.get("ttr")
        ttr_text = f"{ttr * 100:.2f}%" if ttr is not None else "—"
        head.append(
            f"范围：{name}，{totals.get('docs', 0):,} 篇，{totals.get('tokens', 0):,} 词次，"
            f"{totals.get('types', 0):,} 词种，TTR {ttr_text}（AntConc 口径：只计字母组成的词）"
        )
    else:
        reference = p.get("reference") or {}
        head.append(
            f"目标：{name}，{totals.get('target_docs', 0):,} 篇，{totals.get('target_tokens', 0):,} 词次"
        )
        ref_line = (
            f"参照：{reference.get('name', '')}，{totals.get('ref_docs', 0):,} 篇，"
            f"{totals.get('ref_tokens', 0):,} 词次"
        )
        if reference.get("wordlist"):
            ref_line += "（沿用 AntConc 内置 BE06 的计数，含标点）"
        head.append(ref_line)
    stoplist = p.get("stoplist")
    if stoplist:
        head.append(
            f"停用词表「{stoplist['name']}」隐藏 {totals.get('hidden', 0):,} 项，总词数不变"
        )
    if totals.get("truncated"):
        head.append(
            f"结果共 {totals.get('rows_total', 0):,} 行，只保存并导出前 {antconc.ROW_LIMIT:,} 行"
        )
    head += list(totals.get("notes") or [])
    snap = p.get("snapshot") or {}
    versions = [
        f"{SIDES[k]} 索引 {v.get('index_version') or '—'} / 词序列 {v.get('antconc_version') or '—'}"
        if not v.get("wordlist")
        else f"参照词表 {v.get('version') or '—'}"
        for k, v in snap.items()
    ]
    at = stat.created_at.astimezone(UTC)
    head.append(
        f"版本：{'；'.join(versions) or '—'}；计算时间：{at:%Y-%m-%d %H:%M} UTC"
    )
    return head


def _write_csv(path, header, rows, notice):
    from services.worker.tasks import excel_safe

    with open(path, "w", encoding="utf-8-sig", newline="") as f:
        writer = csv.writer(f)
        writer.writerows([[excel_safe(line)] for line in notice] + [[]])
        writer.writerow([excel_safe(h) for h in header])
        for row in rows:
            writer.writerow(
                [
                    number_text(v)
                    if isinstance(v, float)
                    else (excel_safe(v) if isinstance(v, str) else v)
                    for v in row
                ]
            )


def _write_xlsx(path, header, rows, sheet, notice):
    """Unrounded numbers with the cell format 0.000; titles in 宋体, no fills."""
    from services.worker.tasks import excel_safe

    wb = Workbook(write_only=True)
    ws = wb.create_sheet(sheet)
    for line in notice:
        ws.append([excel_safe(line)])
    ws.append([])
    title_font = Font(name="宋体", bold=True)
    cells = []
    for title in header:
        cell = WriteOnlyCell(ws, value=excel_safe(title))
        cell.font = title_font
        cells.append(cell)
    ws.append(cells)
    for row in rows:
        out = []
        for v in row:
            if isinstance(v, float):
                cell = WriteOnlyCell(ws, value=v)
                cell.number_format = "0.000"
                out.append(cell)
            else:
                out.append(excel_safe(v) if isinstance(v, str) else v)
        ws.append(out)
    wb.save(path)


def export_stats(run):
    """Visible rows of an AntConc result with the rank column; notice lines name the profile, stop list and
    hidden rows, and a cut at the row limit."""
    from services.worker.tasks import _write_docx, source_notice

    with session() as db:
        stat = db.get(StatResult, uuid.UUID(run.params["stat_id"]))
        if not stat:
            raise JobFailed("STAT_DELETED", "统计结果已删除")
        totals = stat.totals or {}
        head = _head(stat, totals)
        reference = (stat.params or {}).get("reference") or {}
        notice = source_notice(
            db, [stat.scope.get("corpus_id"), reference.get("corpus_id")]
        )
        columns, path, method = stat.columns, Path(stat.rows_path), stat.method
    run.check()
    data = json.loads(path.read_text(encoding="utf-8"))["rows"]
    header = [c["label"] for c in columns]
    rows = [
        [r["values"].get(c["key"]) for c in columns]
        for r in data
        if not r.get("hidden")
    ]
    label = "频次" if method == "frequency" else "关键词"
    name = f"统计-{label}"
    fmt = run.params["format"]
    out = export_path(run.id, fmt)
    out.parent.mkdir(parents=True, exist_ok=True)
    lines = [*head, *notice]
    if fmt == "csv":
        _write_csv(out, header, rows, lines)
    elif fmt == "xlsx":
        _write_xlsx(out, header, rows, name, lines)
    else:
        text_rows = [
            [number_text(v) if isinstance(v, float) else v for v in row] for row in rows
        ]
        _write_docx(out, name, header, text_rows, lines)
    filename = f"{name}-{datetime.now():%Y%m%d-%H%M}.{fmt}"
    with transaction() as db:
        run.lock(db)
        run.succeed(db, {"rows": len(rows), "filename": filename})
