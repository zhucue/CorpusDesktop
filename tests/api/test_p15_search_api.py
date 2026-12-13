"""One index, one set of query rules (contracts/p15.md §5.2–§5.5): search, parse, statistics, sampling and exports
take the same default for "not across sentences or punctuation", give the same number of hits, and point at the
field that is wrong."""

import csv
import io
from pathlib import Path

import pytest
from sqlalchemy import select, text

from engine import query
from tests.api.conftest import drain, upload
from tests.api.test_annotations import label_set
from tests.api.test_p13_antconc_api import error, make_corpus, run_stat, scope, submit

# the two examples of §5.5, a sentence to a line
ONE = "他 需要 工作。\n工作 需要 他， 需要 努力 工作。"
TWO = "The policy on climate, change of plan.\nClimate change policy works."
PAIRS = [
    ("Energy security matters .", "能源 安全 重要 。"),
    ("We want energy . Security is another thing .", "我们 要 能源 。"),
    ("Books on energy , security and trade .", "书 。"),
]


@pytest.fixture
def two(owner, project):
    from services.api.db import transaction

    c = make_corpus(owner, project, "算例二", {"two.txt": TWO})
    with transaction() as db:  # the parser of these tests gives no lemmas
        db.execute(text("UPDATE tokens SET lemma = lower(form)"))
    assert owner.post(f"/api/corpora/{c['id']}/reindex").status_code == 200
    drain()
    return c


@pytest.fixture
def parallel(owner, project):
    r = owner.post(
        f"/api/projects/{project['id']}/corpora",
        json={"name": "双语", "language": "en"},
    )
    cid = r.json()["id"]
    upload(owner, cid, {"pair.tmx": "\n".join(f"{e}\t{z}" for e, z in PAIRS)})
    drain()
    c = owner.get(f"/api/corpora/{cid}").json()
    assert c["status"] == "ready" and c["parallel"] is True
    return c


def search(client, c, query, **kw):
    r = client.post("/api/search", json={"scope": scope(c), "query": query, **kw})
    assert r.status_code == 200, r.text
    return r.json()


def parse(client, c, query, **kw):
    r = client.post("/api/search/parse", json={"scope": scope(c), "query": query, **kw})
    assert r.status_code == 200 and r.json()["ok"], r.text
    return r.json()


def test_parse_and_search_take_the_same_default(owner, two, parallel):
    """The table of §5.5 through the api; the hits are counted by hand in TWO and PAIRS."""
    for c, q, extra, want, hits in (
        (two, "climate change", {}, False, 2),
        (two, '"climate" "change"', {}, False, 2),
        (two, "cl*e", {}, False, 2),
        (two, "climate | works", {}, False, 3),
        (two, "climate $1 plan", {}, False, 0),
        (two, "climate $2 plan", {}, False, 1),
        (two, "{lemma=climate} change", {}, True, 1),
        (two, "policy +works", {}, True, 1),
        (two, "policy -works", {}, True, 1),
        (parallel, "energy security", {}, False, 3),
        (
            parallel,
            "energy security",
            {"aligned": {"op": "+", "query": "能源"}},
            True,
            1,
        ),
    ):
        got = search(owner, c, q, **extra)
        assert (got["no_cross"], got["counts"]["hits"]) == (want, hits), q
        assert parse(owner, c, q, **extra)["no_cross_default"] is want, q
    # a collocate condition does not make a search one with conditions: both hits have the word in reach
    collocate = {"word": "policy", "window_left": 3, "window_right": 1}
    got = search(owner, two, "climate change", collocate=collocate)
    assert (got["no_cross"], got["counts"]["hits"]) == (False, 2)
    for extra in ({"script_variants": True}, {"sort": "left3"}):
        assert search(owner, two, "climate change", **extra)["no_cross"] is False
    for no_cross, hits in ((True, 1), (False, 2)):
        got = search(owner, two, "climate change", no_cross=no_cross)
        assert (got["no_cross"], got["counts"]["hits"]) == (no_cross, hits)


def test_every_use_of_a_query_counts_the_same_hits(owner, project, two):
    """Acceptance 5: breakdown, distribution, comparison and sampling count what the search page counts."""
    for q, hits in (
        ("climate change", 2),
        ("policy", 2),
        ("policy +climate change", 1),
        ("policy -climate change", 1),
        ("{lemma=climate} change", 1),
    ):
        assert search(owner, two, q)["counts"]["hits"] == hits, q
        target = {"scope": scope(two), "query": q}
        assert (
            run_stat(owner, "breakdown", {**target, "by": "word"})["totals"]["hits"]
            == hits
        ), q
        position = {"field": "position", "bins": 2}
        assert (
            run_stat(owner, "distribution", {**target, **position})["totals"]["hits"]
            == hits
        ), q
        items = [
            {"label": "一", **target},
            {"label": "二", "scope": scope(two), "query": "works"},
        ]
        rows = run_stat(owner, "compare", {"items": items})["rows"]
        assert [r["values"]["hits"] for r in rows] == [hits, 1], q
        layer = {
            "name": f"抽样 {q}",
            "label_set_id": label_set(owner, "learner-errors")["id"],
        }
        r = owner.post(
            f"/api/projects/{project['id']}/samples",
            json={"search": {"definition": target}, "n": 10, "seed": 1, "layer": layer},
        )
        assert r.status_code == 200, r.text
        sample = owner.get(f"/api/layers/{r.json()['layer']['id']}").json()
        assert sample["meta"]["sample"]["search"]["counts"]["hits"] == hits, q


def test_the_first_example(owner, project):
    """§5.5, first example; 9 words."""
    c = make_corpus(owner, project, "算例一", {"one.txt": ONE}, language="zh")
    for q, no_cross, hits in (
        ("需要", None, 3),
        ("他 需要", None, 2),
        ("他 需要", True, 1),
        ("工作 工作", False, 1),
        ("工作 工作", True, 0),
        ("需要 +努力", None, 2),
    ):
        got = search(owner, c, q, no_cross=no_cross)
        assert got["counts"]["hits"] == hits, (q, no_cross)


def test_errors_point_at_the_field(owner, project, two, parallel):
    """§5.3: the place within the field that is wrong, and what to write instead."""
    bad = "the c+t"
    want = {"position": 4, "suggestion": "the c t"}
    target = {"scope": scope(two)}
    good = {"label": "一", **target, "query": "works"}
    for r, field in (
        (owner.post("/api/search", json={**target, "query": bad}), "query"),
        (
            owner.post(
                "/api/search/export", json={**target, "query": bad, "format": "csv"}
            ),
            "query",
        ),
        (
            submit(owner, "collocations", {**target, "node": bad}),
            "search.definition.query",
        ),
        (
            submit(owner, "breakdown", {**target, "query": bad}),
            "search.definition.query",
        ),
        (
            submit(
                owner, "distribution", {**target, "query": bad, "field": "position"}
            ),
            "search.definition.query",
        ),
        (
            submit(owner, "compare", {"items": [{**good, "query": bad}, good]}),
            "items.0.search.definition.query",
        ),
        (
            submit(owner, "compare", {"items": [good, {**good, "query": bad}]}),
            "items.1.search.definition.query",
        ),
        (
            submit(owner, "tidy_export", {**target, "queries": [bad]}),
            "searches.0.definition.query",
        ),
    ):
        message = error(r, 422, "QUERY_NOT_WORD")
        assert message.startswith("第 5 个字符："), field
        assert r.json()["error"]["details"] == {"field": field, **want}
    r = owner.post(
        "/api/search",
        json={
            "scope": scope(parallel),
            "query": "energy",
            "aligned": {"op": "+", "query": bad},
        },
    )
    assert error(r, 422, "QUERY_NOT_WORD").startswith("译文条件第 5 个字符：")
    assert r.json()["error"]["details"] == {"field": "aligned.query", **want}
    # punctuation is no word, so its part of speech names nothing to count
    r = submit(owner, "frequency", {**target, "pos": "PUNCT"})
    assert error(r, 422, "VALIDATION_ERROR") == query.NOT_WORD


def head(client, c, query, **kw):
    """The head line of a search exported as csv."""
    r = client.post(
        "/api/search/export",
        json={"scope": scope(c), "query": query, "format": "csv", **kw},
    )
    assert r.status_code == 200, r.text
    drain()
    job = client.get(f"/api/jobs/{r.json()['id']}").json()
    assert job["state"] == "succeeded", job
    data = client.get(f"/api/jobs/{job['id']}/download").content.decode("utf-8-sig")
    return next(csv.reader(io.StringIO(data)))[0]


def test_a_file_says_its_context(owner, two, parallel):
    """§5.2: ten words on each side, the whole sentence of a parallel corpus."""
    assert "语境：10 个词" in head(owner, two, "policy")
    assert "语境：整句" in head(owner, parallel, "energy")


def test_conditions_are_applied_or_refused(owner, project, parallel):
    """The table of §十: what a use of a query does not take is answered with 422, never left out silently."""
    target = {"scope": scope(parallel), "query": "energy"}
    conditions = {
        "match": "substring",
        "no_cross": True,
        "script_variants": True,
        "aligned": {"op": "+", "query": "能源"},
        "layers": {},
        "collocate": {"word": "security", "window_left": 5, "window_right": 5},
    }
    layer = {
        "name": "抽样",
        "label_set_id": label_set(owner, "learner-errors")["id"],
    }
    sample = {"n": 5, "seed": 1, "layer": layer}

    def stat(method):
        def post(extra):
            d = {**target, "query": "能源" if "match" in extra else "energy", **extra}
            search = {"definition": d}
            body = {"search": search}
            if method == "compare":
                body = {
                    "items": [
                        {"label": "一", "search": search},
                        {"label": "二", "search": {"definition": target}},
                    ]
                }
            if method == "tidy_export":
                body = {"scope": scope(parallel), "searches": [search]}
            return submit(owner, method, body)

        return post

    uses = (
        (
            lambda extra: owner.post(
                f"/api/projects/{project['id']}/samples",
                json={
                    **sample,
                    "search": {
                        "definition": {
                            **target,
                            "query": "能源" if "match" in extra else "energy",
                            **extra,
                        }
                    },
                },
            ),
            set(conditions),
        ),
        *(
            (stat(m), set(conditions))
            for m in (
                "distribution",
                "breakdown",
                "translations",
                "collocations",
                "compare",
                "tidy_export",
            )
        ),
    )
    for n, (post, taken) in enumerate(uses):
        for name, value in conditions.items():
            r = post({name: value})
            if name in taken:
                assert r.status_code == 200, (n, name, r.text)
            else:
                message = error(r, 422, "VALIDATION_ERROR")
                assert name in message, (n, name, message)


BREAKS = "One well-known.\n\nThree four 5 , six.\nSeven."


def test_a_shown_context_leads_back_to_the_text(owner, project):
    """§5.2: every run of line ends is shown as one space; text_map says where in the document each stretch begins,
    and the tokens inside the context come with their places, numbers and punctuation included."""
    from services.api.db import session
    from services.api.models import Document

    c = make_corpus(owner, project, "换行", {"a.txt": BREAKS})
    with session() as db:
        stored = Path(db.scalar(select(Document.text_path))).read_text("utf-8")
    [hit] = search(owner, c, "four", include_tokens=True)["items"]
    shown = hit["left"] + hit["match"] + hit["right"]
    assert shown == "One well-known. Three four 5 , six. Seven."
    places = [place for place, _ in hit["text_map"]]
    assert places == [0, 16, 36]
    for i, (place, start) in enumerate(hit["text_map"]):
        stretch = shown[place : places[i + 1] - 1 if i < 2 else None]
        assert stored[start : start + len(stretch)] == stretch
    forms = [t["form"] for t in hit["tokens"]]
    assert forms == ["One", "well-known.", "Three", "four", "5", ",", "six.", "Seven."]
    for t in hit["tokens"]:
        assert set(t) == {"start_cp", "end_cp", "form", "pos"}
        assert stored[t["start_cp"] : t["end_cp"]] == t["form"]
    # a narrow context: a token that begins before it is left out
    narrow = {"unit": "word", "size": 2}
    [hit] = search(owner, c, "four", include_tokens=True, context=narrow)["items"]
    columns = hit["left"], hit["match"], hit["right"]
    assert columns == ("known. Three ", "four 5 , ", "six. ")
    known, three, seven = map(stored.index, ("known", "Three", "Seven"))
    assert hit["text_map"] == [[0, known], [7, three], [27, seven]]
    assert [t["form"] for t in hit["tokens"]] == forms[2:-1]
    assert "tokens" not in search(owner, c, "four")["items"][0]


def test_an_export_takes_no_page(owner, two):
    """Every hit, in a context of its own: fields that would change nothing are refused."""
    body = {"scope": scope(two), "query": "policy", "format": "csv"}
    for field, value in (
        ("page", 2),
        ("page_size", 10),
        ("include_tokens", True),
        ("context", {"unit": "sentence"}),
    ):
        r = owner.post("/api/search/export", json={**body, field: value})
        assert error(r, 422, "VALIDATION_ERROR", field)


def test_an_export_has_the_hits_of_the_search(owner, two):
    """Acceptance 14: the same rows from the finished result set of a search and from a search of its own."""
    found = search(owner, two, "policy", sort="position")
    assert found["counts"]["hits"] == 2
    body = {"scope": scope(two), "query": "policy", "sort": "position", "format": "csv"}
    files = []
    for extra in ({"search_id": found["search_id"]}, {}):
        if not extra:
            from services.api.search import searches

            searches.clear()
        r = owner.post("/api/search/export", json={**body, **extra})
        assert r.status_code == 200, r.text
        drain()
        data = owner.get(f"/api/jobs/{r.json()['id']}/download").content
        files.append(list(csv.reader(io.StringIO(data.decode("utf-8-sig"))))[2:])
    assert files[0] == files[1]
    column = files[0][0].index("命中 ID")
    ids = [row[column] for row in files[0][1:]]
    assert ids == [h["hit_id"] for h in found["items"]]


def sampled(client, project, c, query):
    labels = label_set(client, "learner-errors")["id"]
    r = client.post(
        f"/api/projects/{project['id']}/samples",
        json={
            "search": {"definition": {"scope": scope(c), "query": query}},
            "n": 5,
            "seed": 1,
            "layer": {"name": "抽样", "label_set_id": labels},
        },
    )
    assert r.status_code == 200, r.text
    return client.get(f"/api/layers/{r.json()['layer_id']}/sample-items").json()[
        "items"
    ]


def test_a_sampled_hit_shows_every_sentence_it_runs_through(
    owner, project, two, parallel
):
    """Acceptance 14."""
    [item] = sampled(owner, project, two, "plan climate")
    assert item["span"]["text"] == "plan.\nClimate"
    assert item["span"]["sentence_index"] == 0 and item["sentence_end_index"] == 1
    assert item["sentence"] == {"start_cp": 0, "end_cp": len(TWO), "text": TWO}
    [item] = [
        i for i in sampled(owner, project, two, "policy") if i["span"]["start_cp"] > 9
    ]
    second = TWO.index("Climate")
    assert item["span"]["sentence_index"] == item["sentence_end_index"] == 1
    assert item["sentence"] == {
        "start_cp": second,
        "end_cp": len(TWO),
        "text": TWO[second:],
    }
    # the translations of both sentences
    [item] = sampled(owner, project, parallel, "matters we")
    assert [x["text"] for x in item["aligned"]] == [z for _, z in PAIRS[:2]]


def test_search_includes_all_hit_sentences(owner, parallel):
    [hit] = search(owner, parallel, "matters we")["items"]
    assert (hit["sentence_index"], hit["sentence_end_index"]) == (0, 1)
    assert [a["text"] for a in hit["aligned"]] == [z for _, z in PAIRS[:2]]
    [one] = search(owner, parallel, "books")["items"]
    assert one["sentence_index"] == one["sentence_end_index"] == 2


def test_context_highlights_each_hit_sentence(owner, parallel):
    [hit] = search(owner, parallel, "matters we")["items"]
    params = {
        k: hit[k] for k in ("document_id", "sentence_index", "start_cp", "end_cp")
    }
    rows = owner.get("/api/search/context", params={**params, "after": 2}).json()[
        "sentences"
    ]
    assert [s["highlight"] for s in rows] == [[16, 25], [0, 2], None]
    hit_only = owner.get("/api/search/context", params={**params, "after": 0}).json()
    assert hit_only["sentences"] == rows[:2]
