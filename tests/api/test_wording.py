"""P15-C §4.3: check user-visible text and exported method appendices."""

import ast
import json
import re
from pathlib import Path

from engine import methods

ROOT = Path(__file__).resolve().parents[2]
RULES = json.loads(
    (ROOT / "tests/fixtures/p15/wording.json").read_text(encoding="utf8")
)
ALLOWED = {word.lower(): files for word, files in RULES["allowed"].items()}
WORDS = re.compile(
    r"口径|(?<![a-z0-9])(?:"
    + "|".join(
        re.escape(name) for name in [*RULES["banned"], *ALLOWED] if name != "口径"
    )
    + r")(?![a-z0-9])",
    re.IGNORECASE | re.ASCII,
)


def problems(file, number, text):
    if re.fullmatch("[a-z0-9_:./-]+", text):
        return []
    for match in WORDS.finditer(text):
        if file in ALLOWED.get(match[0].lower(), []):
            continue
        if any(
            e["file"] == file and e["text"] == text and e["reason"]
            for e in RULES["exempt"]
        ):
            continue
        return [f"{file}:{number}: {text}"]
    return []


def strings(path):
    tree = ast.parse(path.read_text(encoding="utf8"))
    docs = {
        node.body[0].value
        for node in ast.walk(tree)
        if isinstance(
            node, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)
        )
        and ast.get_docstring(node) is not None
    }
    for node in ast.walk(tree):
        if (
            isinstance(node, ast.Constant)
            and isinstance(node.value, str)
            and node not in docs
        ):
            yield node.lineno, node.value


def test_python_wording():
    errors = []
    for base in ("engine", "services/api", "services/worker"):
        for path in (ROOT / base).rglob("*.py"):
            if "migrations" in path.parts:
                continue
            file = path.relative_to(ROOT).as_posix()
            for line, text in strings(path):
                errors.extend(problems(file, line, text))
    assert not errors, "\n" + "\n".join(errors)


def test_word_boundaries_and_locations():
    for name in RULES["banned"] + list(RULES["allowed"]):
        bad = f"使用{name.swapcase()}检索"
        assert problems("engine/new.py", 12, bad) == [f"engine/new.py:12: {bad}"]
    assert not problems("engine/methods.py", 1, "沿用 AntConc 计数")
    assert not problems("engine/new.py", 1, "操作 excellent")
    assert not problems("engine/new.py", 1, "jieba")


def test_appendix_wording():
    params = {
        "keywords": {"likelihood": "ll4", "effect": "log_ratio", "threshold": "p05"},
        "collocations": {
            "likelihood": "ll4",
            "effect": "mi",
            "threshold": "all",
            "window_left": 4,
            "window_right": 4,
        },
        "translations": {
            "measure": "dice",
            "stoplist": {"name": "功能词", "words": ["the"]},
        },
        "distribution": {"by": "document"},
        "ngrams": {"n": 2},
        "breakdown": {"by": "word"},
    }
    stats = [
        {
            "method": method,
            "params": params.get(method, {}),
            "totals": {"scale": 8} if method == "collocations" else {},
            "columns": ["lexical_density"]
            if method == "text_metrics"
            else ["per_million"],
        }
        for method in methods.METHODS
    ]
    tools = {
        "auto": 2,
        "whitespace": 1,
        "zh_dep": True,
        "languages": ["en", "fr"],
        "jieba": "0.42.1",
        "stanza": "1.15.0",
    }
    for style in methods.STYLES:
        md = methods.build({"tools": tools, "stats": stats}, style)["markdown"]
        assert md.count(methods.WORD_RULE) == 1
        assert "按对齐句内共现排序，不是逐词对应的译文" in md
        assert "只隐藏命中停用词的行，不改变共现句数、Dice 与 LL" in md
        assert "按依存关系分组，强度为 logDice（Rychlý 2008）" in md
        assert "Kilgarriff" in md and "Rychlý" in md
        errors = []
        for number, line in enumerate(md.splitlines(), 1):
            checked = line
            for entry in RULES["exempt"]:
                if entry["file"] == "engine/methods.py":
                    checked = checked.replace(entry["text"], "")
            if problems("engine/methods.py", number, checked):
                errors.append(f"engine/methods.py:附录第{number}行: {line}")
        assert not errors, "\n".join(errors)


def ts_labels(file, name):
    source = (ROOT / file).read_text(encoding="utf8")
    block = (
        source.split("const " + name + ":", 1)[1].split("= {", 1)[1].split("};", 1)[0]
    )
    return dict(re.findall(r"""(\w+):\s*["']([^"']+)["']""", block))


def test_field_labels():
    web = ts_labels("apps/web/src/features/search/fields.ts", "LABELS")
    agent = ts_labels("services/agent/src/search.ts", "fieldLabels")
    assert web == methods.FIELD_LABELS
    assert agent == methods.FIELD_LABELS


def test_method_labels():
    assert (
        ts_labels("apps/web/src/features/stats/methodLabels.ts", "methodLabels")
        == methods.METHODS
    )
    assert ts_labels("services/agent/src/tools.ts", "METHOD_NAMES") == methods.METHODS
