"""One pair of documents per two TXT files or per bilingual table (P15 import)."""

import csv
import io
from itertools import zip_longest
from pathlib import Path

from engine import nlp
from engine.model import Alignment, Document
from engine.parsers import ParseError, content_hash, decode_with_encoding, table

PAIR_BYTES = 50 * 1024 * 1024
LANGUAGES = {
    "zh": "中文",
    "en": "英语",
    "ja": "日语",
    "fr": "法语",
    "es": "西班牙语",
    "de": "德语",
    "ru": "俄语",
}
HEADINGS = {
    "原文",
    "译文",
    "翻译",
    "源文",
    "目标语",
    "源语言",
    "source",
    "target",
    "translation",
    "english",
    "英文",
    "chinese",
    *LANGUAGES,
    *LANGUAGES.values(),
}


def shifts(a, b):
    """Minimum relative length error in a narrow band. A gap costs one.
    For unequal sizes only skip rows on the longer side. Never alter the input."""
    if len(a) < len(b):
        a, b = b, a
    diff = len(a) - len(b)
    if diff > 10 or not b or not sum(b):
        return []
    ratio = sum(a) / sum(b)
    # At (i,j) the prefix lengths differ by k. Keep only the last cost row
    # and the chosen gap positions, not a matrix of all paragraph pairs.
    prev = {0: (0, ())}
    if not diff:
        prev[-1] = (1, (1,))
    for i, x in enumerate(a, 1):
        row = {}
        for k in range(min(i, diff or 1), -1 if diff else -2, -1):
            j = i - k
            if j > len(b):
                continue
            choices = []
            if k in prev and j:
                cost, gaps = prev[k]
                y = b[j - 1] * ratio
                choices.append((cost + abs(x - y) / max(x + y, 1), gaps))
            if k - 1 in prev:
                cost, gaps = prev[k - 1]
                choices.append((cost + 1, gaps + (i,)))
            if not diff and k + 1 in row:
                cost, gaps = row[k + 1]
                choices.append((cost + 1, gaps + (j,)))
            row[k] = min(choices)
        prev = row
    gaps = prev[diff][1]
    if diff:
        return [{"from": i, "to": None} for i in gaps]
    return [{"from": i, "to": j} for i, j in zip(gaps[::2], gaps[1::2])]


def _has_body(rows, header):
    columns = set()
    for i, row in enumerate(rows):
        if i == 0 and (
            header
            if header is not None
            else all(v.lower() in HEADINGS for v in row if v)
        ):
            continue
        columns.update(j for j, value in enumerate(row) if value)
        if len(columns) >= 2:
            return True
    return False


def _table(name, data, pair, report):
    ext = Path(name).suffix.lower()
    sheets = []
    encoding = None
    if ext == ".xlsx":
        wb = table._workbook(io.BytesIO(data), name)
        try:
            sheets = wb.sheetnames
            report["sheets"] = sheets
            sheet = pair.get("sheet")
            if sheet and sheet not in sheets:
                raise ParseError(f"{name} 没有工作表：{sheet}")
            for title in [sheet] if sheet else sheets:
                rows = [
                    [table._text(table._cell(v)) for v in r]
                    for r in wb[title].iter_rows(values_only=True)
                ]
                if sheet or _has_body(rows, pair.get("header")):
                    report["sheet"] = title
                    break
            else:
                raise ParseError(f"{name} 没有包含两列正文的工作表")
        except ParseError:
            raise
        except Exception as e:
            raise ParseError(f"{name} 不是有效的 XLSX 文件") from e
        finally:
            wb.close()
    else:
        text, encoding = decode_with_encoding(data, name)
        if ext == ".csv":
            reader = csv.reader(
                io.StringIO(text), delimiter=table.delimiter_for(name), strict=True
            )
            try:
                rows = list(reader)
            except csv.Error as e:
                raise ParseError(f"{name} 第 {reader.line_num} 行无法解析：{e}") from e
        else:
            rows = [r.split("\t") for r in text.split("\n")]
    rows = [
        [
            v.replace("\r\n", " ").replace("\r", " ").replace("\n", " ").strip()
            for v in row
        ]
        for row in rows
    ]
    width = max(map(len, rows), default=0)
    if width < 2:
        raise ParseError(
            f"{name} 请选择原文列和译文列"
            if any(any(r) for r in rows)
            else f"{name} 没有正文"
        )
    scores = [0] * width
    for r in rows:
        for i, v in enumerate(r):
            scores[i] += len(v)
    left, right = (pair[s].get("column") for s in ("source", "target"))
    ranked = sorted(range(width), key=scores.__getitem__, reverse=True)
    if left is None and right is None:
        left, right = sorted(ranked[:2])
    elif left is None:
        left = next(c for c in ranked if c != right)
    elif right is None:
        right = next(c for c in ranked if c != left)
    if max(left, right) >= width or left == right:
        raise ParseError(f"{name} 请选择不同的原文列和译文列")
    columns = rows[0] + [""] * (width - len(rows[0]))
    header = pair.get(
        "header", all(columns[i].lower() in HEADINGS for i in (left, right))
    )
    rows = rows[int(header) :]
    while rows and not any(rows[-1]):
        rows.pop()
    report.update(columns=columns, sheets=sheets, header=header, rows=rows[:5])
    return [
        ([r[c] if c < len(r) else "" for r in rows], encoding, c) for c in (left, right)
    ]


def _txt(name, data):
    text, encoding = decode_with_encoding(data, name)
    rows = [s.strip() for s in text.split("\n")]
    while rows and not rows[-1]:
        rows.pop()
    return rows, encoding, None


def _document(name, language, rows, column, metadata):
    spans = {}
    offset = 0
    body = []
    for i, (_, text) in enumerate(rows):
        if text:
            body.append(text)
            spans[i] = (offset, offset + len(text))
            offset += len(text) + 1
    title = name if column is None else f"{Path(name).stem} ({language})"
    doc = Document(title, language, "\n".join(body), dict(metadata), [])
    doc.source = name
    doc.line_hash = content_hash("\n".join(v for _, v in rows), preserve_lines=True)
    doc.line_spans = spans
    doc.import_settings = {"format": "lines"}
    return doc


def check(pair, files, metadata=None):
    """Return the public check result and the two unsentenced documents.
    files maps upload indexes to (original basename, bytes)."""
    problems, warnings = [], []
    report = {
        "problems": problems,
        "warnings": warnings,
        "shifts": [],
        "aligned": 0,
        "nonblank": None,
    }

    def issue(items, code, message, lines=()):
        items.append({"code": code, "message": message, "lines": list(lines[:10])})

    keys = ("source", "target")
    for key in keys:
        report[key] = {"lines": 0, "encoding": None, "language": None}
    if sum(len(data) for name, data in files.values()) > PAIR_BYTES:
        issue(problems, "PAIR_TOO_LARGE", "一对文件不超过 50 MB，请拆成几份")
        return report, []
    if len(files) == 1:
        try:
            values = _table(*next(iter(files.values())), pair, report)
        except ParseError as e:
            e.sheets = report.get("sheets")
            raise
        while values[0][0] and not (values[0][0][-1] or values[1][0][-1]):
            for rows, _, _ in values:
                rows.pop()
    else:
        values = [_txt(*files[pair[k]["file"]]) for k in keys]
    first = 1 + int(report.get("header", False))
    docs, numbered = [], []
    for key, label, (rows, enc, col) in zip(keys, ("原文", "译文"), values):
        side = pair[key]
        name = files[side["file"]][0]
        lines = [
            (n, v) for n, v in enumerate(rows, first) if v or not pair.get("skip_blank")
        ]
        numbered.append(lines)
        text = "\n".join(v for _, v in lines if v)
        language = side.get("language")
        report[key].update(lines=len(lines), encoding=enc)
        if col is not None:
            report[key]["column"] = col
        if not text:
            issue(problems, "EMPTY_TEXT", f"{name} 没有正文")
        else:
            problem = nlp.language_problem(text, language, check_script=True)
            if not language and not any(c.isalpha() for c in text):
                problem = nlp.NOT_DETECTED
            if problem:
                issue(
                    problems,
                    "LANGUAGE_UNSUPPORTED",
                    f"{label}：{problem}" if language else "请选择语言",
                )
            elif not language:
                language = nlp.detect_language(text)
            over = [(n, len(v)) for n, v in lines if len(v) > 10000]
            if over:
                n, size = over[0]
                issue(
                    problems,
                    "LINE_TOO_LONG",
                    f"第 {n} 行{label}有 {size:,} 字，请按段或按句分行",
                    [n for n, _ in over],
                )
        report[key]["language"] = language
        doc = _document(name, language, lines, col, metadata or {})
        if language == "zh" and side.get("zh_script"):
            doc.import_settings["zh_script"] = side["zh_script"]
        docs.append(doc)
    a, b = numbered
    n, m = len(a), len(b)
    if n != m:
        side = "译文" if n > m else "原文"
        issue(
            problems,
            "LINE_COUNT_MISMATCH",
            f"原文 {n} 行，译文 {m} 行，{side}少 {abs(n - m)} 行",
        )
    if len(docs[0].line_spans) == len(docs[1].line_spans):
        report["nonblank"] = len(docs[0].line_spans)
    long = []
    missing = [[], []]
    for (i, x), (j, y) in zip_longest(a, b, fillvalue=(None, "")):
        if x and y:
            report["aligned"] += 1
        elif i and j and (x or y):
            missing[0 if x else 1].append(i if x else j)
        if 2000 < max(len(x), len(y)) <= 10000:
            long.append(i if len(x) > len(y) else j)
    for ids, message in zip(
        [*missing, long],
        [
            "只有原文，导入后没有译文",
            "只有译文，导入后没有原文",
            "较长，检索时每句都会显示整行译文",
        ],
    ):
        if ids:
            line = "、".join(map(str, ids[:10]))
            suffix = f"等 {len(ids)} 行" if len(ids) > 10 else ""
            issue(
                warnings,
                "LONG_LINE" if ids is long else "ONE_SIDED",
                f"第 {line} 行{suffix}{message}",
                ids,
            )
    if len(files) == 2 and n and m and not pair.get("skip_blank"):
        report["shifts"] = shifts([len(v) for _, v in a], [len(v) for _, v in b])
        if n == m:
            for s in report["shifts"]:
                start, end = s["from"], s["to"]
                issue(
                    warnings,
                    "POSSIBLE_SHIFT",
                    f"第 {start}–{end} 行可能错开，请查看",
                    [start, end],
                )
    lang = docs[0].language
    if lang and lang == docs[1].language:
        issue(
            warnings, "SAME_LANGUAGE", f"两侧都是{LANGUAGES[lang]}，请确认没有选错文件"
        )
    return report, docs


def align(documents):
    """After annotation, all sentence combinations within each pair of lines."""

    def sentences(doc):
        rows = {}
        i = 0
        for line, (_, end) in doc.line_spans.items():
            while i < len(doc.sentences) and doc.sentences[i].start < end:
                s = doc.sentences[i]
                s.external_id = f"{id(doc)}:{i}"
                rows.setdefault(line, []).append(s.external_id)
                i += 1
        return rows

    links = []
    count = 0
    for src, tgt in zip(documents[::2], documents[1::2]):
        a, b = sentences(src), sentences(tgt)
        for i in a.keys() & b.keys():
            count += 1
            links.extend(Alignment(x, y) for x in a[i] for y in b[i])
    return links, count
