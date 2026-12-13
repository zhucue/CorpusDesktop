"""Write selected excerpts in chronological order, using their original values and methods."""

from collections import Counter
from datetime import datetime
from uuid import UUID

from docx.enum.text import WD_ALIGN_PARAGRAPH as Align
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt

from engine import methods as em
from engine.docx_markdown import add_markdown, clean, new_document
from engine.numbers import cell, column_type
from services.api import excerpts, methods, search
from services.api.db import session, transaction
from services.api.models import AnnotationLayer, Document, Excerpt, Project, User
from services.api.storage import excerpt_path, export_path
from services.worker.main import JobFailed

HEADER = ["例句", "命中", "译文", "语料", "文档", "句号", "查询式", "检索条件", "备注"]


def row(db, item):
    c = item.content
    a, b = c["match"]
    d = (item.ref.get("search") or {}).get("definition")
    values = [
        c["sentence"],
        c["sentence"][a:b],
        "\n".join(x["text"] for x in c["aligned"]),
        c["corpus_name"],
        c["document_title"],
        c["sentence_index"] + 1 if c["sentence_index"] is not None else None,
        d["query"] if d else item.ref.get("search_query"),
        search.condition_text(db, d) if d else None,
        item.note,
    ]
    return [clean(v) if isinstance(v, str) else v for v in values]


def border(parent, side, sz):
    elem = OxmlElement("w:" + side)
    elem.set(qn("w:val"), "single")
    elem.set(qn("w:sz"), str(sz))
    parent.append(elem)


def table(doc, item):
    columns = item.content["columns"]
    rows = item.content["rows"]
    t = doc.add_table(rows=len(rows) + 1, cols=len(columns))
    edges = OxmlElement("w:tblBorders")
    border(edges, "top", 12)
    border(edges, "bottom", 12)
    t._tbl.tblPr.append(edges)
    for i, tr in enumerate(t.rows):
        props = tr._tr.get_or_add_trPr()
        props.append(OxmlElement("w:cantSplit"))
        if not i:
            props.append(OxmlElement("w:tblHeader"))
        for j, td in enumerate(tr.cells):
            key = columns[j]["key"]
            p = td.paragraphs[0]
            if not i:
                line = OxmlElement("w:tcBorders")
                border(line, "bottom", 6)
                td._tc.get_or_add_tcPr().append(line)
                p.alignment = Align.CENTER
                text = columns[j]["label"]
            else:
                value = rows[i - 1][j]
                text = cell(columns[j], value, item.ref)
                if key == "match":
                    p.alignment = Align.CENTER
                elif key == "left" or column_type(columns[j], item.ref) == "number":
                    p.alignment = Align.RIGHT
            run = p.add_run(clean(text))
            run.font.size = Pt(9)
            run.bold = not i


def caption(doc, item, n):
    p = doc.add_paragraph()
    p.alignment = Align.CENTER
    if item.kind == "table":
        p.paragraph_format.keep_with_next = True
        p.add_run(clean(f"表 {n}  {item.title}")).bold = True
    else:
        p.add_run(clean(f"图 {n}  {item.title}"))


def note(doc, item, state):
    r = item.ref
    if "index_versions" in r:
        parts = [
            r.get("scope_text") or r["scope"]["name"],
            em.METHODS[r["method"]],
            *em._params(r["method"], r["params"]),
        ]
        if (tokens := r["totals"].get("tokens")) is not None:
            parts.append(f"总词数 {tokens:,}（不含标点和数字）")
        parts.append(em.local_time(r["computed_at"])[:10] + " 计算")
    else:
        parts = [item.source]
    if state == "changed":
        parts.append("语料此后有变动")
    doc.add_paragraph(clean("数据来源：" + "；".join(parts) + "。"))


def write_word(path, project, items, states, notices, appendix):
    doc = new_document()
    doc.core_properties.author = ""
    section = doc.sections[0]
    section.page_width, section.page_height = Cm(21), Cm(29.7)
    section.left_margin = section.right_margin = section.top_margin = (
        section.bottom_margin
    ) = Cm(3)
    normal = doc.styles["Normal"]
    normal.font.name = "Times New Roman"
    normal.font.size = Pt(10.5)
    normal.element.rPr.rFonts.set(qn("w:eastAsia"), "宋体")
    title = doc.add_paragraph()
    title.alignment = Align.CENTER
    title.add_run("摘录").bold = True
    doc.add_paragraph(clean(f"{project} · {datetime.now():%Y-%m-%d}"))
    for line in notices:
        doc.add_paragraph(clean(line))
    counts = Counter()
    for item, status in zip(items, states):
        kind = item.kind
        counts[kind] += 1
        n = counts[kind]
        c = item.content
        if kind == "example":
            p = doc.add_paragraph(f"（{n}）")
            p.paragraph_format.left_indent = Cm(1)
            p.paragraph_format.first_line_indent = Cm(-1)
            a, b = c["match"]
            text = c["sentence"]
            p.add_run(clean(text[:a]))
            p.add_run(clean(text[a:b])).bold = True
            p.add_run(clean(text[b:]))
            if c["sentence_index"] is not None:
                p.add_run(
                    clean(
                        f"（{c['document_title']}，句 {c['sentence_index'] + 1}；{c['corpus_name']}）"
                    )
                )
            else:
                p.add_run(clean(f"（{item.source}）"))
            for translation in c["aligned"]:
                doc.add_paragraph(clean(translation["text"]))
        elif kind == "text":
            p = doc.add_paragraph(clean(f"{item.text}（{item.source}）"))
            p.paragraph_format.left_indent = Cm(1)
        elif kind == "table":
            caption(doc, item, n)
            table(doc, item)
            note(doc, item, status)
        else:
            p = doc.add_paragraph()
            p.alignment = Align.CENTER
            p.paragraph_format.keep_with_next = True
            p.add_run().add_picture(
                str(excerpt_path(item.id)),
                width=Cm(15 if c["width"] == "full" else 7.5),
            )
            caption(doc, item, n)
            note(doc, item, status)
        if item.note:
            doc.add_paragraph(clean("备注：" + item.note))
    doc.add_page_break()
    add_markdown(doc, clean(appendix))
    doc.save(path)


def run_export_excerpts(run):
    from services.worker.tasks import _finish_export, source_notice

    p = run.params
    with session() as db:
        stmt = excerpts.selected(
            run.project_id,
            run.owner_id,
            mine=p.get("mine"),
            excerpt_ids=p.get("excerpt_ids"),
        )
        if p["format"] != "docx":
            stmt = stmt.where(Excerpt.kind == "example")
        items = db.scalars(stmt.order_by(Excerpt.created_at, Excerpt.id)).all()
        if not items:
            raise JobFailed("NO_EXCERPTS", "没有可导出的摘录")
        ids = []
        for item in items:
            r = item.ref
            ids.extend(r.get("index_versions", {}))
            if r.get("layer_id") and (
                layer := db.get(AnnotationLayer, UUID(r["layer_id"]))
            ):
                ids.append(layer.corpus_id)
            for key in (
                [r["document_id"]]
                if r.get("document_id")
                else r.get("document_ids", [])
            ):
                if d := db.get(Document, UUID(key)):
                    ids.append(d.corpus_id)
        notices = source_notice(db, ids)
        run.check()
        if p["format"] != "docx":
            _finish_export(
                run, "摘录", HEADER, [row(db, e) for e in items], notice=notices
            )
            return
        user = db.get(User, run.owner_id)
        cache = {}
        states = [excerpts.state(db, e, user, cache) for e in items]
        data = methods.collect(
            db,
            run.project_id,
            methods.AppendixInput(excerpts=True),
            user,
            selected=items,
        )
        appendix = em.build(data, "gbt7714")["markdown"]
        name = db.get(Project, run.project_id).name
    path = export_path(run.id, "docx")
    path.parent.mkdir(parents=True, exist_ok=True)
    write_word(path, name, items, states, notices, appendix)
    with transaction() as db:
        run.lock(db)
        run.succeed(
            db,
            {"rows": len(items), "filename": f"摘录-{datetime.now():%Y%m%d-%H%M}.docx"},
        )
