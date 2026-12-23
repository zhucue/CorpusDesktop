"""The paged statistics (contracts/p13.md §4.1–4.7, §五, §六, §9.3; contracts/p15.md §六) through the api and worker:
parameters, rows, stop lists, the BE06 reference, empty input, pages and exports, an index replaced while a job
reads it, cancelling."""

import csv
import io
import json
import uuid
from datetime import datetime

import pytest
from openpyxl import load_workbook
from sqlalchemy import select

from engine import antconc
from tests.api.conftest import drain, upload
from tests.api.stat_inputs import stat_body
from tests.engine import hit_inputs

A1 = "The cat sat. The CAT ran 42 times!"
A2 = "A dog and a cat."
B1 = "Dogs bark. A dog barks at the moon."
B2 = "The moon and the sun."
NUMBERS = "2024-25 (4) 3.5% …"


def words_of(*texts):
    return antconc.WordList.from_words(
        {i: antconc.words(t) for i, t in enumerate(texts)}
    )


def make_corpus(client, project, name, files, language="en"):
    r = client.post(
        f"/api/projects/{project['id']}/corpora",
        json={"name": name, "language": language},
    )
    assert r.status_code == 200, r.text
    c = r.json()
    for fname, text in files.items():
        r = upload(client, c["id"], {fname: text})
        assert r.status_code == 200, r.text
    drain()
    c = client.get(f"/api/corpora/{c['id']}").json()
    assert c["status"] == "ready", c
    return c


@pytest.fixture
def ca(owner, project):
    return make_corpus(owner, project, "语料甲", {"a1.txt": A1, "a2.txt": A2})


@pytest.fixture
def cb(owner, project):
    return make_corpus(owner, project, "语料乙", {"b1.txt": B1, "b2.txt": B2})


def submit(client, method, body):
    return client.post(f"/api/stats/{method}", json=stat_body(method, body))


def job_of(client, r):
    assert r.status_code == 200, r.text
    drain()
    return client.get(f"/api/jobs/{r.json()['id']}").json()


def run_stat(client, method, body):
    """The result with every stored row (AntConc results: hidden rows included; all fit one page here)."""
    job = job_of(client, submit(client, method, body))
    assert job["state"] == "succeeded", (job["kind"], job.get("error"))
    stat_id = job["result"]["stat_id"]
    return client.get(f"/api/stats/{stat_id}", params={"show_hidden": "true"}).json()


def error(r, status, code, text=None):
    assert r.status_code == status, r.text
    body = r.json()["error"]
    assert body["code"] == code, r.text
    if text is not None:
        assert text in body["message"], body["message"]
    return body["message"]


def job_params(job_id):
    from services.api.db import session
    from services.api.models import Job

    with session() as db:
        return db.get(Job, uuid.UUID(job_id)).params


def set_corpus(corpus_id, **values):
    from services.api.db import transaction
    from services.api.models import Corpus

    with transaction() as db:
        c = db.get(Corpus, uuid.UUID(corpus_id))
        for k, v in values.items():
            setattr(c, k, v)


def add_job(kind, params, owner_id, project_id=None, state="queued"):
    from services.api.db import transaction
    from services.api.models import Job

    with transaction() as db:
        job = Job(
            kind=kind,
            params=params,
            owner_id=owner_id and uuid.UUID(owner_id),
            project_id=project_id and uuid.UUID(project_id),
            state=state,
        )
        db.add(job)
    return str(job.id)


def scope(c):
    return {"corpus_id": c["id"]}


def rebuild(client, c):
    """Re-index a corpus after its annotations changed: the same words, another index version."""
    from services.api.db import transaction
    from services.api.models import Document, Sentence, Token

    def version():
        return client.get(f"/api/corpora/{c['id']}").json()["index_version"]

    before = version()
    with transaction() as db:
        stmt = select(Token).join(Sentence).join(Document)
        for t in db.scalars(stmt.where(Document.corpus_id == uuid.UUID(c["id"]))):
            t.lemma = f"{t.lemma or t.form}x"
    client.post(f"/api/corpora/{c['id']}/reindex")
    drain()
    assert version() != before


def without_words(client, project, name):
    """Scope of a document holding only numbers, in a corpus that has words elsewhere."""
    c = make_corpus(client, project, name, {"n.txt": NUMBERS, "w.txt": "some words"})
    docs = client.get(f"/api/corpora/{c['id']}/documents").json()["items"]
    [n] = [d["id"] for d in docs if d["title"] == "n"]
    url = f"/api/corpora/{c['id']}/documents/{n}"
    r = client.patch(url, json={"set": {"part": "n"}, "base": {"part": None}})
    assert r.status_code == 200, r.text
    drain()
    return {"corpus_id": c["id"], "filter": {"part": "n"}}


def test_editor_cannot_rebuild_builtin_corpus(owner, member, ca):
    set_corpus(ca["id"], project_id=None)
    editor = member("editor")
    assert editor.post(f"/api/corpora/{ca['id']}/reindex").status_code == 403


# ---------------------------------------------------------------- results


LISTED = {"min_freq": 1, "min_range": 1, "case_sensitive": False, "stoplist": None}


def test_parameters_default_to_what_antconc_does(owner, project, ca, cb):
    """contracts/p15.md §6.2; the job keeps every parameter."""

    def params(method, body):
        r = submit(owner, method, body)
        assert r.status_code == 200, r.text
        p = job_params(r.json()["id"])
        assert "profile" not in p and "exclude_punct" not in p and "top" not in p
        return p

    def holds(p, **want):
        if "search" in p:
            assert "case_sensitive" not in p
            p = {**p, "case_sensitive": p["search"]["definition"]["case_sensitive"]}
        assert {k: p[k] for k in want} == want

    at = {"scope": scope(ca)}
    spread = {"dispersion": False, "parts": "document"}
    holds(params("frequency", at), unit="word", pos=None, **spread, **LISTED)
    p = params("keywords", {"target": scope(ca), "reference": scope(cb)})
    holds(p, unit="word", likelihood="ll4", threshold="p05_bonf", effect="dice")
    holds(p, show_negative=False, items=None, **LISTED)
    p = params("ngrams", at)
    holds(p, n=2, unit="word", pos_pattern=None, contains=None, **LISTED)
    p = params("collocations", {**at, "node": "cat"})
    holds(p, window_left=5, window_right=5, unit="word", pos=None, effect="mi")
    holds(p, likelihood="ll4", threshold="p05_bonf", **LISTED)
    p = params("breakdown", {**at, "query": "cat"})
    holds(p, by="word", min_freq=1, min_range=1, case_sensitive=False)
    drain()


def test_parameters_a_statistic_does_not_have_are_refused(owner, project, ca, cb):
    """contracts/p15.md §6.1: nothing is dropped in silence."""
    at = {"scope": scope(ca)}
    bodies = {
        "frequency": at,
        "keywords": {"target": scope(ca), "reference": scope(cb)},
        "ngrams": at,
        "collocations": {**at, "node": "cat"},
        "breakdown": {**at, "query": "cat"},
        "distribution": {**at, "field": "position"},
        "translations": {**at, "query": "cat"},
        "text_metrics": at,
        "vocab_profile": {**at, "list_id": str(uuid.uuid4())},
        "compare": {"items": [{**at, "query": q, "label": q} for q in ("cat", "dog")]},
        "word_sketch": {**at, "lemma": "cat"},
        "sketch_diff": {**at, "lemma_a": "cat", "lemma_b": "dog"},
        "tidy_export": {**at, "queries": ["cat"]},
    }
    bodies["distribution"]["query"] = "cat"
    bodies = {m: stat_body(m, b) for m, b in bodies.items()}
    gone = [
        ("profile", "antconc"),
        ("profile", "platform"),
        ("exclude_punct", True),
        ("match", "exact"),
        ("no_cross", True),
        ("script_variants", True),
    ]
    for method, body in bodies.items():
        for name, value in gone:
            r = submit(owner, method, {**body, name: value})
            error(r, 422, "VALIDATION_ERROR", name)
    for method in ("frequency", "keywords", "ngrams", "collocations", "breakdown"):
        error(
            submit(owner, method, {**bodies[method], "top": 50}),
            422,
            "VALIDATION_ERROR",
        )
    for method, name, value in (
        ("keywords", "measure", "ll"),
        ("keywords", "direction", "positive"),
        ("keywords", "pos", "NOUN"),
        ("keywords", "layers", {}),
        ("ngrams", "layers", {}),
        ("collocations", "window", 5),
        ("collocations", "measure", "mi"),
        ("collocations", "measures", ["mi"]),
        ("collocations", "layers", {}),
        ("compare", "layers", {}),
        ("tidy_export", "layers", {}),
        ("breakdown", "stoplist_id", str(uuid.uuid4())),
    ):
        r = submit(owner, method, {**bodies[method], name: value})
        error(r, 422, "VALIDATION_ERROR", name)


def test_options_without_an_effect_are_refused(owner, project, ca, cb):
    s = owner.post(
        f"/api/projects/{project['id']}/stoplists", json={"name": "表", "words": "a"}
    ).json()
    at = {"scope": scope(ca)}
    node, keys = {**at, "node": "cat"}, {"target": scope(ca), "reference": scope(cb)}
    for method, body, text in (
        ("frequency", {**at, "unit": "pos", "case_sensitive": True}, "区分大小写"),
        ("frequency", {**at, "unit": "pos", "stoplist_id": s["id"]}, "停用词表"),
        ("frequency", {**at, "unit": "span_label", "pos": "NOUN"}, "词性条件"),
        ("frequency", {**at, "parts": "segments"}, "离散度"),
        ("ngrams", {**at, "contains": "the cat"}, "须为一个词"),
        ("ngrams", {**at, "pos_pattern": ["NOUN"]}, "长度须等于 n"),
        ("keywords", {**keys, "items": ["cat", "42"]}, "须为一个词"),
        (
            "collocations",
            {**node, "window_left": 0, "window_right": 0},
            "左右窗口不能都为 0",
        ),
        ("collocations", {**node, "window_left": 11}, None),
        ("keywords", {**keys, "reference": scope(ca)}, "参照与目标相同"),
        # an empty filter restricts nothing
        (
            "keywords",
            {**keys, "reference": {**scope(ca), "filter": {}}},
            "参照与目标相同",
        ),
    ):
        error(submit(owner, method, body), 422, "VALIDATION_ERROR", text)
    assert (
        submit(
            owner,
            "breakdown",
            {**at, "query": "cat", "by": "pos", "case_sensitive": True},
        ).status_code
        == 200
    )
    for wl, wr in ((0, 3), (3, 0)):
        r = submit(
            owner, "collocations", {**node, "window_left": wl, "window_right": wr}
        )
        assert r.status_code == 200
    r = submit(owner, "breakdown", {**at, "query": "cat", "by": "meta:missing"})
    error(r, 422, "INVALID_FIELD")
    drain()


def test_query_errors_name_the_field_and_the_place(owner, project, ca):
    """contracts/p15.md §5.3: conditions and attributes are read; what is no word is refused."""
    fields = (("collocations", "node"), ("breakdown", "query"))
    for good in ("cat/NOUN", "{pos=NOUN}", "cat +dog", "cat $2 dog"):
        for method, field in fields:
            r = submit(owner, method, {"scope": scope(ca), field: good})
            assert r.status_code == 200, good
    drain()
    for bad, code in (
        ("{cat}", "QUERY_INVALID"),
        ('[pos="NOUN"]', "QUERY_INVALID"),
        ("[cat,dog]", "INVALID_LAYER"),
        ("c+t", "QUERY_NOT_WORD"),
        (r"cat\.", "QUERY_NOT_WORD"),
        ("cat#", "QUERY_NOT_WORD"),
        ('"unclosed', "QUERY_INVALID"),
        ("a||b", "QUERY_INVALID"),
    ):
        for method, field in fields:
            r = submit(owner, method, {"scope": scope(ca), field: bad})
            error(r, 422, code)
            if code != "INVALID_LAYER":
                details = r.json()["error"]["details"]
                assert (
                    details["field"] == "search.definition.query"
                    and details["position"] >= 0
                ), bad


# ---------------------------------------------------------------- frequency


def test_frequency_rows_totals_and_snapshot(owner, member, project, ca):
    stat = run_stat(owner, "frequency", {"scope": scope(ca)})
    rows = stat["rows"]
    assert [(r["key"], r["values"]["freq"], r["values"]["rank"]) for r in rows] == [
        ("cat", 3, 1),
        ("a", 2, 2),
        ("the", 2, 2),
        ("and", 1, 4),
        ("dog", 1, 4),
        ("ran", 1, 4),
        ("sat", 1, 4),
        ("times", 1, 4),
    ]
    the = rows[2]
    assert the["values"]["item"] == "The"  # the most frequent spelling
    assert the["search"]["query"] == "the" and "search_profile" not in the
    assert the["search"]["scope"] == scope(ca)
    assert the["values"]["per_million"] == pytest.approx(2 / 12 * 1e6)
    assert the["values"]["norm_range"] == pytest.approx(0.5)
    t = stat["totals"]
    assert (t["tokens"], t["types"], t["docs"]) == (12, 8, 2)
    assert t["ttr"] == pytest.approx(8 / 12)
    assert (t["rows_total"], t["hidden"], t["rows_visible"], t["truncated"]) == (
        8,
        0,
        8,
        False,
    )
    snap = stat["params"]["snapshot"]["target"]
    assert snap["corpus_id"] == ca["id"] and snap["name"] == "语料甲"
    assert snap["index_version"] == ca["index_version"] == stat["index_version"]
    assert "antconc_version" not in snap
    # min_range
    stat = run_stat(owner, "frequency", {"scope": scope(ca), "min_range": 2})
    assert [r["key"] for r in stat["rows"]] == ["cat"]
    assert stat["totals"]["types"] == 8
    # a viewer computes too
    viewer = member("viewer")
    stat = run_stat(viewer, "frequency", {"scope": scope(ca)})
    assert stat["totals"]["tokens"] == 12


def test_frequency_of_a_filtered_scope_and_subcorpus(owner, project):
    c = owner.post(
        f"/api/projects/{project['id']}/corpora",
        json={"name": "分组", "language": "en"},
    ).json()
    upload(owner, c["id"], {"a.txt": A1}, metadata=json.dumps({"part": "x"}))
    upload(owner, c["id"], {"b.txt": A2}, metadata=json.dumps({"part": "y"}))
    drain()
    flt = {"corpus_id": c["id"], "filter": {"part": "y"}}
    stat = run_stat(owner, "frequency", {"scope": flt})
    assert (stat["totals"]["tokens"], stat["totals"]["docs"]) == (5, 1)
    assert stat["params"]["snapshot"]["target"]["filter"] == {"part": "y"}
    sub = owner.post(
        f"/api/projects/{project['id']}/subcorpora",
        json={"name": "x 组", "corpus_id": c["id"], "filter": {"part": "x"}},
    ).json()
    stat = run_stat(owner, "frequency", {"scope": {"subcorpus_id": sub["id"]}})
    assert (stat["totals"]["tokens"], stat["totals"]["docs"]) == (7, 1)
    snap = stat["params"]["snapshot"]["target"]
    assert snap["subcorpus_id"] == sub["id"] and snap["subcorpus_filter"] == {
        "part": "x"
    }


def test_empty_frequency_and_keywords(owner, project, ca):
    empty = without_words(owner, project, "数字")
    stat = run_stat(owner, "frequency", {"scope": empty})
    assert stat["rows"] == []
    t = stat["totals"]
    assert (t["tokens"], t["types"], t["ttr"], t["docs"]) == (0, 0, None, 1)
    job = job_of(
        owner,
        submit(
            owner,
            "keywords",
            {"target": empty, "reference": scope(ca)},
        ),
    )
    assert job["state"] == "failed" and job["error"]["code"] == "EMPTY_WORDS"
    assert job["error"]["message"] == "目标「数字」中没有可计数的词"
    job = job_of(
        owner,
        submit(
            owner,
            "keywords",
            {"target": scope(ca), "reference": empty},
        ),
    )
    assert job["error"]["code"] == "EMPTY_WORDS"
    assert job["error"]["message"].startswith("参照「数字」")


def test_export_visible_rows(owner, project, ca):
    s = owner.post(
        f"/api/projects/{project['id']}/stoplists",
        json={"name": "虚词", "words": "the and"},
    ).json()
    stat = run_stat(
        owner,
        "frequency",
        {"scope": scope(ca), "stoplist_id": s["id"]},
    )
    assert stat["totals"]["hidden"] == 2 and stat["totals"]["rows_visible"] == 6
    assert [r["values"]["rank"] for r in stat["rows"] if not r["hidden"]] == [
        1,
        2,
        4,
        4,
        4,
        4,
    ]
    r = owner.post(f"/api/stats/{stat['id']}/export", json={"format": "csv"})
    drain()
    text = owner.get(f"/api/jobs/{r.json()['id']}/download").content.decode("utf-8-sig")
    lines = list(csv.reader(io.StringIO(text)))
    head = [line[0] for line in lines if len(line) == 1]
    assert head[:3] == [
        "统计：频次（单位 词形；最低频次 1；最低文档数 1；区分大小写：否）",
        "范围：语料甲，2 篇，12 词（不含标点和数字），8 种，TTR 66.67%",
        "停用词表「虚词」隐藏 2 项，总词数不变",
    ]
    assert head[3].startswith(f"索引版本：{ca['index_version']}；计算时间：")
    computed = datetime.fromisoformat(stat["created_at"]).astimezone()
    assert head[3].endswith(f"计算时间：{computed:%Y-%m-%d %H:%M}")
    table = lines[lines.index([c["label"] for c in stat["columns"]]) :]
    keys = [row[1] for row in table[1:]]
    assert keys == ["cat", "a", "dog", "ran", "sat", "times"]
    assert table[1][0] == "1" and table[2][0] == "2" and table[3][0] == "4"
    pm = table[1][4]
    assert pm == f"{3 / 12 * 1e6:.3f}" and table[1][5] == "1.000"

    r = owner.post(f"/api/stats/{stat['id']}/export", json={"format": "xlsx"})
    drain()
    wb = load_workbook(
        io.BytesIO(owner.get(f"/api/jobs/{r.json()['id']}/download").content)
    )
    ws = wb.active
    rows = list(ws.iter_rows())
    assert rows[3][0].value == head[3]
    title = next(
        i for i, row in enumerate(rows) if row[0].value == stat["columns"][0]["label"]
    )
    assert all(c.font.name == "宋体" and c.font.bold for c in rows[title])
    assert all(c.fill.fill_type is None for row in rows for c in row)
    first = rows[title + 1]
    assert (
        first[4].value == pytest.approx(3 / 12 * 1e6)
        and first[4].number_format == "0.000"
    )
    assert len(rows) - title - 1 == 6


def test_row_limit(owner, project, monkeypatch):
    monkeypatch.setattr(antconc, "ROW_LIMIT", 3)
    c = make_corpus(owner, project, "多词", {"m.txt": "a a a b b c d e"})
    stat = run_stat(owner, "frequency", {"scope": scope(c)})
    t = stat["totals"]
    assert len(stat["rows"]) == 3 and stat["row_count"] == 5
    assert (t["truncated"], t["rows_total"], t["truncated_at"]) == (
        True,
        5,
        {"freq": 1, "key": "c"},
    )
    r = owner.post(f"/api/stats/{stat['id']}/export", json={"format": "csv"})
    drain()
    text = owner.get(f"/api/jobs/{r.json()['id']}/download").content.decode("utf-8-sig")
    assert "结果共 5 行，只保存并导出前 3 行" in text


# ---------------------------------------------------------------- keywords


def test_keywords_between_corpora(owner, project, ca, cb):
    body = {
        "target": scope(ca),
        "reference": scope(cb),
        "threshold": "all",
    }
    stat = run_stat(owner, "keywords", body)
    expected = antconc.keywords(words_of(A1, A2), words_of(B1, B2), threshold="all")
    assert [r["key"] for r in stat["rows"]] == [r["key"] for r in expected.rows]
    for got, want in zip(stat["rows"], expected.rows):
        for k, v in want["values"].items():
            assert got["values"][k] == (
                pytest.approx(v) if isinstance(v, float) else v
            ), k
    t = stat["totals"]
    assert (t["target_tokens"], t["ref_tokens"], t["target_docs"], t["ref_docs"]) == (
        12,
        13,
        2,
        2,
    )
    assert (
        t["m"] == expected.totals["m"]
        and t["critical"] is None
        and t["negative"] is False
    )
    assert stat["params"]["reference"]["name"] == "语料乙"
    snap = stat["params"]["snapshot"]
    assert snap["reference"]["index_version"] == cb["index_version"]
    neg = run_stat(
        owner, "keywords", {**body, "show_negative": True, "effect": "log_ratio"}
    )
    assert neg["totals"]["negative"] is True
    assert all(r["values"]["effect"] < 0 for r in neg["rows"])
    # the reference may not be the target
    error(
        submit(owner, "keywords", {**body, "reference": scope(ca)}),
        422,
        "VALIDATION_ERROR",
    )


@pytest.fixture
def small_be06(monkeypatch):
    from services.api import reference_wordlists

    for k, v in {"tokens": 10, "types": 3, "files": 4}.items():
        monkeypatch.setitem(reference_wordlists.BE06, k, v)
    return "type_lc\tfreq\trange\ncat\t5\t3\n,\t3\t2\nthe\t2\t1\n"


def import_be06(client, text, files=4):
    return client.post(
        "/api/admin/reference-wordlists/be06",
        files={"file": ("wordlist_lc.tsv", text.encode(), "text/tab-separated-values")},
        data={"files": str(files)},
    )


def test_be06_reference(owner, project, ca, make_user, small_be06):
    listed = owner.get("/api/stats/reference-wordlists").json()
    assert [(w["id"], w["status"]) for w in listed] == [("be06", "not_imported")]
    be06 = {"wordlist": "be06"}
    body = {"target": scope(ca), "reference": be06}
    error(submit(owner, "keywords", body), 409, "BE06_NOT_READY", "尚未导入")

    assert import_be06(owner, small_be06).status_code == 403
    admin = make_user("admin@example.edu", admin=True)
    message = error(
        import_be06(admin, small_be06.replace("cat\t5", "cat\t6")),
        422,
        "WORDLIST_MISMATCH",
    )
    assert "总词数 11（应为 10）" in message
    listed = owner.get("/api/stats/reference-wordlists").json()[0]
    assert listed["status"] == "error" and "总词数" in listed["error"]
    r = import_be06(admin, small_be06)
    assert r.status_code == 200 and r.json()["status"] == "ready"
    version = r.json()["version"]
    # a later bad import keeps the usable list
    error(import_be06(admin, small_be06, files=5), 422, "WORDLIST_MISMATCH")
    listed = owner.get("/api/stats/reference-wordlists").json()[0]
    assert listed["status"] == "ready" and listed["version"] == version

    stat = run_stat(owner, "keywords", {**body, "threshold": "all"})
    t = stat["totals"]
    assert (t["ref_tokens"], t["ref_docs"]) == (10, 4)
    expected = antconc.keywords(
        words_of(A1, A2),
        antconc.WordList({"cat": [5, 3], ",": [3, 2], "the": [2, 1]}, 10, 4),
        threshold="all",
    )
    assert [(r["key"], r["values"]["ref_freq"]) for r in stat["rows"]] == [
        (r["key"], r["values"]["ref_freq"]) for r in expected.rows
    ]
    assert stat["params"]["reference"] == {"wordlist": "be06", "name": "BE06"}
    assert stat["params"]["snapshot"]["reference"] == {
        "wordlist": "be06",
        "name": "BE06",
        "version": version,
    }

    # a list of word forms, and only as a reference
    for extra in ({"unit": "lemma"}, {"case_sensitive": True}):
        r = submit(owner, "keywords", {**body, **extra})
        assert r.status_code == 422
        assert r.json()["error"] == {
            "code": "VALIDATION_ERROR",
            "message": "BE06 只有词形，不能按词元统计或区分大小写",
        }
    for method, b in (
        ("keywords", {"target": be06, "reference": scope(ca)}),
        ("frequency", {"scope": be06}),
        ("ngrams", {"scope": be06}),
    ):
        error(
            submit(owner, method, b),
            422,
            "WORDLIST_REFERENCE_ONLY",
            "BE06 只能作关键词的参照",
        )
    error(
        owner.post("/api/search", json={"scope": be06, "query": "cat"}),
        422,
        "WORDLIST_REFERENCE_ONLY",
    )
    # no download: the list view carries counts only, the import route takes no reads
    listed = owner.get("/api/stats/reference-wordlists").json()[0]
    assert not {"words", "entries", "rows", "file"} & set(listed)
    for path in (
        "/api/admin/reference-wordlists/be06",
        "/api/stats/reference-wordlists/be06",
        "/api/stats/reference-wordlists/be06/download",
    ):
        assert admin.get(path).status_code in (404, 405, 422), path


# ---------------------------------------------------------------- stop lists


def test_stoplist_crud_and_permissions(owner, member, project, make_user):
    base = f"/api/projects/{project['id']}/stoplists"
    editor, viewer, annotator = member("editor"), member("viewer"), member("annotator")
    r = editor.post(
        base, json={"name": "环保署 57 词", "words": "The, the，a\tand\n\n of  "}
    )
    assert r.status_code == 200, r.text
    s = r.json()
    assert (s["words"], s["count"]) == (["the", "a", "and", "of"], 4)
    for reader in (viewer, annotator, owner):
        items = reader.get(base).json()["items"]
        assert [
            (i["name"], i["count"], i["updated_by"]["display_name"]) for i in items
        ] == [("环保署 57 词", 4, "editor")]
        assert reader.get(f"/api/stoplists/{s['id']}").json()["words"] == s["words"]
        d = reader.get(f"/api/stoplists/{s['id']}/download")
        assert d.status_code == 200 and d.text == "the\na\nand\nof\n"
        assert d.headers["content-type"].startswith("text/plain")
    for client in (viewer, annotator):
        assert client.post(base, json={"name": "x", "words": "a"}).status_code == 403
        assert (
            client.patch(f"/api/stoplists/{s['id']}", json={"name": "y"}).status_code
            == 403
        )
        assert client.delete(f"/api/stoplists/{s['id']}").status_code == 403
    outsider = make_user("outsider@example.edu")
    assert outsider.get(f"/api/stoplists/{s['id']}").status_code == 404
    assert outsider.get(base).status_code == 404

    error(
        owner.post(base, json={"name": "环保署 57 词", "words": "x"}),
        409,
        "STOPLIST_NAME_TAKEN",
    )
    error(
        owner.post(base, json={"name": "空", "words": " ,，\n\t"}),
        422,
        "STOPLIST_EMPTY",
    )
    many = "\n".join(f"w{i}" for i in range(10_001))
    error(
        owner.post(base, json={"name": "多", "words": many}),
        413,
        "STOPLIST_TOO_LARGE",
        "10,000",
    )
    error(
        owner.post(base, json={"name": "长", "words": "a" * 101}),
        422,
        "VALIDATION_ERROR",
    )
    assert owner.post(base, json={"name": "n" * 61, "words": "a"}).status_code == 422

    def send(name, filename, raw):
        return owner.post(
            base, data={"name": name}, files={"file": (filename, raw, "text/plain")}
        )

    r = send("文件", "stop.txt", "﻿The\nOf\n".encode())
    assert r.status_code == 200 and r.json()["words"] == ["the", "of"]
    error(send("编码", "gbk.txt", "停用".encode("gbk")), 422, "STOPLIST_ENCODING")
    error(send("类型", "stop.docx", b"a"), 422, "VALIDATION_ERROR")
    error(
        send("大", "big.txt", b"a\n" * (600 * 1024)), 413, "STOPLIST_TOO_LARGE", "1 MB"
    )

    r = editor.patch(f"/api/stoplists/{s['id']}", json={"name": "文件"})
    error(r, 409, "STOPLIST_NAME_TAKEN")
    r = editor.patch(f"/api/stoplists/{s['id']}", json={"name": "改名", "words": "x y"})
    assert (r.json()["name"], r.json()["words"]) == ("改名", ["x", "y"])
    assert editor.delete(f"/api/stoplists/{s['id']}").status_code == 204
    assert owner.get(f"/api/stoplists/{s['id']}").status_code == 404


def test_stoplists_agent_reads_only(owner, project):
    from fastapi.testclient import TestClient

    from services.api.main import app

    base = f"/api/projects/{project['id']}/stoplists"
    s = owner.post(base, json={"name": "表", "words": "a"}).json()
    token = owner.post("/api/auth/agent-token", json={"project_id": project["id"]})
    agent = TestClient(
        app, headers={"Authorization": f"Bearer {token.json()['token']}"}
    )
    assert agent.get(base).status_code == 200
    assert agent.get(f"/api/stoplists/{s['id']}/download").status_code == 200
    assert agent.post(base, json={"name": "新", "words": "b"}).status_code == 403
    assert agent.delete(f"/api/stoplists/{s['id']}").status_code == 403


def test_stoplist_snapshot_and_other_projects(owner, project, ca, cb):
    base = f"/api/projects/{project['id']}/stoplists"
    s = owner.post(base, json={"name": "虚词", "words": "the and a"}).json()
    stat = run_stat(
        owner,
        "keywords",
        {
            "target": scope(ca),
            "reference": scope(cb),
            "threshold": "all",
            "stoplist_id": s["id"],
        },
    )
    plain = run_stat(
        owner,
        "keywords",
        {
            "target": scope(ca),
            "reference": scope(cb),
            "threshold": "all",
        },
    )
    # hidden rows only: same rows, ranks, values and m
    assert [r["key"] for r in stat["rows"]] == [r["key"] for r in plain["rows"]]
    assert [r["values"] for r in stat["rows"]] == [r["values"] for r in plain["rows"]]
    assert stat["totals"]["m"] == plain["totals"]["m"]
    hidden = [r["key"] for r in stat["rows"] if r["hidden"]]
    assert hidden and set(hidden) <= {"the", "and", "a"}
    assert stat["totals"]["hidden"] == len(hidden)
    snap = {"id": s["id"], "name": "虚词", "words": ["the", "and", "a"], "count": 3}
    assert stat["params"]["stoplist"] == snap
    owner.patch(f"/api/stoplists/{s['id']}", json={"name": "改了", "words": "cat"})
    owner.delete(f"/api/stoplists/{s['id']}")
    again = owner.get(f"/api/stats/{stat['id']}", params={"show_hidden": "true"}).json()
    assert again["params"]["stoplist"] == snap
    assert [r["hidden"] for r in again["rows"]] == [r["hidden"] for r in stat["rows"]]

    other = owner.post("/api/projects", json={"name": "另一个"}).json()
    theirs = owner.post(
        f"/api/projects/{other['id']}/stoplists", json={"name": "别处", "words": "a"}
    ).json()
    r = submit(
        owner,
        "frequency",
        {"scope": scope(ca), "stoplist_id": theirs["id"]},
    )
    assert r.status_code == 404
    r = submit(owner, "frequency", {"scope": scope(ca), "stoplist_id": theirs["id"]})
    assert r.status_code == 404


# ---------------------------------------------------------------- the real CWB index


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


def test_real_index_frequency_and_keywords(real, owner, project):
    a = make_corpus(owner, project, "甲", {"a1.txt": A1, "a2.txt": A2})
    b = make_corpus(owner, project, "乙", {"b1.txt": B1, "b2.txt": B2})
    zh = make_corpus(
        owner, project, "中文", {"z.txt": "我们 研究 语言。\n他们 研究 文化"}, "zh"
    )
    freq = run_stat(owner, "frequency", {"scope": scope(a)})
    want = antconc.frequency(words_of(A1, A2))
    assert [(r["key"], r["values"]) for r in freq["rows"]] == [
        (r["key"], r["values"]) for r in want.rows
    ]
    assert freq["totals"] == want.totals
    kw = run_stat(
        owner,
        "keywords",
        {
            "target": scope(a),
            "reference": scope(b),
            "threshold": "all",
        },
    )
    expected = antconc.keywords(words_of(A1, A2), words_of(B1, B2), threshold="all")
    assert [r["key"] for r in kw["rows"]] == [r["key"] for r in expected.rows]
    # Chinese: words within the platform tokens (here whitespace tokens)
    z = run_stat(owner, "frequency", {"scope": scope(zh)})
    assert [(r["key"], r["values"]["freq"]) for r in z["rows"]][:1] == [("研究", 2)]
    assert z["totals"]["tokens"] == 6


# ---------------------------------------------------------------- fixes after the first review


def test_result_pages(owner, project, monkeypatch):
    words = " ".join(f"w{chr(97 + i // 26)}{chr(97 + i % 26)}" for i in range(250))
    c = make_corpus(owner, project, "多词种", {"m.txt": words})
    s = owner.post(
        f"/api/projects/{project['id']}/stoplists",
        json={"name": "前两个", "words": "waa wab"},
    ).json()
    job = job_of(
        owner,
        submit(
            owner,
            "frequency",
            {"scope": scope(c), "stoplist_id": s["id"]},
        ),
    )
    url = f"/api/stats/{job['result']['stat_id']}"
    first = owner.get(url).json()
    t = first["totals"]
    assert (t["rows_total"], t["hidden"], t["rows_visible"]) == (250, 2, 248)
    assert first["paging"] == {
        "page": 1,
        "page_size": 100,
        "total": 248,
        "show_hidden": False,
    }
    assert len(first["rows"]) == 100 and first["rows"][0]["key"] == "wac"
    last = owner.get(url, params={"page": 3}).json()
    assert [r["key"] for r in last["rows"]][-1] == "wjp" and len(last["rows"]) == 48
    assert last["totals"] == t and last["params"] == first["params"]
    every = owner.get(url, params={"show_hidden": "true", "page_size": 1000}).json()
    assert len(every["rows"]) == 250 and every["paging"]["total"] == 250
    assert [r["key"] for r in every["rows"][:2]] == ["waa", "wab"]
    assert owner.get(url, params={"page": 9}).json()["rows"] == []
    for bad in ({"page_size": 1001}, {"page_size": 0}, {"page": 0}):
        assert owner.get(url, params=bad).status_code == 422
    # the export holds the whole visible result
    r = owner.post(f"{url}/export", json={"format": "csv"})
    drain()
    text = owner.get(f"/api/jobs/{r.json()['id']}/download").content.decode("utf-8-sig")
    assert len([line for line in csv.reader(io.StringIO(text)) if len(line) > 1]) == 249


def test_conllu_history(owner, ca):
    """0015: CoNLL-U documents found from the import history."""
    import importlib.util

    from services.api.db import session
    from services.api.models import Document

    spec = importlib.util.spec_from_file_location(
        "m0015", "services/api/migrations/versions/0015_antconc_profile.py"
    )
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)

    upload(owner, ca["id"], {"s.conllu": "Il va."})
    upload(owner, ca["id"], {"m.conllu": "Mixte.", "n.txt": "Texte."})
    drain()
    with session() as db:
        conllu = set(m._conllu_documents(db.connection()))
        titles = {
            d.title for d in db.scalars(select(Document).where(Document.id.in_(conllu)))
        }
    assert titles == {"s", "m"}


REAL_PARSE = __import__("engine.parsers", fromlist=["parse"]).parse
CONLLU_FR = (
    "# text = Il va au marché.\n"
    "1\tIl\til\tPRON\t_\t_\t2\tnsubj\t_\t_\n"
    "2\tva\taller\tVERB\t_\t_\t0\troot\t_\t_\n"
    "3-4\tau\t_\t_\t_\t_\t_\t_\t_\t_\n"
    "3\tà\tà\tADP\t_\t_\t5\tcase\t_\t_\n"
    "4\tle\tle\tDET\t_\t_\t5\tdet\t_\t_\n"
    "5\tmarché\tmarché\tNOUN\t_\t_\t2\tobl\t_\tSpaceAfter=No\n"
    "6\t.\t.\tPUNCT\t_\t_\t2\tpunct\t_\t_\n\n"
)


def test_real_conllu_multiword_parts(real, owner, project, monkeypatch):
    """§9.3: a French CoNLL-U sample with au = à + le: the AntConc words hold à and le."""
    from engine import parsers

    monkeypatch.setattr(parsers, "parse", REAL_PARSE)
    c = make_corpus(owner, project, "法语树库", {"fr.conllu": CONLLU_FR}, "fr")
    stat = run_stat(owner, "frequency", {"scope": scope(c)})
    assert sorted(r["key"] for r in stat["rows"]) == ["il", "le", "marché", "va", "à"]
    assert stat["totals"]["tokens"] == 5

    from services.api.db import session
    from services.api.models import Document

    with session() as db:
        settings = db.scalars(
            select(Document.import_settings).where(
                Document.corpus_id == uuid.UUID(c["id"])
            )
        ).all()
    assert settings == [{"format": "conllu"}]


# ---------------------------------------------------------------- after the independent review


def test_result_project_holds_every_scope(owner, project, ca, cb):
    """A result lives in one project: with a built-in target, the reference must belong to the project the
    result goes to (else a member of that project would read another project's corpus)."""
    other = owner.post("/api/projects", json={"name": "另一个"}).json()
    theirs = make_corpus(owner, other, "他项目", {"o.txt": B1})
    set_corpus(ca["id"], project_id=None)  # built-in target
    body = {
        "target": scope(ca),
        "reference": scope(theirs),
        "project_id": project["id"],
    }
    r = submit(owner, "keywords", body)
    error(r, 422, "VALIDATION_ERROR", "目标与参照范围须在同一课题内")
    r = submit(owner, "keywords", {**body, "project_id": other["id"]})
    assert r.status_code == 200 and r.json()["project_id"] == other["id"]
    # a named subcorpus is its project's, also on a built-in corpus
    set_corpus(cb["id"], project_id=None)
    sub = owner.post(
        f"/api/projects/{other['id']}/subcorpora",
        json={"name": "他组", "corpus_id": cb["id"], "filter": {}},
    ).json()
    r = submit(owner, "keywords", {**body, "reference": {"subcorpus_id": sub["id"]}})
    error(r, 422, "VALIDATION_ERROR", "目标与参照范围须在同一课题内")
    # compare: the first scope fixes the project, the others must be in it
    item = {"query": "cat", "label": "甲"}
    r = submit(
        owner,
        "compare",
        {
            "items": [
                {**item, "scope": scope(ca)},
                {**item, "label": "乙", "scope": scope(theirs)},
            ],
            "project_id": project["id"],
        },
    )
    error(r, 422, "VALIDATION_ERROR", "对比的范围须在同一课题内")


def test_claims_of_one_corpus_take_turns(project):
    """#2: a claim of a corpus's build waits for another worker's open claim of the same corpus, then leaves its
    job queued (the open claim's running state was not committed when its query ran)."""
    import threading

    from services.worker import main

    corpus = str(uuid.uuid4())
    jobs = {add_job("index", {"corpus_id": corpus}, None, project["id"]) for _ in "ab"}
    inside, go = threading.Event(), threading.Event()
    real_now = main.now

    def held_now():  # the other worker stops right before committing its claim
        if threading.current_thread().name == "other":
            inside.set()
            go.wait(20)
        return real_now()

    other = []
    main.now = held_now
    try:
        t = threading.Thread(target=lambda: other.append(main.claim()), name="other")
        t.start()
        assert inside.wait(20)
        threading.Timer(1.0, go.set).start()
        assert (
            main.claim() is None
        )  # waited for the other claim, then saw its build running
        t.join(20)
    finally:
        main.now = real_now
        go.set()
    assert str(other[0].id) in jobs
    assert {job_params(j)["corpus_id"] for j in jobs} == {corpus}
    from services.api.db import session
    from services.api.models import Job

    with session() as db:
        states = sorted(db.get(Job, uuid.UUID(j)).state for j in jobs)
    assert states == ["queued", "running"]


# ---------------------------------------------------------------- n-gram, collocations, breakdown


def seq_of(*texts):
    return antconc.WordSequence.from_words(
        {i: antconc.words(t) for i, t in enumerate(texts)}
    )


def test_ngrams_stoplist_export_and_truncation(owner, project, ca, monkeypatch):
    from docx import Document as DocxDocument

    s = owner.post(
        f"/api/projects/{project['id']}/stoplists",
        json={"name": "冠词", "words": "the"},
    ).json()
    stat = run_stat(
        owner,
        "ngrams",
        {"scope": scope(ca), "n": 2, "stoplist_id": s["id"]},
    )
    want = antconc.ngrams(seq_of(A1, A2), n=2, stopwords={"the"})
    assert stat["totals"] == want.totals
    assert [(r["key"], r["values"], r["hidden"]) for r in stat["rows"]] == [
        (r["key"], r["values"], r["hidden"]) for r in want.rows
    ]
    # Any slot containing "the" is hidden, while totals and competition ranks stay unchanged
    assert stat["totals"]["hidden"] > 0
    vis_view = owner.get(f"/api/stats/{stat['id']}").json()
    assert vis_view["paging"]["total"] == stat["totals"]["rows_visible"]
    assert all("the" not in r["key"].split(" ") for r in vis_view["rows"])

    # CSV, XLSX, DOCX exports hold visible rows only with rank column and 3-decimal numbers
    r = owner.post(f"/api/stats/{stat['id']}/export", json={"format": "csv"})
    drain()
    csv_text = owner.get(f"/api/jobs/{r.json()['id']}/download").content.decode(
        "utf-8-sig"
    )
    assert (
        "统计：n-gram（n = 2；单位 词形；最低频次 1；最低文档数 1；区分大小写：否）"
        in csv_text
    )
    assert f"停用词表「冠词」隐藏 {stat['totals']['hidden']} 项，总词数不变" in csv_text
    lines = list(csv.reader(io.StringIO(csv_text)))
    tbl = lines[lines.index([c["label"] for c in stat["columns"]]) :]
    assert tbl[0][0] == "名次" and len(tbl) - 1 == stat["totals"]["rows_visible"]
    assert all("the" not in row[1].lower().split(" ") for row in tbl[1:])
    assert tbl[1][4].endswith(".") is False and len(tbl[1][4].split(".")[1]) == 3

    r = owner.post(f"/api/stats/{stat['id']}/export", json={"format": "xlsx"})
    drain()
    wb = load_workbook(
        io.BytesIO(owner.get(f"/api/jobs/{r.json()['id']}/download").content)
    )
    ws = wb.active
    xrows = list(ws.iter_rows())
    hidx = next(i for i, row in enumerate(xrows) if row[0].value == "名次")
    assert all(c.font.name == "宋体" and c.font.bold for c in xrows[hidx])
    assert all(c.fill.fill_type is None for row in xrows for c in row)
    assert xrows[hidx + 1][4].number_format == "0.000"
    assert len(xrows) - hidx - 1 == stat["totals"]["rows_visible"]

    r = owner.post(f"/api/stats/{stat['id']}/export", json={"format": "docx"})
    drain()
    doc = DocxDocument(
        io.BytesIO(owner.get(f"/api/jobs/{r.json()['id']}/download").content)
    )
    paras = [p.text for p in doc.paragraphs]
    assert paras[0] == "统计-n-gram"
    assert (
        sum(1 for p in paras if p.startswith("n-gram："))
        == stat["totals"]["rows_visible"]
    )

    # Empty words corpus returns empty table without NaN
    empty = without_words(owner, project, "仅数字")
    estat = run_stat(owner, "ngrams", {"scope": empty, "n": 2})
    assert estat["rows"] == [] and estat["totals"]["ngram_tokens"] == 0

    # Truncation at ROW_LIMIT
    monkeypatch.setattr(antconc, "ROW_LIMIT", 3)
    tstat = run_stat(owner, "ngrams", {"scope": scope(ca), "n": 2})
    assert tstat["totals"]["truncated"] is True and len(tstat["rows"]) == 3
    r = owner.post(f"/api/stats/{tstat['id']}/export", json={"format": "csv"})
    drain()
    tcsv = owner.get(f"/api/jobs/{r.json()['id']}/download").content.decode("utf-8-sig")
    assert f"结果共 {tstat['totals']['rows_total']} 行，只保存并导出前 3 行" in tcsv


def test_collocations_measures_zero_denominator_and_stoplist(owner, project):
    from services.worker.stats_tasks import number_text

    assert number_text(-0.0004) == "0.000" and number_text(-0.001) == "-0.001"

    c = make_corpus(
        owner,
        project,
        "搭配样本",
        {
            "d1.txt": "The cat sat near the dog. The cat ran past the dog!",
            "d2.txt": "A cat and a dog played; the bird watched from afar.",
        },
    )
    stop = owner.post(
        f"/api/projects/{project['id']}/stoplists",
        json={"name": "虚词", "words": "the a and"},
    ).json()

    plain = run_stat(
        owner,
        "collocations",
        {
            "scope": scope(c),
            "node": 'cat|"bird"',
            "window_left": 3,
            "window_right": 2,
            "likelihood": "ll2",
            "threshold": "all",
            "effect": "logdice",
        },
    )
    assert plain["totals"]["scale"] == 5 and plain["totals"]["node_hits"] == 4
    col_keys = [col["key"] for col in plain["columns"]]
    assert col_keys == [
        "rank",
        "collocate",
        "freq",
        "freq_left",
        "freq_right",
        "range",
        "freq_scaled",
        "likelihood",
        "effect",
    ]
    assert plain["rows"][0]["search"]["query"] == 'cat|"bird"'
    assert plain["rows"][0]["search"]["collocate"] == {
        "word": plain["rows"][0]["key"],
        "window_left": 3,
        "window_right": 2,
    }

    for eff in (
        "mi",
        "mi3",
        "t",
        "z",
        "dice",
        "logdice",
        "delta_p_node",
        "delta_p_coll",
    ):
        res = run_stat(
            owner,
            "collocations",
            {"scope": scope(c), "node": "c?t", "threshold": "all", "effect": eff},
        )
        assert res["totals"]["effect"] == eff and len(res["rows"]) > 0

    # Stop list hides collocate rows without changing m, critical, ranks or values
    stopped = run_stat(
        owner,
        "collocations",
        {
            "scope": scope(c),
            "node": 'cat|"bird"',
            "window_left": 3,
            "window_right": 2,
            "likelihood": "ll2",
            "threshold": "all",
            "effect": "logdice",
            "stoplist_id": stop["id"],
        },
    )
    assert stopped["totals"]["m"] == plain["totals"]["m"]
    assert stopped["totals"]["hidden"] > 0
    assert [r["values"] for r in stopped["rows"]] == [
        r["values"] for r in plain["rows"]
    ]
    r = owner.post(f"/api/stats/{stopped['id']}/export", json={"format": "csv"})
    drain()
    csv_text = owner.get(f"/api/jobs/{r.json()['id']}/download").content.decode(
        "utf-8-sig"
    )
    lines = list(csv.reader(io.StringIO(csv_text)))
    tbl = lines[lines.index([col["label"] for col in stopped["columns"]]) :]
    assert "Freq(Scaled)" in tbl[0]
    assert len(tbl) - 1 == stopped["totals"]["rows_visible"]
    assert not ({row[1].lower() for row in tbl[1:]} & {"the", "a", "and"})

    # §9.3: R1=4 instead of 6. The table is valid, but ΔP predicting the node divides by C2=0.
    aaa = make_corpus(owner, project, "零分母", {"a.txt": "a a a"})
    neg = run_stat(
        owner,
        "collocations",
        {
            "scope": scope(aaa),
            "node": "a",
            "effect": "delta_p_node",
            "window_left": 1,
            "window_right": 1,
            "threshold": "all",
        },
    )
    assert neg["totals"]["r1"] == 4 and neg["rows"] == []
    assert (
        neg["totals"]["excluded"],
        neg["totals"]["m"],
        neg["totals"]["rows_total"],
    ) == (1, 0, 0)
    r = owner.post(f"/api/stats/{neg['id']}/export", json={"format": "csv"})
    drain()
    neg_csv = owner.get(f"/api/jobs/{r.json()['id']}/download").content.decode(
        "utf-8-sig"
    )
    assert "1 行因列联表负数格或分母为 0 无法计算，未列出" in neg_csv


def test_breakdown_modes_boundaries_and_metadata(owner, project):
    c = owner.post(
        f"/api/projects/{project['id']}/corpora",
        json={"name": "分解语料", "language": "en"},
    ).json()
    upload(
        owner,
        c["id"],
        {"d1.txt": "Target Alpha. Beta TARGET"},
        metadata=json.dumps({"genre": "news", "year": 2020}),
    )
    upload(
        owner,
        c["id"],
        {"d2.txt": "Alpha TARGET Gamma"},
        metadata=json.dumps({"genre": "academic", "year": 2024}),
    )
    drain()

    # by="word": lowercased items, hits == counted == 3
    w = run_stat(
        owner,
        "breakdown",
        {"scope": {"corpus_id": c["id"]}, "query": "t*t", "by": "word"},
    )
    assert (
        w["rows"][0]["key"] == "target" and w["rows"][0]["values"]["item"] == "target"
    )
    assert (w["totals"]["hits"], w["totals"]["counted"], w["totals"]["rows_total"]) == (
        3,
        3,
        1,
    )

    # by="left1": hit at start of d1 has no left neighbour -> hits=3, counted=2
    left = run_stat(
        owner,
        "breakdown",
        {"scope": {"corpus_id": c["id"]}, "query": "target", "by": "left1"},
    )
    assert (
        left["totals"]["hits"],
        left["totals"]["counted"],
        left["totals"]["rows_total"],
    ) == (3, 2, 2)
    assert {r["values"]["item"] for r in left["rows"]} == {"alpha", "beta"}
    # pct uses total hits (1 / 3 * 100), not counted
    assert left["rows"][0]["values"]["pct"] == pytest.approx(1 / 3 * 100)

    # by="right1": hit at end of d1 has no right neighbour -> hits=3, counted=2
    right = run_stat(
        owner,
        "breakdown",
        {"scope": {"corpus_id": c["id"]}, "query": "target", "by": "right1"},
    )
    assert (
        right["totals"]["hits"],
        right["totals"]["counted"],
        right["totals"]["rows_total"],
    ) == (3, 2, 2)
    assert {r["values"]["item"] for r in right["rows"]} == {"alpha", "gamma"}

    # by="meta:genre" & numeric "meta:year": search_scope carries metadata bin filter
    meta_stat = run_stat(
        owner,
        "breakdown",
        {"scope": {"corpus_id": c["id"]}, "query": "target", "by": "meta:genre"},
    )
    by_genre = {r["key"]: r for r in meta_stat["rows"]}
    assert by_genre["news"]["values"]["freq"] == 2
    assert by_genre["news"]["search"]["scope"] == {
        "corpus_id": c["id"],
        "filter": {"genre": "news"},
    }

    year_stat = run_stat(
        owner,
        "breakdown",
        {"scope": {"corpus_id": c["id"]}, "query": "target", "by": "meta:year"},
    )
    assert (
        len(year_stat["rows"]) >= 1
        and "filter" in year_stat["rows"][0]["search"]["scope"]
    )


def test_method_appendix_and_permissions(owner, member, project, ca, make_user):
    from fastapi.testclient import TestClient

    from services.api.db import transaction
    from services.api.main import app
    from services.api.models import ProjectMember, User

    stop = owner.post(
        f"/api/projects/{project['id']}/stoplists",
        json={"name": "停用表", "words": "the a"},
    ).json()
    ng = run_stat(
        owner,
        "ngrams",
        {"scope": scope(ca), "n": 2, "contains": "cat", "stoplist_id": stop["id"]},
    )
    co = run_stat(
        owner,
        "collocations",
        {
            "scope": scope(ca),
            "node": "cat",
            "window_left": 2,
            "window_right": 3,
            "likelihood": "ll4",
            "threshold": "p05_bonf",
            "effect": "logdice",
            "stoplist_id": stop["id"],
        },
    )
    bd = run_stat(
        owner,
        "breakdown",
        {"scope": scope(ca), "query": "cat", "by": "left1"},
    )

    url = f"/api/projects/{project['id']}/method-appendix"
    out = owner.post(
        url, json={"stat_ids": [ng["id"], co["id"], bd["id"]], "style": "apa"}
    ).json()
    md, cites = out["markdown"], out["citations"]
    assert "连续的字母（含汉字）为一个词" in md and "口径" not in md
    assert "左 2、右 3 词窗口" in md and "2×2 列联表按窗口宽度 S = 5 放大" in md
    assert "不足指定词数的一侧整侧不计" in md and "窗口词位总数 R₁ 7" in md
    assert "四项式对数似然比" in md and "LogDice" in md
    assert "上尾概率为 α/m 的临界值（即 1 − α/m 分位数）" in md
    assert "停用词表「停用表」，共 2 词" in md
    assert "分解方式 左一词" in md
    assert not any("Anthony, L." in c for c in cites)
    assert any("Dunning, T. (1993)." in c for c in cites)
    assert any("Rychlý, P. (2008)." in c for c in cites)
    gbt = owner.post(
        url, json={"stat_ids": [ng["id"], co["id"], bd["id"]], "style": "gbt7714"}
    ).json()
    assert any("DUNNING T." in c for c in gbt["citations"])
    assert (
        owner.post(
            url,
            params={"format": "docx"},
            json={"stat_ids": [ng["id"], co["id"], bd["id"]]},
        ).status_code
        == 200
    )

    # viewer, annotator, editor and the agent's token may run statistics; the demo visitor and outsiders may not
    viewer, annotator, editor = member("viewer"), member("annotator"), member("editor")
    token = owner.post(
        "/api/auth/agent-token", json={"project_id": project["id"]}
    ).json()["token"]
    agent = TestClient(app, headers={"Authorization": f"Bearer {token}"})
    for client in (viewer, annotator, editor, agent):
        assert submit(client, "ngrams", {"scope": scope(ca)}).status_code == 200
        assert (
            submit(
                client, "collocations", {"scope": scope(ca), "node": "cat"}
            ).status_code
            == 200
        )
        assert (
            submit(
                client, "breakdown", {"scope": scope(ca), "query": "cat"}
            ).status_code
            == 200
        )
    drain()

    outsider = make_user("outsider2a@example.edu")
    for method, extra in (
        ("ngrams", {}),
        ("collocations", {"node": "cat"}),
        ("breakdown", {"query": "cat"}),
    ):
        assert (
            submit(outsider, method, {"scope": scope(ca), **extra}).status_code == 404
        )

    demo_client = make_user("demo2a@example.edu")
    with transaction() as db:
        u = db.get(User, uuid.UUID(demo_client.user_id))
        u.is_demo = True
        db.add(
            ProjectMember(
                project_id=uuid.UUID(project["id"]), user_id=u.id, role="viewer"
            )
        )
    for method, extra in (
        ("ngrams", {}),
        ("collocations", {"node": "cat"}),
        ("breakdown", {"query": "cat"}),
    ):
        error(
            submit(demo_client, method, {"scope": scope(ca), **extra}),
            403,
            "DEMO_READ_ONLY",
        )


def test_real_index_ngrams_collocations_breakdown_and_stoplist(real, owner, project):
    a = make_corpus(owner, project, "真索引甲", {"a1.txt": A1, "a2.txt": A2})
    zh = make_corpus(
        owner,
        project,
        "真索引中文",
        {"z1.txt": "我们 研究 语言 教学。\n他们 研究 语言 文化"},
        "zh",
    )
    stop = owner.post(
        f"/api/projects/{project['id']}/stoplists",
        json={"name": "冠词", "words": "the"},
    ).json()

    ng = run_stat(owner, "ngrams", {"scope": scope(a), "n": 2})
    want_ng = antconc.ngrams(seq_of(A1, A2), n=2)
    assert [(r["key"], r["values"]) for r in ng["rows"]] == [
        (r["key"], r["values"]) for r in want_ng.rows
    ]
    assert ng["totals"] == want_ng.totals

    co = run_stat(
        owner,
        "collocations",
        {
            "scope": scope(zh),
            "node": "语言",
            "window_left": 2,
            "window_right": 2,
            "threshold": "all",
        },
    )
    want_co = hit_inputs.collocations(
        seq_of("我们 研究 语言 教学。\n他们 研究 语言 文化"),
        node="语言",
        window_left=2,
        window_right=2,
        threshold="all",
    )
    assert [(r["key"], r["values"]) for r in co["rows"]] == [
        (r["key"], r["values"]) for r in want_co.rows
    ]

    bd = run_stat(
        owner,
        "breakdown",
        {"scope": scope(zh), "query": "研究 *", "by": "right1"},
    )
    assert {r["key"]: r["values"]["freq"] for r in bd["rows"]} == {"教学": 1, "文化": 1}

    stopped = {"scope": scope(a), "stoplist_id": stop["id"]}
    ng = run_stat(owner, "ngrams", stopped)
    assert ng["totals"]["hidden"] > 0
    assert all(("the" in r["key"].split(" ")) == r["hidden"] for r in ng["rows"])
    co = run_stat(
        owner,
        "collocations",
        {**stopped, "node": "cat", "window_left": 1, "threshold": "all"},
    )
    assert co["totals"]["hidden"] == 1
    assert [r["key"] for r in co["rows"] if r["hidden"]] == ["the"]


def test_stored_pages_and_cleanup(owner, project):
    """Paged results are JSONL with an .idx of line offsets, of which a page reads its own lines; DELETE unlinks
    both files."""
    from pathlib import Path

    from services.api.db import session
    from services.api.models import StatResult

    words = " ".join(f"w{chr(97 + i // 26)}{chr(97 + i % 26)}" for i in range(130))
    c = make_corpus(owner, project, "分页兼容", {"m.txt": words})
    stop = owner.post(
        f"/api/projects/{project['id']}/stoplists",
        json={"name": "隐藏三词", "words": "waa wab wac"},
    ).json()
    job = job_of(
        owner,
        submit(
            owner,
            "frequency",
            {"scope": scope(c), "stoplist_id": stop["id"]},
        ),
    )
    sid = job["result"]["stat_id"]
    with session() as db:
        rpath = Path(db.get(StatResult, uuid.UUID(sid)).rows_path)
    idx_path = rpath.with_suffix(".idx")
    assert rpath.is_file() and idx_path.is_file()

    p1 = owner.get(f"/api/stats/{sid}", params={"page": 1, "page_size": 50}).json()
    p3 = owner.get(f"/api/stats/{sid}", params={"page": 3, "page_size": 50}).json()
    all_p = owner.get(
        f"/api/stats/{sid}", params={"page": 1, "page_size": 200, "show_hidden": "true"}
    ).json()
    assert (
        p1["paging"]["total"] == 127
        and len(p1["rows"]) == 50
        and p1["rows"][0]["key"] == "wad"
    )
    assert len(p3["rows"]) == 27
    assert all_p["paging"]["total"] == 130 and len(all_p["rows"]) == 130

    exp = owner.post(f"/api/stats/{sid}/export", json={"format": "csv"})
    drain()
    csv_text = owner.get(f"/api/jobs/{exp.json()['id']}/download").content.decode(
        "utf-8-sig"
    )
    assert len([ln for ln in csv.reader(io.StringIO(csv_text)) if len(ln) > 1]) == 128

    assert owner.delete(f"/api/stats/{sid}").status_code == 204
    assert not rpath.exists() and not idx_path.exists()


# ---------------------------------------------------------------- an index replaced while a job reads it


def add_text(client, corpus, name, text):
    """Another document, and with it another index."""
    r = upload(client, corpus["id"], {name: text})
    assert r.status_code == 200, r.text
    drain()


def publish_after_reading(monkeypatch, client, corpus, times):
    """The corpus gets another document, and a new index, right after a job has opened its words: in each of its
    first `times` readings. Returns the index versions the job had opened."""
    from services.worker.reading import Reader

    opened, seen, words = [], [], Reader.words

    def watched(reader, corpus_id, doc_ids):
        seq = words(reader, corpus_id, doc_ids)
        if str(corpus_id) != corpus["id"] or reader in seen:
            return seq
        seen.append(reader)
        if len(opened) < times:
            opened.append(seq.version)
            n = len(opened)
            add_text(
                client, corpus, f"more{times}{n}.txt", f"Moon {'x' * (9 * times + n)}."
            )
        return seq

    monkeypatch.setattr(Reader, "words", watched)
    return opened


UPDATING = {"code": "INDEX_UPDATING", "message": "语料索引正在更新，请稍后重试"}


def reading_body(client, method, c, other):
    at = {"scope": scope(c)}
    if method == "vocab_profile":
        lists = client.get(f"/api/projects/{c['project_id']}/vocab-lists").json()
        return {**at, "list_id": lists["items"][0]["id"]}
    return {
        "frequency": at,
        "keywords": {"target": scope(other), "reference": scope(c), "threshold": "all"},
        "ngrams": at,
        "collocations": {**at, "node": "cat", "threshold": "all"},
        "breakdown": {**at, "query": "cat"},
        "distribution": {**at, "field": "position", "query": "cat"},
        "text_metrics": at,
        "compare": {
            "items": [
                {"scope": scope(c), "query": "dog", "label": "甲"},
                {"scope": scope(other), "query": "dog", "label": "乙"},
            ]
        },
    }[method]


@pytest.mark.parametrize(
    "method",
    [
        "frequency",
        "keywords",
        "ngrams",
        "collocations",
        "breakdown",
        "distribution",
        "text_metrics",
        "vocab_profile",
        "compare",
    ],
)
def test_an_index_replaced_while_a_statistic_reads_it(
    owner, ca, cb, monkeypatch, method
):
    """contracts/p15.md §7.1: the job reads once more, and all it says is of the new version: the result is that of
    a job started afterwards. A second replacement ends it."""
    body = reading_body(owner, method, ca, cb)
    opened = publish_after_reading(monkeypatch, owner, ca, 1)
    during = run_stat(owner, method, body)
    assert opened == [ca["index_version"]]
    now = owner.get(f"/api/corpora/{ca['id']}").json()["index_version"]
    assert now != opened[0]
    if method == "keywords":  # the reference was replaced
        assert during["params"]["snapshot"]["reference"]["index_version"] == now
    else:
        assert during["index_version"] == now
    after = run_stat(owner, method, body)
    for part in ("rows", "totals", "columns", "params", "index_version"):
        assert during[part] == after[part], part

    opened = publish_after_reading(monkeypatch, owner, ca, 2)
    job = job_of(owner, submit(owner, method, body))
    assert len(opened) == 2 and opened[0] != opened[1]
    assert (job["state"], job["error"]) == ("failed", UPDATING)


@pytest.mark.parametrize("kind", ["hits", "tidy"])
def test_an_index_replaced_while_an_export_reads_it(owner, ca, monkeypatch, kind):
    if kind == "hits":
        url, body = "/api/search/export", {"query": "cat|moon", "format": "csv"}
    else:
        url = "/api/stats/tidy_export"
        body = {
            "searches": [{"definition": {"scope": scope(ca), "query": "cat|moon"}}],
            "format": "xlsx",
        }

    def export():
        return job_of(owner, owner.post(url, json={"scope": scope(ca), **body}))

    def rows(job):
        content = owner.get(f"/api/jobs/{job['id']}/download").content
        if kind == "hits":
            lines = csv.reader(io.StringIO(content.decode("utf-8-sig")))
            return [line for line in lines if len(line) > 3][1:]
        return [
            [c.value for c in row]
            for row in load_workbook(io.BytesIO(content)).active.rows
        ]

    opened = publish_after_reading(monkeypatch, owner, ca, 1)
    during = export()
    assert during["state"] == "succeeded", during
    assert opened == [ca["index_version"]]
    found = rows(during)
    assert "Moon" in str(found) if kind == "hits" else "more11" in str(found)
    assert found == rows(export())

    publish_after_reading(monkeypatch, owner, ca, 2)
    job = export()
    assert (job["state"], job["error"]) == ("failed", UPDATING)


def test_an_index_replaced_between_two_files_of_one_reading(
    real, owner, project, monkeypatch
):
    """The words are read from files one after the other: a replacement before the next is opened, and one after the
    last, start the reading over as well."""
    from engine import stats as engine_stats
    from services.worker.reading import Reader

    c = make_corpus(owner, project, "属性切换", {"d1.txt": "the cat sat on the mat"})
    enter, verify = engine_stats._Attr.__enter__, Reader.verify
    switched = []

    def once(name, text, then):
        def switch(self):
            if name not in switched:
                switched.append(name)
                add_text(owner, c, f"{name}.txt", text)
            return then(self)

        return switch

    body = {"scope": scope(c), "node": "cat", "window_right": 1, "threshold": "all"}
    monkeypatch.setattr(
        engine_stats._Attr, "__enter__", once("d2", "the cat jumped", enter)
    )
    stat = run_stat(owner, "collocations", body)
    assert switched == ["d2"] and stat["totals"]["node_hits"] == 2
    assert "jumped" in {r["key"] for r in stat["rows"]}

    monkeypatch.setattr(Reader, "verify", once("d3", "the cat slept", verify))
    stat = run_stat(
        owner, "breakdown", {"scope": scope(c), "query": "cat", "by": "right1"}
    )
    assert switched == ["d2", "d3"] and stat["totals"]["docs"] == 3
    assert {r["key"] for r in stat["rows"]} == {"sat", "jumped", "slept"}
    now = owner.get(f"/api/corpora/{c['id']}").json()["index_version"]
    assert stat["params"]["snapshot"]["target"]["index_version"] == now

    # one retry for the whole task: a replacement in the first reading, another at the end of the second
    switched.clear()
    monkeypatch.setattr(engine_stats._Attr, "__enter__", once("d4", "a cat ran", enter))
    monkeypatch.setattr(Reader, "verify", once("d5", "a cat hid", verify))
    job = job_of(owner, submit(owner, "collocations", body))
    assert switched == ["d4", "d5"]
    assert (job["state"], job["error"]) == ("failed", UPDATING)


def test_real_cqp_error_fails_stats_job_instead_of_empty_result(
    real, owner, project, monkeypatch
):
    """Review2 #4: CQP failure on missing version-specific registry or missing STRUCTURE doc fails the stats job
    instead of succeeding with hits=0."""
    c = owner.post(
        f"/api/projects/{project['id']}/corpora",
        json={"name": "CQP错误", "language": "en"},
    ).json()
    up = upload(
        owner,
        c["id"],
        {"d1.txt": "cat cat cat"},
        metadata=json.dumps({"part": "A"}),
    )
    assert up.status_code == 200, up.text
    drain()

    orig_ws = antconc.word_sequence

    def broken_missing_reg(idir, ckey, doc_ids=None):
        seq = orig_ws(idir, ckey, doc_ids)
        (seq.reg_dir / seq.key).unlink(missing_ok=True)
        return seq

    monkeypatch.setattr(antconc, "word_sequence", broken_missing_reg)
    j1 = job_of(
        owner,
        submit(
            owner,
            "breakdown",
            {"scope": scope(c), "query": "cat", "by": "meta:part"},
        ),
    )
    assert j1["state"] == "failed", j1

    def broken_no_doc_struct(idir, ckey, doc_ids=None):
        seq = orig_ws(idir, ckey, doc_ids)
        rf = seq.reg_dir / seq.key
        txt = rf.read_text(encoding="utf-8")
        rf.write_text(
            "\n".join(
                ln
                for ln in txt.splitlines()
                if not ln.strip().startswith("STRUCTURE doc")
            )
            + "\n",
            encoding="utf-8",
        )
        return seq

    monkeypatch.setattr(antconc, "word_sequence", broken_no_doc_struct)
    j2 = job_of(
        owner,
        submit(
            owner,
            "breakdown",
            {"scope": scope(c), "query": "cat", "by": "meta:part"},
        ),
    )
    assert j2["state"] == "failed", j2


def test_worker_cancels_delayed_scan_within_three_seconds(
    real, owner, project, monkeypatch
):
    """Review2 #5: cancelling a running statistics job 0.1s into a 6s first-line-delayed scan releases the worker
    within 3 seconds with state == 'cancelled' and no result saved."""
    import sys
    import threading
    import time

    from services.worker import main as worker

    c = make_corpus(owner, project, "扫描取消", {"d1.txt": "alpha beta"})
    monkeypatch.setattr(
        antconc,
        "SCAN_CMD",
        (
            sys.executable,
            "-c",
            "import time; time.sleep(6); print('1\\talpha\\td1', flush=True)",
        ),
    )
    r = submit(owner, "frequency", {"scope": scope(c)})
    assert r.status_code == 200, r.text
    jid = r.json()["id"]

    def cancel_job():
        cr = owner.post(f"/api/jobs/{jid}/cancel")
        assert cr.status_code == 200, cr.text

    timer = threading.Timer(0.1, cancel_job)
    t0 = time.monotonic()
    timer.start()
    try:
        assert worker.run_once() is True
    finally:
        timer.cancel()
    elapsed = time.monotonic() - t0
    job = owner.get(f"/api/jobs/{jid}").json()
    assert job["state"] == "cancelled", job
    assert job.get("result") is None
    assert elapsed < 3.0, f"worker cancel release exceeded 3s: {elapsed:.3f}s"


def test_purge_project_deletes_stat_files(real, owner):
    """purge_project deletes the results and their files, paged (.json and .idx) and not (.json)."""
    from datetime import UTC, datetime, timedelta
    from pathlib import Path

    from services.api.db import session, transaction
    from services.api.models import Project, StatResult
    from services.api.projects import expired_project_ids, purge_days, purge_project

    proj = owner.post("/api/projects", json={"name": "待硬删项目"}).json()
    pid = uuid.UUID(proj["id"])
    corp = make_corpus(owner, proj, "待硬删语料", {"a1.txt": A1, "a2.txt": A2})
    paged = run_stat(owner, "frequency", {"scope": scope(corp)})
    other = run_stat(owner, "text_metrics", {"scope": scope(corp)})

    with session() as db:
        paged_path = Path(db.get(StatResult, uuid.UUID(paged["id"])).rows_path)
        other_path = Path(db.get(StatResult, uuid.UUID(other["id"])).rows_path)
    paged_idx = paged_path.with_suffix(".idx")
    assert paged_path.is_file() and paged_idx.is_file() and other_path.is_file()

    assert owner.delete(f"/api/projects/{proj['id']}").status_code == 204
    with transaction() as db:
        row = db.get(Project, pid)
        row.deleted_at = datetime.now(UTC) - timedelta(days=purge_days() + 1)

    with session() as db:
        assert pid in expired_project_ids(db)
        assert purge_project(db, pid) is True
        assert db.get(StatResult, uuid.UUID(paged["id"])) is None
        assert db.get(StatResult, uuid.UUID(other["id"])) is None

    assert not paged_path.exists()
    assert not paged_idx.exists()
    assert not other_path.exists()
