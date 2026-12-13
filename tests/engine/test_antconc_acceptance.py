"""AntConc profile acceptance (contracts/p13.md §9.1, §9.2): every Word, Keyword, N-Gram, Collocate and Breakdown
(Cluster / Word-with-query / N-Gram-with-query) item of tests/engine/antconc/manifest.json (except items flagged
exact_antconc_output=False as reference-only, KWIC items belonging to Slice 2b, and Plot items out of Phase 1),
computed with engine.antconc from the benchmark corpora and compared by the 9.1 rules (full / prefix / filtered /
subset carriers, status counts, integers exact, decimals within 0.0005 + 1e-9 and equal in their 3-place display).

The benchmark data stays on the local machine (loader.py). ANTCONC_ACCEPTANCE=1 is the acceptance run: an empty
manifest or missing local data (Lu Xun corpora, BE06) fails. Without it such items are skipped (daily development).
Each item runs on two backends: "python" (in-memory words over the files) and "cwb" (the corpus index engine.cwb
builds from the projected documents, read as the platform does; needs CWB).

Corpus files are read as AntConc reads them (utf-8-sig) and their words taken from the document text: English uses
the default import, the Chinese benchmark corpora are segmented with spaces (the "保留原分词" import of §三, whose
word source is the document text, rule 2 of §2.3)."""

import html
import json
import os
import re
from functools import cache
from pathlib import Path
from types import SimpleNamespace

import pytest

from engine import antconc, cwb, query
from engine.model import Context, Document, Sentence
from engine.words import project
from tests.engine import hit_inputs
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
COLLOCATE_FIELDS = {
    "freq_s": ("freq_scaled", "int"),
    "freq_scaled": ("freq_scaled", "int"),
    "Freq(Scaled)": ("freq_scaled", "int"),
    "freq_lr": ("freq", "int"),
    "FreqLR": ("freq", "int"),
    "freq_l": ("freq_left", "int"),
    "FreqL": ("freq_left", "int"),
    "freq_r": ("freq_right", "int"),
    "FreqR": ("freq_right", "int"),
    "range": ("range", "int"),
    "Range": ("range", "int"),
    "likelihood": ("likelihood", "dec"),
    "Likelihood": ("likelihood", "dec"),
    "effect": ("effect", "dec"),
    "Effect": ("effect", "dec"),
    "MI": ("effect", "dec"),
}
ALL_COLLOCATE_EFFECT_COLS = {
    "MI": "mi",
    "T-Score": "t",
    "Z-Score": "z",
    "Dice": "dice",
    "LogDice": "logdice",
    "LogRatio": "log_ratio",
    "MI2": "mi2",
    "MI3": "mi3",
    "MS": "ms",
    "Mu": "mu",
    "RRF": "rrf",
    "DRF": "drf",
}
BREAKDOWN_FIELDS = {
    "freq": ("freq", "int"),
    "Freq": ("freq", "int"),
    "range": ("range", "int"),
    "Range": ("range", "int"),
}


def _kind(it) -> str | None:
    if it.get("exact_antconc_output") is False:
        return None
    tool = it["tool"]
    s = it["settings"]
    info = s.get("tool_result_info") or {}
    q = s.get("search_query")
    if q is None:
        q = info.get("search_query")
    pattern = s.get("pattern_seen_in_rows")
    if tool == "KWIC":
        return "kwic"
    if tool == "Keyword":
        return "keyword"
    if tool == "Collocate":
        return "collocate"
    if tool == "Word" and not q:
        return "word"
    if tool == "N-Gram" and not q and not pattern:
        return "ngram"
    if (
        tool.startswith("Cluster")
        or (tool.startswith("Word") and q)
        or (tool.startswith("N-Gram") and (q or pattern))
    ):
        return "breakdown"
    return None


def _items():
    return [it["id"] for it in loader.manifest()["items"] if _kind(it) is not None]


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
    # 13 Word (no query) + 15 Keyword + 6 N-Gram (no query) + 5 Collocate + 16 Breakdown + 17 KWIC = 72 items
    assert len(ITEMS) == 72


def _available(it):
    ok, why = loader.available(it)
    if not ok:
        if ACCEPTANCE:
            pytest.fail(f"{it['id']}: {why}")
        pytest.skip(why)


# ---------------------------------------------------------------- word lists & sequences


def _documents(key):
    return [(p.name, loader.read_text(p)) for p in loader.corpus_files(key)]


@cache
def _python_list(key) -> antconc.WordList:
    return antconc.WordList.from_words(
        {name: antconc.words(t) for name, t in _documents(key)}
    )


@cache
def _python_seq(key) -> antconc.WordSequence:
    raw_docs = _documents(key)
    items = [
        (name, antconc.document_words(Document(name, "", text, {}, []), "text"))
        for name, text in raw_docs
    ]
    return antconc.WordSequence.from_documents(
        items, texts={name: text for name, text in raw_docs}
    )


@cache
def _doc_text(key) -> cwb.DocText:
    texts = dict(_documents(key))
    return cwb.DocText(
        Path("."),
        "acc_mem",
        fallback=lambda d: (texts[d], {0: (0, len(texts[d]))}),
    )


@pytest.fixture(scope="session")
def index_root(tmp_path_factory):
    return tmp_path_factory.mktemp("antconc_index")


_built = {}


def _ensure_cwb(key, root) -> tuple[antconc.WordList, antconc.WordSequence]:
    if key not in _built:
        ikey = "acc_" + key.lower()
        raw_docs = _documents(key)
        docs = [
            project(Document(name, "", text, {}, [Sentence(0, len(text), [])]), "text")
            for name, text in raw_docs
        ]
        cwb.build(root, ikey, docs, [name for name, _ in raw_docs])
        _built[key] = (
            antconc.word_sequence(root, ikey).word_list(),
            antconc.word_sequence(root, ikey),
        )
    return _built[key]


def word_list(key, backend, root) -> antconc.WordList:
    if key == "be06":
        types = {k: list(v) for k, v in loader.be06_wordlist().items()}
        c = loader.manifest()["corpora"]["be06"]["antconc_corpus"]
        return antconc.WordList(types, c["token_count"], c["file_count"])
    return _python_list(key) if backend == "python" else _ensure_cwb(key, root)[0]


def word_sequence(key, backend, root) -> antconc.WordSequence:
    return _python_seq(key) if backend == "python" else _ensure_cwb(key, root)[1]


def stopwords(it):
    if not it.get("stoplist"):
        return None
    text = (loader.ROOT / it["stoplist"]).read_text(encoding="utf-8-sig")
    return {w.strip().lower() for w in text.splitlines() if w.strip()}


# ---------------------------------------------------------------- settings


def _setting(it, key, default):
    s = it["settings"]
    v = s.get(key)
    if v is not None:
        return v
    return (s.get("tool_result_info") or {}).get(key, default)


def _breakdown_spec(it) -> tuple[str, str, tuple[str, str] | None]:
    """Map AntConc Cluster / Word-with-query / N-Gram-with-query to (query, by, cluster_strip) per §4.6."""
    if it["id"] == "eeb.t4.waste4":
        return "* * * waste", "word", None
    tool = it["tool"]
    q = _setting(it, "search_query", "")
    if tool.startswith("Cluster"):
        size = int(_setting(it, "size", _setting(it, "cluster_size", 2)))
        pos = _setting(it, "position", _setting(it, "search_term_position", "left"))
        if size == 2 and pos == "left":
            return q, "right1", ("left", q.lower())
        if size == 2 and pos == "right":
            return q, "left1", ("right", q.lower())
        if pos == "right":
            return " ".join(["*"] * (size - 1) + [q]), "word", None
        return " ".join([q] + ["*"] * (size - 1)), "word", None
    if tool.startswith("N-Gram") and not q:
        pattern = it["settings"]["pattern_seen_in_rows"]
        q = " ".join("*" if tok == "word" else tok for tok in pattern.split())
    return q, "word", None


def _project_cluster_key(raw: str, strip: tuple[str, str] | None) -> str:
    low = raw.lower()
    if strip is None:
        return low
    side, term = strip
    if side == "left":
        prefix = term + " "
        assert low.startswith(prefix), (raw, strip)
        return low[len(prefix) :]
    suffix = " " + term
    assert low.endswith(suffix), (raw, strip)
    return low[: -len(suffix)]


def compute(it, backend, root):
    kind = _kind(it)
    corpus = it["corpus"]
    stop = stopwords(it)
    if kind == "word":
        return antconc.frequency(
            word_list(corpus["target"], backend, root),
            int(_setting(it, "min_freq", 1)),
            int(_setting(it, "min_range", 1)),
            stop,
        )
    if kind == "ngram":
        return antconc.ngrams(
            word_sequence(corpus["target"], backend, root),
            n=int(_setting(it, "ngram_size", 2)),
            min_freq=int(_setting(it, "min_freq", 1)),
            min_range=int(_setting(it, "min_range", 1)),
            stopwords=stop,
        )
    if kind == "collocate":
        info = it["settings"].get("tool_result_info") or {}
        like_raw = _setting(
            it,
            "likelihood",
            info.get("likelihood_measure", "Log-Likelihood (4-term)"),
        )
        likelihood = {
            "Log-Likelihood (4-term)": "ll4",
            "Log-Likelihood (2-term)": "ll2",
        }[like_raw]
        thr_raw = _setting(
            it,
            "likelihood_threshold",
            info.get("likelihood_measure_threshold", "p<0.05 (3.84 with Bonferroni)"),
        )
        threshold = {
            "p<0.05 (3.84 with Bonferroni)": "p05_bonf",
            "All values": "all",
        }[thr_raw]
        eff_raw = info.get("effect_size_measure", "MI")
        effect = {
            "MI": "mi",
            "T-Score": "t",
            "Dice": "dice",
            "LogDice": "logdice",
        }[eff_raw]
        return hit_inputs.collocations(
            word_sequence(corpus["target"], backend, root),
            node=_setting(it, "search_query", ""),
            window_left=int(_setting(it, "span_left", 5)),
            window_right=int(_setting(it, "span_right", 5)),
            min_freq=int(_setting(it, "min_freq", 1)),
            min_range=int(_setting(it, "min_range", 1)),
            likelihood=likelihood,
            threshold=threshold,
            effect=effect,
            stopwords=stop,
        )
    if kind == "breakdown":
        query_text, by, _ = _breakdown_spec(it)
        return hit_inputs.breakdown(
            word_sequence(corpus["target"], backend, root),
            query_text=query_text,
            by=by,
            min_freq=int(_setting(it, "min_freq", 1)),
            min_range=int(_setting(it, "min_range", 1)),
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


def _fmt3(v: float) -> str:
    s = f"{v:.3f}"
    return "0.000" if s == "-0.000" else s


def check_decimal(v, text, where):
    """|v − a| ≤ 0.0005 + 1e-9, and the 3-place display of v equals that of a (ASCII minus in CSV, U+2212 on the
    page; a value rounding to zero takes no sign, matching format.ts and number_text); within 1e-9
    of a rounding boundary both roundings are accepted."""
    a = number(text)
    assert abs(v - a) <= TOL, (where, v, text)
    want = _fmt3(a)
    csv_got = _fmt3(v)
    for got, expected in (
        (csv_got, want),  # CSV
        (csv_got.replace("-", "−"), want.replace("-", "−")),  # page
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


# ---------------------------------------------------------------- N-Gram (§4.4)


def check_ngram(it, table, entry):
    fmt = entry["format"]
    t = table.totals
    rows = table.rows
    expected = loader.read_expected(entry)
    if fmt == "tsv":
        if entry.get("complete", True):
            cand = rows
            assert len(expected.rows) == t["rows_total"] == len(rows)
        else:
            # Filtered DB export (Freq >= 2) plus full table counts (9.1 筛选, 9.2 eeb.t3 / eeb.ngram2 / lcq.03)
            assert t["types"] == t["rows_total"] == entry["full_table_rows"]
            assert (
                t["ngram_tokens"]
                == sum(r["values"]["freq"] for r in rows)
                == entry["full_table_freq_sum"]
            )
            cand = [r for r in rows if r["values"]["freq"] >= 2]
            assert len(expected.rows) == len(cand)
        mine = by_key(cand)
        assert {r[0].lower() for r in expected.rows} == set(mine)
        for r in expected.rows:
            check_row(
                mine[r[0].lower()]["values"], r, expected.headers, WORD_FIELDS, r[0]
            )
    elif fmt in ("screen_json", "antconc_export"):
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
            types, tokens = (
                ratio(status["N-Gram Types"]),
                ratio(status["N-Gram Tokens"]),
            )
        assert types == (t["rows_visible"], t["types"])
        assert tokens == (tokens_shown, t["ngram_tokens"])
    elif fmt == "answer_sheet":
        col = 1 if it["corpus"]["target"] == "eeb_en" else 3
        mine = by_key(rows)
        for r in expected.rows:
            assert mine[r[col].lower()]["values"]["freq"] == int(number(r[col + 1])), r
    else:
        raise AssertionError(f"unexpected N-Gram carrier format {fmt}")


# ---------------------------------------------------------------- Collocate (§4.5)


FULL_COLLOCATE_ITEMS = {
    "luxun442.coll_ta_all_measures": "luxun442.coll_ta_all_measures",
    "luxun442.coll_ta_bonf_MI": "luxun442.coll_ta_all_measures",
    "luxun442.coll_duiyu_all_MI": "luxun442.coll_duiyu_all_MI",
    "luxun442.coll_duiyu_bonf_MI": "luxun442.coll_duiyu_all_MI",
}


def _check_collocate_m_and_critical(it, totals):
    """Review #10: verify m against the full benchmark table of the same node/window/min conditions, and verify
    critical independently via scipy.stats.chi2 upper tail (None when threshold is 'All values')."""
    from scipy.stats import chi2

    full_id = FULL_COLLOCATE_ITEMS.get(it["id"])
    if full_id is None:
        return
    full_expected = loader.read_expected(loader.get(full_id)["expected"][0])
    want_m = len(full_expected.rows)
    assert totals["m"] == want_m, (it["id"], totals["m"], want_m)
    info = it["settings"].get("tool_result_info") or {}
    thr_raw = _setting(
        it,
        "likelihood_threshold",
        info.get("likelihood_measure_threshold", "p<0.05 (3.84 with Bonferroni)"),
    )
    if thr_raw == "All values":
        assert totals["critical"] is None, (it["id"], totals["critical"])
    else:
        assert thr_raw == "p<0.05 (3.84 with Bonferroni)"
        want_crit = float(chi2.isf(0.05 / want_m, df=1))
        assert totals["critical"] is not None
        assert abs(totals["critical"] - want_crit) <= 1e-9, (
            it["id"],
            totals["critical"],
            want_crit,
        )


def check_collocate(it, table, entry, backend, root):
    fmt = entry["format"]
    t = table.totals
    _check_collocate_m_and_critical(it, t)
    expected = loader.read_expected(entry)
    h = expected.headers
    if fmt == "tsv":
        k = h.index("type")
        mine = by_key(table.rows)
        assert len(expected.rows) == t["rows_total"] == len(table.rows)
        assert {r[k].lower() for r in expected.rows} == set(mine)
        for r in expected.rows:
            check_row(mine[r[k].lower()]["values"], r, h, COLLOCATE_FIELDS, r[k])
        if it["id"] == "luxun442.coll_ta_all_measures":
            seq = word_sequence(it["corpus"]["target"], backend, root)
            node_query = _setting(it, "search_query", "")
            for col_name, eff_code in ALL_COLLOCATE_EFFECT_COLS.items():
                eff_table = (
                    table
                    if eff_code == "mi"
                    else hit_inputs.collocations(
                        seq,
                        node=node_query,
                        window_left=5,
                        window_right=5,
                        min_freq=1,
                        min_range=1,
                        likelihood="ll4",
                        threshold="all",
                        effect=eff_code,
                    )
                )
                assert len(eff_table.rows) == len(expected.rows)
                eff_mine = by_key(eff_table.rows)
                cidx = h.index(col_name)
                for r in expected.rows:
                    check_decimal(
                        eff_mine[r[k].lower()]["values"]["effect"],
                        r[cidx],
                        (r[k], col_name),
                    )
        if entry.get("ui_first_page"):
            check_collocate_page(table, entry["ui_first_page"])
    elif fmt == "antconc_export":
        k, rk, ll = h.index("Collocate"), h.index("Rank"), h.index("Likelihood")
        check_order(
            visible(table),
            expected.rows,
            ckey=lambda r: r[k].lower(),
            csort=lambda r: number(r[ll]),
            psort=lambda r: r["values"]["likelihood"],
            decimal=True,
            prefix=len(expected.rows) < t["rows_visible"],
            crank=lambda r: int(r[rk]),
        )
        mine = by_key(table.rows)
        for r in expected.rows:
            check_row(mine[r[k].lower()]["values"], r, h, COLLOCATE_FIELDS, r[k])
        status = entry["antconc_status"]
        vis_tokens = sum(r["values"]["freq"] for r in visible(table))
        all_tokens = sum(r["values"]["freq"] for r in table.rows)
        assert ratio(status["Collocate Types"]) == (t["rows_visible"], t["rows_total"])
        assert ratio(status["Collocate Tokens"]) == (vis_tokens, all_tokens)
    else:
        raise AssertionError(f"unexpected Collocate carrier format {fmt}")


def check_collocate_page(table, path):
    page = loader.read_expected({"file": path, "format": "ui_json"})
    h = page.headers
    k, rk, ll = h.index("Collocate"), h.index("Rank"), h.index("Likelihood")
    t = table.totals
    check_order(
        visible(table),
        page.rows,
        ckey=lambda r: r[k].lower(),
        csort=lambda r: number(r[ll]),
        psort=lambda r: r["values"]["likelihood"],
        decimal=True,
        prefix=len(page.rows) < t["rows_visible"],
        crank=lambda r: int(r[rk]),
    )
    mine = by_key(table.rows)
    for r in page.rows:
        check_row(mine[r[k].lower()]["values"], r, h, COLLOCATE_FIELDS, r[k])
    counts = page.meta["counts"]
    vis_tokens = sum(r["values"]["freq"] for r in visible(table))
    all_tokens = sum(r["values"]["freq"] for r in table.rows)
    assert ratio(counts["Collocate Types"]) == (t["rows_visible"], t["rows_total"])
    assert ratio(counts["Collocate Tokens"]) == (vis_tokens, all_tokens)


# ---------------------------------------------------------------- Breakdown (§4.6)


def check_breakdown(it, table, entry, backend, root):
    _, _, strip = _breakdown_spec(it)
    fmt = entry["format"]
    t = table.totals
    expected = loader.read_expected(entry)
    if fmt == "tsv":
        h = expected.headers
        mine = by_key(table.rows)
        assert len(expected.rows) == t["rows_total"] == len(table.rows)
        assert {_project_cluster_key(r[0], strip) for r in expected.rows} == set(mine)
        for r in expected.rows:
            key = _project_cluster_key(r[0], strip)
            check_row(mine[key]["values"], r, h, BREAKDOWN_FIELDS, r[0])
    elif fmt == "screen_json":
        h = expected.headers
        k = h.index("Cluster") if "Cluster" in h else h.index("Type")
        f, rk = h.index("Freq"), h.index("Rank")
        check_order(
            visible(table),
            expected.rows,
            ckey=lambda r: _project_cluster_key(r[k], strip),
            csort=lambda r: int(r[f]),
            psort=lambda r: r["values"]["freq"],
            decimal=False,
            prefix=len(expected.rows) < t["rows_total"],
            crank=lambda r: int(r[rk]),
        )
        mine = by_key(table.rows)
        for r in expected.rows:
            key = _project_cluster_key(r[k], strip)
            check_row(mine[key]["values"], r, h, BREAKDOWN_FIELDS, r[k])
        types_ratio, tokens_ratio = summary_counts(expected.meta["summary"])[:2]
        if it["tool"].startswith("Cluster"):
            assert types_ratio == (t["rows_total"], t["rows_total"])
            assert tokens_ratio == (t["counted"], t["counted"])
        elif it["tool"].startswith("Word"):
            wl = word_list(it["corpus"]["target"], backend, root)
            assert types_ratio == (t["rows_total"], len(wl.types))
            assert (
                tokens_ratio == (t["counted"], wl.tokens) and t["counted"] == t["hits"]
            )
        else:
            # §9.1 带检索词的 N-Gram 状态栏: numerators = breakdown rows_total & counted,
            # denominators = unqueried n-gram types & ngram_tokens on the same corpus and n.
            ng = antconc.ngrams(
                word_sequence(it["corpus"]["target"], backend, root),
                n=int(_setting(it, "ngram_size", 4)),
            )
            assert types_ratio == (t["rows_total"], ng.totals["types"])
            assert (
                tokens_ratio == (t["counted"], ng.totals["ngram_tokens"])
                and t["counted"] == t["hits"]
            )
    elif fmt == "answer_sheet":
        mine = by_key(table.rows)
        if it["id"] == "eeb.t4.waste4":
            for r in expected.rows:
                assert mine[r[1].lower()]["values"]["freq"] == int(number(r[2])), r
        elif it["id"] == "eeb.t5.right_neighbours":
            seq = word_sequence(it["corpus"]["target"], backend, root)
            for target_w, right_noun, cnt in expected.rows:
                sub = hit_inputs.breakdown(seq, target_w, by="right1")
                assert by_key(sub.rows)[right_noun.lower()]["values"]["freq"] == int(
                    number(cnt)
                ), (target_w, right_noun, cnt)
        elif it["id"] == "eeb.t6.left_of_nengyuan":
            assert mine["電動"]["values"]["freq"] == 2
            freq_tbl = antconc.frequency(
                word_list(it["corpus"]["target"], backend, root)
            )
            assert by_key(freq_tbl.rows)["電動"]["values"]["freq"] == 59
        elif it["id"] == "eeb.t8.st_e":
            forms = {
                "stable",
                "stage",
                "state",
                "storage",
                "store",
                "stationnote",
                "storenote",
                "stwnote",
            }
            assert set(mine) == forms
            wl = word_list(it["corpus"]["target"], backend, root)
            for w in forms:
                assert (
                    mine[w]["values"]["freq"] == wl.types[w][0]
                    and mine[w]["values"]["range"] == wl.types[w][1]
                )
        elif it["id"] == "eeb.t11.adv_adj":
            stripped = {
                " ".join(r["key"].split()[0::2]): r["values"]["freq"]
                for r in table.rows
            }
            assert len(stripped) == len(table.rows)
            for r in expected.rows:
                assert stripped[r[1].lower()] == int(number(r[2])), r
        else:
            raise AssertionError(f"unexpected breakdown answer_sheet item {it['id']}")
    else:
        raise AssertionError(f"unexpected Breakdown carrier format {fmt}")


# ---------------------------------------------------------------- KWIC (§4.7)

_HTML_TAG = re.compile(r"<[^>]+>")


def _strip_html(s: str) -> str:
    return html.unescape(_HTML_TAG.sub("", s))


def _kwic_sort_key(kpf: int | None, match_str: str, right_str: str) -> tuple:
    tail = [
        w.lower() for w in (antconc.words(match_str)[1:] + antconc.words(right_str))
    ]
    r1 = tail[0] if len(tail) > 0 else ""
    r2 = tail[1] if len(tail) > 1 else ""
    r3 = tail[2] if len(tail) > 2 else ""
    return (kpf if kpf is not None else -1, r1, r2, r3)


def _spaced(key) -> frozenset[str]:
    """The documents of a corpus that the platform imports as 保留原分词: all of a Chinese one."""
    if loader.manifest()["corpora"][key]["language"] != "zh":
        return frozenset()
    return frozenset(p.name for p in loader.corpus_files(key))


def _kwic_result_from_seq(
    seq: antconc.WordSequence,
    doc_text: cwb.DocText,
    query_text: str,
    spaced=frozenset(),
):
    pq = query.parse(query_text)
    rows = seq.search_rows(pq, sort="right3", sort_mode="freq")
    counts = antconc.count_rows(rows)
    if counts["hits"] == 0 and pq.can_substring:
        counts["substring_hits"] = seq.substring_hits(pq, spaced=spaced)
    hits = seq.hits(rows, doc_text, Context(unit="word", size=10))
    items = [
        {
            "file": h.doc_id,
            "word_index": h.word_index,
            "kpf": h.kpf,
            "left": h.left,
            "match": h.match,
            "right": h.right,
            "sort_key": _kwic_sort_key(h.kpf, h.match, h.right),
        }
        for h in hits
    ]
    return SimpleNamespace(counts=counts, rows=items)


_WS_RUN = re.compile(r"\s+")


def _norm_screen_col(s: str) -> str:
    return _WS_RUN.sub(" ", s)


def _assert_kwic_context(pr: dict, er: list[str], fmt: str, where) -> None:
    """§9.1 strict column-by-column comparison: export carriers keep raw characters verbatim; screen / UI HTML
    carriers strip HTML tags/entities and collapse whitespace runs per column (preserving edge spaces)."""
    c_left, c_hit, c_right = er[2], er[3], er[4]
    if fmt == "antconc_export":
        assert (pr["left"], pr["match"], pr["right"]) == (
            c_left,
            c_hit,
            c_right,
        ), (
            where,
            "export_cols",
            (pr["left"], pr["match"], pr["right"]),
            (c_left, c_hit, c_right),
        )
        return
    want = (
        _norm_screen_col(_strip_html(c_left)),
        _norm_screen_col(_strip_html(c_hit)),
        _norm_screen_col(_strip_html(c_right)),
    )
    got = (
        _norm_screen_col(pr["left"]),
        _norm_screen_col(pr["match"]),
        _norm_screen_col(pr["right"]),
    )
    assert got == want, (where, "screen_cols", got, want)


def check_kwic_carrier(
    it: dict,
    result,
    entry: dict,
    *,
    exact_tie_order: bool = True,
) -> None:
    fmt = entry["format"]
    expected = loader.read_expected(entry)
    if fmt == "values":
        want_hits = int(expected.meta["values"]["hits"])
        assert result.counts["hits"] == want_hits
        assert len(result.rows) == want_hits
        if it["id"] == "luxun.kwic_qiqikefu_trans_nohit":
            # Not from AntConc, whose 0 hits are asserted above: what matching by character finds
            # (contracts/p15.md §5.4). Counted in the raw files without platform code: default/luxun_trans, cut
            # into words ("乞 乞 科夫"), has the string 0 times as it stands and 635 times with the spaces between
            # characters ignored; clean/luxun_trans, the same texts not cut, has it 635 times.
            assert result.counts["hits"] == 0
            assert result.counts["substring_hits"] == 635
        return
    if fmt == "tsv":
        # kwic_id, file, token_index, hit (4-column location table without left/right context)
        assert result.counts["hits"] == len(expected.rows) == len(result.rows)
        got_locs = {
            (r["file"], r["word_index"], " ".join(antconc.words(r["match"])).lower())
            for r in result.rows
        }
        exp_locs = {
            (er[1], int(er[2]), " ".join(antconc.words(er[3])).lower())
            for er in expected.rows
        }
        assert got_locs == exp_locs, (it["id"], got_locs ^ exp_locs)
        return
    if fmt not in ("screen_json", "ui_json", "antconc_export"):
        raise AssertionError(f"unexpected KWIC carrier format {fmt}")

    if entry.get("antconc_status"):
        want_total = int(number(entry["antconc_status"]["Total Hits:"]))
    elif "counts" in expected.meta and "Total Hits:" in expected.meta["counts"]:
        want_total = int(number(expected.meta["counts"]["Total Hits:"]))
    else:
        m = next(
            re.search(r"of\s+([\d,]+)\s+hits", line)
            for line in expected.meta["summary"]
            if "hits" in line
        )
        assert m is not None
        want_total = int(number(m.group(1)))
    assert result.counts["hits"] == want_total, (
        it["id"],
        result.counts["hits"],
        want_total,
    )
    n = len(expected.rows)
    assert len(result.rows) >= n
    if n == want_total:
        assert len(result.rows) == want_total

    if exact_tie_order:
        for idx, er in enumerate(expected.rows):
            pr = result.rows[idx]
            assert pr["file"] == er[0], (it["id"], idx, pr["file"], er[0])
            assert pr["kpf"] == int(er[1]), (it["id"], idx, pr["kpf"], er[1])
            _assert_kwic_context(pr, er, fmt, (it["id"], idx))
        return

    # §9.1 tie-group comparison when batch upload UUID order permutes ties sharing identical (KPF, r1, r2, r3)
    prefix = n < want_total

    def c_sort_key(er: list[str]) -> tuple:
        ch = _strip_html(er[3]) if fmt in ("screen_json", "ui_json") else er[3]
        cr = _strip_html(er[4]) if fmt in ("screen_json", "ui_json") else er[4]
        return _kwic_sort_key(int(er[1]), ch, cr)

    shown = result.rows[:n]
    i = 0
    while i < n:
        j = i
        sk = c_sort_key(expected.rows[i])
        while j < n and c_sort_key(expected.rows[j]) == sk:
            j += 1
        for pr in shown[i:j]:
            assert pr["sort_key"] == sk, (it["id"], i, pr["sort_key"], sk)
        pool = (
            [pr for pr in result.rows if pr["sort_key"] == sk]
            if (prefix and j == n)
            else list(shown[i:j])
        )
        used = [False] * len(pool)
        for idx in range(i, j):
            er = expected.rows[idx]
            matched = False
            for pidx, pr in enumerate(pool):
                if used[pidx] or pr["file"] != er[0] or pr["kpf"] != int(er[1]):
                    continue
                try:
                    _assert_kwic_context(pr, er, fmt, (it["id"], idx))
                except AssertionError:
                    continue
                used[pidx] = True
                matched = True
                break
            assert matched, (it["id"], idx, er)
        i = j


def check_eeb_t12(it: dict, backend: str, root) -> None:
    """eeb.t12.must_should: answer sheet counts (must=1, should=5, 必須=3) + TSV locations for should (5) & 必須 (3)."""
    en_seq = word_sequence("eeb_en", backend, root)
    en_dt = _doc_text("eeb_en")
    zh_seq = word_sequence("eeb_zh_icu", backend, root)
    zh_dt = _doc_text("eeb_zh_icu")

    res_must = _kwic_result_from_seq(en_seq, en_dt, "must")
    res_should = _kwic_result_from_seq(en_seq, en_dt, "should")
    res_bixu = _kwic_result_from_seq(zh_seq, zh_dt, "必須")

    assert (
        res_must.counts["hits"],
        res_should.counts["hits"],
        res_bixu.counts["hits"],
    ) == (1, 5, 3)
    sheet = loader.read_expected(it["expected"][0])
    assert any(sheet.rows[0][0] in r["file"] for r in res_must.rows)
    for srow in sheet.rows[1:]:
        assert any(srow[0] in r["file"] for r in res_should.rows), srow

    check_kwic_carrier(it, res_should, it["expected"][1])
    check_kwic_carrier(it, res_bixu, it["expected"][2])


def check_kwic_item(it: dict, backend: str, root) -> None:
    if it["id"] == "eeb.t12.must_should":
        return check_eeb_t12(it, backend, root)
    ckey = it["corpus"]["target"]
    q_text = _setting(it, "search_query", "")
    seq = word_sequence(ckey, backend, root)
    dt = _doc_text(ckey)
    res = _kwic_result_from_seq(seq, dt, q_text, _spaced(ckey))
    for entry in it["expected"]:
        check_kwic_carrier(it, res, entry, exact_tie_order=True)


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
    kind = _kind(it)
    if kind == "kwic":
        return check_kwic_item(it, backend, index_root)
    table = compute(it, backend, index_root)
    json.dumps(table.totals, allow_nan=False)
    json.dumps([r["values"] for r in table.rows], allow_nan=False)
    for entry in it["expected"]:
        if kind == "word":
            check_word(it, table, entry)
        elif kind == "keyword":
            check_keyword(it, table, entry)
        elif kind == "ngram":
            check_ngram(it, table, entry)
        elif kind == "collocate":
            check_collocate(it, table, entry, backend, index_root)
        elif kind == "breakdown":
            check_breakdown(it, table, entry, backend, index_root)
        else:
            raise AssertionError(f"unexpected item kind {kind}")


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


@pytest.mark.parametrize("backend", BACKENDS)
def test_collocate_duiyu_tie_group_and_truncation_key(backend, index_root, monkeypatch):
    """Review #9: Lu Xun '对于' (coll_duiyu_all_MI) has a real 3-decimal LL tie at rank 24 ('抗议' 12.0405337716
    before '旅客' 12.0408077785, both rounding to 12.041). Cutting ROW_LIMIT at 24 records truncated_at with the
    shared 3-decimal sort key 12.041 while row values keep unrounded LL."""
    if "luxun442.coll_duiyu_all_MI" not in ITEMS:
        test_manifest_present()
        pytest.fail("luxun442.coll_duiyu_all_MI missing from the manifest")
    it = loader.get("luxun442.coll_duiyu_all_MI")
    _available(it)
    full = compute(it, backend, index_root)
    r24, r25 = full.rows[23], full.rows[24]
    assert (r24["key"], r24["values"]["rank"]) == ("抗议", 24)
    assert (r25["key"], r25["values"]["rank"]) == ("旅客", 24)
    assert (
        round(r24["values"]["likelihood"], 3)
        == round(r25["values"]["likelihood"], 3)
        == 12.041
    )
    assert r24["values"]["likelihood"] != 12.041  # unrounded float kept in row values

    monkeypatch.setattr(antconc, "ROW_LIMIT", 24)
    cut = compute(it, backend, index_root)
    assert len(cut.rows) == 24 and cut.totals["rows_total"] == 1047
    assert cut.totals["truncated"] is True
    assert cut.totals["truncated_at"] == {"likelihood": 12.041, "key": "抗议"}
    assert cut.rows[-1]["values"]["likelihood"] == pytest.approx(
        r24["values"]["likelihood"]
    )
