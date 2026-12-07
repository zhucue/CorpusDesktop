"""AntConc profile acceptance (contracts/p13.md §9.1, §9.2): every Word item without a search query and every Keyword
item of tests/engine/antconc/manifest.json, computed with engine.antconc from the benchmark corpora and compared by
the 9.1 rules (full / prefix / subset carriers, status counts, integers exact, decimals within 0.0005 + 1e-9 and
equal in their 3-place display).

The benchmark data stays on the local machine (loader.py). ANTCONC_ACCEPTANCE=1 is the acceptance run: an empty
manifest or missing local data (Lu Xun corpora, BE06) fails. Without it such items are skipped (daily development).
Each item runs on two word list backends: "python" (engine.antconc.words over the files) and "cwb" (the AntConc
index built with engine.antconc.build and read with cwb-scan-corpus, as the platform does; needs CWB).

Corpus files are read as AntConc reads them (utf-8-sig) and their words taken from the document text: English uses
the default import, the Chinese benchmark corpora are segmented with spaces (the "保留原分词" import of §三, whose
word source is the document text, rule 2 of §2.3)."""

import json
import os
from functools import cache

import pytest

from engine import antconc
from engine.model import Document
from tests.engine.antconc import loader

ACCEPTANCE = os.environ.get("ANTCONC_ACCEPTANCE") == "1"
TOL = 0.0005 + 1e-9
BOUNDARY = 1e-9

WORD_FIELDS = {
    "freq": ("freq", "int"),
    "Freq": ("freq", "int"),
    "range": ("range", "int"),
    "Range": ("range", "int"),
    "NormFreq": ("per_million", "dec"),
    "NormRange": ("norm_range", "dec"),
}
KEYWORD_FIELDS = {
    "freq_tar": ("target_freq", "int"),
    "Freq_Tar": ("target_freq", "int"),
    "freq_ref": ("ref_freq", "int"),
    "Freq_Ref": ("ref_freq", "int"),
    "range_tar": ("target_range", "int"),
    "Range_Tar": ("target_range", "int"),
    "range_ref": ("ref_range", "int"),
    "Range_Ref": ("ref_range", "int"),
    "NormFreq_Tar": ("target_pm", "dec"),
    "NormFreq_Ref": ("ref_pm", "dec"),
    "NormRange_Tar": ("target_norm_range", "dec"),
    "NormRange_Ref": ("ref_norm_range", "dec"),
    "likelihood": ("likelihood", "dec"),
    "Keyness (Likelihood)": ("likelihood", "dec"),
    "effect": ("effect", "dec"),
    "Keyness (Effect)": ("effect", "dec"),
}


def _items():
    out = []
    for it in loader.manifest()["items"]:
        s = it["settings"]
        query = s.get(
            "search_query", (s.get("tool_result_info") or {}).get("search_query")
        )
        if it["tool"] == "Keyword" or (it["tool"] == "Word" and not query):
            out.append(it["id"])
    return out


ITEMS = _items()
# the acceptance run needs the platform backend: without CWB it fails instead of skipping
BACKENDS = [
    "python",
    "cwb" if ACCEPTANCE else pytest.param("cwb", marks=pytest.mark.cwb),
]


def test_manifest_present():
    if not ITEMS:
        if ACCEPTANCE:
            pytest.fail("AntConc manifest is empty or missing: acceptance cannot run")
        pytest.skip("AntConc manifest not on this machine")
    assert len(ITEMS) == 28  # 13 Word items without a search query, 15 Keyword items


def _available(it):
    ok, why = loader.available(it)
    if not ok:
        if ACCEPTANCE:
            pytest.fail(f"{it['id']}: {why}")
        pytest.skip(why)


# ---------------------------------------------------------------- word lists


def _documents(key):
    return [(p.name, loader.read_text(p)) for p in loader.corpus_files(key)]


@cache
def _python_list(key) -> antconc.WordList:
    return antconc.WordList.from_words(
        {name: antconc.words(t) for name, t in _documents(key)}
    )


@pytest.fixture(scope="session")
def index_root(tmp_path_factory):
    return tmp_path_factory.mktemp("antconc_index")


_built = {}


def _cwb_list(key, root) -> antconc.WordList:
    if key not in _built:
        ikey = "acc_" + key.lower()
        docs = [
            (name, antconc.document_words(Document(name, "", text, {}, []), "text"))
            for name, text in _documents(key)
        ]
        antconc.build(root, ikey, docs)
        _built[key] = antconc.word_list(root, ikey)
    return _built[key]


def word_list(key, backend, root) -> antconc.WordList:
    if key == "be06":
        types = {k: list(v) for k, v in loader.be06_wordlist().items()}
        c = loader.manifest()["corpora"]["be06"]["antconc_corpus"]
        return antconc.WordList(types, c["token_count"], c["file_count"])
    return _python_list(key) if backend == "python" else _cwb_list(key, root)


def stopwords(it):
    if not it.get("stoplist"):
        return None
    text = (loader.ROOT / it["stoplist"]).read_text(encoding="utf-8-sig")
    return {w.strip().lower() for w in text.splitlines() if w.strip()}


# ---------------------------------------------------------------- settings


def _setting(it, key, default):
    s = it["settings"]
    return s.get(key, (s.get("tool_result_info") or {}).get(key, default))


def compute(it, backend, root):
    corpus = it["corpus"]
    stop = stopwords(it)
    if it["tool"] == "Word":
        return antconc.frequency(
            word_list(corpus["target"], backend, root),
            int(_setting(it, "min_freq", 1)),
            int(_setting(it, "min_range", 1)),
            stop,
        )
    info = it["settings"].get("tool_result_info") or {}
    assert (
        info.get("keyword_measure", "Log-Likelihood (4-term)")
        == "Log-Likelihood (4-term)"
    )
    threshold = {
        "p<0.05 (3.84 with Bonferroni)": "p05_bonf",
        "All values": "all",
    }[info.get("keyness_measure_threshold", "p<0.05 (3.84 with Bonferroni)")]
    effect = {"Dice": "dice", "LogRatio": "log_ratio"}[
        info.get("effect_size_measure", "Dice")
    ]
    return antconc.keywords(
        word_list(corpus["target"], backend, root),
        word_list(corpus["reference"], backend, root),
        likelihood="ll4",
        threshold=threshold,
        effect=effect,
        show_negative=bool(int(info.get("show_negative_keywords", 0))),
        min_freq=int(_setting(it, "min_freq", 1)),
        min_range=int(_setting(it, "min_range", 1)),
        stopwords=stop,
    )


# ---------------------------------------------------------------- 9.1 comparisons


def number(text: str) -> float:
    return float(text.replace(",", "").replace("−", "-").rstrip("%"))


def check_decimal(v, text, where):
    """|v − a| ≤ 0.0005 + 1e-9, and the 3-place display of v equals that of a (ASCII minus in CSV, U+2212 on the
    page); within 1e-9 of a rounding boundary both roundings are accepted."""
    a = number(text)
    assert abs(v - a) <= TOL, (where, v, text)
    want = f"{a:.3f}"
    for got, expected in (
        (f"{v:.3f}", want),  # CSV
        (f"{v:.3f}".replace("-", "−"), want.replace("-", "−")),  # page
    ):
        if got != expected:
            frac = abs(v * 1000) % 1
            assert abs(frac - 0.5) * 1e-3 <= BOUNDARY, (where, got, expected)


def check_row(platform_values, carrier_row, headers, fields, where):
    for h, text in zip(headers, carrier_row):
        if h not in fields:
            continue
        key, kind = fields[h]
        v = platform_values[key]
        if kind == "int":
            assert v == int(number(text)), (where, h, v, text)
        else:
            check_decimal(v, text, (where, h))


def _same_sort(a, b, decimal):
    return abs(a - b) <= TOL if decimal else a == b


def check_order(
    platform_rows, carrier_rows, ckey, csort, psort, decimal, prefix, crank=None
):
    """Display order (9.1 名次与先后, 前缀): the sort keys agree position by position; rows may only change places
    within a group of equal sort keys, so each group has the same rows. A prefix cut inside a group: the carrier's
    rows of that group belong to the platform's group, with as many rows on both sides."""
    n = len(carrier_rows)
    shown = platform_rows[:n]
    assert len(shown) == n
    if not prefix:
        assert len(platform_rows) == n
    i = 0
    while i < n:
        j = i
        while j < n and csort(carrier_rows[j]) == csort(carrier_rows[i]):
            j += 1
        value = csort(carrier_rows[i])
        for r in shown[i:j]:
            assert _same_sort(psort(r), value, decimal), (i, psort(r), value)
        carrier = {ckey(r) for r in carrier_rows[i:j]}
        if prefix and j == n:
            group = {
                r["key"] for r in platform_rows if _same_sort(psort(r), value, decimal)
            }
            assert carrier <= group, carrier - group
        else:
            assert carrier == {r["key"] for r in shown[i:j]}, (
                i,
                carrier ^ {r["key"] for r in shown[i:j]},
            )
        i = j
    if crank is not None:
        for r, c in zip(shown, carrier_rows):
            assert r["values"]["rank"] == crank(c), (
                r["key"],
                r["values"]["rank"],
                crank(c),
            )


def by_key(rows):
    return {r["key"]: r for r in rows}


def ratio(text):
    a, b = text.split("/")
    return int(a.replace(",", "")), int(b.replace(",", ""))


def summary_counts(summary) -> list[tuple[int, int]]:
    """Screen status texts such as '15 text (文本) 3886/3886' → [(3886, 3886), …] (page lines skipped)."""
    out = []
    for line in summary or []:
        last = line.split()[-1]
        if "/" in last and "hits" not in line:
            out.append(ratio(last))
    return out


def visible(table):
    return [r for r in table.rows if not r["hidden"]]


# ---------------------------------------------------------------- Word


def check_word(it, table, entry):
    fmt = entry["format"]
    t = table.totals
    rows = table.rows
    if fmt == "values":
        values = entry["values"][it["corpus"]["target"]]
        assert (t["tokens"], t["types"]) == (values["tokens"], values["types"])
        return
    expected = loader.read_expected(entry)
    if fmt == "tsv":  # database table: full, rowid order
        assert len(expected.rows) == t["rows_total"] == len(rows)
        mine = by_key(rows)
        assert {r[0].lower() for r in expected.rows} == set(mine)
        for r in expected.rows:
            check_row(
                mine[r[0].lower()]["values"], r, expected.headers, WORD_FIELDS, r[0]
            )
    elif fmt in ("screen_json", "antconc_export"):  # display order prefix
        h = expected.headers
        k, f, rk = h.index("Type"), h.index("Freq"), h.index("Rank")
        check_order(
            visible(table),
            expected.rows,
            ckey=lambda r: r[k].lower(),
            csort=lambda r: int(r[f]),
            psort=lambda r: r["values"]["freq"],
            decimal=False,
            prefix=len(expected.rows) < t["rows_visible"],
            crank=lambda r: int(r[rk]),
        )
        mine = by_key(rows)
        for r in expected.rows:
            check_row(mine[r[k].lower()]["values"], r, h, WORD_FIELDS, r[k])
        tokens_shown = sum(r["values"]["freq"] for r in visible(table))
        if fmt == "screen_json":
            types, tokens = summary_counts(expected.meta["summary"])[:2]
        else:
            status = entry["antconc_status"]
            types, tokens = ratio(status["Entries"]), ratio(status["Total Freq"])
        assert types == (t["rows_visible"], t["types"])
        assert tokens == (tokens_shown, t["tokens"])
    elif fmt == "answer_sheet":
        col = 1 if it["corpus"]["target"] == "eeb_en" else 3
        mine = by_key(rows)
        for r in expected.rows:  # subset: word and count
            assert mine[r[col].lower()]["values"]["freq"] == int(number(r[col + 1])), r


# ---------------------------------------------------------------- Keyword


def check_keyword(it, table, entry):
    fmt = entry["format"]
    t = table.totals
    expected = loader.read_expected(entry)
    h = expected.headers
    stop = stopwords(it) or set()
    if fmt == "tsv":  # database table: every row (hidden ones included), stored order
        k = h.index("type")
        mine = by_key(table.rows)
        assert len(expected.rows) == t["rows_total"] == len(table.rows)
        assert {r[k].lower() for r in expected.rows} == set(mine)
        for r in expected.rows:
            check_row(mine[r[k].lower()]["values"], r, h, KEYWORD_FIELDS, r[k])
        hidden = sum(r[k].lower() in stop for r in expected.rows)
        assert (
            t["hidden"] == hidden and t["rows_visible"] == len(expected.rows) - hidden
        )
        if entry.get("ui_first_page"):
            check_keyword_page(table, entry["ui_first_page"])
    elif fmt in ("screen_json", "antconc_export"):  # visible rows in display order
        k, rk = h.index("Type"), h.index("Rank")
        ll = h.index("Keyness (Likelihood)")
        check_order(
            visible(table),
            expected.rows,
            ckey=lambda r: r[k].lower(),
            csort=lambda r: number(r[ll]),
            psort=lambda r: r["values"]["likelihood"],
            decimal=True,
            prefix=fmt == "screen_json",
            crank=lambda r: int(r[rk]),
        )
        mine = by_key(table.rows)
        for r in expected.rows:
            check_row(mine[r[k].lower()]["values"], r, h, KEYWORD_FIELDS, r[k])
        keyword_tokens = sum(r["values"]["target_freq"] for r in visible(table))
        if fmt == "screen_json":
            types, tokens = summary_counts(expected.meta["summary"])[:2]
        else:
            status = entry["antconc_status"]
            types, tokens = (
                ratio(status["Keyword Types"]),
                ratio(status["Keyword Tokens"]),
            )
        assert types == (t["rows_visible"], t["target_types"])
        assert tokens == (keyword_tokens, t["target_tokens"])
    elif fmt == "answer_sheet":  # subset of the visible rows: word, both counts, G²
        mine = {r["key"]: r["values"] for r in visible(table)}
        for r in expected.rows:
            v = mine[r[1].lower()]
            assert (v["target_freq"], v["ref_freq"]) == (
                int(number(r[2])),
                int(number(r[3])),
            ), r
            check_decimal(v["likelihood"], r[4], r[1])


def check_keyword_page(table, path):
    """luxun442 first UI page: ranks and order (9.2: 名次与先后只比界面首页), every column, status counts."""
    page = loader.read_expected({"file": path, "format": "ui_json"})
    h = page.headers
    k, rk, ll = h.index("Type"), h.index("Rank"), h.index("Keyness (Likelihood)")
    check_order(
        visible(table),
        page.rows,
        ckey=lambda r: r[k].lower(),
        csort=lambda r: number(r[ll]),
        psort=lambda r: r["values"]["likelihood"],
        decimal=True,
        prefix=True,
        crank=lambda r: int(r[rk]),
    )
    mine = by_key(table.rows)
    for r in page.rows:
        check_row(mine[r[k].lower()]["values"], r, h, KEYWORD_FIELDS, r[k])
    counts = page.meta["counts"]
    t = table.totals
    assert ratio(counts["Keyword Types"]) == (t["rows_visible"], t["target_types"])
    keyword_tokens = sum(r["values"]["target_freq"] for r in visible(table))
    assert ratio(counts["Keyword Tokens"]) == (keyword_tokens, t["target_tokens"])


# ---------------------------------------------------------------- tests


def check_size(it, backend, root):
    """eeb.t1.size: documents, tokens, types and TTR (two-place percentage) of both EEB corpora."""
    sheet = loader.read_expected(it["expected"][0])
    values = it["expected"][1]["values"]
    assert len(sheet.rows) == 2
    for row, key in zip(sheet.rows, ("eeb_en", "eeb_zh_icu")):
        t = antconc.frequency(word_list(key, backend, root)).totals
        assert t["docs"] == int(row[1])
        assert (t["tokens"], t["types"]) == (int(number(row[2])), int(number(row[3])))
        assert (t["tokens"], t["types"]) == (
            values[key]["tokens"],
            values[key]["types"],
        )
        assert f"{t['ttr'] * 100:.2f}%" == row[4]


@pytest.mark.parametrize("backend", BACKENDS)
@pytest.mark.parametrize("item_id", ITEMS)
def test_item(item_id, backend, index_root):
    it = loader.get(item_id)
    _available(it)
    assert it["expected"], f"{item_id}: no expected carrier"
    if item_id == "eeb.t1.size":
        return check_size(it, backend, index_root)
    table = compute(it, backend, index_root)
    json.dumps(table.totals, allow_nan=False)
    json.dumps([r["values"] for r in table.rows], allow_nan=False)
    for entry in it["expected"]:
        if it["tool"] == "Word":
            check_word(it, table, entry)
        else:
            check_keyword(it, table, entry)


@pytest.mark.parametrize("backend", BACKENDS)
def test_min_range_counterexample(backend, index_root):
    """9.2: luxun v1 min_range 7: 伊 appears 25 times in 4 reference files, so its reference count is 0."""
    if "luxun.kw_orig_vs_trans_v1_minrange7" not in ITEMS:
        test_manifest_present()
        pytest.fail("luxun.kw_orig_vs_trans_v1_minrange7 missing from the manifest")
    it = loader.get("luxun.kw_orig_vs_trans_v1_minrange7")
    _available(it)
    ref = word_list(it["corpus"]["reference"], backend, index_root)
    assert ref.types["伊"] == [25, 4]
    table = compute(it, backend, index_root)
    yi = next(r["values"] for r in table.rows if r["key"] == "伊")
    assert yi["ref_freq"] == 0 and yi["ref_range"] == 0
    assert (table.totals["m"], table.totals["rows_total"]) == (760, 268)
    for item_id, m, rows in (
        ("luxun.kw_orig_vs_trans_v1_minrange9", 555, 227),
        ("luxun.kw_orig_vs_trans_v1_minrange11", 408, 184),
    ):
        t = compute(loader.get(item_id), backend, index_root).totals
        assert (t["m"], t["rows_total"]) == (m, rows)
