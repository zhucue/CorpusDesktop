"""P8 statistics through the api and worker with the real CWB engine (contracts/p8.md §一~§四): breakdown,
dispersion, keyword effect sizes, translations, validation and exports."""

import csv
import io
import json
import shutil
import time

import pytest
from docx import Document as DocxDocument

from engine import query
from tests.api.conftest import drain, upload
from tests.api.stat_inputs import stat_body

pytestmark = pytest.mark.skipif(not shutil.which("cqp"), reason="CWB not installed")

TEXT_A = "The language of science is the language.\nA language of the people.\nScience rules."
TEXT_B = (
    "Grammar rules apply here.\nThe grammar of a language.\nLanguage again and again."
)
TMX = [
    "I translate books\t我 翻译 书",
    "She translated the book\t她 翻译 了 书",
    "The book is red\t书 是 红 的",
    "I like the translation\t我 喜欢 这个 翻译",
    "He reads books\t他 读 书",
    "translate this\t翻译 这个",
]


@pytest.fixture
def real(monkeypatch, fake_engine):
    from engine import nlp

    def annotate(doc, progress=None):
        fake_engine.annotate(doc)
        for s in doc.sentences:
            for t in s.tokens:
                t.pos, t.lemma = "NOUN", t.form.lower()

    monkeypatch.setattr(nlp, "annotate", annotate)
    monkeypatch.setattr(
        nlp, "annotate_many", lambda docs, progress=None: [annotate(d) for d in docs]
    )


@pytest.fixture
def corpus(real, owner, project):
    c = owner.post(
        f"/api/projects/{project['id']}/corpora",
        json={"name": "作文", "language": "en"},
    ).json()
    upload(
        owner,
        c["id"],
        {"a.txt": TEXT_A},
        metadata=json.dumps({"genre": "news", "year": 2001}),
    )
    upload(
        owner,
        c["id"],
        {"b.txt": TEXT_B},
        metadata=json.dumps({"genre": "fiction", "year": 2010}),
    )
    drain()
    assert owner.get(f"/api/corpora/{c['id']}").json()["status"] == "ready"
    return c


@pytest.fixture
def parallel(real, owner, project):
    c = owner.post(
        f"/api/projects/{project['id']}/corpora",
        json={"name": "平行", "language": "zh"},
    ).json()
    upload(owner, c["id"], {"t.tmx": "\n".join(TMX)})
    drain()
    got = owner.get(f"/api/corpora/{c['id']}").json()
    assert got["status"] == "ready" and got["parallel"]
    return c


def run_stat(client, method, body):
    r = client.post(f"/api/stats/{method}", json=stat_body(method, body))
    assert r.status_code == 200, r.text
    drain()
    job = client.get(f"/api/jobs/{r.json()['id']}").json()
    assert job["state"] == "succeeded", job
    return client.get(f"/api/stats/{job['result']['stat_id']}").json()


def search(client, body):
    r = client.post("/api/search", json={"page_size": 1, **body})
    assert r.status_code == 200, r.text
    return r.json()["counts"]


def test_breakdown(owner, corpus):
    scope = {"corpus_id": corpus["id"]}
    hits = search(owner, {"scope": scope, "query": "language"})["hits"]
    words = run_stat(
        owner, "breakdown", {"scope": scope, "query": "language", "by": "word"}
    )
    assert words["totals"]["hits"] == hits
    assert sum(r["values"]["freq"] for r in words["rows"]) == hits
    assert [c["key"] for c in words["columns"]] == [
        "rank",
        "item",
        "freq",
        "range",
        "per_million",
        "pct",
    ]
    for by in ("left1", "right1"):
        stat = run_stat(
            owner, "breakdown", {"scope": scope, "query": "language", "by": by}
        )
        # no hit begins or ends a document
        assert sum(r["values"]["freq"] for r in stat["rows"]) == hits
        for r in stat["rows"]:
            got = search(owner, r["search"])
            assert got["hits"] == r["values"]["freq"], r
    meta = run_stat(
        owner, "breakdown", {"scope": scope, "query": "language", "by": "meta:year"}
    )
    for r in meta["rows"]:
        assert r["search"]["scope"] == {
            "corpus_id": corpus["id"],
            "filter": {"year": int(r["key"])},
        }
        got = search(owner, r["search"])
        assert got["hits"] == r["values"]["freq"]
    bad = [
        ({"query": "language", "by": "left2"}, "VALIDATION_ERROR"),
        ({"query": "language", "by": "meta:nope"}, "INVALID_FIELD"),
        ({"query": "a $", "by": "word"}, "QUERY_INVALID"),
    ]
    for body, code in bad:
        r = owner.post(
            "/api/stats/breakdown",
            json=stat_body("breakdown", {"scope": scope, **body}),
        )
        assert r.status_code == 422 and r.json()["error"]["code"] == code, r.text
    # an attribute alone is a query like any other
    lemma = {"scope": scope, "query": "{lemma=language}"}
    stat = run_stat(owner, "breakdown", {**lemma, "by": "word"})
    assert [(r["key"], r["values"]["freq"]) for r in stat["rows"]] == [
        ("language", hits)
    ]


def test_dispersion_keywords_collocations_and_exports(owner, corpus, project):
    scope = {"corpus_id": corpus["id"]}
    spread = {"scope": scope, "dispersion": True}
    freq = run_stat(owner, "frequency", spread)
    keys = [c["key"] for c in freq["columns"]]
    assert keys[-5:] == ["part_range", "part_range_pct", "dp", "dp_norm", "juilland_d"]
    assert freq["totals"]["parts"] == 2
    row = next(r for r in freq["rows"] if r["key"] == "of")
    assert row["values"]["range"] == 2 == row["values"]["part_range"]
    seg = run_stat(owner, "frequency", {**spread, "parts": "segments"})
    assert seg["totals"]["parts"] == 10
    by_genre = run_stat(owner, "frequency", {**spread, "parts": "field:genre"})
    assert by_genre["totals"]["parts"] == 2
    off = run_stat(owner, "frequency", {"scope": scope})
    assert "dp" not in [c["key"] for c in off["columns"]]
    for body, code in (
        ({"parts": "field:nope"}, "INVALID_FIELD"),
        ({"parts": "chapters"}, "VALIDATION_ERROR"),
    ):
        r = owner.post("/api/stats/frequency", json={**spread, **body})
        assert r.status_code == 422 and r.json()["error"]["code"] == code, r.text

    sub = owner.post(
        f"/api/projects/{project['id']}/subcorpora",
        json={"name": "新闻", "corpus_id": corpus["id"], "filter": {"genre": "news"}},
    ).json()
    other = owner.post(
        f"/api/projects/{project['id']}/subcorpora",
        json={
            "name": "小说",
            "corpus_id": corpus["id"],
            "filter": {"genre": "fiction"},
        },
    ).json()
    pair = {
        "target": {"subcorpus_id": sub["id"]},
        "reference": {"subcorpus_id": other["id"]},
    }
    neg = run_stat(
        owner,
        "keywords",
        {**pair, "show_negative": True, "threshold": "all", "effect": "pct_diff"},
    )
    assert neg["rows"] and all(
        r["values"]["ref_pm"] > r["values"]["target_pm"] for r in neg["rows"]
    )
    ratio = run_stat(
        owner, "keywords", {**pair, "threshold": "all", "effect": "log_ratio"}
    )
    interval = {"log_ratio_ci_low", "log_ratio_ci_high"}
    assert interval <= {c["key"] for c in ratio["columns"]}
    assert not interval & {c["key"] for c in neg["columns"]}
    for r in ratio["rows"]:
        v = r["values"]
        assert v["log_ratio_ci_low"] < v["effect"] < v["log_ratio_ci_high"]
    items = run_stat(
        owner, "keywords", {**pair, "items": ["science", "absent"], "min_freq": 50}
    )
    assert [r["key"] for r in items["rows"]] == ["science", "absent"]
    assert items["params"]["sort"] == "items"
    assert ratio["params"]["sort"] == neg["params"]["sort"] == "likelihood"
    r = owner.post(
        "/api/stats/keywords", json={**pair, "items": [f"w{i}" for i in range(51)]}
    )
    assert r.status_code == 422

    coll = run_stat(
        owner,
        "collocations",
        {
            "scope": scope,
            "node": "language",
            "effect": "delta_p_coll",
            "threshold": "all",
        },
    )
    assert coll["columns"][-1] == {
        "key": "effect",
        "label": "效应量（ΔP 节点→搭配词）",
        "type": "number",
    }

    job = owner.post(f"/api/stats/{freq['id']}/export", json={"format": "docx"}).json()
    drain()
    r = owner.get(f"/api/jobs/{job['id']}/download")
    assert r.status_code == 200
    text = "\n".join(p.text for p in DocxDocument(io.BytesIO(r.content)).paragraphs)
    assert "离散度部分 文档" in text and "DPnorm：" in text
    job = owner.post(f"/api/stats/{neg['id']}/export", json={"format": "csv"}).json()
    drain()
    rows = list(
        csv.reader(
            io.StringIO(
                owner.get(f"/api/jobs/{job['id']}/download").content.decode("utf-8-sig")
            )
        )
    )
    assert "效应量 %DIFF" in rows[0][0] and "负关键词" in rows[0][0]
    assert "效应量（%DIFF）" in next(r for r in rows if r and r[0] == "名次")


def test_translations(owner, parallel, corpus):
    scope = {"corpus_id": parallel["id"]}
    stat = run_stat(
        owner, "translations", {"scope": scope, "query": "翻译", "min_freq": 1}
    )
    totals = stat["totals"]
    assert (
        totals["target_language"] == "en" and stat["params"]["target_language"] == "en"
    )
    assert (
        totals["hit_sentences"],
        totals["aligned_sentences"],
        totals["unaligned"],
    ) == (4, 4, 0)
    rows = {r["key"]: r for r in stat["rows"]}
    assert "translate" in rows and "translation" in rows
    t = rows["translate"]
    assert t["values"]["cooc"] == 2 and t["values"]["target_freq"] == 2
    assert t["values"]["dice"] == pytest.approx(2 * 2 / (4 + 2))
    assert t["search"]["query"] == "翻译" and t["search"]["aligned"] == {
        "op": "+",
        "query": "translate",
    }
    got = search(
        owner, {"scope": scope, "query": "翻译", "aligned": t["search"]["aligned"]}
    )
    assert got["sentences"] == t["values"]["cooc"]

    job = owner.post(f"/api/stats/{stat['id']}/export", json={"format": "csv"}).json()
    drain()
    lines = list(
        csv.reader(
            io.StringIO(
                owner.get(f"/api/jobs/{job['id']}/download").content.decode("utf-8-sig")
            )
        )
    )
    head = next(i for i, r in enumerate(lines) if r and r[0] == "译文词")
    assert lines[head][-2:] == ["查询式", "译文条件"]
    assert any(r[-1] == "'+translate" for r in lines[head + 1 :])

    lemma = run_stat(
        owner,
        "translations",
        {
            "scope": scope,
            "query": "翻译",
            "unit": "lemma",
            "measure": "ll",
            "min_freq": 1,
        },
    )
    assert any(
        r["search"]["aligned"]["query"] == "{lemma=translate}" for r in lemma["rows"]
    )
    bad = [
        ({"scope": {"corpus_id": corpus["id"]}, "query": "language"}, "NOT_PARALLEL"),
        (
            {"scope": scope, "query": "翻译", "target_language": "fr"},
            "VALIDATION_ERROR",
        ),
        ({"scope": scope, "query": "翻译", "measure": "mi"}, "VALIDATION_ERROR"),
    ]
    for body, code in bad:
        r = owner.post("/api/stats/translations", json=stat_body("translations", body))
        assert r.status_code == 422 and r.json()["error"]["code"] == code, r.text


def test_translations_merge_case(owner, parallel):
    """P11: The / the merge by default; the condition finds both spellings and reopens the counted sentences;
    case_sensitive keeps them apart; the export says which (contracts/p11.md §一)."""
    scope = {"corpus_id": parallel["id"]}
    body = {"scope": scope, "query": "红|了", "min_freq": 1}
    stat = run_stat(owner, "translations", body)
    rows = {r["key"]: r for r in stat["rows"]}
    assert "The" not in rows
    the = rows["the"]
    assert the["values"]["cooc"] == 2
    assert the["search"]["aligned"] == {"op": "+", "query": "the"}
    got = search(
        owner, {"scope": scope, "query": "红|了", "aligned": the["search"]["aligned"]}
    )
    assert got["sentences"] == 2
    exact = run_stat(owner, "translations", {**body, "case_sensitive": True})
    rows = {r["key"]: r["values"]["cooc"] for r in exact["rows"]}
    assert rows.get("the") == 1 and rows.get("The") == 1

    job = owner.post(f"/api/stats/{stat['id']}/export", json={"format": "csv"}).json()
    drain()
    text = owner.get(f"/api/jobs/{job['id']}/download").content.decode("utf-8-sig")
    assert "区分大小写：否" in text.splitlines()[0]


def test_distribution_position_rows_search_their_part(owner, corpus):
    """B06: 回到例句 of a 文档位置 row searches that part only; its hits equal the row's."""
    for scope in (
        {"corpus_id": corpus["id"]},
        {"corpus_id": corpus["id"], "filter": {"year": 2001}},
    ):
        stat = run_stat(
            owner,
            "distribution",
            {"scope": scope, "query": "language", "field": "position", "bins": 4},
        )
        total = search(owner, {"scope": scope, "query": "language"})["hits"]
        assert stat["totals"]["hits"] == total
        assert len({r["values"]["hits"] for r in stat["rows"]}) > 1  # the parts differ
        for k, r in enumerate(stat["rows"]):
            assert r["search"]["scope"] == {
                **scope,
                "position": {"bin": k, "bins": 4},
            }
            got = search(owner, r["search"])
            assert got["hits"] == r["values"]["hits"], r
    # the part applies to search and export only; statistics refuse it rather than count everything
    r = owner.post(
        "/api/stats/frequency",
        json={"scope": stat["rows"][0]["search"]["scope"], "unit": "word"},
    )
    assert r.status_code == 422 and r.json()["error"]["code"] == "VALIDATION_ERROR"


def test_position_cache_key():
    """B06: the cached result set of a search is per document-position part."""
    from uuid import UUID

    from services.api.search import HitPlan, SearchDefinition

    def key(part):
        ast = query.parse("a")
        position = {"bin": part[0], "bins": part[1]} if part else None
        req = SearchDefinition(
            scope={"corpus_id": UUID(int=1), "position": position}, query="a"
        )
        plan = HitPlan(
            UUID(int=1), "甲", ["d"], "a", ast, False, request=req, part=part
        )
        return plan.key("v")

    assert len({key(p) for p in (None, (0, 4), (1, 4), (1, 5))}) == 4
    assert key((1, 4)) == key((1, 4))


def position_stat(owner, corpus):
    return run_stat(
        owner,
        "distribution",
        {
            "scope": {"corpus_id": corpus["id"]},
            "query": "language",
            "field": "position",
            "bins": 4,
        },
    )


def test_position_search_before_the_count(owner, corpus, fake_engine):
    """B06: the pages of a document-position part hold that part's hits before and after the count."""
    stat = position_stat(owner, corpus)
    row = max(stat["rows"], key=lambda r: r["values"]["hits"])
    hold = fake_engine.hold()
    req = row["search"]
    first = owner.post("/api/search", json=req).json()
    assert first["counts"]["complete"] is False
    assert len(first["items"]) == row["values"]["hits"]
    hold.set()
    polled = {**req, "search_id": first["search_id"]}
    deadline = time.monotonic() + 30
    while not (done := owner.post("/api/search", json=polled).json())["counts"][
        "complete"
    ]:
        assert time.monotonic() < deadline, done["counts"]
        time.sleep(0.05)
    assert done["counts"]["hits"] == row["values"]["hits"] > 0
    assert len(done["items"]) == row["values"]["hits"]


def test_position_export(owner, corpus):
    """B06: a search export with a position part has that part's hits and says so in its head line."""
    stat = position_stat(owner, corpus)
    for k, row in enumerate(stat["rows"]):
        job = owner.post(
            "/api/search/export",
            json={
                "scope": row["search"]["scope"],
                "query": row["search"]["query"],
                "format": "csv",
            },
        ).json()
        drain()
        done = owner.get(f"/api/jobs/{job['id']}").json()
        assert done["state"] == "succeeded", done
        assert done["result"]["rows"] == row["values"]["hits"]
        lines = list(
            csv.reader(
                io.StringIO(
                    owner.get(f"/api/jobs/{job['id']}/download").content.decode(
                        "utf-8-sig"
                    )
                )
            )
        )
        assert f"（文档位置 {k * 25}–{(k + 1) * 25}%）" in lines[0][0], lines[0]
        assert len(lines) - 3 == row["values"]["hits"]


def test_filter_display(owner, project, corpus):
    from tests.api.test_p15_consistency import appendix, reference

    sc = {"corpus_id": corpus["id"], "filter": {"year": 2001, "genre": ["news"]}}
    ref, page = reference(owner, {"scope": sc, "query": "language"})
    md = appendix(owner, project, searches=[ref])
    assert md.count("年份 = 2001") == md.count("体裁 = news") == 2
    assert '"year"' not in md
    endpoint = f"/api/projects/{project['id']}/excerpts"
    stat = run_stat(owner, "frequency", {"scope": sc})
    for kind, fields in [
        ("table", {"stat_id": stat["id"], "row_key": stat["rows"][0]["key"]}),
        *[
            ("example", {"search": ref, "hit_id": h["hit_id"]})
            for h in page["items"][:2]
        ],
    ]:
        r = owner.post(
            endpoint,
            json={"kind": kind, **fields, "title": "词频"}
            if kind == "table"
            else {"kind": kind, "ref": fields},
        )
        assert r.status_code == 200, r.text
    job = owner.post(endpoint + "/export", json={"format": "csv"}).json()
    drain()
    result = owner.get(f"/api/jobs/{job['id']}").json()
    assert result["state"] == "succeeded", result["error"]
    content = owner.get(f"/api/jobs/{job['id']}/download").content.decode("utf-8-sig")
    assert content.count("年份 = 2001") == 2
    ref, _ = reference(
        owner,
        {
            "scope": {**sc, "filter": {}, "position": {"bin": 0, "bins": 10}},
            "query": "language",
        },
    )
    md = appendix(owner, project, searches=[ref])
    assert "文档位置" in md and "临时筛选" not in md


def test_evidence_searches_reopen_from_notes(owner, project, corpus):
    from tests.api.test_kb import create_note
    from tests.api.test_p15_consistency import appendix, reference

    scope = {"corpus_id": corpus["id"]}
    stat = run_stat(owner, "frequency", {"scope": scope})
    row = stat["rows"][0]
    hit, page = reference(owner, {"scope": scope, "query": "language"})
    note = create_note(owner, project, "记录")
    url = f"/api/kb/documents/{note['id']}"
    for kind, fields, expected, count in [
        (
            "example",
            {"search": hit, "hit_id": page["items"][0]["hit_id"]},
            hit["definition"],
            page["counts"]["hits"],
        ),
        (
            "table",
            {"stat_id": stat["id"], "row_key": row["key"]},
            row["search"],
            row["values"]["freq"],
        ),
    ]:
        ev = owner.post(
            f"/api/projects/{project['id']}/excerpts",
            json={"kind": kind, **fields, "title": "词频"}
            if kind == "table"
            else {"kind": kind, "ref": fields},
        ).json()
        r = owner.post(
            url + "/refs", json={"kind": "excerpt", "ref": {"excerpt_id": ev["id"]}}
        )
        assert r.status_code == 200, r.text
        saved = next(
            x for x in owner.get(url).json()["refs"] if x["id"] == r.json()["id"]
        )
        assert saved["ref"]["search"] == {"definition": expected}
        assert (
            reference(owner, saved["ref"]["search"]["definition"])[1]["counts"]["hits"]
            == count
        )
    md = appendix(owner, project, excerpts=True)
    assert "## 3 检索" in md and "### 4.1 频次" in md


def test_document_condition(owner, project, corpus):
    from tests.api.test_p15_consistency import appendix, reference
    from tests.api.test_p15_layers import document

    scope = {"corpus_id": corpus["id"], "document_id": document(owner, corpus, "a")}
    hit, _ = reference(owner, {"scope": scope, "query": "language"})
    assert "文档 = a" in appendix(owner, project, searches=[hit])


def test_translation_stoplist_and_paging(owner, project, real):
    pairs = [
        "The meaning\t意思",
        "the meaning\t意思",
        "the meaning\t意思",
        "other\t意思",
        *(["the\t其他"] * 3),
        *(["other\t其他"] * 3),
    ]
    base = f"/api/projects/{project['id']}"
    corpus = owner.post(
        f"{base}/corpora", json={"name": "例句", "language": "zh"}
    ).json()
    upload(owner, corpus["id"], {"words.tmx": "\n".join(pairs)})
    drain()
    body = {"scope": {"corpus_id": corpus["id"]}, "query": "意思"}
    assert (
        owner.post(
            "/api/stats/translations",
            json=stat_body("translations", {**body, "top": 10}),
        ).status_code
        == 422
    )
    original = run_stat(owner, "translations", body)
    t = original["totals"]
    assert (t["scope_aligned_sentences"], t["aligned_sentences"]) == (10, 4)
    meaning, the = original["rows"]
    assert [r["key"] for r in original["rows"]] == ["meaning", "the"]
    for row, freq, dice in [(meaning, 3, 6 / 7), (the, 6, 0.600)]:
        v = row["values"]
        assert (v["cooc"], v["target_freq"], v["dice"]) == (3, freq, dice)
        assert search(owner, row["search"])["sentences"] == 3

    stop = owner.post(
        f"{base}/stoplists", json={"name": "英文功能词", "words": "THE"}
    ).json()
    body["stoplist_id"] = stop["id"]
    result = run_stat(owner, "translations", body)
    url = f"/api/stats/{result['id']}"
    assert result["rows"] == [meaning]
    assert result["totals"] == {**t, "hidden": 1, "rows_visible": 1}
    assert result["paging"]["total"] == 1 and t["rows_total"] == 2
    owner.patch(f"/api/stoplists/{stop['id']}", json={"words": "the meaning"})
    all_hidden = run_stat(owner, "translations", {**body, "unit": "lemma"})
    assert all_hidden["rows"] == [] and all_hidden["paging"]["total"] == 0
    assert all_hidden["totals"]["hidden"] == 2
    owner.delete(f"/api/stoplists/{stop['id']}")
    page = owner.get(
        url, params={"page": 2, "page_size": 1, "show_hidden": True}
    ).json()
    assert page["params"]["stoplist"]["words"] == ["the"]
    assert page["paging"]["total"] == 2
    assert page["rows"] == [{**the, "order": 2, "hidden": True}]
    job = owner.post(url + "/export", json={"format": "csv"}).json()
    drain()
    csv_data = owner.get(f"/api/jobs/{job['id']}/download").content.decode("utf-8-sig")
    lines = list(csv.reader(io.StringIO(csv_data)))
    head = next(i for i, r in enumerate(lines) if r and r[0] == "译文词")
    assert ["说明：按对齐句内共现排序，需核对例句"] in lines[:head]
    assert ["停用词表「英文功能词」隐藏 1 项，总词数不变"] in lines[:head]
    assert [r[0] for r in lines[head + 1 :]] == ["meaning"]
