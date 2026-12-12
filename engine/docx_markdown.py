"""Markdown (GFM: headings, bold / italic / strikethrough, lists, block quotes, tables, code) → Word document.

One renderer for every DOCX made from Markdown (method appendix, note export), so a table looks the same wherever it
comes from and the file matches the page preview (marked, GFM with single line breaks kept). 宋体 throughout, black
headings, no fills."""

import io
import re

from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK
from docx.opc.constants import RELATIONSHIP_TYPE as RT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Pt, RGBColor
from markdown_it import MarkdownIt

# breaks: a single newline is a line break, as in the preview
_MD = MarkdownIt("commonmark", {"breaks": True, "html": True}).enable(
    ["table", "strikethrough"]
)
_HEADING_PT = {1: 16, 2: 14, 3: 12, 4: 12, 5: 11, 6: 11}
_INDENT = Pt(21)
_TAG = re.compile(r"<[^>]+>")
_BR = re.compile(r"<br\s*/?>", re.IGNORECASE)
# Bare URLs as the preview links them (marked GFM autolinks, components/common/Markdown.tsx): http(s) / ftp / www.
# addresses and e-mail addresses; trailing punctuation backed off as marked does, then cut at the first full-width
# or CJK punctuation mark ("https://a.org/x；许可" links https://a.org/x), the rest searched again.
_BARE = re.compile(
    r"(?:(?:https?|ftp)://|www\.)(?:[a-zA-Z0-9\-]+\.?)+[^\s<]*"
    r"|[a-zA-Z0-9._+-]+@[a-zA-Z0-9\-_]+(?:\.[a-zA-Z0-9\-_]*[a-zA-Z0-9])+(?![\-_])"
)
_BACKPEDAL = re.compile(
    r"(?:[^?!.,:;*_'\"~()&]+|\([^)]*\)|&(?![a-zA-Z0-9]+;$)|[?!.,:;*_'\"~)]+(?!$))+"
)
_URL_END = re.compile("[\u2014\u2018-\u201d\u2026\u3000-\u303f\uff00-\uffef]")
# Characters XML 1.0 does not allow (python-docx refuses them): vertical tab becomes a line break, form feed a page
# break in the body (a line break elsewhere), the rest are dropped.
_INVALID = re.compile("[\x00-\x08\x0e-\x1f\ud800-\udfff\ufffe\uffff]")
_ALIGN = {
    "left": WD_ALIGN_PARAGRAPH.LEFT,
    "center": WD_ALIGN_PARAGRAPH.CENTER,
    "right": WD_ALIGN_PARAGRAPH.RIGHT,
}


def clean(text: str) -> str:
    """Text safe for Word: form feed and vertical tab as line breaks, other XML-invalid characters dropped."""
    return _INVALID.sub("", re.sub("[\f\v]", "\n", text or ""))


def _paged(text: str, add):
    """Write text through add(chunk) -> run: a form feed (text extracted from PDF pages) is a page break, a vertical
    tab a line break, other XML-invalid characters are dropped. Returns the last run."""
    pages = _INVALID.sub("", text.replace("\v", "\n")).split("\f")
    r = add(pages[0])
    for page in pages[1:]:
        r.add_break(WD_BREAK.PAGE)
        r = add(page)
    return r


def _bare_links(text: str):
    """(text, href | None) parts of a text run, bare URLs and e-mail addresses linked as in the preview."""
    parts, at = [], 0
    while m := _BARE.search(text, at):
        raw = m.group()
        if "@" in raw and "://" not in raw and not raw.startswith("www."):
            href = "mailto:" + raw
        else:
            prev = None
            while prev != raw:
                prev, raw = raw, _BACKPEDAL.match(raw).group()
            cut = _URL_END.search(raw)
            if cut and cut.start() > 0:
                raw = raw[: cut.start()]
            href = raw if "://" in raw else "http://" + raw
        if m.start() > at:
            parts.append((text[at : m.start()], None))
        parts.append((raw, href))
        # a URL cut at punctuation: the text after it may hold the next one
        at = m.start() + len(raw)
    if at < len(text):
        parts.append((text[at:], None))
    return parts


def _code_run(paragraph, text):
    r = paragraph.add_run(text)
    r.font.name = "Consolas"
    return r


def _songti(style):
    style.font.name = "宋体"
    fonts = style.element.rPr.rFonts
    for attr in ("w:asciiTheme", "w:hAnsiTheme", "w:eastAsiaTheme", "w:cstheme"):
        fonts.attrib.pop(qn(attr), None)
    fonts.set(qn("w:eastAsia"), "宋体")


def new_document():
    """An empty document with 宋体 body text and black 宋体 headings."""
    doc = Document()
    _songti(doc.styles["Normal"])
    for level, size in _HEADING_PT.items():
        style = doc.styles[f"Heading {level}"]
        _songti(style)
        style.font.color.rgb = RGBColor(0, 0, 0)
        style.font.size = Pt(size)
        style.font.italic = False
    return doc


def _hyperlink(paragraph, href):
    el = OxmlElement("w:hyperlink")
    el.set(qn("r:id"), paragraph.part.relate_to(href, RT.HYPERLINK, is_external=True))
    paragraph._p.append(el)
    return el


def _inline(paragraph, tokens, bold=False):
    """Runs of one inline token list: bold, italic, strikethrough, code, links (external ones as hyperlinks)."""
    depth = {"strong": 0, "em": 0, "s": 0}
    link = None

    def styled(text, code):
        r = paragraph.add_run(text)
        if bold or depth["strong"]:
            r.bold = True
        if depth["em"]:
            r.italic = True
        if depth["s"]:
            r.font.strike = True
        if code:
            r.font.name = "Consolas"
        if link is not None:
            r.font.underline = True
            r.font.color.rgb = RGBColor(0x05, 0x63, 0xC1)
            link.append(r._r)
        return r

    def run(text, code=False):
        return _paged(text, lambda chunk: styled(chunk, code))

    for t in tokens or ():
        kind = t.type
        if kind == "text":
            if not t.content:
                continue
            if link is not None:
                run(t.content)
                continue
            for part, href in _bare_links(t.content):
                if href:
                    link = _hyperlink(paragraph, href)
                run(part)
                link = None
        elif kind in ("softbreak", "hardbreak"):
            run("").add_break()
        elif kind == "code_inline":
            run(t.content, code=True)
        elif kind.endswith("_open") and kind[:-5] in depth:
            depth[kind[:-5]] += 1
        elif kind.endswith("_close") and kind[:-6] in depth:
            depth[kind[:-6]] -= 1
        elif kind == "link_open":
            href = t.attrGet("href") or ""
            if re.match(r"(?i)(https?:|mailto:)", href):
                link = _hyperlink(paragraph, href)
        elif kind == "link_close":
            link = None
        elif kind == "image":
            run(t.content or "")
        elif kind == "html_inline" and _BR.fullmatch(t.content.strip()):
            run("").add_break()


def _table(doc, tokens, i):
    """GFM table from tokens[i] (table_open): grid lines, header row bold, column alignment kept."""
    rows = []
    while tokens[i].type != "table_close":
        t = tokens[i]
        if t.type == "tr_open":
            rows.append([])
        elif t.type in ("th_open", "td_open"):
            style = t.attrGet("style") or ""
            align = next((a for a in _ALIGN if f"text-align:{a}" in style), None)
            rows[-1].append((tokens[i + 1].children, align, t.type == "th_open"))
        i += 1
    table = doc.add_table(rows=len(rows), cols=max(len(r) for r in rows))
    table.style = "Table Grid"
    for r, cells in enumerate(rows):
        for c, (children, align, head) in enumerate(cells):
            p = table.cell(r, c).paragraphs[0]
            _inline(p, children, bold=head)
            if align:
                p.alignment = _ALIGN[align]
    return i + 1


def _rule(doc):
    p = doc.add_paragraph()
    border = OxmlElement("w:pBdr")
    bottom = OxmlElement("w:bottom")
    for k, v in (
        ("w:val", "single"),
        ("w:sz", "6"),
        ("w:space", "1"),
        ("w:color", "auto"),
    ):
        bottom.set(qn(k), v)
    border.append(bottom)
    p._p.get_or_add_pPr().append(border)


def add_markdown(doc, markdown: str):
    """Append the blocks of a Markdown text to doc."""
    tokens = _MD.parse(markdown or "")
    lists = []  # open lists: {"ordered", "n"}
    first = []  # per open list item: its first paragraph is not written yet
    quote = 0

    def paragraph():
        depth = len(lists)
        if depth and first[-1]:
            first[-1] = False
            if not lists[-1]["ordered"]:
                return doc.add_paragraph(
                    style="List Bullet"
                    if depth == 1
                    else f"List Bullet {min(depth, 3)}"
                )
            p = doc.add_paragraph()
            p.paragraph_format.left_indent = _INDENT * depth
            p.paragraph_format.first_line_indent = -_INDENT
            p.add_run(f"{lists[-1]['n']}. ")
            return p
        p = doc.add_paragraph()
        if depth or quote:
            p.paragraph_format.left_indent = _INDENT * (depth + quote)
        return p

    i = 0
    while i < len(tokens):
        t = tokens[i]
        kind = t.type
        if kind == "heading_open":
            p = doc.add_heading("", level=min(int(t.tag[1]), 6))
            _inline(p, tokens[i + 1].children)
            i += 3
            continue
        if kind == "paragraph_open":
            _inline(paragraph(), tokens[i + 1].children)
            i += 3
            continue
        if kind == "table_open":
            i = _table(doc, tokens, i)
            continue
        if kind in ("bullet_list_open", "ordered_list_open"):
            ordered = kind == "ordered_list_open"
            start = t.attrGet("start")  # absent when 1; an explicit 0 is kept
            lists.append({"ordered": ordered, "n": 1 if start is None else int(start)})
        elif kind in ("bullet_list_close", "ordered_list_close"):
            lists.pop()
        elif kind == "list_item_open":
            first.append(True)
        elif kind == "list_item_close":
            first.pop()
            lists[-1]["n"] += 1
        elif kind == "blockquote_open":
            quote += 1
        elif kind == "blockquote_close":
            quote -= 1
        elif kind in ("fence", "code_block"):
            for line in t.content.rstrip("\n").split("\n"):
                p = doc.add_paragraph()
                p.paragraph_format.left_indent = _INDENT * (len(lists) + quote + 1)
                _paged(line, lambda chunk, p=p: _code_run(p, chunk))
        elif kind == "hr":
            _rule(doc)
        elif kind == "html_block":
            text = clean(_TAG.sub("", _BR.sub("\n", t.content))).strip()
            if text:
                p = paragraph()
                for n, line in enumerate(text.split("\n")):
                    if n:
                        p.add_run().add_break()
                    p.add_run(line)
        i += 1
    return doc


def docx_bytes(doc) -> bytes:
    out = io.BytesIO()
    doc.save(out)
    return out.getvalue()


def to_docx(markdown: str) -> bytes:
    return docx_bytes(add_markdown(new_document(), markdown))
