"""P14 batch 0 (contracts/p14.md 第 0 批): Markdown → DOCX renderer, pandas row index left out of table imports."""

import io
import json

from docx import Document as DocxDocument
from docx.oxml.ns import qn

from engine.docx_markdown import clean, to_docx
from engine.parsers import table


def _doc(markdown):
    return DocxDocument(io.BytesIO(to_docx(markdown)))


def test_markdown_docx_blocks_and_inline_formatting():
    doc = _doc(
        "# 一级\n\n### 三级\n\n#### 四级\n\n"
        "正文 **粗** *斜* ~~删~~ `code` [链接](https://example.org)\n第二行\n\n"
        "> 引文\n\n- 甲\n  - 乙\n    - 丙\n\n3. 三\n4. 四\n\n---\n\n```\nx = 1\n```\n"
    )
    paras = [(p.style.name, p.text) for p in doc.paragraphs]
    assert paras[:3] == [
        ("Heading 1", "一级"),
        ("Heading 3", "三级"),
        ("Heading 4", "四级"),
    ]
    body = doc.paragraphs[3]
    assert (
        body.text == "正文 粗 斜 删 code 链接\n第二行"
    )  # a single newline is a line break, as in the preview
    runs = {r.text: r for r in body.runs}
    assert runs["粗"].bold and runs["斜"].italic and runs["删"].font.strike
    assert runs["code"].font.name == "Consolas"
    assert "w:hyperlink" in body._p.xml
    assert ("List Bullet", "甲") in paras and ("List Bullet 2", "乙") in paras
    assert ("List Bullet 3", "丙") in paras
    assert ("Normal", "3. 三") in paras and ("Normal", "4. 四") in paras
    quote = next(p for p in doc.paragraphs if p.text == "引文")
    assert quote.paragraph_format.left_indent
    assert any(p.text == "x = 1" for p in doc.paragraphs)
    # headings stay black 宋体 at every level
    for level in range(1, 7):
        style = doc.styles[f"Heading {level}"]
        assert style.font.name == "宋体" and str(style.font.color.rgb) == "000000"


def test_markdown_docx_tables():
    doc = _doc(
        "| 标签 | 条数 |\n| :--- | ---: |\n| **直译** | 12 |\n| 意译 |  |\n\n后文"
    )
    (t,) = doc.tables
    assert t.style.name == "Table Grid"
    assert [[c.text for c in r.cells] for r in t.rows] == [
        ["标签", "条数"],
        ["直译", "12"],
        ["意译", ""],
    ]
    assert all(r.bold for r in t.cell(0, 0).paragraphs[0].runs)
    assert t.cell(1, 0).paragraphs[0].runs[0].bold  # **直译**
    assert t.cell(1, 1).paragraphs[0].alignment == 2  # ---:
    assert doc.paragraphs[-1].text == "后文"
    with io.BytesIO(to_docx("| a |\n| - |\n| b |")) as f:
        assert "w:shd" not in DocxDocument(f).element.xml  # no fills


def _links(paragraph):
    """(text, target) of each hyperlink in a paragraph."""
    rels = paragraph.part.rels
    return [
        ("".join(t.text for t in h.iter(qn("w:t"))), rels[h.get(qn("r:id"))].target_ref)
        for h in paragraph._p.iter(qn("w:hyperlink"))
    ]


def test_markdown_docx_links_bare_urls_as_the_preview_does():
    doc = _doc(
        "来源：https://example.org/paper；许可：CC BY 4.0\n"
        "见 www.example.org/a, 或写信 someone@example.edu。\n"
        "结尾 https://example.org/x).\n"
        "[已有链接 https://inner.org](https://outer.org) `https://code.org`\n"
        "参考：https://a.org/x；另见：https://b.org/y"
    )
    (p,) = doc.paragraphs
    assert p.text.startswith("来源：https://example.org/paper；许可：CC BY 4.0")
    assert _links(p) == [
        ("https://example.org/paper", "https://example.org/paper"),
        ("www.example.org/a", "http://www.example.org/a"),
        ("someone@example.edu", "mailto:someone@example.edu"),
        ("https://example.org/x", "https://example.org/x"),
        ("已有链接 https://inner.org", "https://outer.org"),
        ("https://a.org/x", "https://a.org/x"),
        ("https://b.org/y", "https://b.org/y"),
    ]


def test_markdown_docx_control_characters():
    # a form feed from text extracted page by page is a page break; other control characters never fail the export
    doc = _doc(
        "第一页\f第二页\n\n甲\x0b乙\x01丙\n\n| a\x0c |\n| - |\n| b\x02 |\n\n```\nx\x07y\n页一\f页二\n```"
    )
    body = doc.paragraphs[0]
    assert [r.text for r in body.runs] == ["第一页", "第二页"]
    assert len(body.runs[0]._r.xpath('./w:br[@w:type="page"]')) == 1
    assert doc.paragraphs[1].text == "甲\n乙丙"
    assert [[c.text for c in r.cells] for r in doc.tables[0].rows] == [["a"], ["b"]]
    # a fenced block (PDF text kept as it was) breaks pages as body text does, in its own font and indent
    xy, pages = doc.paragraphs[-2:]
    assert xy.text == "xy"
    assert [r.text for r in pages.runs] == ["页一", "页二"]
    assert len(pages.runs[0]._r.xpath('./w:br[@w:type="page"]')) == 1
    assert {r.font.name for r in pages.runs} == {"Consolas"}
    assert pages.paragraph_format.left_indent == xy.paragraph_format.left_indent
    assert clean("标题\f二\x00") == "标题\n二"


def test_markdown_docx_ordered_list_keeps_its_start():
    doc = _doc("0. 摘要\n1. 正文\n\n文字\n\n7. 七\n8. 八\n\n- 甲\n\n1. 一")
    assert [p.text for p in doc.paragraphs if p.text[:1].isdigit()] == [
        "0. 摘要",
        "1. 正文",
        "7. 七",
        "8. 八",
        "1. 一",
    ]


def _csv(tmp_path, text, name="hf.csv"):
    path = tmp_path / name
    path.write_text(text, encoding="utf-8")
    return path


def test_table_import_leaves_out_pandas_row_index(tmp_path):
    path = _csv(
        tmp_path,
        "__index_level_0__,Unnamed: 0,idx,text,genre\n"
        "0,0,0,The author annotates the subtitles.,fiction\n"
        "1,1,1,A second sentence here.,news\n",
    )
    docs = table.parse(path, "en", {})
    assert [d.metadata for d in docs] == [
        {"idx": 0, "genre": "fiction"},
        {"idx": 1, "genre": "news"},
    ]
    # the default stays automatic: every other column of each file as it is read
    pv = table.preview(path.read_bytes(), path.name)
    assert pv["defaults"]["text"] == ["text"] and pv["defaults"]["metadata"] is None
    assert table.parse(path, "en", {}, mapping=pv["defaults"])[0].metadata == {
        "idx": 0,
        "genre": "fiction",
    }
    # chosen explicitly, the column is kept
    m = {"text": ["text"], "metadata": ["__index_level_0__", "genre"]}
    docs = table.parse(path, "en", {}, mapping=m)
    assert docs[0].metadata == {"__index_level_0__": 0, "genre": "fiction"}
    plain = _csv(tmp_path, "id,text\nn-1,Some text.\n", name="plain.csv")
    assert table.preview(plain.read_bytes(), plain.name)["defaults"]["metadata"] is None
    assert table.parse(plain, "en", {})[0].metadata == {"id": "n-1"}
    # 不导入元数据: an empty list
    m = {"text": ["text"], "metadata": []}
    assert table.parse(path, "en", {}, mapping=m)[0].metadata == {}


def test_jsonl_field_beyond_the_preview_is_imported(tmp_path):
    """The page previews the first 256 KiB; a field first met later (here on line 301) is still imported."""
    rows = [
        {
            "text": "x" * 1100,
            "__index_level_0__": i,
            **({"year": 2021} if i == 300 else {}),
        }
        for i in range(301)
    ]
    raw = "".join(json.dumps(r) + "\n" for r in rows).encode()
    path = tmp_path / "all.jsonl"
    path.write_bytes(raw)
    defaults = table.preview(raw[: 256 * 1024], path.name)["defaults"]
    assert defaults["metadata"] is None
    docs = table.parse(path, "en", {}, mapping=defaults)
    assert len(docs) == 301
    assert docs[-1].metadata == {"year": 2021} and docs[0].metadata == {}


def test_batch_mapping_reads_each_csv_columns(tmp_path):
    """One mapping for the batch, previewed on the first file: the second file's own columns are imported."""
    first = _csv(tmp_path, "Unnamed: 0,text,genre\n1,First.,memo\n", name="a.csv")
    second = _csv(
        tmp_path, "Unnamed: 0,text,genre,year\n0,Second.,memo,2021\n", name="b.csv"
    )
    m = table.preview(first.read_bytes(), first.name)["defaults"]
    assert table.parse(first, "en", {}, mapping=m)[0].metadata == {"genre": "memo"}
    assert table.parse(second, "en", {}, mapping=m)[0].metadata == {
        "genre": "memo",
        "year": 2021,
    }


def test_jsonl_import_leaves_out_pandas_row_index(tmp_path):
    rows = [{"text": "Row one.", "__index_level_0__": 3, "year": 2020}]
    path = tmp_path / "rows.jsonl"
    path.write_text("\n".join(json.dumps(r) for r in rows), encoding="utf-8")
    assert table.parse(path, "en", {})[0].metadata == {"year": 2020}
