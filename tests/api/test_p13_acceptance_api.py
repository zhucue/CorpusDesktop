"""AntConc profile acceptance through the statistics and search endpoints (contracts/p13.md §9.1, §9.2): a
benchmark corpus is imported through the upload API as the files are on disk, with the import settings of §9.1:
Chinese corpora, and the Chinese side of the part-of-speech coded pairs, with segmentation=whitespace (traditional
ones with zh_script=hant), going through the production whitespace segmentation and dictionary tagging of §三;
English with the default settings (production parser, real CWB and AntConc index; English part-of-speech tagging
faked, the AntConc profile of English does not read it). BE06 comes through the admin endpoint and the item's stop
list as a project stop list; the result is read back page by page and compared with the AntConc carriers by the
rules of tests/engine/test_antconc_acceptance.py. Runs only with ANTCONC_ACCEPTANCE=1; then missing CWB or local
data fails."""

import csv
import io
import os
import re
import shutil
from types import SimpleNamespace

import pytest
from openpyxl import load_workbook

from engine import nlp, parsers
from tests.api.conftest import drain
from tests.api.test_p13_antconc_api import (  # noqa: F401 (real: fixture)
    REAL_PARSE,
    job_of,
    real,
    submit,
)
from tests.engine import test_antconc_acceptance as acc
from tests.engine.antconc import loader


@pytest.fixture
def acceptance():
    """First of each test's fixtures (pytestmark): skip outside the acceptance run, fail without CWB."""
    if os.environ.get("ANTCONC_ACCEPTANCE") != "1":
        pytest.skip("AntConc acceptance run only (ANTCONC_ACCEPTANCE=1)")
    if not shutil.which("cqp"):
        pytest.fail("CWB not installed: acceptance cannot run")


@pytest.fixture
def real_parser(monkeypatch, fake_engine):
    """The production parser in place of the fake one tests/api/conftest.py installs."""
    monkeypatch.setattr(parsers, "parse", REAL_PARSE)


REAL_ANNOTATE = nlp.annotate  # engine.nlp as imported, before any fixture replaces it


@pytest.fixture
def real_chinese(monkeypatch, real):
    """Chinese documents are annotated by engine.nlp as uploaded (§三: whitespace tokens, dictionary tags);
    other languages keep `real`'s tagging stand-in."""
    other = nlp.annotate

    def annotate(doc, progress=None):
        if nlp.lang_code(doc.language) == "zh":
            REAL_ANNOTATE(doc)
        else:
            other(doc)

    monkeypatch.setattr(nlp, "annotate", annotate)
    monkeypatch.setattr(
        nlp, "annotate_many", lambda docs, progress=None: [annotate(d) for d in docs]
    )


pytestmark = pytest.mark.usefixtures("acceptance", "real", "real_chinese", "real_parser")

# §9.1 导入设置: traditional Chinese corpora are uploaded with zh_script=hant
TRADITIONAL = {"eeb_zh_icu", "lcq_zh_seg", "eeb_pos_reviewed", "lcq_pos"}


def _item(item_id):
    it = loader.get(item_id)
    ok, why = loader.available(it)
    if not ok:
        pytest.fail(f"{item_id}: {why}")
    return it


def _upload(client, corpus_id, files, data):
    r = client.post(
        f"/api/corpora/{corpus_id}/documents",
        files=[("files", (p.name, p.read_bytes(), "text/plain")) for p in files],
        data=data,
    )
    assert r.status_code == 200, r.text
    return r.json()["id"]


def _corpus(client, project, key):
    """Upload a benchmark corpus with the §9.1 import settings: English files with the defaults, Chinese files
    (ZH-* of the part-of-speech coded pairs) with segmentation=whitespace, plus zh_script=hant when traditional."""
    language = loader.manifest()["corpora"][key]["language"]  # en | zh | en+zh
    c = client.post(
        f"/api/projects/{project['id']}/corpora",
        json={"name": key, "language": "auto" if language == "en+zh" else language},
    ).json()
    assert parsers.parse is REAL_PARSE
    files = loader.corpus_files(key)
    zh = [p for p in files if language == "zh" or p.name.startswith("ZH-")]
    en = [p for p in files if p not in zh]
    jobs = []
    if en:
        jobs.append(_upload(client, c["id"], en, {"language": "en"} if zh else {}))
    if zh:
        data = {"language": "zh", "segmentation": "whitespace"}
        if key in TRADITIONAL:
            data["zh_script"] = "hant"
        jobs.append(_upload(client, c["id"], zh, data))
    drain()
    for jid in jobs:
        job = client.get(f"/api/jobs/{jid}").json()
        assert job["state"] == "succeeded", job
        assert "warnings" not in job["result"], job["result"]
    c = client.get(f"/api/corpora/{c['id']}").json()
    assert c["status"] == "ready" and c["antconc_index"]["state"] == "ready", c
    assert c["stats"]["documents"] == len(files)
    if zh:
        # every whitespace-separated string is one platform token, tagged from the jieba dictionary
        assert c["segmentation"] == {"mode": "whitespace", "auto": 0, "whitespace": len(zh)}
        assert c["stats"]["tokens"] == sum(
            len(re.findall(r"\S+", loader.read_text(p))) for p in files
        )
        assert c["meta"]["tagset"] == ("mixed" if en else "jieba"), c["meta"]
    else:
        assert c["segmentation"] is None
    return {"corpus_id": c["id"]}


def _stoplist(client, project, it):
    text = (loader.ROOT / it["stoplist"]).read_text(encoding="utf-8-sig")
    r = client.post(
        f"/api/projects/{project['id']}/stoplists", json={"name": "基准", "words": text}
    )
    assert r.status_code == 200, r.text
    return r.json()["id"]


def _be06(make_user):
    """The whole BE06 word list through the admin import (as scripts/import_builtin.py be06 sends it)."""
    d = loader.be06_dir()
    admin = make_user("admin@example.edu", admin=True)
    with (d / "files.tsv").open(encoding="utf-8-sig") as f:
        files = sum(1 for _ in f) - 1
    r = admin.post(
        "/api/admin/reference-wordlists/be06",
        files={
            "file": (
                "wordlist_lc.tsv",
                (d / "wordlist_lc.tsv").read_bytes(),
                "text/tab-separated-values",
            )
        },
        data={"files": str(files)},
    )
    assert r.status_code == 200, r.text


def _result(client, method, body):
    """Every stored row of the result (hidden ones included), read a page of 1,000 at a time."""
    job = job_of(client, submit(client, method, body))
    assert job["state"] == "succeeded", job.get("error")
    stat_id = job["result"]["stat_id"]
    rows, page = [], 1
    while True:
        view = client.get(
            f"/api/stats/{stat_id}",
            params={"page": page, "page_size": 1000, "show_hidden": "true"},
        ).json()
        rows += view["rows"]
        if len(rows) >= view["paging"]["total"]:
            break
        page += 1
    assert len(rows) == view["totals"]["rows_total"]
    return SimpleNamespace(id=stat_id, rows=rows, totals=view["totals"])


def _totals(client, method, body):
    """Totals of a result (they are those of the whole result on every page)."""
    job = job_of(client, submit(client, method, body))
    assert job["state"] == "succeeded", job.get("error")
    view = client.get(
        f"/api/stats/{job['result']['stat_id']}", params={"page_size": 1}
    ).json()
    return view["totals"]


LIKELIHOOD = {"Log-Likelihood (4-term)": "ll4", "Log-Likelihood (2-term)": "ll2"}
THRESHOLD = {"p<0.05 (3.84 with Bonferroni)": "p05_bonf", "All values": "all"}


def _request(it, scopes):
    """(method, body) of an item for /api/stats/<method>: the settings test_antconc_acceptance.compute hands to
    engine.antconc, as request parameters. scopes: {corpus key: scope}."""
    kind = acc._kind(it)
    info = it["settings"].get("tool_result_info") or {}
    target = scopes[it["corpus"]["target"]]
    base = {
        "profile": "antconc",
        "min_freq": int(acc._setting(it, "min_freq", 1)),
        "min_range": int(acc._setting(it, "min_range", 1)),
    }
    if kind == "word":
        return "frequency", {**base, "scope": target}
    if kind == "ngram":
        n = int(acc._setting(it, "ngram_size", 2))
        return "ngrams", {**base, "scope": target, "n": n}
    if kind == "breakdown":
        query, by, _ = acc._breakdown_spec(it)
        return "breakdown", {**base, "scope": target, "query": query, "by": by}
    if kind == "collocate":
        like = acc._setting(
            it, "likelihood", info.get("likelihood_measure", "Log-Likelihood (4-term)")
        )
        threshold = acc._setting(
            it,
            "likelihood_threshold",
            info.get("likelihood_measure_threshold", "p<0.05 (3.84 with Bonferroni)"),
        )
        effect = {"MI": "mi", "T-Score": "t", "Dice": "dice", "LogDice": "logdice"}
        return "collocations", {
            **base,
            "scope": target,
            "node": acc._setting(it, "search_query", ""),
            "window_left": int(acc._setting(it, "span_left", 5)),
            "window_right": int(acc._setting(it, "span_right", 5)),
            "likelihood": LIKELIHOOD[like],
            "threshold": THRESHOLD[threshold],
            "effect": effect[info.get("effect_size_measure", "MI")],
        }
    assert kind == "keyword", it["id"]
    assert info.get("keyword_measure", "Log-Likelihood (4-term)") == "Log-Likelihood (4-term)"
    threshold = info.get("keyness_measure_threshold", "p<0.05 (3.84 with Bonferroni)")
    return "keywords", {
        **base,
        "target": target,
        "reference": scopes[it["corpus"]["reference"]],
        "likelihood": "ll4",
        "threshold": THRESHOLD[threshold],
        "effect": {"Dice": "dice", "LogRatio": "log_ratio"}[
            info.get("effect_size_measure", "Dice")
        ],
        "show_negative": bool(int(info.get("show_negative_keywords", 0))),
    }


def _check_breakdown_status(client, it, scope, entry):
    """§9.1 status bar of a Word / N-Gram breakdown: the denominators from the same corpus without the query
    (frequency types and tokens; n-gram types and n-gram tokens of the same n), through the API."""
    types, tokens = acc.summary_counts(loader.read_expected(entry).meta["summary"])[:2]
    if it["tool"].startswith("Word"):
        t = _totals(client, "frequency", {"scope": scope, "profile": "antconc"})
        assert (types[1], tokens[1]) == (t["types"], t["tokens"])
    elif it["tool"].startswith("N-Gram"):
        n = int(acc._setting(it, "ngram_size", 4))
        t = _totals(client, "ngrams", {"scope": scope, "profile": "antconc", "n": n})
        assert (types[1], tokens[1]) == (t["types"], t["ngram_tokens"])


def _check_item(client, project, it, scopes):
    """An item through the statistics API, compared with each of its carriers as tests/engine/
    test_antconc_acceptance.test_item does; returns the result."""
    kind = acc._kind(it)
    method, body = _request(it, scopes)
    if it.get("stoplist"):
        body["stoplist_id"] = _stoplist(client, project, it)
    table = _result(client, method, body)
    for entry in it["expected"]:
        if kind == "word":
            acc.check_word(it, table, entry)
        elif kind == "keyword":
            acc.check_keyword(it, table, entry)
        elif kind == "ngram":
            acc.check_ngram(it, table, entry)
        elif kind == "collocate":
            acc.check_collocate(it, table, entry, "python", None)
        else:
            acc.check_breakdown(it, table, entry, "python", None)
            if entry["format"] == "screen_json":
                _check_breakdown_status(client, it, scopes[it["corpus"]["target"]], entry)
    return table


def _download_export(client, stat_id, fmt: str) -> bytes:
    r = client.post(f"/api/stats/{stat_id}/export", json={"format": fmt})
    assert r.status_code == 200, r.text
    drain()
    job = client.get(f"/api/jobs/{r.json()['id']}").json()
    assert job["state"] == "succeeded", job
    dl = client.get(f"/api/jobs/{job['id']}/download")
    assert dl.status_code == 200
    return dl.content


def test_word_list_through_the_api(owner, project):
    """eeb.t2.wordlist_en: the full AntConc word list (database table) and the answer sheet."""
    it = _item("eeb.t2.wordlist_en")
    target = _corpus(owner, project, it["corpus"]["target"])
    table = _result(owner, "frequency", {"scope": target, "profile": "antconc"})
    for entry in it["expected"]:
        acc.check_word(it, table, entry)


def test_keywords_against_be06_through_the_api(owner, project, make_user):
    """eeb.t7.keywords_be06: BE06 reference, the item's stop list, default keyword settings; every row of the
    AntConc table (hidden ones included) and the answer sheet."""
    it = _item("eeb.t7.keywords_be06")
    target = _corpus(owner, project, it["corpus"]["target"])
    _be06(make_user)
    info = it["settings"]["tool_result_info"]
    assert info["keyness_measure_threshold"] == "p<0.05 (3.84 with Bonferroni)"
    assert info["effect_size_measure"] == "Dice"
    table = _result(
        owner,
        "keywords",
        {
            "target": target,
            "reference": {"wordlist": "be06"},
            "profile": "antconc",
            "likelihood": "ll4",
            "threshold": "p05_bonf",
            "effect": "dice",
            "show_negative": bool(int(info["show_negative_keywords"])),
            "stoplist_id": _stoplist(owner, project, it),
        },
    )
    assert table.totals["hidden"] > 0  # the stop list hides rows
    for entry in it["expected"]:
        acc.check_keyword(it, table, entry)


def test_ngrams_through_the_api(owner, project):
    """eeb.t3.ngram3_en (n=3), eeb.ngram2_en (n=2), and lcq.03_en_trigram (n=3: screen prefix + filtered DB table)."""
    target = _corpus(owner, project, "eeb_en")
    for item_id, n in (("eeb.t3.ngram3_en", 3), ("eeb.ngram2_en", 2)):
        it = _item(item_id)
        table = _result(owner, "ngrams", {"scope": target, "profile": "antconc", "n": n})
        for entry in it["expected"]:
            acc.check_ngram(it, table, entry)

    lcq = _corpus(owner, project, "lcq_en")
    it_lcq = _item("lcq.03_en_trigram")
    tbl_lcq = _result(owner, "ngrams", {"scope": lcq, "profile": "antconc", "n": 3})
    for entry in it_lcq["expected"]:
        acc.check_ngram(it_lcq, tbl_lcq, entry)


def test_breakdown_through_the_api(owner, project):
    """English Breakdown items through /api/stats/breakdown: eeb.t4.waste4, eeb.t5.right_neighbours, eeb.t8.st_e,
    lcq.04_en_waste, lcq.05a/b/c, lcq.08_en_st_e."""
    eeb = _corpus(owner, project, "eeb_en")

    # eeb.t4.waste4: * * * waste, by=word
    it4 = _item("eeb.t4.waste4")
    t4 = _result(owner, "breakdown", {"scope": eeb, "profile": "antconc", "query": "* * * waste", "by": "word"})
    acc.check_breakdown(it4, t4, it4["expected"][0], "python", None)

    # eeb.t5.right_neighbours: DB table for electronic + answer sheet for electric / electrical / electronic
    it5 = _item("eeb.t5.right_neighbours")
    t5 = _result(owner, "breakdown", {"scope": eeb, "profile": "antconc", "query": "electronic", "by": "right1"})
    acc.check_breakdown(it5, t5, it5["expected"][1], "python", None)
    sheet5 = loader.read_expected(it5["expected"][0])
    for target_w, right_noun, cnt in sheet5.rows:
        sub = _result(owner, "breakdown", {"scope": eeb, "profile": "antconc", "query": target_w, "by": "right1"})
        assert acc.by_key(sub.rows)[right_noun.lower()]["values"]["freq"] == int(acc.number(cnt))

    # eeb.t8.st_e: st*e, by=word (8 forms matching eeb_en word list counts)
    it8 = _item("eeb.t8.st_e")
    t8 = _result(owner, "breakdown", {"scope": eeb, "profile": "antconc", "query": "st*e", "by": "word"})
    acc.check_breakdown(it8, t8, it8["expected"][0], "python", None)

    # lcq_en items: 04, 05a, 05b, 05c, 08
    lcq = _corpus(owner, project, "lcq_en")
    for item_id in (
        "lcq.04_en_waste",
        "lcq.05a_en_electric",
        "lcq.05b_en_electrical",
        "lcq.05c_en_electronic",
        "lcq.08_en_st_e",
    ):
        it = _item(item_id)
        q, by, _ = acc._breakdown_spec(it)
        tbl = _result(owner, "breakdown", {"scope": lcq, "profile": "antconc", "query": q, "by": by})
        for entry in it["expected"]:
            acc.check_breakdown(it, tbl, entry, "python", None)


def test_chinese_eeb_and_lcq_items_through_the_api(owner, project):
    """§9.2 Chinese EEB and LCQ items, and the breakdowns of the part-of-speech coded pairs, on uploads with the
    §9.1 settings (whitespace, traditional): eeb.t1.size (with eeb_en), eeb.t2.wordlist_zh, eeb.t3.ngram3_zh,
    eeb.t6.left_of_nengyuan, eeb.t11.adv_adj, lcq.02_zh_word, lcq.03b_zh_trigram, lcq.06a/b/c, lcq.09/10/11."""
    keys = ("eeb_en", "eeb_zh_icu", "lcq_zh_seg", "eeb_pos_reviewed", "lcq_pos")
    scopes = {k: _corpus(owner, project, k) for k in keys}

    # eeb.t1.size: documents, tokens, types and TTR (two-place percentage) of both EEB corpora
    it = _item("eeb.t1.size")
    sheet = loader.read_expected(it["expected"][0])
    values = it["expected"][1]["values"]
    assert len(sheet.rows) == 2
    for row, key in zip(sheet.rows, ("eeb_en", "eeb_zh_icu")):
        t = _totals(owner, "frequency", {"scope": scopes[key], "profile": "antconc"})
        assert t["docs"] == int(row[1])
        assert (t["tokens"], t["types"]) == (
            int(acc.number(row[2])),
            int(acc.number(row[3])),
        )
        assert (t["tokens"], t["types"]) == (
            values[key]["tokens"],
            values[key]["types"],
        )
        assert f"{t['ttr'] * 100:.2f}%" == row[4]

    words = _check_item(owner, project, _item("eeb.t2.wordlist_zh"), scopes)
    # eeb.t6 answer sheet: 電動, the left neighbour of 能源 twice, occurs 59 times in the corpus
    assert acc.by_key(words.rows)["電動"]["values"]["freq"] == 59
    for item_id in (
        "eeb.t3.ngram3_zh",
        "eeb.t6.left_of_nengyuan",
        "eeb.t11.adv_adj",
        "lcq.02_zh_word",
        "lcq.03b_zh_trigram",
        "lcq.06a_zh_energy",
        "lcq.06b_zh_new",
        "lcq.06c_zh_energyword",
        "lcq.09_en_adj_noun",
        "lcq.10_zh_adj_noun",
        "lcq.11_zh_adv_adj",
    ):
        _check_item(owner, project, _item(item_id), scopes)


def test_luxun_word_lists_and_keywords_through_the_api(owner, project):
    """§9.2 Lu Xun Word (8) and Keyword (13) items on whitespace uploads of the Lu Xun corpora, including the
    unsegmented originals, with the min_range counterexample 伊 (reference 25 times in 4 files, so 0 at
    minimum range 7) and m / rows of the three minimum-range items."""
    manifest_items = loader.manifest()["items"]
    word_ids = [i["id"] for i in manifest_items if i["id"].startswith("luxun.word_")]
    keyword_ids = [
        i["id"]
        for i in manifest_items
        if acc._kind(i) == "keyword" and i["id"].startswith(("luxun.", "luxun442."))
    ]
    assert (len(word_ids), len(keyword_ids)) == (8, 13)
    items = [_item(i) for i in word_ids + keyword_ids]
    keys = sorted(
        {k for it in items for k in (it["corpus"]["target"], it["corpus"].get("reference")) if k}
    )
    scopes = {k: _corpus(owner, project, k) for k in keys}
    tables = {it["id"]: _check_item(owner, project, it, scopes) for it in items}

    it7 = _item("luxun.kw_orig_vs_trans_v1_minrange7")
    ref = _result(
        owner, "frequency", {"scope": scopes[it7["corpus"]["reference"]], "profile": "antconc"}
    )
    yi_ref = acc.by_key(ref.rows)["伊"]["values"]
    assert (yi_ref["freq"], yi_ref["range"]) == (25, 4)
    yi = acc.by_key(tables[it7["id"]].rows)["伊"]["values"]
    assert (yi["ref_freq"], yi["ref_range"]) == (0, 0)
    for item_id, m, rows in (
        ("luxun.kw_orig_vs_trans_v1_minrange7", 760, 268),
        ("luxun.kw_orig_vs_trans_v1_minrange9", 555, 227),
        ("luxun.kw_orig_vs_trans_v1_minrange11", 408, 184),
    ):
        t = tables[item_id].totals
        assert (t["m"], t["rows_total"]) == (m, rows)


def test_collocations_effects_dispatch_through_the_api(owner, project):
    """§9.2 luxun442.coll_ta_all_measures API dispatch: same node ("他"), 5L/5R window and "all" threshold run
    separately through /api/stats/collocations with effect = T, Dice, LogDice (plus MI + UI first page); then
    luxun442.coll_ta_bonf_MI, coll_duiyu_all_MI and coll_duiyu_bonf_MI on the same upload."""
    it = _item("luxun442.coll_ta_all_measures")
    target = _corpus(owner, project, it["corpus"]["target"])
    entry = it["expected"][0]
    expected = loader.read_expected(entry)
    h = expected.headers
    k_idx = h.index("type")
    expected_keys = {r[k_idx].lower() for r in expected.rows}
    assert len(expected_keys) == 6213

    base = {
        "scope": target,
        "profile": "antconc",
        "node": "他",
        "window_left": 5,
        "window_right": 5,
        "min_freq": 1,
        "min_range": 1,
        "likelihood": "ll4",
        "threshold": "all",
    }

    mi_table = _result(owner, "collocations", {**base, "effect": "mi"})
    assert len(mi_table.rows) == 6213 and set(acc.by_key(mi_table.rows)) == expected_keys
    mi_mine = acc.by_key(mi_table.rows)
    for r in expected.rows:
        acc.check_row(mi_mine[r[k_idx].lower()]["values"], r, h, acc.COLLOCATE_FIELDS, r[k_idx])
    acc.check_collocate_page(mi_table, entry["ui_first_page"])

    for effect_param, col_name in (("t", "T-Score"), ("dice", "Dice"), ("logdice", "LogDice")):
        tbl = _result(owner, "collocations", {**base, "effect": effect_param})
        assert len(tbl.rows) == 6213
        mine = acc.by_key(tbl.rows)
        assert set(mine) == expected_keys
        cidx = h.index(col_name)
        for r in expected.rows:
            acc.check_decimal(
                mine[r[k_idx].lower()]["values"]["effect"],
                r[cidx],
                (r[k_idx], effect_param),
            )
    acc._check_collocate_m_and_critical(it, mi_table.totals)

    for item_id in (
        "luxun442.coll_ta_bonf_MI",
        "luxun442.coll_duiyu_all_MI",
        "luxun442.coll_duiyu_bonf_MI",
    ):
        _check_item(owner, project, _item(item_id), {it["corpus"]["target"]: target})


def _parse_csv_table(raw: bytes, header_first: str = "名次") -> tuple[list[str], dict[str, list[str]]]:
    text = raw.decode("utf-8-sig")
    lines = list(csv.reader(io.StringIO(text)))
    hidx = next(i for i, row in enumerate(lines) if row and row[0] == header_first)
    header = lines[hidx]
    by_k = {row[1].lower(): row for row in lines[hidx + 1 :] if len(row) == len(header)}
    return header, by_k


def _parse_xlsx_table(raw: bytes, header_first: str = "名次") -> tuple[list[str], dict[str, list[tuple[object, str]]]]:
    wb = load_workbook(io.BytesIO(raw), read_only=True)
    try:
        ws = wb.active
        header: list[str] | None = None
        by_k: dict[str, list[tuple[object, str]]] = {}
        for row in ws.iter_rows():
            if not row:
                continue
            for c in row:
                assert c.fill.fill_type is None
            if header is None:
                if row[0].value == header_first:
                    assert all(c.font.name == "宋体" and c.font.bold for c in row)
                    header = [c.value for c in row]
            elif row[1].value is not None:
                by_k[str(row[1].value).lower()] = [(c.value, c.number_format) for c in row]
        assert header is not None
        return header, by_k
    finally:
        wb.close()


def test_real_csv_and_xlsx_exports_against_antconc_carriers(owner, project):
    """Review #10 / #38: download real CSV and XLSX files from /api/stats/{id}/export and compare decimal columns
    row-by-row by row key directly against AntConc's exported strings/floats (no test-side formatting helper),
    covering both an N-Gram benchmark item (luxun.ngram3_trans, 2,000 rows) and Collocate benchmark items
    (luxun.coll_duiyu_trans all 10 rows + luxun442.coll_ta_all_measures UI 100 rows & 6,213 rows)."""
    trans = _corpus(owner, project, "luxun_trans")

    # 1. N-Gram export check: luxun.ngram3_trans (2,000-row AntConc .txt export with NormFreq & NormRange strings)
    it_ng = _item("luxun.ngram3_trans")
    exp_ng = loader.read_expected(it_ng["expected"][0])
    h_ng = exp_ng.headers
    ng_k, ng_rk, ng_f, ng_r, ng_nf, ng_nr = (
        h_ng.index("Type"),
        h_ng.index("Rank"),
        h_ng.index("Freq"),
        h_ng.index("Range"),
        h_ng.index("NormFreq"),
        h_ng.index("NormRange"),
    )
    stat_ng = _result(owner, "ngrams", {"scope": trans, "profile": "antconc", "n": 3})
    acc.check_ngram(it_ng, stat_ng, it_ng["expected"][0])
    csv_h, csv_ng = _parse_csv_table(_download_export(owner, stat_ng.id, "csv"))
    xlsx_h, xlsx_ng = _parse_xlsx_table(_download_export(owner, stat_ng.id, "xlsx"))
    assert csv_h == ["名次", "n-gram", "频次", "文档数", "每百万", "NormRange"]
    assert xlsx_h == csv_h
    assert len(csv_ng) == len(xlsx_ng) == stat_ng.totals["rows_visible"] == 156070
    for r in exp_ng.rows:
        key = r[ng_k].lower()
        crow = csv_ng[key]
        # Direct string equality against AntConc's own exported 3-decimal text (no test formatting helper)
        assert crow[0] == r[ng_rk]
        assert crow[2] == r[ng_f] and crow[3] == r[ng_r]
        assert crow[4] == r[ng_nf], (key, crow[4], r[ng_nf])
        assert crow[5] == r[ng_nr], (key, crow[5], r[ng_nr])
        xrow = xlsx_ng[key]
        for col_i, ant_text in ((4, r[ng_nf]), (5, r[ng_nr])):
            val, num_fmt = xrow[col_i]
            assert isinstance(val, float)
            assert num_fmt == "0.000"
            assert abs(val - float(ant_text)) <= acc.TOL, (
                key,
                val,
                ant_text,
            )

    # 2. Collocate export check: luxun.coll_duiyu_trans (10-row AntConc .txt export) + coll_ta_all_measures
    it_co = _item("luxun.coll_duiyu_trans")
    exp_co = loader.read_expected(it_co["expected"][0])
    h_co = exp_co.headers
    co_k, co_rk, co_fs, co_lr, co_l, co_r, co_rg, co_ll, co_ef = (
        h_co.index("Collocate"),
        h_co.index("Rank"),
        h_co.index("Freq(Scaled)"),
        h_co.index("FreqLR"),
        h_co.index("FreqL"),
        h_co.index("FreqR"),
        h_co.index("Range"),
        h_co.index("Likelihood"),
        h_co.index("Effect"),
    )
    stat_co = _result(owner, "collocations", {"scope": trans, "profile": "antconc", "node": "对于"})
    acc.check_collocate(it_co, stat_co, it_co["expected"][0], "python", None)
    csv_ch, csv_co = _parse_csv_table(_download_export(owner, stat_co.id, "csv"))
    xlsx_ch, xlsx_co = _parse_xlsx_table(_download_export(owner, stat_co.id, "xlsx"))
    assert len(csv_co) == len(xlsx_co) == len(exp_co.rows) == 10
    assert csv_ch == xlsx_ch
    for r in exp_co.rows:
        key = r[co_k].lower()
        crow = csv_co[key]
        assert (crow[0], crow[2], crow[3], crow[4], crow[5], crow[6]) == (
            r[co_rk],
            r[co_lr],
            r[co_l],
            r[co_r],
            r[co_rg],
            r[co_fs],
        )
        # Direct string equality against AntConc's own exported Likelihood and Effect strings
        assert crow[7] == r[co_ll], (key, crow[7], r[co_ll])
        assert crow[8] == r[co_ef], (key, crow[8], r[co_ef])
        xrow = xlsx_co[key]
        for col_i, ant_text in ((7, r[co_ll]), (8, r[co_ef])):
            val, num_fmt = xrow[col_i]
            assert isinstance(val, float)
            assert num_fmt == "0.000"
            assert abs(val - float(ant_text)) <= acc.TOL, (
                key,
                val,
                ant_text,
            )


def _api_kwic(client, scope_dict: dict, query_text: str):
    """Fetch all hits of an AntConc search through POST /api/search (paging 200 rows at a time)."""
    page = 1
    sid = None
    counts = None
    items = []
    while True:
        body = {
            "profile": "antconc",
            "scope": scope_dict,
            "query": query_text,
            "page": page,
            "page_size": 200,
        }
        if sid is not None:
            body["search_id"] = sid
        r = client.post("/api/search", json=body)
        assert r.status_code == 200, r.text
        data = r.json()
        assert data["sort_applied"] is True
        assert "sentences" not in data["counts"]
        sid = data["search_id"]
        counts = data["counts"]
        for h in data["items"]:
            title = h["document_title"]
            fname = title if title.endswith(".txt") else f"{title}.txt"
            items.append(
                {
                    "file": fname,
                    "word_index": h["word_index"],
                    "kpf": h["kpf"],
                    "left": h["left"],
                    "match": h["match"],
                    "right": h["right"],
                    "sort_key": acc._kwic_sort_key(h["kpf"], h["match"], h["right"]),
                }
            )
        if not data["items"] or len(items) >= counts["hits"]:
            break
        page += 1
    assert len(items) == counts["hits"]
    return SimpleNamespace(counts=counts, rows=items)


def _unquote_excel_safe(val: str) -> str:
    if len(val) >= 2 and val[0] == "'" and val[1] in ("=", "+", "-", "@", "\t", "\r"):
        return val[1:]
    return val


def _exported_kwic_result(header: list[str], data_rows: list[list]):
    col = {name: i for i, name in enumerate(header)}
    items = []
    for row in data_rows:
        title = _unquote_excel_safe(str(row[col["文档"]] or ""))
        fname = title if title.endswith(".txt") else f"{title}.txt"
        kpf_raw = row[col["KPF"]]
        kpf = int(kpf_raw) if kpf_raw not in (None, "") else None
        left = _unquote_excel_safe(str(row[col["左语境"]] if row[col["左语境"]] is not None else ""))
        match = _unquote_excel_safe(str(row[col["命中"]] if row[col["命中"]] is not None else ""))
        right = _unquote_excel_safe(str(row[col["右语境"]] if row[col["右语境"]] is not None else ""))
        items.append(
            {
                "file": fname,
                "kpf": kpf,
                "left": left,
                "match": match,
                "right": right,
                "sort_key": acc._kwic_sort_key(kpf, match, right),
            }
        )
    return SimpleNamespace(counts={"hits": len(items)}, rows=items)


def test_kwic_benchmarks_through_the_api(owner, project):
    """§9.2 all 17 KWIC benchmark items end-to-end through POST /api/search (and /api/search/export):
    eeb.t12.must_should, lcq.12a_en_must, lcq.12b_en_should, luxun.kwic_duiyu_trans,
    luxun.kwic_qi_qi_kefu_trans, luxun.kwic_yi_others, luxun.kwic_qiqikefu_trans_nohit, and all 10 luxun442.kwic_* items."""
    corpora: dict[str, dict] = {}

    def get_scope(ckey: str) -> dict:
        if ckey not in corpora:
            corpora[ckey] = _corpus(owner, project, ckey)
        return corpora[ckey]

    # 1. eeb.t12.must_should (English must=1, should=5 TSV + answer sheet; Chinese 必須=3 TSV)
    it12 = _item("eeb.t12.must_should")
    eeb_en = get_scope("eeb_en")
    eeb_zh = get_scope("eeb_zh_icu")
    res_must = _api_kwic(owner, eeb_en, "must")
    res_should = _api_kwic(owner, eeb_en, "should")
    res_bixu = _api_kwic(owner, eeb_zh, "必須")
    assert (res_must.counts["hits"], res_should.counts["hits"], res_bixu.counts["hits"]) == (1, 5, 3)
    sheet12 = loader.read_expected(it12["expected"][0])
    assert any(sheet12.rows[0][0] in r["file"] for r in res_must.rows)
    for srow in sheet12.rows[1:]:
        assert any(srow[0] in r["file"] for r in res_should.rows), srow
    acc.check_kwic_carrier(it12, res_should, it12["expected"][1], exact_tie_order=False)
    acc.check_kwic_carrier(it12, res_bixu, it12["expected"][2], exact_tie_order=False)

    # 2. All remaining 16 KWIC items in manifest.json
    kwic_ids = [
        it["id"]
        for it in loader.manifest()["items"]
        if it["tool"] == "KWIC" and it["id"] != "eeb.t12.must_should"
    ]
    assert len(kwic_ids) == 16
    for iid in kwic_ids:
        it = _item(iid)
        sc = get_scope(it["corpus"]["target"])
        q_text = acc._setting(it, "search_query", "")
        res = _api_kwic(owner, sc, q_text)
        for entry in it["expected"]:
            acc.check_kwic_carrier(it, res, entry, exact_tie_order=False)

    # 3. Verify AntConc search CSV & XLSX export row-by-row and column-by-column against real carriers
    # on BOTH lcq.12a_en_must (11 rows, e.g. `waste lead-`) and luxun.kwic_duiyu_trans (243 rows, e.g. `对于 ` / `调克 ， `),
    # confirming word context is forced even when sentence context is passed in the export request.
    for iid in ("lcq.12a_en_must", "luxun.kwic_duiyu_trans"):
        exp_item = _item(iid)
        exp_scope = get_scope(exp_item["corpus"]["target"])
        exp_query = acc._setting(exp_item, "search_query", "")
        carrier = exp_item["expected"][0]
        for fmt in ("csv", "xlsx"):
            er = owner.post(
                "/api/search/export",
                json={
                    "profile": "antconc",
                    "scope": exp_scope,
                    "query": exp_query,
                    "context": {"unit": "sentence"},
                    "format": fmt,
                },
            )
            assert er.status_code == 200, er.text
            drain()
            ej = owner.get(f"/api/jobs/{er.json()['id']}").json()
            assert ej["state"] == "succeeded", ej
            raw = owner.get(f"/api/jobs/{ej['id']}/download").content
            if fmt == "csv":
                lines = list(csv.reader(io.StringIO(raw.decode("utf-8-sig"))))
                assert "口径：AntConc 口径" in lines[0][0] and "句：" not in lines[0][0]
                hidx = next(i for i, row in enumerate(lines) if row and row[0] == "命中 ID")
                header = lines[hidx]
                assert "KPF" in header
                parsed_export = _exported_kwic_result(header, lines[hidx + 1 :])
            else:
                wb = load_workbook(io.BytesIO(raw))
                ws = wb.active
                xrows = list(ws.iter_rows())
                hidx = next(i for i, row in enumerate(xrows) if row and row[0].value == "命中 ID")
                assert all(c.font.name == "宋体" and c.font.bold for c in xrows[hidx])
                assert all(c.fill.fill_type is None for row in xrows for c in row)
                header = [str(c.value) for c in xrows[hidx]]
                data_vals = [[c.value for c in row] for row in xrows[hidx + 1 :]]
                parsed_export = _exported_kwic_result(header, data_vals)
            acc.check_kwic_carrier(exp_item, parsed_export, carrier, exact_tie_order=False)

