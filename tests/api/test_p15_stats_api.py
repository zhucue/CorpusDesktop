"""Statistics on the one counting basis (contracts/p15.md §六, §5.2 `other_script`, §5.6): one number of words for a
scope wherever it is shown, conditions that leave it alone, rows that lead back to their hits, spans counted on
their own. Numbers are counted by hand on the texts below."""

import csv
import io
import math
import zipfile

import pytest
from sqlalchemy import text

from tests.api.conftest import drain, upload
from tests.api.test_annotations import act, label_set, make_layer
from tests.api.test_p13_antconc_api import (
    error,
    job_of,
    make_corpus,
    run_stat,
    scope,
    submit,
)
from tests.api.test_p15_layers import (  # noqa: F401 (english: fixture)
    ENGLISH,
    count,
    document,
    english,
    reindex,
    search,
    spans,
)

# 5 + 4 words: More, text, here, and, more | It, go, home, now
OTHER = "More text here 12 , and more .\nIt go home now ."
# 需要 in every sentence, a noun in the third; 4 + 3 + 5 + 5 words and 5 + 4 + 6 + 4
NEED = [
    ("We need to work hard .", "我们 需要 努力 工作 。"),
    ("He needs a rest .", "他 需要 休息 。"),
    ("Necessity is the mother of invention .", "需要 是 发明 之 母 。"),
    ("This work needs 2 time .", "这 项 工作 需要 2 时间 。"),
]


def sql(statement, **values):
    from services.api.db import transaction

    with transaction() as db:
        db.execute(text(statement), values)


def view(client, c):
    return client.get(f"/api/corpora/{c['id']}").json()


def download(client, r):
    job = job_of(client, r)
    assert job["state"] == "succeeded", job
    return client.get(f"/api/jobs/{job['id']}/download").content


def exported(client, stat):
    """The lines of a result's CSV."""
    r = client.post(f"/api/stats/{stat['id']}/export", json={"format": "csv"})
    return list(csv.reader(io.StringIO(download(client, r).decode("utf-8-sig"))))


# ---------------------------------------------------------------- one number of words


def test_a_scope_has_one_number_of_words(owner, project, english):  # noqa: F811
    """Acceptance 6: 12 words in the corpus, 10 in document a; tokens, numbers and punctuation are 25 and 20."""
    other = make_corpus(owner, project, "参照", {"b.txt": OTHER})
    url = f"/api/corpora/{english['id']}/documents/{document(owner, english, 'a')}"
    assert (
        owner.patch(
            url, json={"set": {"part": "a"}, "base": {"part": None}}
        ).status_code
        == 200
    )
    drain()
    lists = owner.get(f"/api/projects/{project['id']}/vocab-lists").json()["items"]

    listed = owner.get("/api/corpora", params={"project_id": project["id"]}).json()[
        "items"
    ]
    drawer = {c["id"]: c["stats"]["tokens"] for c in listed if c["project_id"]}
    assert drawer == {english["id"]: 12, other["id"]: 9}
    assert view(owner, english)["stats"]["tokens"] == 12

    part = {"corpus_id": english["id"], "filter": {"part": "a"}}
    for at, n in ((scope(english), 12), (part, 10)):
        here, found = {"scope": at}, {}

        def stat(method, n=n, found=found, **body):
            got = run_stat(owner, method, body)
            found[method, *map(str, body.values())] = got["totals"].get("tokens", n)
            return got

        # a search finds every word of the scope with the pattern all words fit
        r = owner.post("/api/search", json={**here, "query": "?*"})
        assert r.status_code == 200, r.text
        found["search"] = r.json()["counts"]["hits"]
        units = ("word", "lemma", "pos", "deprel")
        for got in [stat("frequency", **here, unit=unit) for unit in units]:
            assert f"，{n} 词（不含标点和数字）" in exported(owner, got)[1][0]
        stat("frequency", **here, dispersion=True)
        stat("ngrams", **here)
        stat("ngrams", **here, unit="lemma")
        stat("collocations", **here, node="it")
        stat("collocations", **here, node="/v", unit="lemma", pos="NOUN")
        stat("breakdown", **here, query="it")
        stat("breakdown", **here, query="it +works", by="lemma")
        got = stat("distribution", **here, query="it", field="position")
        found["bins"] = sum(r["values"]["tokens"] for r in got["rows"])
        as_target = stat("keywords", target=at, reference=scope(other))
        found["target"] = as_target["totals"]["target_tokens"]
        as_reference = stat("keywords", target=scope(other), reference=at)
        found["reference"] = as_reference["totals"]["ref_tokens"]
        got = stat("text_metrics", **here)
        found["metrics"] = sum(r["values"]["words"] for r in got["rows"])
        got = stat("vocab_profile", **here, list_id=lists[0]["id"])
        found["levels"] = got["totals"]["words"]
        items = [{**here, "label": q, "query": q} for q in ("it", "it +works")]
        got = stat("compare", items=items)
        found["compared"], found["compared, +"] = (
            r["values"]["tokens"] for r in got["rows"]
        )
        r = submit(owner, "tidy_export", {**here, "queries": ["it"], "metrics": True})
        with zipfile.ZipFile(io.BytesIO(download(owner, r))) as z:
            data = z.read("tidy_data.csv").decode("utf-8")
        rows = list(csv.DictReader(io.StringIO(data)))
        found["tidy"] = sum(int(r["tokens"]) for r in rows)
        found["tidy metrics"] = sum(int(r["words"]) for r in rows)
        assert found == dict.fromkeys(found, n)


@pytest.fixture
def need(owner, project):
    r = owner.post(
        f"/api/projects/{project['id']}/corpora",
        json={"name": "平行", "language": "zh"},
    )
    c = r.json()
    upload(owner, c["id"], {"t.tmx": "\n".join(f"{e}\t{z}" for e, z in NEED)})
    drain()
    sql("UPDATE tokens SET pos = CASE WHEN form = '需要' THEN 'v' ELSE 'n' END")
    sql(
        "UPDATE tokens SET pos = 'n' WHERE form = '需要' AND sentence_id IN"
        " (SELECT id FROM sentences WHERE idx = 2)"
    )
    reindex(owner, c)
    return c


def test_conditions_work_with_the_defaults_and_leave_n_alone(owner, need):
    """Acceptance 2."""
    aligned = {"op": "+", "query": "needs"}
    for q, extra, hits in (
        ("需要", {}, 4),
        ("需要/v", {}, 3),
        ("需要/v +工作", {}, 2),
        ("需要", {"aligned": aligned}, 2),
        ("需要/v +工作", {"aligned": aligned}, 1),
    ):
        assert count(owner, need, q, **extra) == hits, q
        position = {"query": q, "field": "position", **extra}
        stat = run_stat(owner, "distribution", {"scope": scope(need), **position})
        assert (stat["totals"]["hits"], stat["totals"]["tokens"]) == (hits, 36), q
    for q, hits in (("需要", 4), ("需要/v +工作", 2)):
        got = run_stat(owner, "breakdown", {"scope": scope(need), "query": q})
        assert (got["totals"]["hits"], got["totals"]["tokens"]) == (hits, 36)
        assert got["rows"][0]["values"]["per_million"] == pytest.approx(hits / 36 * 1e6)
        got = run_stat(owner, "collocations", {"scope": scope(need), "node": q})
        assert (got["totals"]["node_hits"], got["totals"]["tokens"]) == (hits, 36)
    plain, spread = (
        run_stat(owner, "frequency", {"scope": scope(need), "dispersion": on})
        for on in (False, True)
    )
    assert plain["totals"]["tokens"] == spread["totals"]["tokens"] == 36
    for a, b in zip(plain["rows"], spread["rows"], strict=True):
        assert a["values"].items() <= b["values"].items()
    # 4 of 36 words, all in the Chinese document of 17
    values = next(r["values"] for r in spread["rows"] if r["key"] == "需要")
    assert (values["freq"], values["range"], values["part_range"]) == (4, 1, 1)
    assert values["dp"] == pytest.approx(1 - 17 / 36)
    assert view(owner, need)["stats"]["tokens"] == 36


# ---------------------------------------------------------------- rows lead back to their hits


def test_rows_of_layers_and_collocates_reopen_their_hits(owner, project, english):  # noqa: F811
    """Acceptance 7 through the api; the first 100 rows of a larger corpus are in tests/engine/test_stats.py."""
    pos = make_layer(owner, project, english, "pos")
    pos["_doc"] = document(owner, english, "a")
    assert act(owner, pos, 0, 4, "modify", label="VERB").status_code == 200  # result
    layers = {"pos": pos["id"]}

    def reopened(stat):
        for r in stat["rows"]:
            body = r["search"]
            got = owner.post("/api/search", json=body)
            assert got.status_code == 200, got.text
            yield r, got.json()["counts"]["hits"]

    at = {"scope": scope(english)}
    for body, want in (
        # `.` and `,` mark no word: their part of speech is in no row
        (
            {"unit": "pos"},
            {"ADJ": 3, "DET": 1, "NOUN": 1, "ADV": 1, "PRON": 1, "VERB": 1},
        ),
        (
            {"unit": "pos", "layers": layers},
            {"ADJ": 3, "DET": 1, "VERB": 2, "ADV": 1, "PRON": 1},
        ),
        ({"pos": "VERB"}, {"works": 1}),
        ({"pos": "VERB", "layers": layers}, {"works": 1, "result": 1}),
        ({"unit": "lemma", "pos": "VERB", "layers": layers}, {"works": 1, "result": 1}),
        (
            {"unit": "word", "pos": "ADJ"},
            {"well": 1, "known": 1, "fine": 1},
        ),
    ):
        stat = run_stat(owner, "frequency", {**at, **body})
        assert {r["key"]: r["values"]["freq"] for r in stat["rows"]} == want, body
        for r, hits in reopened(stat):
            assert hits == r["values"]["freq"], r
            layered = "layers" in body
            assert r["search"].get("layers") == (layers if layered else None), body
    # Before `really` there are only four words. The five on its right span three sentences.
    params = {**at, "node": "really", "unit": "lemma", "pos": "ADJ", "threshold": "all"}
    stat = run_stat(owner, "collocations", params)
    found = {r["key"]: (r["values"]["freq"], hits) for r, hits in reopened(stat)}
    assert found == {"fine": (1, 1)}
    assert stat["totals"]["r1"] == 5
    both = run_stat(owner, "collocations", {**params, "window_left": 4})
    assert both["totals"]["r1"] == 9
    assert {r["key"]: (r["values"]["freq"], hits) for r, hits in reopened(both)} == {
        "well": (1, 1),
        "known": (1, 1),
        "fine": (1, 1),
    }
    assert stat["rows"][0]["search"]["collocate"] == {
        "word": stat["rows"][0]["key"],
        "window_left": 5,
        "window_right": 5,
        "unit": "lemma",
        "pos": "ADJ",
    }
    r = owner.post(
        "/api/search/export",
        json={
            **at,
            "query": "really",
            "collocate": stat["rows"][0]["search"]["collocate"],
            "format": "csv",
        },
    )
    head = download(owner, r).decode("utf-8-sig").splitlines()[0]
    assert f"词元 {stat['rows'][0]['key']}/ADJ" in head
    assert "单位 词元；词性 ADJ" in exported(owner, stat)[0][0]


def test_rows_without_a_query(owner, project):
    """Words have the tag of their token, also when that is the tag of punctuation, which no query asks for.
    Exact spellings can be searched."""
    c = make_corpus(owner, project, "符号", {"a.txt": "C&I R&D works ."})
    tags = "WHEN 'C&I' THEN 'PUNCT' WHEN 'R&D' THEN 'SYM' ELSE 'VERB'"
    sql(f"UPDATE tokens SET pos = CASE form {tags} END, lemma = form")
    reindex(owner, c)
    stat = run_stat(owner, "frequency", {"scope": scope(c), "unit": "pos"})
    rows = {
        r["key"]: (r["values"]["freq"], (r["search"] or {}).get("query"))
        for r in stat["rows"]
    }
    assert rows == {"PUNCT": (2, None), "SYM": (2, "/SYM"), "VERB": (1, "/VERB")}
    assert count(owner, c, "/SYM") == 2
    for unit, spelled in (
        ("word", "CIRD"),
        ("lemma", "cird"),
    ):  # a lemma with a sign: the word in lower case
        body = {"scope": scope(c), "case_sensitive": True, "unit": unit}
        stat = run_stat(owner, "frequency", body)
        assert {r["key"] for r in stat["rows"]} == {*spelled, "works"}
        for r in stat["rows"]:
            assert r["search"]["case_sensitive"] is True
            assert (
                count(owner, c, r["search"]["query"], case_sensitive=True)
                == r["values"]["freq"]
            )


# ---------------------------------------------------------------- spans counted on their own


def four_terms(o11, n1, o12, n2):
    """2 Σ O ln(O / E) of the table of two frequencies in n1 and n2 words, written out."""
    total, both = n1 + n2, o11 + o12
    cells = [
        (o11, n1 * both / total),
        (n1 - o11, n1 * (total - both) / total),
        (o12, n2 * both / total),
        (n2 - o12, n2 * (total - both) / total),
    ]
    return 2 * sum(o * math.log(o / e) for o, e in cells if o)


@pytest.fixture
def marked(owner, project):
    """Two documents of 10 and 9 words in one layer: 3 spans and 2, one of each on a comma."""
    c = make_corpus(owner, project, "两组", {"a.txt": ENGLISH, "b.txt": OTHER})
    r = owner.post(
        f"/api/projects/{project['id']}/layers",
        json={
            "corpus_id": c["id"],
            "kind": "span",
            "name": "偏误",
            "label_set_id": label_set(owner, "learner-errors")["id"],
        },
    )
    assert r.status_code == 200, r.text
    drain()
    layer = r.json()["id"]
    for title, source, marks in (
        ("a", ENGLISH, [("known", "用词"), (",", "标点"), ("it works", "时态")]),
        ("b", OTHER, [(",", "标点"), ("go", "时态")]),
    ):
        doc = document(owner, c, title)
        for words, label in marks:
            at = source.index(words)
            body = {"start_cp": at, "end_cp": at + len(words), "label": label}
            url = f"/api/layers/{layer}/spans"
            r = owner.post(url, json={"document_id": doc, **body})
            assert r.status_code == 200, r.text
        url = f"/api/corpora/{c['id']}/documents/{doc}"
        r = owner.patch(
            url,
            json={
                "set": {"group": title, "n": ord(title) - 96},
                "base": {"group": None, "n": None},
            },
        )
        assert r.status_code == 200, r.text
    drain()
    return {**c, "layer": layer}


def test_spans_compared_between_two_groups(owner, marked):
    """contracts/p15.md §6.1: what is counted is spans, also the one on a comma; N is the words of each group."""
    for q, a, b in (
        ("[偏误]", 3, 2),
        ("[标点]", 1, 1),
        ("[时态]", 1, 1),
        ("[用词]", 1, 0),
    ):
        items = [
            {
                "label": group,
                "scope": {"corpus_id": marked["id"], "filter": {"group": group}},
                "query": q,
            }
            for group in "ab"
        ]
        stat = run_stat(owner, "compare", {"items": items})
        got = [
            (r["values"]["hits"], r["values"]["tokens"], r["values"]["per_million"])
            for r in stat["rows"]
        ]
        assert got == [
            (a, 10, pytest.approx(a / 10 * 1e6)),
            (b, 9, pytest.approx(b / 9 * 1e6)),
        ]
        ll = stat["totals"]["comparison"]["ll"]
        assert ll == pytest.approx(four_terms(a, 10, b, 9)), q
        for r in stat["rows"]:
            assert r["search"]["layers"] == {"span": marked["layer"]}
            body = r["search"]
            got = owner.post(
                "/api/search", json={**body, "layers": r["search"]["layers"]}
            )
            assert got.json()["counts"]["hits"] == r["values"]["hits"]
    whole = [
        {"label": q, "scope": scope(marked), "query": q} for q in ("[偏误]", "[标点]")
    ]
    stat = run_stat(owner, "compare", {"items": whole, "by": "group"})
    got = {
        r["values"]["value"]: (r["values"]["hits_1"], r["values"]["hits_2"])
        for r in stat["rows"]
    }
    assert got == {"a": (3, 1), "b": (2, 1)}


def test_spans_in_the_tidy_data(owner, marked):
    body = {"scope": scope(marked), "queries": ["[偏误]", "[标点]", "go[时态]"]}
    content = download(owner, submit(owner, "tidy_export", body))
    with zipfile.ZipFile(io.BytesIO(content)) as z:
        data = z.read("tidy_data.csv").decode("utf-8")
        book = z.read("tidy_data.codebook.csv").decode("utf-8")
    rows = {r["title"]: r for r in csv.DictReader(io.StringIO(data))}
    names = ("tokens", "q1_hits", "q2_hits", "q3_hits")
    assert [rows["a"][k] for k in names] == ["10", "3", "1", "0"]
    assert [rows["b"][k] for k in names] == ["9", "2", "1", "1"]
    assert float(rows["a"]["q1_pm"]) == pytest.approx(3 / 10 * 1e6)
    assert float(rows["b"]["q2_pm"]) == pytest.approx(1 / 9 * 1e6)
    described = {
        r["column"]: r["description"] for r in csv.DictReader(io.StringIO(book))
    }
    assert described["tokens"] == "词数，不含标点和数字"


def test_spans_alone_are_no_words(owner, project, marked, need):
    """The distribution takes them; what lists or neighbours words does not."""
    at = {"scope": scope(marked)}
    stat = run_stat(owner, "distribution", {**at, "query": "[偏误]", "field": "group"})
    got = [(r["key"], r["values"]["hits"], r["values"]["tokens"]) for r in stat["rows"]]
    assert got == [("a", 3, 10), ("b", 2, 9)]
    message = "单独的 […] 数的是片段，不是词，请加上词或词性"
    spans(owner, project, need, "t-zh", NEED[0][1], ("需要", "用词"))
    for method, field, at in (
        ("breakdown", "query", scope(marked)),
        ("collocations", "node", scope(marked)),
        ("translations", "query", scope(need)),
    ):
        for q in ("[偏误]", "[偏误] +it"):
            assert (
                error(
                    submit(owner, method, {"scope": at, field: q}),
                    422,
                    "VALIDATION_ERROR",
                )
                == message
            )
    got = run_stat(owner, "breakdown", {"scope": scope(marked), "query": "?*[时态]"})
    assert [(r["key"], r["values"]["freq"]) for r in got["rows"]] == [
        ("go", 1),
        ("it", 1),
        ("works", 1),
    ]
    assert all(r["search"]["layers"] == {"span": marked["layer"]} for r in got["rows"])


# ---------------------------------------------------------------- where dependencies come from


def test_results_say_where_their_dependencies_come_from(owner, project, english):  # noqa: F811
    """contracts/p15.md §5.6: the index unless a layer is named; without any in the index the latest layer."""
    at = {"scope": scope(english)}
    layer = make_layer(owner, project, english, "dep", name="依存层")
    layer["_doc"] = document(owner, english, "a")
    # `well-known` on the number in the index, on `result` in the layer; `really` under another relation
    for token, label in ((2, "amod"), (6, "compound")):
        r = act(owner, layer, 0, token, "modify", label=label, head=4)
        assert r.status_code == 200, r.text
    from_index = {"source": "index"}
    from_layer = {"source": "layer", "layer_id": layer["id"], "name": "依存层"}
    named = {"layers": {"dep": layer["id"]}}

    def sketches(source, text, **extra):
        one = {**at, "lemma": "result", "min_freq": 1, **extra}
        two = {**at, "lemma_a": "result", "lemma_b": "works", "min_freq": 1, **extra}
        stats = [
            run_stat(owner, "word_sketch", one),
            run_stat(owner, "sketch_diff", two),
        ]
        for stat in stats:
            assert stat["params"]["dependencies"] == source
            assert f"依存来源 {text}" in exported(owner, stat)[0][0]
        return {
            (r["values"]["relation"], r["values"]["collocate"])
            for r in stats[0]["rows"]
        }

    index_rows = sketches(from_index, "语料自带标注")
    assert ("advmod", "really") in index_rows and (
        "compound",
        "really",
    ) not in index_rows
    layer_rows = sketches(from_layer, "标注层 依存层", **named)
    assert ("compound", "really") in layer_rows and (
        "advmod",
        "really",
    ) not in layer_rows
    parts = {("amod", "well"), ("amod", "known")}
    assert parts <= layer_rows and not parts & index_rows
    for extra, source, amod in (({}, from_index, 0), (named, from_layer, 2)):
        stat = run_stat(owner, "frequency", {**at, "unit": "deprel", **extra})
        assert stat["params"]["dependencies"] == source
        freq = {r["key"]: r["values"]["freq"] for r in stat["rows"]}
        assert freq.get("amod", 0) == amod

    # none in the index: the layer; of it only what was reviewed still has a dependency
    sql("UPDATE tokens SET head = NULL, deprel = NULL")
    reindex(owner, english)
    assert {("compound", "really"), *parts} <= sketches(from_layer, "标注层 依存层")
    r = owner.delete(f"/api/layers/{layer['id']}")
    assert r.status_code in (200, 204), r.text
    drain()
    for method, body in (
        ("word_sketch", {"lemma": "result"}),
        ("sketch_diff", {"lemma_a": "result", "lemma_b": "works"}),
        ("frequency", {"unit": "deprel"}),
    ):
        error(
            submit(owner, method, {**at, **body}),
            422,
            "NO_DEPENDENCIES",
            "没有依存标注",
        )


# ---------------------------------------------------------------- the other Chinese script


SCRIPTS = "语言 研究 很 重要 。\n語言 研究 和 語言 教學 。\n他 为 语言 工作 ， 我 為 語言 工作 。"


def test_hits_of_the_other_script(owner, project):
    """Acceptance 9: 语言 twice, 語言 three times."""
    c = make_corpus(owner, project, "简繁", {"z.txt": SCRIPTS}, language="zh")
    for q, extra, here, other, spelled in (
        ("语言", {}, 2, 3, "語言"),
        ("語言", {}, 3, 2, "语言"),
        ("语言 研究", {}, 1, 1, "語言 研究"),
        ("语言 +研究", {}, 1, 2, "語言 +研究"),
        ("他 +为 +语言", {}, 1, None, None),
        ("语言", {"match": "substring"}, 2, 3, "語言"),
        ("教学", {}, 0, 1, "教學"),
        ("研究", {}, 2, None, None),
    ):
        off = search(owner, c, q, **extra)
        on = search(owner, c, q, script_variants=True, **extra)
        hits, more = off["counts"]["hits"], on["counts"]["hits"]
        assert (hits, off["script_variants"], on["script_variants"]) == (
            here,
            False,
            True,
        ), q
        assert on["other_script"] is None and "other_script" not in off["counts"]
        if other is None:
            assert off["other_script"] is None and more == hits, q
            continue
        assert off["other_script"] == {"query": spelled, "hits": other}, q
        assert more - hits == other, q
        if q == "语言":
            assert {h["match"].strip() for h in on["items"]} == {"语言", "語言"}
    english_ = make_corpus(owner, project, "英文", {"e.txt": "language of 语言"})
    assert search(owner, english_, "语言")["other_script"] is None


def test_the_other_script_waits_for_the_count(owner, project, fake_engine):
    """Only a finished count is compared."""
    c = make_corpus(owner, project, "简繁", {"z.txt": SCRIPTS}, language="zh")
    hold = fake_engine.hold()
    first = search(owner, c, "语言")
    hold.set()
    assert first["counts"]["complete"] is False and first["other_script"] is None
