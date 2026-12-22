"""Corpus downloads and private comparisons with uploaded results."""

import csv
import io
import json
import subprocess
import zipfile
from collections import defaultdict
from datetime import datetime
from pathlib import Path
from uuid import UUID

from openpyxl import Workbook
from openpyxl.cell import WriteOnlyCell

from engine import antconc, cwb, replicate
from engine.methods import local_time
from engine.replicate import corpus_text, document_filename
from services.api import replicate as recipes
from services.api import search, stats
from services.api.antconc_checks import CheckSearch, check_dir
from services.api.db import session, transaction
from services.api.errors import ApiError
from services.api.models import AntconcCheck, User
from services.api.replicate import CHANGED, CorpusTextInput, checked_documents
from services.api.storage import export_path
from services.worker.main import Cancelled, JobFailed


def run_corpus_text(run):
    from services.worker.tasks import _load_documents, excel_safe, source_of

    body = CorpusTextInput.model_validate(
        {k: run.params[k] for k in CorpusTextInput.model_fields}
    )
    with session() as db:
        try:
            docs = checked_documents(db, run.project_id, body)
        except ApiError:
            raise JobFailed("CORPUS_CHANGED", CHANGED) from None
    folder = body.name
    path = export_path(run.id, "zip")
    path.parent.mkdir(parents=True, exist_ok=True)
    table = io.StringIO(newline="")
    writer = csv.writer(table)
    writer.writerow(["文件名", "文档标题", "词数"])
    batch = [(d.id, d.token_count) for d in docs]
    stream = _load_documents(batch, run, stage="准备语料文本")
    try:
        with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as archive:
            for i, d in enumerate(docs, 1):
                run.check()
                doc_id, doc = next(stream, (None, None))
                if doc_id != str(d.id):
                    raise JobFailed("CORPUS_CHANGED", CHANGED)
                name = document_filename(i, len(docs), d.title)
                archive.writestr(f"{folder}/{name}", corpus_text(doc, source_of(doc)))
                writer.writerow([excel_safe(name), excel_safe(d.title), d.word_count])
            archive.writestr("对照表.csv", table.getvalue().encode("utf-8-sig"))
        filename = f"{folder}-文本-{datetime.now():%Y%m%d-%H%M}.zip"
        with transaction() as db:
            run.lock(db)
            run.succeed(db, {"filename": filename, "rows": len(docs)})
    except BaseException:
        path.unlink(missing_ok=True)
        raise


STATUS = {
    "same": "一致",
    "diff": "有差异",
    "antconc_only": "只在 AntConc",
    "platform_only": "只在平台",
    "undecided": "无法判定",
    "kpf": "KPF 不同",
    "context": "语境不同",
    "order": "顺序不同",
}
CAUSES = {
    "likelihood_formula": "似然公式不同",
    "likelihood_formula_partial": "部分行的似然值符合另一种公式",
    "page_only": "可能只导出了当前页",
    "stoplist": "可能没有启用停用词表",
    "thresholds": "最低频次、最低文档数或显著性门槛可能不同",
    "segmentation": "两边的分词可能不同",
    "sort": "排序设置可能不同",
    "unknown": "原因未明",
}


def _cause_label(cause, summary, text):
    code = cause["code"]
    if code.startswith("likelihood_formula"):
        other = "二项式" if cause["other"] == "ll2" else "四项式"
        return (
            "频次相同，似然值符合" if cause["conclusive"] else "部分行的似然值符合"
        ) + other
    if code == "stoplist":
        return (
            f"AntConc 中可能没有启用停用词表「{summary['range']['stoplist']['name']}」"
        )
    if code == "segmentation" and text == "conllu":
        return "可能没有用平台下载的文本建库"
    return CAUSES[code]


def _overview(check, summary, calculated, text):
    yield "核对对象", check.name
    yield "平台结果计算于", local_time(calculated)
    yield "上传文件", f"{check.file_name} · {check.tool} · {summary['antconc_rows']} 行"
    yield "核对时间", local_time(datetime.now().astimezone())
    scope = summary["range"]
    if stop := scope["stoplist"]:
        yield "比较范围", f"停用词表「{stop['name']}」隐藏了 {stop['hidden']} 行"
    if cut := scope["truncated"]:
        yield (
            "比较范围",
            f"平台保存前 {cut['kept']} 行，截断后未比较 {cut['not_compared']} 行，边界上无法判定 {cut['boundary']} 行",
        )
    else:
        yield "比较范围", "全部命中" if check.tool == "KWIC" else "全部可见行"
    if scope["unmapped_files"]:
        yield "比较范围", f"{scope['unmapped_files']} 行的文件名无法对应到文档"
    yield (
        "对比行数",
        f"AntConc {summary['antconc_rows']} / 平台 {summary['platform_rows']}",
    )
    for key in ("same", "diff", "antconc_only", "platform_only", "undecided"):
        yield STATUS[key], summary[key]
        if key == "same":
            yield "其中只差大小写", summary["case_only"]
    for cause in summary["causes"]:
        level = "结论" if cause["conclusive"] else "可能"
        label = _cause_label(cause, summary, text)
        yield (
            label if cause["code"] == "unknown" else f"{level} · {label}",
            cause["rows"],
        )


KWIC_FIELDS = ("Left Context", "Hit", "Right Context", "KPF")
KWIC_TITLES = [
    "文件",
    "文档",
    *(
        f"{label} · {side}"
        for side in ("AntConc", "平台")
        for label in ("左语境", "命中", "右语境", "KPF")
    ),
    "AntConc 行号",
    "平台行号",
]


def _cells(ws, values):
    from services.worker.tasks import excel_safe

    for v in values:
        if isinstance(v, float):
            cell = WriteOnlyCell(ws, value=v)
            cell.number_format = "0.000"
            yield cell
        else:
            yield excel_safe(v)


def _report(path, check, summary, rows, calculated, text, columns, run):
    from services.worker.stats_tasks import _title_cells

    book = Workbook(write_only=True)
    book.properties.creator = None
    overview = book.create_sheet("汇总")
    overview.column_dimensions["A"].width = 46
    overview.column_dimensions["B"].width = 76
    overview.append(_title_cells(overview, ["项", "值"]))
    for values in _overview(check, summary, calculated, text):
        overview.append(_cells(overview, values))
    sheet = book.create_sheet("逐行")
    sheet.freeze_panes = "C2"
    titles = ["状态", "原因"]
    if check.tool == "KWIC":
        titles.extend(KWIC_TITLES)
    else:
        titles.append(next(iter(columns.values())))
        for name in list(columns.values())[1:]:
            titles.extend(
                f"{name} · {suffix}" for suffix in ("AntConc", "平台", "差值")
            )
        titles.append("AntConc 行号")
    from openpyxl.utils import get_column_letter

    for i, title in enumerate(titles, 1):
        sheet.column_dimensions[get_column_letter(i)].width = (
            42 if "语境" in title or i in (2, 3) else max(16, len(title) * 2)
        )
    sheet.append(_title_cells(sheet, titles))
    causes = {c["code"]: _cause_label(c, summary, text) for c in summary["causes"]}
    for i, row in enumerate(rows):
        if i % 2000 == 0:
            run.check()
        values = [STATUS[row["status"]], causes.get(row["cause"])]
        a, p = row["antconc"] or {}, row["platform"] or {}
        if check.tool == "KWIC":
            values.extend([a.get("File"), p.get("Document", row["key"])])
            values.extend(side.get(k) for side in (a, p) for k in KWIC_FIELDS)
            values.extend([row["line"], p.get("Row")])
        else:
            values.append(row["key"])
            for key in list(columns)[1:]:
                x, y = a.get(key), p.get(key)
                delta = (
                    y - x
                    if isinstance(x, (float, int)) and isinstance(y, (float, int))
                    else None
                )
                values.extend([x, y, delta])
            values.append(row["line"])
        sheet.append(_cells(sheet, values))
    book.save(path)


def _read(path):
    with path.open(encoding="utf-8") as stream:
        for line in stream:
            yield json.loads(line)


def _compare_stat(db, user, check, uploaded):
    stat, _ = stats._load(db, check.stat_id, user)
    data = recipes.stat_recipe(db, user, stat.id)
    if not data["checkable"]:
        raise JobFailed("NOT_REPRODUCIBLE", data["check_reason"])
    text = data["corpora"][0]["text"]
    documents = {}
    platform = _read(Path(stat.rows_path))
    if check.tool == "Plot":
        download = CorpusTextInput.model_validate(data["corpora"][0]["download"])
        docs = checked_documents(db, check.project_id, download)
        names = {
            str(d.id): document_filename(i, len(docs), d.title)
            for i, d in enumerate(docs, 1)
        }
        documents = {names[str(d.id)]: d.title for d in docs}
        platform = (dict(row, file=names[row["key"]]) for row in platform)
    rows, summary = replicate.compare_stat(
        check.tool,
        stat.method,
        stat.params,
        stat.totals,
        platform,
        uploaded,
        documents=documents,
        text=text,
    )
    labels = {c["key"]: c["label"] for c in stat.columns}
    columns = {
        k: labels.get(v, k)
        for k, v in replicate.comparison_fields(check.tool, stat.method).items()
    }
    return rows, summary, stat.created_at, text, columns


def _compare_search(db, user, check, uploaded, run):
    body = CheckSearch.model_validate(check.search)
    corpus, plan = recipes.recipe_plan(db, user, body)
    if corpus.project_id != check.project_id:
        raise search.expired()
    try:
        seq = plan.words()
        search.check_version(corpus.index_version, seq.version)
        recipes.check_search_current(check.search, plan, seq.version)
        hits = plan.rows(
            db,
            seq,
            timeout=search.COUNT_TIMEOUT,
            sort=body.sort,
            sort_mode=body.sort_mode,
            max_hits=200_000,
            cancel=run.cancel,
        )
        docs = recipes._scope_rows(db, corpus, body.scope, plan.doc_ids)
        by_doc = defaultdict(list)
        for index, hit in enumerate(hits):
            by_doc[hit.doc_id].append((index, hit))
        platform = [None] * len(hits)
        documents = {}
        for i, d in enumerate(docs, 1):
            run.check()
            filename = document_filename(i, len(docs), d.title)
            documents[filename] = d.title
            if str(d.id) not in by_doc:
                continue
            words = recipes._document_words(db, d)
            if len(words) != d.word_count:
                raise search.expired()
            for idx, hit in by_doc[str(d.id)]:
                start = seq.word_index(hit.match, hit.matchend, seq.number(hit.doc_id))
                left, match, right = replicate.kwic_context(
                    words, start, hit.matchend - hit.match + 1
                )
                platform[idx] = {
                    "File": filename,
                    "Document": d.title,
                    "Row": idx + 1,
                    "KPF": hit.kpf,
                    "Left Context": " ".join(left),
                    "Hit": " ".join(match),
                    "Right Context": " ".join(right),
                }
        seq.verify_unchanged()
    except (antconc.IndexChanged, KeyError):
        raise search.expired() from None
    except subprocess.TimeoutExpired:
        raise JobFailed(
            "SEARCH_INCOMPLETE", search.timeout_message(search.COUNT_TIMEOUT)
        ) from None
    except cwb.TooManyHits:
        raise JobFailed(
            "CHECK_TOO_MANY_HITS", "命中超过 200,000 条，不能核对"
        ) from None
    text = recipes.corpus_text_kind(docs)
    rows, summary = replicate.compare_kwic(
        platform,
        uploaded,
        documents,
        text=text,
        case_sensitive=body.case_sensitive,
        sort=body.sort,
        sort_mode=body.sort_mode,
    )
    return rows, summary, body.created_at, text, None


def run_check(run):
    cid = UUID(run.params["check_id"])
    folder = check_dir(cid)
    parsed = folder / "antconc.jsonl"
    run.progress(0, 3, "正在比对")
    with session() as db:
        check = db.get(AntconcCheck, cid)
        if check is None or check.job_id != run.id:
            raise JobFailed("NOT_FOUND", "核对记录不存在或已删除")
        user = db.get(User, run.owner_id)
        if check.search:
            result = _compare_search(db, user, check, _read(parsed), run)
        else:
            result = _compare_stat(db, user, check, _read(parsed))
    rows, summary, calculated, text, columns = result
    run.progress(1, 3, "正在保存逐行结果")
    table, report = folder / f"{run.id}.jsonl", folder / f"{run.id}.xlsx"
    try:
        with table.open("w", encoding="utf-8") as out:
            for i, row in enumerate(rows):
                if i % 2000 == 0:
                    run.check()
                out.write(json.dumps(row, ensure_ascii=False) + "\n")
        run.progress(2, 3, "正在生成核对报告")
        _report(report, check, summary, rows, calculated, text, columns, run)
        with transaction() as db:
            run.lock(db)
            record = db.get(AntconcCheck, cid, with_for_update=True)
            if record is None:
                raise JobFailed("NOT_FOUND", "核对记录不存在或已删除")
            if record.job_id != run.id:
                raise Cancelled
            table.replace(folder / "rows.jsonl")
            report.replace(folder / "report.xlsx")
            record.summary = summary
            run.succeed(db, {"check_id": str(cid), "rows": len(rows)})
        parsed.unlink(missing_ok=True)
    finally:
        table.unlink(missing_ok=True)
        report.unlink(missing_ok=True)
