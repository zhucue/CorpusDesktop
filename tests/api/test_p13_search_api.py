"""P13 Phase 1, Slice 2b API tests (contracts/p13.md §2.4, §4.5 "回到例句", §4.7, §9.3, §12):
AntConc-profile search & KWIC, profile compatibility and parameter validation, substring_hits prompt,
collocate drill-down deduplication, cache isolation, background counting, index states and version pinning,
saved queries (legacy vs new), context panel & evidence pinning, word-context export, French CoNLL-U
multiword tokens, and permissions."""

import csv
import io
import threading
import time
import uuid

import pytest

from engine import antconc
from tests.api.conftest import ORIGIN, drain
from tests.api.test_p13_antconc_api import (  # noqa: F401 (real: fixture)
    REAL_PARSE,
    error,
    make_corpus,
    real,
    run_stat,
    scope,
    set_corpus,
)


def _wait_antconc_counts(client, body: dict, timeout: float = 10.0) -> dict:
    deadline = time.monotonic() + timeout
    while True:
        r = client.post("/api/search", json=body)
        assert r.status_code == 200, r.text
        data = r.json()
        if data["counts"]["complete"] or data["counts"].get("failed") or time.monotonic() > deadline:
            return data
        time.sleep(0.02)


def test_profile_compatibility_and_validation(owner, project):
    c = make_corpus(
        owner,
        project,
        "兼容语料",
        {
            "a.txt": "The cat sat near the dog. Language is fun.",
            "b.txt": "我们 研究 语言。\n他們 研究 語言。",
        },
        language="zh",
    )
    sc = scope(c)

    # 1. Omitted profile runs as platform (counts include sentences; script_variants active)
    plat = owner.post("/api/search", json={"scope": sc, "query": "语言"}).json()
    assert "sentences" in plat["counts"]
    assert plat["script_variants"] is True

    # 2. AntConc profile ignores layers and script_variants; counts omit sentences
    ac = owner.post(
        "/api/search",
        json={
            "profile": "antconc",
            "scope": sc,
            "query": "语言",
            "script_variants": True,
            "layers": {"pos": str(uuid.uuid4())},
        },
    )
    assert ac.status_code == 200, ac.text
    ac_body = ac.json()
    assert ac_body["profile"] == "antconc"
    assert ac_body["script_variants"] is False
    assert ac_body["searched_query"] == "语言"
    assert ac_body["counts"] == {"hits": 1, "documents": 1, "complete": True}
    assert "sentences" not in ac_body["counts"]

    # 3. Unsupported AntConc constructs return 422 ANTCONC_QUERY_UNSUPPORTED
    unsupported = [
        "cat/NOUN",
        "{pos=NOUN}",
        "[时态]",
        "cat $2 dog",
        "cat +dog",
        "cat -dog",
        "c+t",
        "[cat,dog]",
        r"cat\.",
        "cat#",
        "(cat|dog)",
    ]
    for q in unsupported:
        error(
            owner.post("/api/search", json={"profile": "antconc", "scope": sc, "query": q}),
            422,
            "ANTCONC_QUERY_UNSUPPORTED",
            "AntConc 口径不支持词性等条件，可切换到平台口径",
        )
        pv = owner.post("/api/search/parse", json={"profile": "antconc", "query": q, "scope": sc}).json()
        assert pv["ok"] is False and pv["error"]["code"] == "ANTCONC_QUERY_UNSUPPORTED"

    # Aligned translation condition also refused under AntConc
    error(
        owner.post(
            "/api/search",
            json={
                "profile": "antconc",
                "scope": sc,
                "query": "cat",
                "aligned": {"op": "+", "query": "dog"},
            },
        ),
        422,
        "ANTCONC_QUERY_UNSUPPORTED",
    )

    # Plain syntax errors return 422 QUERY_INVALID
    for bad in ('"cat', '""', "|cat", "cat||dog"):
        error(
            owner.post("/api/search", json={"profile": "antconc", "scope": sc, "query": bad}),
            422,
            "QUERY_INVALID",
        )

    # 4. Cross-profile parameter refusals -> 422 PROFILE_UNSUPPORTED
    for prof in (None, "platform"):
        extra_prof = {"profile": prof} if prof else {}
        for bad_kw in (
            {"match": "substring", "query": "语言"},
            {"sort": "right3"},
            {"sort": "left3"},
            {"sort_mode": "freq"},
            {"collocate": {"word": "dog", "window_left": 3, "window_right": 3}},
            {"context": {"unit": "word", "size": 10}},
        ):
            error(
                owner.post("/api/search", json={"scope": sc, "query": "cat", **extra_prof, **bad_kw}),
                422,
                "PROFILE_UNSUPPORTED",
            )
    for bad_ac in (
        {"sort": "left"},
        {"sort": "right"},
        {"scope": {**sc, "position": {"bin": 0, "bins": 5}}},
    ):
        error(
            owner.post("/api/search", json={"profile": "antconc", "scope": sc, "query": "cat", **bad_ac}),
            422,
            "PROFILE_UNSUPPORTED",
        )


def test_substring_hits_prompt_and_substring_matching(owner, project, fake_antconc):
    c = make_corpus(
        owner,
        project,
        "字符匹配语料",
        {
            "z1.txt": "乞乞科夫说 乞乞科夫想 哈哈哈 语言 语言学",
            "z2.txt": "乞乞科夫走 English language",
        },
        language="zh",
    )
    sc = scope(c)

    # 1. Single Han query with 0 whole-word hits & complete count -> carries substring_hits
    zero_word = owner.post(
        "/api/search", json={"profile": "antconc", "scope": sc, "query": "乞乞科夫"}
    ).json()
    assert zero_word["counts"] == {
        "hits": 0,
        "documents": 0,
        "complete": True,
        "substring_hits": 3,
    }

    # 2. Switching to match="substring" returns the 3 whole-word spans (and no substring_hits key)
    sub_res = owner.post(
        "/api/search",
        json={"profile": "antconc", "scope": sc, "query": "乞乞科夫", "match": "substring", "sort": "position"},
    ).json()
    assert sub_res["counts"] == {"hits": 3, "documents": 2, "complete": True}
    assert "substring_hits" not in sub_res["counts"]
    assert [it["match"] for it in sub_res["items"]] == ["乞乞科夫说 ", "乞乞科夫想 ", "乞乞科夫走 "]

    # Repeated char inside one word ("哈哈哈" for "哈") counts once
    ha_res = owner.post(
        "/api/search",
        json={"profile": "antconc", "scope": sc, "query": "哈", "match": "substring"},
    ).json()
    assert ha_res["counts"]["hits"] == 1 and ha_res["items"][0]["match"] == "哈哈哈 "

    # 3. Negative rules: no substring_hits when hits > 0, multi-word, wildcard, or non-Han
    has_hits = owner.post(
        "/api/search", json={"profile": "antconc", "scope": sc, "query": "语言"}
    ).json()
    assert has_hits["counts"] == {"hits": 1, "documents": 1, "complete": True}

    for no_hint_q in ("乞乞 科夫", "乞乞*夫", "乞?科夫", "乞乞|科夫", "lang"):
        r = owner.post(
            "/api/search", json={"profile": "antconc", "scope": sc, "query": no_hint_q}
        ).json()
        assert r["counts"]["hits"] == 0 and "substring_hits" not in r["counts"], no_hint_q
        error(
            owner.post(
                "/api/search",
                json={"profile": "antconc", "scope": sc, "query": no_hint_q, "match": "substring"},
            ),
            422,
            "VALIDATION_ERROR",
        )

    # 4. Incomplete count does NOT carry substring_hits; once background count finishes with 0 hits, it appears
    fake_antconc.delay = 50
    fake_antconc.gate = threading.Event()
    try:
        req = {"profile": "antconc", "scope": sc, "query": "科夫"}
        pending = owner.post("/api/search", json=req).json()
        assert pending["counts"] == {"hits": None, "documents": None, "complete": False}
        assert "substring_hits" not in pending["counts"]
        assert pending["sort_applied"] is False
        fake_antconc.gate.set()
        done = _wait_antconc_counts(owner, {**req, "search_id": pending["search_id"]})
        assert done["counts"] == {
            "hits": 0,
            "documents": 0,
            "complete": True,
            "substring_hits": 3,
        }
        assert done["sort_applied"] is True
    finally:
        fake_antconc.delay = 0
        fake_antconc.gate = None


def test_collocate_drilldown_dedup_cache_isolation_and_export(
    owner, project, fake_antconc, fake_engine
):
    fake_engine.needle = "node"
    # Node "node" appears 4 times across 2 docs:
    # - d1 hit 0: "coll" twice on left AND once on right -> 1 search hit (3 co-occurrences)
    # - d1 hit 1: no "coll" in window -> 0 search hits
    # - d2 hit 0: "coll" twice on right -> 1 search hit (2 co-occurrences)
    # - d2 hit 1: "coll" at distance 4 on left (outside 2L/2R) -> 0 search hits
    c = make_corpus(
        owner,
        project,
        "搭配回跳",
        {
            "d1.txt": "coll coll node coll alpha beta gamma node delta",
            "d2.txt": "epsilon node coll coll zeta coll alpha beta gamma node",
        },
    )
    sc = scope(c)

    stat = run_stat(
        owner,
        "collocations",
        {
            "scope": sc,
            "profile": "antconc",
            "node": "node",
            "window_left": 2,
            "window_right": 2,
            "threshold": "all",
        },
    )
    row = next(r for r in stat["rows"] if r["key"] == "coll")
    assert row["values"]["freq"] == 5
    assert row["search_profile"] == "antconc"
    assert row["search_collocate"] == {"word": "coll", "window_left": 2, "window_right": 2}

    # Drill down to search with collocate vs without collocate vs platform -> isolated caches
    with_coll = owner.post(
        "/api/search",
        json={
            "profile": row["search_profile"],
            "scope": sc,
            "query": row["search_query"],
            "collocate": row["search_collocate"],
            "sort": "position",
        },
    ).json()
    without_coll = owner.post(
        "/api/search",
        json={"profile": "antconc", "scope": sc, "query": "node", "sort": "position"},
    ).json()
    plat_res = owner.post(
        "/api/search",
        json={"scope": sc, "query": "node", "sort": "position"},
    ).json()

    assert with_coll["counts"] == {"hits": 2, "documents": 2, "complete": True}
    assert without_coll["counts"] == {"hits": 4, "documents": 2, "complete": True}
    assert plat_res["counts"]["hits"] == 4 and "sentences" in plat_res["counts"]
    assert len({with_coll["search_id"], without_coll["search_id"], plat_res["search_id"]}) == 3

    # Reusing search_id across different collocate / profile / sort / sort_mode / seed returns 409 SEARCH_EXPIRED
    sid = with_coll["search_id"]
    for mismatch in (
        {"profile": "antconc", "scope": sc, "query": "node", "sort": "position", "search_id": sid},
        {"scope": sc, "query": "node", "sort": "position", "search_id": sid},
        {
            "profile": "antconc",
            "scope": sc,
            "query": "node",
            "collocate": row["search_collocate"],
            "sort": "right3",
            "search_id": sid,
        },
    ):
        error(owner.post("/api/search", json=mismatch), 409, "SEARCH_EXPIRED")

    rand1 = owner.post(
        "/api/search",
        json={"profile": "antconc", "scope": sc, "query": "node", "sort": "random", "seed": 11},
    ).json()
    error(
        owner.post(
            "/api/search",
            json={
                "profile": "antconc",
                "scope": sc,
                "query": "node",
                "sort": "random",
                "seed": 22,
                "search_id": rand1["search_id"],
            },
        ),
        409,
        "SEARCH_EXPIRED",
    )

    # Paging reuses stored rows.bin without calling search_rows again
    paged = owner.post(
        "/api/search",
        json={
            "profile": "antconc",
            "scope": sc,
            "query": "node",
            "collocate": row["search_collocate"],
            "page": 1,
            "page_size": 1,
        },
    ).json()
    before_calls = len(fake_antconc.calls)
    page2 = owner.post(
        "/api/search",
        json={
            "profile": "antconc",
            "scope": sc,
            "query": "node",
            "collocate": row["search_collocate"],
            "page": 2,
            "page_size": 1,
            "search_id": paged["search_id"],
        },
    ).json()
    assert len(fake_antconc.calls) == before_calls
    assert len(paged["items"]) == 1 and len(page2["items"]) == 1
    assert paged["items"][0]["hit_id"] != page2["items"][0]["hit_id"]

    # Export shares the collocate filter and writes KPF & collocate notice
    exp = owner.post(
        "/api/search/export",
        json={
            "profile": "antconc",
            "scope": sc,
            "query": "node",
            "collocate": row["search_collocate"],
            "format": "csv",
        },
    )
    assert exp.status_code == 200, exp.text
    drain()
    ej = owner.get(f"/api/jobs/{exp.json()['id']}").json()
    assert ej["state"] == "succeeded" and ej["result"]["hits"] == 2
    csv_lines = list(
        csv.reader(
            io.StringIO(owner.get(f"/api/jobs/{ej['id']}/download").content.decode("utf-8-sig"))
        )
    )
    assert "搭配条件：coll（左 2 / 右 2）" in csv_lines[0][0]
    hidx = next(i for i, r in enumerate(csv_lines) if r and r[0] == "命中 ID")
    assert len(csv_lines) - hidx - 1 == 2


def test_saved_queries_context_panel_evidence_and_index_states(
    monkeypatch, owner, project, fake_antconc, fake_engine
):
    from services.api.db import transaction
    from services.api.models import SavedQuery
    from services.api.storage import corpus_key

    c = make_corpus(
        owner,
        project,
        "语境与保存查询",
        {"d1.txt": "First sentence here.\nSecond sentence has target word\nand continues here."},
    )
    sc = scope(c)
    pid = project["id"]

    # 1. Legacy saved query (params={}) opens as platform; new AntConc saved query persists profile/match/sort/collocate
    me_id = uuid.UUID(owner.get("/api/auth/me").json()["id"])
    with transaction() as db:
        legacy = SavedQuery(
            project_id=uuid.UUID(pid),
            name="旧查询",
            query="target",
            scope=sc,
            params={},
            created_by=me_id,
        )
        db.add(legacy)
        db.flush()
        legacy_id = str(legacy.id)

    created = owner.post(
        f"/api/projects/{pid}/queries",
        json={
            "name": "新 AntConc 查询",
            "query": "target word",
            "scope": sc,
            "profile": "antconc",
            "match": "word",
            "sort": "left3",
            "sort_mode": "alpha",
            "collocate": {"word": "sentence", "window_left": 3, "window_right": 0},
        },
    )
    assert created.status_code == 200, created.text
    qlist = owner.get(f"/api/projects/{pid}/queries").json()["items"]
    by_id = {q["id"]: q for q in qlist}
    assert by_id[legacy_id]["profile"] == "platform"
    assert by_id[legacy_id]["match"] == "word" and by_id[legacy_id]["sort"] == "position"
    new_q = by_id[created.json()["id"]]
    assert new_q["profile"] == "antconc"
    assert new_q["sort"] == "left3" and new_q["sort_mode"] == "alpha"
    assert new_q["collocate"] == {"word": "sentence", "window_left": 3, "window_right": 0}

    # 2. Context units on search page (word default, sentence/char/paragraph selectable), context panel & evidence pinning
    res = owner.post(
        "/api/search", json={"profile": "antconc", "scope": sc, "query": "word and"}
    ).json()
    hit = res["items"][0]
    assert hit["match"] == "word and "  # newline converted to space in word context; trailing gap stays on hit
    assert hit["sentence_index"] == 1  # sentence of hit's FIRST word ("word")

    # Cross-sentence highlight on context panel intersects hit span with first sentence's span
    cross_ctx = owner.get(
        "/api/search/context",
        params={
            "document_id": hit["document_id"],
            "sentence_index": hit["sentence_index"],
            "start_cp": hit["start_cp"],
            "end_cp": hit["end_cp"],
        },
    )
    assert cross_ctx.status_code == 200
    cross_s1 = next(s for s in cross_ctx.json()["sentences"] if s["index"] == 1)
    ca, cb = cross_s1["highlight"]
    assert 0 <= ca <= cb <= len(cross_s1["text"])
    assert cross_s1["text"][ca:cb] == "word"

    sent_res = owner.post(
        "/api/search",
        json={
            "profile": "antconc",
            "scope": sc,
            "query": "target",
            "context": {"unit": "sentence"},
        },
    ).json()
    assert sent_res["items"][0]["left"] == "Second sentence has "

    ctx_panel = owner.get(
        "/api/search/context",
        params={
            "document_id": hit["document_id"],
            "sentence_index": hit["sentence_index"],
            "start_cp": sent_res["items"][0]["start_cp"],
            "end_cp": sent_res["items"][0]["end_cp"],
        },
    )
    assert ctx_panel.status_code == 200
    s_hl = next(s for s in ctx_panel.json()["sentences"] if s["index"] == 1)
    a, b = s_hl["highlight"]
    assert s_hl["text"][a:b] == "target"

    ev = owner.post(
        f"/api/projects/{pid}/evidence",
        json={
            "kind": "hit",
            "ref": {
                "hit_id": sent_res["items"][0]["hit_id"],
                "document_id": sent_res["items"][0]["document_id"],
                "start_cp": sent_res["items"][0]["start_cp"],
                "end_cp": sent_res["items"][0]["end_cp"],
                "search_query": "target",
            },
            "text": "x",
            "source": "y",
        },
    )
    assert ev.status_code == 200 and "**target**" in ev.json()["text"]

    # 3. Index states: missing queues ownerless backfill & returns 409 ANTCONC_INDEX_PENDING; building & failed -> 409;
    # platform search still succeeds
    fake_engine.needle = "target"
    ck = corpus_key(uuid.UUID(c["id"]))
    saved_idx = fake_antconc.indexes.pop(ck)
    set_corpus(c["id"], antconc_index={})
    error(
        owner.post("/api/search", json={"profile": "antconc", "scope": sc, "query": "target"}),
        409,
        "ANTCONC_INDEX_PENDING",
    )
    # System backfill job has no owner, does not appear in any user's personal task list (?mine=true), and platform search still works
    proj_backfills = [
        j
        for j in owner.get(f"/api/projects/{pid}/jobs").json()["items"]
        if j["kind"] == "antconc_index"
    ]
    assert proj_backfills and all(j["owner_id"] is None for j in proj_backfills)
    assert all(
        j["kind"] != "antconc_index"
        for j in owner.get(f"/api/projects/{pid}/jobs", params={"mine": True}).json()["items"]
    )
    assert owner.post("/api/search", json={"scope": sc, "query": "target"}).status_code == 200
    drain()
    # Backfill completed -> AntConc search works again
    ok_after = owner.post("/api/search", json={"profile": "antconc", "scope": sc, "query": "target"})
    assert ok_after.status_code == 200
    old_sid = ok_after.json()["search_id"]

    # Version change invalidates existing search_id -> 409 SEARCH_EXPIRED
    fake_antconc.indexes[ck] = ("newver1234567890", saved_idx[1])
    set_corpus(c["id"], antconc_index={"version": "newver1234567890", "tokens": 12, "documents": 1})
    error(
        owner.post(
            "/api/search",
            json={"profile": "antconc", "scope": sc, "query": "target", "page": 1, "search_id": old_sid},
        ),
        409,
        "SEARCH_EXPIRED",
    )

    # Failed state (with no usable version) -> 409 ANTCONC_INDEX_FAILED
    fake_antconc.indexes.pop(ck, None)
    set_corpus(c["id"], antconc_index={"error": "模拟故障"})
    error(
        owner.post("/api/search", json={"profile": "antconc", "scope": sc, "query": "target"}),
        409,
        "ANTCONC_INDEX_FAILED",
        "模拟故障",
    )

    # Mid-search IndexChanged: retries once on new version; second consecutive IndexChanged -> 409 ANTCONC_INDEX_UPDATING
    fake_antconc.indexes[ck] = ("retryver12345678", saved_idx[1])
    set_corpus(c["id"], antconc_index={"version": "retryver12345678", "tokens": 12, "documents": 1})
    real_ws = antconc.word_sequence
    flips = [0]

    def flaky_ws(ix_dir, c_key, d_ids=None):
        seq = real_ws(ix_dir, c_key, d_ids)
        orig = seq.search_rows

        def maybe_flip(*a, **kw):
            if flips[0] > 0:
                flips[0] -= 1
                raise antconc.IndexChanged(c_key)
            return orig(*a, **kw)

        seq.search_rows = maybe_flip
        return seq

    monkeypatch.setattr(antconc, "word_sequence", flaky_ws)
    flips[0] = 1
    r_once = owner.post(
        "/api/search", json={"profile": "antconc", "scope": sc, "query": "target"}
    )
    assert flips[0] == 0
    assert r_once.status_code == 200 and r_once.json()["counts"]["hits"] == 1
    flips[0] = 2
    error(
        owner.post(
            "/api/search", json={"profile": "antconc", "scope": sc, "query": "target"}
        ),
        409,
        "ANTCONC_INDEX_UPDATING",
        antconc.INDEX_UPDATING_MESSAGE,
    )
    assert flips[0] == 0

    # Single-layer retry: one IndexChanged in word_sequence + one in search_rows counts as 2 switches -> 409
    open_flips = [1]

    def split_flaky_ws(ix_dir, c_key, d_ids=None):
        if open_flips[0] > 0:
            open_flips[0] -= 1
            raise antconc.IndexChanged(c_key)
        seq = real_ws(ix_dir, c_key, d_ids)
        seq.search_rows = lambda *a, **kw: (_ for _ in ()).throw(antconc.IndexChanged(c_key))
        return seq

    monkeypatch.setattr(antconc, "word_sequence", split_flaky_ws)
    error(
        owner.post(
            "/api/search", json={"profile": "antconc", "scope": sc, "query": "target"}
        ),
        409,
        "ANTCONC_INDEX_UPDATING",
        antconc.INDEX_UPDATING_MESSAGE,
    )
    assert open_flips[0] == 0
    monkeypatch.setattr(antconc, "word_sequence", real_ws)


def test_cross_sentence_flag_and_single_sentence_writes(
    owner, project, fake_antconc, fake_engine
):
    """A hit running past its sentence (§4.7): every search hit says so (both profiles), judged against the
    stored sentence spans, including a sentence end at a line break without punctuation; pinning and term
    examples refuse such a hit with 422 HIT_CROSSES_SENTENCE instead of cutting it to its first sentence.
    The assistant pins through the same route with only hit_id."""
    from services.api.db import transaction
    from services.api.models import KbTerm

    c = make_corpus(
        owner,
        project,
        "跨句判定",
        {
            "d1.txt": "First sentence here.\nSecond sentence has target word\nand continues here."
        },
    )
    sc = scope(c)
    pid = project["id"]

    def first_hit(query):
        r = owner.post(
            "/api/search", json={"profile": "antconc", "scope": sc, "query": query}
        )
        assert r.status_code == 200, r.text
        return r.json()["items"][0]

    newline = first_hit("word and")  # sentence 2 ends at "word", no punctuation
    assert newline["match"] == "word and "
    assert newline["cross_sentence"] is True
    punct = first_hit("here second")  # "here." ends sentence 1
    assert punct["cross_sentence"] is True
    one = first_hit("target word")
    assert one["cross_sentence"] is False
    fake_engine.needle = "target"
    plat = owner.post("/api/search", json={"scope": sc, "query": "target"}).json()
    assert plat["items"] and all(i["cross_sentence"] is False for i in plat["items"])

    def ref(h, **extra):
        return {
            "hit_id": h["hit_id"],
            "document_id": h["document_id"],
            "start_cp": h["start_cp"],
            "end_cp": h["end_cp"],
            "search_query": "q",
            **extra,
        }

    def pin(r):
        return owner.post(
            f"/api/projects/{pid}/evidence",
            json={"kind": "hit", "ref": r, "text": "KWIC 窗口", "source": "页面来源"},
        )

    for h in (newline, punct):
        error(
            pin(ref(h, sentence_index=h["sentence_index"])),
            422,
            "HIT_CROSSES_SENTENCE",
            "命中跨句",
        )
        error(pin({"hit_id": h["hit_id"]}), 422, "HIT_CROSSES_SENTENCE")
    ok = pin(ref(one, sentence_index=one["sentence_index"]))
    assert ok.status_code == 200, ok.text
    assert ok.json()["text"] == "Second sentence has **target word**"
    assert len(owner.get(f"/api/projects/{pid}/evidence").json()["items"]) == 1

    term = owner.post(f"/api/projects/{pid}/kb/terms", json={"term": "target word"})
    assert term.status_code == 200, term.text
    tid = term.json()["id"]

    def example(h):
        return {
            "hit_id": h["hit_id"],
            "document_id": h["document_id"],
            "start_cp": h["start_cp"],
            "end_cp": h["end_cp"],
            "text": "例句",
            "source": "来源",
        }

    error(
        owner.post(f"/api/kb/terms/{tid}/examples", json=example(newline)),
        422,
        "HIT_CROSSES_SENTENCE",
    )
    error(
        owner.post(
            f"/api/projects/{pid}/kb/terms",
            json={"term": "word and", "examples": [example(punct)]},
        ),
        422,
        "HIT_CROSSES_SENTENCE",
    )
    added = owner.post(f"/api/kb/terms/{tid}/examples", json=example(one))
    assert added.status_code == 200, added.text
    assert [x["hit_id"] for x in added.json()["examples"]] == [one["hit_id"]]

    # an example stored before the rule is kept when the list is edited; a new cross one is still refused
    with transaction() as db:
        t = db.get(KbTerm, uuid.UUID(tid))
        t.examples = [*t.examples, example(newline)]
    kept = owner.patch(f"/api/kb/terms/{tid}", json={"examples": [example(newline)]})
    assert kept.status_code == 200, kept.text
    error(
        owner.patch(
            f"/api/kb/terms/{tid}",
            json={"examples": [example(newline), example(punct)]},
        ),
        422,
        "HIT_CROSSES_SENTENCE",
    )


@pytest.mark.usefixtures("real")
def test_real_cwb_conllu_multiword_and_permissions(
    monkeypatch, owner, project, member, make_user
):
    from datetime import UTC, datetime, timedelta

    from fastapi.testclient import TestClient
    from sqlalchemy import text

    from engine import parsers
    from services.api.auth import token_hash
    from services.api.db import transaction
    from services.api.main import app
    from services.api.models import AgentToken

    monkeypatch.setattr(parsers, "parse", REAL_PARSE)

    # 1. French CoNLL-U multiword token "au" -> "à" + "le" sharing surface span 6..8
    conllu = (
        "1\tIl\til\tPRON\t_\t_\t2\tnsubj\t_\t_\n"
        "2\tva\taller\tVERB\t_\t_\t0\troot\t_\t_\n"
        "3-4\tau\t_\t_\t_\t_\t_\t_\t_\t_\n"
        "3\tà\tà\tADP\t_\t_\t5\tcase\t_\t_\n"
        "4\tle\tle\tDET\t_\t_\t5\tdet\t_\t_\n"
        "5\tmarché\tmarché\tNOUN\t_\t_\t2\tobl\t_\tSpaceAfter=No\n"
        "6\t.\t.\tPUNCT\t_\t_\t2\tpunct\t_\t_\n\n"
    )
    fr = owner.post(
        f"/api/projects/{project['id']}/corpora",
        json={"name": "法语多词", "language": "fr"},
    ).json()
    ur = owner.post(
        f"/api/corpora/{fr['id']}/documents",
        files=[("files", ("fr.conllu", conllu.encode("utf-8"), "text/plain"))],
    )
    assert ur.status_code == 200, ur.text
    drain()

    for q, want_widx in (("à", 2), ("le", 3)):
        sr = owner.post(
            "/api/search",
            json={"profile": "antconc", "scope": scope(fr), "query": q},
        )
        assert sr.status_code == 200, sr.text
        item = sr.json()["items"][0]
        assert (item["word_index"], item["start_cp"], item["end_cp"], item["match"]) == (
            want_widx,
            6,
            8,
            "au ",
        )
        assert (item["left"], item["right"]) == ("Il va ", "marché.")

    # 2. §12 Permissions: viewer, annotator, editor, owner, demo visitor, and Bearer agent token can search;
    # outsider gets 404; demo visitor gets 403 DEMO_READ_ONLY on export & save query
    for role in ("viewer", "annotator", "editor"):
        cl = member(role)
        r = cl.post("/api/search", json={"profile": "antconc", "scope": scope(fr), "query": "marché"})
        assert r.status_code == 200 and r.json()["counts"]["hits"] == 1

    outsider = make_user("outsider_s2b@example.edu")
    assert (
        outsider.post(
            "/api/search", json={"profile": "antconc", "scope": scope(fr), "query": "marché"}
        ).status_code
        == 404
    )

    # Agent Bearer token
    raw_tok = "agent-token-s2b-" + uuid.uuid4().hex
    me = owner.get("/api/auth/me").json()
    with transaction() as db:
        db.add(
            AgentToken(
                token_hash=token_hash(raw_tok),
                user_id=uuid.UUID(me["id"]),
                project_id=uuid.UUID(project["id"]),
                expires_at=datetime.now(UTC) + timedelta(hours=1),
            )
        )
    agent_client = TestClient(app, headers={"Authorization": f"Bearer {raw_tok}"})
    ar = agent_client.post(
        "/api/search", json={"profile": "antconc", "scope": scope(fr), "query": "marché"}
    )
    assert ar.status_code == 200 and ar.json()["counts"]["hits"] == 1

    # Demo visitor
    with transaction() as db:
        db.execute(text("INSERT INTO demo_config (id) VALUES (1) ON CONFLICT DO NOTHING"))
        db.execute(
            text(
                "INSERT INTO users (id, email, display_name, password_hash, is_demo)"
                " VALUES (gen_random_uuid(), 'demo@corpus.invalid', '示例访客', '!', true)"
            )
        )
    admin = make_user("admin_s2b@example.edu", admin=True)
    adm_proj = admin.post("/api/projects", json={"name": "示例项目"}).json()
    adm_corp = make_corpus(admin, adm_proj, "示例语料", {"demo.txt": "The cat sat on the mat."})
    assert (
        admin.put(
            "/api/admin/demo",
            json={"project_id": adm_proj["id"]},
        ).status_code
        == 200
    )
    demo_client = TestClient(app, headers={"Origin": ORIGIN})
    assert demo_client.post("/api/demo/session").status_code == 200
    dr = demo_client.post(
        "/api/search",
        json={"profile": "antconc", "scope": scope(adm_corp), "query": "cat"},
    )
    assert dr.status_code == 200 and dr.json()["counts"]["hits"] == 1
    error(
        demo_client.post(
            "/api/search/export",
            json={"profile": "antconc", "scope": scope(adm_corp), "query": "cat", "format": "csv"},
        ),
        403,
        "DEMO_READ_ONLY",
    )
    error(
        demo_client.post(
            f"/api/projects/{adm_proj['id']}/queries",
            json={"name": "q", "query": "cat", "scope": scope(adm_corp), "profile": "antconc"},
        ),
        403,
        "DEMO_READ_ONLY",
    )


def test_review_fixes_metadata_paging_random_export_word_ctx_raw_profile_and_budget(
    monkeypatch, owner, project, fake_antconc, fake_engine
):
    """Covers review fixes #3, #4, #5, #6, #7, #8 and #12 cancellation/cleanup."""
    import json
    import subprocess

    from services.api import search as search_api
    from services.api.storage import export_path
    from services.worker import main as worker

    # ---- #3 Metadata edit between pages of a filtered search returns 409 SEARCH_EXPIRED (never 500) ----
    cm = owner.post(
        f"/api/projects/{project['id']}/corpora",
        json={"name": "元数据翻页", "language": "en"},
    ).json()
    for fn, txt in (("d1.txt", "the cat sat"), ("d2.txt", "another cat ran")):
        r = owner.post(
            f"/api/corpora/{cm['id']}/documents",
            data={"metadata": json.dumps({"genre": "news"})},
            files=[("files", (fn, txt.encode("utf-8"), "text/plain"))],
        )
        assert r.status_code == 200, r.text
    drain()
    docs_list = owner.get(f"/api/corpora/{cm['id']}/documents").json()["items"]
    assert len(docs_list) == 2

    filt_scope = {"corpus_id": cm["id"], "filter": {"genre": "news"}}
    p1 = owner.post(
        "/api/search",
        json={"profile": "antconc", "scope": filt_scope, "query": "cat", "page": 1, "page_size": 1},
    ).json()
    assert p1["counts"]["hits"] == 2
    sid_meta = p1["search_id"]

    # Edit second doc's metadata to "fiction" WITHOUT draining the queued reindex job
    patch_r = owner.patch(
        f"/api/corpora/{cm['id']}/documents/{docs_list[1]['id']}",
        json={"metadata": {"genre": "fiction"}},
    )
    assert patch_r.status_code == 200, patch_r.text

    error(
        owner.post(
            "/api/search",
            json={
                "profile": "antconc",
                "scope": filt_scope,
                "query": "cat",
                "page": 2,
                "page_size": 1,
                "search_id": sid_meta,
            },
        ),
        409,
        "SEARCH_EXPIRED",
    )
    error(
        owner.post(
            "/api/search/export",
            json={
                "profile": "antconc",
                "scope": filt_scope,
                "query": "cat",
                "search_id": sid_meta,
                "format": "csv",
            },
        ),
        409,
        "SEARCH_EXPIRED",
    )
    fresh = owner.post(
        "/api/search",
        json={"profile": "antconc", "scope": filt_scope, "query": "cat"},
    )
    assert fresh.status_code == 200 and fresh.json()["counts"]["hits"] == 1
    drain()

    # ---- #4 Random export with search_id uses that search's exact seed and order, not a newer search ----
    cr = make_corpus(
        owner,
        project,
        "随机导出种子",
        {
            "r1.txt": "a cat b cat c cat d cat e cat",
        },
    )
    sc_r = scope(cr)
    s111 = owner.post(
        "/api/search",
        json={"profile": "antconc", "scope": sc_r, "query": "cat", "sort": "random", "seed": 111},
    ).json()
    s222 = owner.post(
        "/api/search",
        json={"profile": "antconc", "scope": sc_r, "query": "cat", "sort": "random", "seed": 222},
    ).json()
    order_111 = [it["start_cp"] for it in s111["items"]]
    order_222 = [it["start_cp"] for it in s222["items"]]
    assert order_111 != order_222

    # Export s111 by search_id WITHOUT repeating seed -> must export seed 111's order and header
    exp_111 = owner.post(
        "/api/search/export",
        json={
            "profile": "antconc",
            "scope": sc_r,
            "query": "cat",
            "sort": "random",
            "search_id": s111["search_id"],
            "format": "csv",
        },
    )
    assert exp_111.status_code == 200, exp_111.text
    drain()
    ej111 = owner.get(f"/api/jobs/{exp_111.json()['id']}").json()
    assert ej111["state"] == "succeeded"
    lines_111 = list(
        csv.reader(
            io.StringIO(
                owner.get(f"/api/jobs/{ej111['id']}/download").content.decode("utf-8-sig")
            )
        )
    )
    assert "随机（种子 111）" in lines_111[0][0]
    hidx = next(i for i, row in enumerate(lines_111) if row and row[0] == "命中 ID")
    cp_col = lines_111[hidx].index("起始码点")
    assert [int(row[cp_col]) for row in lines_111[hidx + 1 :]] == order_111

    # ---- #5 Explicit {"context": {"unit": "word"}} uses 10 left / max(0, 10 - hit_words) right (not 40!) ----
    left_25 = " ".join(f"lw{chr(97 + i)}" for i in range(25))
    right_25 = " ".join(f"rw{chr(97 + i)}" for i in range(25))
    cw = make_corpus(
        owner,
        project,
        "词数默认10",
        {"w.txt": f"{left_25} Target {right_25}."},
    )
    sc_w = scope(cw)
    omitted_ctx = owner.post(
        "/api/search",
        json={"profile": "antconc", "scope": sc_w, "query": "target"},
    ).json()["items"][0]
    explicit_word_ctx = owner.post(
        "/api/search",
        json={
            "profile": "antconc",
            "scope": sc_w,
            "query": "target",
            "context": {"unit": "word"},
        },
    ).json()["items"][0]
    assert len(antconc.words(explicit_word_ctx["left"])) == 10
    assert len(antconc.words(explicit_word_ctx["right"])) == 9
    assert (explicit_word_ctx["left"], explicit_word_ctx["match"], explicit_word_ctx["right"]) == (
        omitted_ctx["left"],
        omitted_ctx["match"],
        omitted_ctx["right"],
    )

    # ---- #6 Raw-input profile resolution: case_sensitive=true -> 422 PROFILE_UNSUPPORTED;
    # ignored layers={"pos":"system"} & script_variants skip field validation; platform unchanged ----
    for endpoint, base_payload in (
        ("/api/search", {"profile": "antconc", "scope": sc_w, "query": "target"}),
        ("/api/search/parse", {"profile": "antconc", "scope": sc_w, "query": "target"}),
        ("/api/search/export", {"profile": "antconc", "scope": sc_w, "query": "target", "format": "csv"}),
    ):
        error(
            owner.post(endpoint, json={**base_payload, "case_sensitive": True}),
            422,
            "PROFILE_UNSUPPORTED",
            "AntConc 口径不区分大小写",
        )
        ok_neutral = owner.post(
            endpoint,
            json={
                **base_payload,
                "case_sensitive": False,
                "layers": {"pos": "system"},
                "script_variants": True,
                "exclude_punct": True,
                "top": 50,
            },
        )
        assert ok_neutral.status_code == 200, (endpoint, ok_neutral.text)
    drain()
    # Platform request without profile keeps legacy behaviour
    fake_engine.needle = "Target"
    assert owner.post("/api/search", json={"scope": sc_w, "query": "Target"}).status_code == 200

    # ---- #7 Background count shares one FULL_TIMEOUT budget (substring_hits uses remaining FULL_TIMEOUT) ----
    cz = make_corpus(
        owner,
        project,
        "后台预算",
        {"z.txt": "学生 先生 生活"},
        language="zh",
    )
    sc_z = scope(cz)
    monkeypatch.setattr(search_api, "COUNT_TIMEOUT", 0.05)
    monkeypatch.setattr(search_api, "FULL_TIMEOUT", 1.5)
    real_ws = antconc.word_sequence

    def slow_hint_ws(ix_dir, c_key, d_ids=None):
        seq = real_ws(ix_dir, c_key, d_ids)
        orig_sub = seq.substring_hits

        def delayed_sub(q, *, collocate=None, timeout=20.0, cancel=None):
            if timeout < 0.12:
                raise subprocess.TimeoutExpired("antconc-substring", timeout)
            time.sleep(0.08)
            return orig_sub(q, collocate=collocate, timeout=timeout, cancel=cancel)

        seq.substring_hits = delayed_sub
        return seq

    monkeypatch.setattr(antconc, "word_sequence", slow_hint_ws)
    first_bg = owner.post(
        "/api/search",
        json={"profile": "antconc", "scope": sc_z, "query": "生"},
    ).json()
    assert first_bg["counts"]["complete"] is False
    done_bg = _wait_antconc_counts(
        owner,
        {"profile": "antconc", "scope": sc_z, "query": "生", "search_id": first_bg["search_id"]},
    )
    assert done_bg["counts"] == {
        "hits": 0,
        "documents": 0,
        "complete": True,
        "substring_hits": 3,
    }
    monkeypatch.setattr(antconc, "word_sequence", real_ws)
    monkeypatch.setattr(search_api, "COUNT_TIMEOUT", 20.0)
    monkeypatch.setattr(search_api, "FULL_TIMEOUT", 300.0)

    # ---- #8 Cross-sentence highlight exact intersection [7, 12] on "Before node.\nAfter target." ----
    cc = make_corpus(
        owner,
        project,
        "跨句高亮",
        {"c.txt": "Before node.\nAfter target."},
    )
    hit_na = owner.post(
        "/api/search",
        json={"profile": "antconc", "scope": scope(cc), "query": "node after"},
    ).json()["items"][0]
    assert (hit_na["sentence_index"], hit_na["start_cp"], hit_na["end_cp"]) == (0, 7, 18)
    panel = owner.get(
        "/api/search/context",
        params={
            "document_id": hit_na["document_id"],
            "sentence_index": hit_na["sentence_index"],
            "start_cp": hit_na["start_cp"],
            "end_cp": hit_na["end_cp"],
        },
    ).json()
    s0 = next(s for s in panel["sentences"] if s["index"] == 0)
    assert len(s0["text"]) == 12 and s0["highlight"] == [7, 12]
    assert s0["text"][7:12] == "node."

    # ---- #12 XLSX mid-write cancellation releases worker promptly (< 3s) and leaves zero files ----
    big_doc = " ".join(["cat dog"] * 1200)
    cbig = make_corpus(owner, project, "取消清理", {"big.txt": big_doc})
    exp_big = owner.post(
        "/api/search/export",
        json={"profile": "antconc", "scope": scope(cbig), "query": "cat", "format": "xlsx"},
    ).json()
    jid = exp_big["id"]
    out_file = export_path(uuid.UUID(jid), "xlsx")

    from services.worker import tasks as worker_tasks

    orig_item_row = worker_tasks._item_export_row
    entered_write = threading.Event()
    row_counter = [0]

    def paced_item_row(item, cols, meta_keys):
        row_counter[0] += 1
        if row_counter[0] == 10:
            entered_write.set()
        if row_counter[0] % 50 == 0:
            time.sleep(0.02)
        return orig_item_row(item, cols, meta_keys)

    monkeypatch.setattr(worker_tasks, "_item_export_row", paced_item_row)
    t_cancel_start = [0.0]

    def cancel_and_mark():
        assert entered_write.wait(5.0)
        t_cancel_start[0] = time.monotonic()
        cr_cancel = owner.post(f"/api/jobs/{jid}/cancel")
        assert cr_cancel.status_code == 200, cr_cancel.text

    ct = threading.Thread(target=cancel_and_mark, daemon=True)
    ct.start()
    assert worker.run_once() is True
    ct.join(timeout=5.0)
    release_sec = time.monotonic() - t_cancel_start[0]
    assert release_sec < 3.0, f"XLSX cancel took {release_sec:.3f}s"
    j_after = owner.get(f"/api/jobs/{jid}").json()
    assert j_after["state"] == "cancelled", j_after
    assert not out_file.exists()
    if out_file.parent.exists():
        leftover = [p for p in out_file.parent.iterdir() if jid in p.name]
        assert leftover == [], leftover


def test_queued_export_binding_and_whole_corpus_delete(
    owner, project, real, monkeypatch
):
    """Round-2 review fixes for document-set changes:
    1. Queued export bound to `search_id` fails with SEARCH_EXPIRED when scope membership or index version changes
       before worker execution, while an unbound export recomputes over the current document set.
    2. Whole-corpus search computes document-set signature from existing DB documents (not static 'all') and restricts
       CWB search when documents were deleted before reindex runs: old `search_id` page/export returns SEARCH_EXPIRED,
       and fresh search / unbound export excludes deleted documents.
    """
    import json

    from services.api.storage import export_path
    from services.worker import main as worker

    # ---- 1. Filtered queued export: bound (`search_id`) vs unbound when metadata changes in queue ----
    cg = make_corpus(
        owner, project, "排队绑定", {"left.txt": "one cat", "right.txt": "two cat"}
    )
    ep_g = f"/api/corpora/{cg['id']}/documents"
    docs_g = owner.get(ep_g).json()["items"]
    for d in docs_g:
        r = owner.patch(f"{ep_g}/{d['id']}", json={"metadata": {"genre": "news"}})
        assert r.status_code == 200, r.text
    drain()

    filt_body = {
        "profile": "antconc",
        "scope": {**scope(cg), "filter": {"genre": "news"}},
        "query": "cat",
    }
    res_g = owner.post("/api/search", json=filt_body).json()
    assert res_g["counts"]["hits"] == 2
    sid_g = res_g["search_id"]

    bound_r = owner.post(
        "/api/search/export",
        json={**filt_body, "search_id": sid_g, "format": "csv"},
    )
    unbound_r = owner.post(
        "/api/search/export",
        json={**filt_body, "format": "csv"},
    )
    assert bound_r.status_code == 200 and unbound_r.status_code == 200
    bound_id = bound_r.json()["id"]
    unbound_id = unbound_r.json()["id"]

    # Change one doc to fiction; run ONLY export worker before queued reindex runs
    assert (
        owner.patch(
            f"{ep_g}/{docs_g[0]['id']}", json={"metadata": {"genre": "fiction"}}
        ).status_code
        == 200
    )
    monkeypatch.setenv("WORKER_KINDS", "export")
    assert worker.run_once() is True
    assert worker.run_once() is True
    monkeypatch.delenv("WORKER_KINDS", raising=False)

    j_bound = owner.get(f"/api/jobs/{bound_id}").json()
    assert j_bound["state"] == "failed", j_bound
    assert j_bound["error"]["code"] == "SEARCH_EXPIRED"
    assert j_bound["error"]["message"] == "语料已变化，请重新检索后导出"
    assert not export_path(uuid.UUID(bound_id), "csv").exists()

    j_unbound = owner.get(f"/api/jobs/{unbound_id}").json()
    assert j_unbound["state"] == "succeeded", j_unbound
    assert j_unbound["result"]["hits"] == j_unbound["result"]["rows"] == 1
    unbound_csv = list(
        csv.reader(
            io.StringIO(
                owner.get(f"/api/jobs/{unbound_id}/download").content.decode(
                    "utf-8-sig"
                )
            )
        )
    )
    hidx = next(i for i, row in enumerate(unbound_csv) if row and row[0] == "命中 ID")
    doc_col = unbound_csv[hidx].index("文档 ID")
    assert [row[doc_col] for row in unbound_csv[hidx + 1 :]] == [docs_g[1]["id"]]
    drain()

    # Also verify index-version change while a bound export is queued fails with SEARCH_EXPIRED
    whole_g = {"profile": "antconc", "scope": scope(cg), "query": "cat"}
    res_ver = owner.post("/api/search", json=whole_g).json()
    bound_ver = owner.post(
        "/api/search/export",
        json={**whole_g, "search_id": res_ver["search_id"], "format": "csv"},
    ).json()
    # Upload a third document and run ONLY import+index before export runs
    up_r = owner.post(
        ep_g,
        data={"metadata": json.dumps({"genre": "news"})},
        files=[("files", ("third.txt", b"three cat", "text/plain"))],
    )
    assert up_r.status_code == 200
    monkeypatch.setenv("WORKER_KINDS", "import,index,antconc_index")
    while worker.run_once():
        pass
    monkeypatch.setenv("WORKER_KINDS", "export")
    assert worker.run_once() is True
    monkeypatch.delenv("WORKER_KINDS", raising=False)
    j_ver = owner.get(f"/api/jobs/{bound_ver['id']}").json()
    assert j_ver["state"] == "failed", j_ver
    assert j_ver["error"]["code"] == "SEARCH_EXPIRED"
    assert j_ver["error"]["message"] == "语料已变化，请重新检索后导出"

    # ---- 2. Whole-corpus document deletion before reindex runs ----
    cd = make_corpus(
        owner, project, "全库删文", {"a.txt": "one cat", "b.txt": "two cat"}
    )
    ep_d = f"/api/corpora/{cd['id']}/documents"
    whole_d = {
        "profile": "antconc",
        "scope": scope(cd),
        "query": "cat",
        "sort": "position",
        "page_size": 1,
    }
    old_d = owner.post("/api/search", json=whole_d).json()
    assert old_d["counts"] == {"hits": 2, "documents": 2, "complete": True}
    sid_d = old_d["search_id"]
    p2_before = owner.post(
        "/api/search", json={**whole_d, "search_id": sid_d, "page": 2}
    ).json()
    deleted_doc_id = p2_before["items"][0]["document_id"]
    kept_doc_id = old_d["items"][0]["document_id"]
    assert deleted_doc_id != kept_doc_id

    # Enqueue both a bound export and an unbound export BEFORE deleting the document
    q_bound_d = owner.post(
        "/api/search/export",
        json={**whole_d, "search_id": sid_d, "format": "csv"},
    ).json()["id"]
    q_unbound_d = owner.post(
        "/api/search/export",
        json={**whole_d, "format": "csv"},
    ).json()["id"]

    # Delete page-2 document while reindex stays queued
    assert owner.delete(f"{ep_d}/{deleted_doc_id}").status_code == 204
    assert owner.get(f"/api/corpora/{cd['id']}").json()["status"] == "stale"

    # Old search_id page 2 -> 409 SEARCH_EXPIRED
    error(
        owner.post("/api/search", json={**whole_d, "search_id": sid_d, "page": 2}),
        409,
        "SEARCH_EXPIRED",
    )
    # Newly submitted export with old search_id -> 409 SEARCH_EXPIRED
    error(
        owner.post(
            "/api/search/export",
            json={**whole_d, "search_id": sid_d, "format": "csv"},
        ),
        409,
        "SEARCH_EXPIRED",
    )

    # Execute queued exports BEFORE reindex runs
    monkeypatch.setenv("WORKER_KINDS", "export")
    assert worker.run_once() is True
    assert worker.run_once() is True
    monkeypatch.delenv("WORKER_KINDS", raising=False)

    jb_d = owner.get(f"/api/jobs/{q_bound_d}").json()
    assert jb_d["state"] == "failed", jb_d
    assert jb_d["error"]["code"] == "SEARCH_EXPIRED"
    assert jb_d["error"]["message"] == "语料已变化，请重新检索后导出"

    ju_d = owner.get(f"/api/jobs/{q_unbound_d}").json()
    assert ju_d["state"] == "succeeded", ju_d
    assert ju_d["result"]["hits"] == ju_d["result"]["rows"] == 1
    d_csv = list(
        csv.reader(
            io.StringIO(
                owner.get(f"/api/jobs/{q_unbound_d}/download").content.decode(
                    "utf-8-sig"
                )
            )
        )
    )
    dh = next(i for i, row in enumerate(d_csv) if row and row[0] == "命中 ID")
    ddoc_col = d_csv[dh].index("文档 ID")
    assert [row[ddoc_col] for row in d_csv[dh + 1 :]] == [kept_doc_id]

    # Fresh whole-corpus search BEFORE reindex runs excludes deleted_doc_id
    fresh_d = owner.post("/api/search", json={**whole_d, "page_size": 10}).json()
    assert fresh_d["counts"] == {"hits": 1, "documents": 1, "complete": True}
    assert [it["document_id"] for it in fresh_d["items"]] == [kept_doc_id]
    assert all(it["document_title"] != "" for it in fresh_d["items"])
    drain()

    # ---- 3. Platform profile keeps P1 old-index validity across paging and bound export until reindex ----
    cp = make_corpus(
        owner, project, "平台旧索引一致性", {"a.txt": "one cat", "b.txt": "two cat"}
    )
    ep_p = f"/api/corpora/{cp['id']}/documents"
    plat_body = {
        "scope": scope(cp),
        "query": "cat",
        "sort": "position",
        "page_size": 1,
    }
    plat_p1 = owner.post("/api/search", json=plat_body).json()
    assert plat_p1["counts"]["hits"] == 2
    plat_sid = plat_p1["search_id"]
    plat_p2_before = owner.post(
        "/api/search", json={**plat_body, "search_id": plat_sid, "page": 2}
    ).json()
    plat_deleted_doc = plat_p2_before["items"][0]["document_id"]

    # Queue a platform bound export BEFORE deleting the second document
    plat_queued_before = owner.post(
        "/api/search/export",
        json={**plat_body, "search_id": plat_sid, "format": "csv"},
    )
    assert plat_queued_before.status_code == 200
    plat_job1_id = plat_queued_before.json()["id"]

    # Delete second document while reindex stays queued (platform index_version unchanged)
    assert owner.delete(f"{ep_p}/{plat_deleted_doc}").status_code == 204
    assert owner.get(f"/api/corpora/{cp['id']}").json()["status"] == "stale"

    # Run queued bound export BEFORE reindex: must SUCCEED (consistent with platform paging)
    monkeypatch.setenv("WORKER_KINDS", "export")
    assert worker.run_once() is True
    monkeypatch.delenv("WORKER_KINDS", raising=False)
    pj1 = owner.get(f"/api/jobs/{plat_job1_id}").json()
    assert pj1["state"] == "succeeded", pj1
    assert pj1["result"]["hits"] == pj1["result"]["rows"] == 2

    # Platform page 2 with same old search_id BEFORE reindex: still 200 (2 hits)
    plat_p2_stale = owner.post(
        "/api/search", json={**plat_body, "search_id": plat_sid, "page": 2}
    )
    assert plat_p2_stale.status_code == 200
    assert plat_p2_stale.json()["counts"]["hits"] == 2

    # Re-submitting bound export with same old search_id BEFORE reindex: also 200 and succeeds with 2 rows
    plat_resub = owner.post(
        "/api/search/export",
        json={**plat_body, "search_id": plat_sid, "format": "csv"},
    )
    assert plat_resub.status_code == 200
    plat_job2_id = plat_resub.json()["id"]
    monkeypatch.setenv("WORKER_KINDS", "export")
    assert worker.run_once() is True
    monkeypatch.delenv("WORKER_KINDS", raising=False)
    pj2 = owner.get(f"/api/jobs/{plat_job2_id}").json()
    assert pj2["state"] == "succeeded", pj2
    assert pj2["result"]["hits"] == pj2["result"]["rows"] == 2

    # Once reindex finishes (index_version changes), both paging and queued/new bound exports expire together
    plat_job3_id = owner.post(
        "/api/search/export",
        json={**plat_body, "search_id": plat_sid, "format": "csv"},
    ).json()["id"]
    monkeypatch.setenv("WORKER_KINDS", "import,index,antconc_index")
    while worker.run_once():
        pass
    error(
        owner.post("/api/search", json={**plat_body, "search_id": plat_sid, "page": 2}),
        409,
        "SEARCH_EXPIRED",
    )
    error(
        owner.post(
            "/api/search/export",
            json={**plat_body, "search_id": plat_sid, "format": "csv"},
        ),
        409,
        "SEARCH_EXPIRED",
    )
    monkeypatch.setenv("WORKER_KINDS", "export")
    assert worker.run_once() is True
    monkeypatch.delenv("WORKER_KINDS", raising=False)
    pj3 = owner.get(f"/api/jobs/{plat_job3_id}").json()
    assert pj3["state"] == "failed", pj3
    assert pj3["error"]["code"] == "SEARCH_EXPIRED"
    assert pj3["error"]["message"] == "语料已变化，请重新检索后导出"
    drain()

