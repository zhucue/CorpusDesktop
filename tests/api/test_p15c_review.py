"""Document scopes, note references and assistant write validation."""

from tests.api import test_semantic as semantic
from tests.api import test_stats_p10_api as stats
from tests.api.conftest import drain, upload
from tests.api.test_kb import create_note
from tests.api.test_p15_layers import document

en = stats.en
real = stats.real
corpus = semantic.corpus
fake_embed = semantic.fake_embed


def test_single_document_semantic(owner, corpus):
    semantic.build(owner, corpus["id"])
    drain()
    scope = {"corpus_id": corpus["id"], "document_id": document(owner, corpus, "b")}
    rows = semantic.semantic(owner, scope, top=10).json()["items"]
    assert [r["document_title"] for r in rows] == ["b", "b"]


def test_terms_and_translation_pairs_only_selected_document(
    owner, project, monkeypatch, real
):
    from services.worker import kb_tasks

    c = owner.post(
        f"/api/projects/{project['id']}/corpora",
        json={"name": "平行", "language": "en"},
    ).json()
    # Each fake TMX numbers its IDs from en0 / zh0, so import them as separate batches.
    upload(
        owner,
        c["id"],
        {"one.tmx": "machine translation\t机器 翻译\nmachine translation\t机器 翻译"},
    )
    drain()
    upload(
        owner,
        c["id"],
        {"two.tmx": "language study\t语言 研究\nlanguage study\t语言 研究"},
    )
    drain()
    docs = owner.get(f"/api/corpora/{c['id']}/documents").json()["items"]
    selected = next(
        d["id"] for d in docs if d["title"].startswith("one") and d["language"] == "en"
    )
    seen = []
    translate = kb_tasks.kbterms.translate

    def capture(cands, pairs):
        seen.extend(pairs)
        return translate(cands, iter(seen))

    monkeypatch.setattr(kb_tasks.kbterms, "translate", capture)
    base = f"/api/projects/{project['id']}/kb/terms"
    r = owner.post(
        base + "/extract",
        json={
            "source": "corpus",
            "method": "pos_pattern",
            "scope": {"corpus_id": c["id"], "document_id": selected},
        },
    )
    assert r.status_code == 200, r.text
    drain()
    job = owner.get("/api/jobs/" + r.json()["id"]).json()
    assert job["state"] == "succeeded", job
    terms = owner.get(base).json()["items"]
    assert [t["term"] for t in terms] == ["machine translation"]
    assert len(seen) == 2 and terms[0]["translations"] == [
        {"language": "zh", "text": "机器翻译"}
    ]
    seen.clear()
    target = next(
        d["id"] for d in docs if d["title"].startswith("one") and d["language"] == "zh"
    )
    r = owner.post(
        base + "/extract",
        json={
            "source": "corpus",
            "method": "pos_pattern",
            "scope": {"corpus_id": c["id"], "document_id": target},
        },
    )
    assert r.status_code == 200
    drain()
    assert len(seen) == 2
    zh = next(t for t in owner.get(base).json()["items"] if t["term"] == "机器翻译")
    assert zh["translations"] == [{"language": "en", "text": "machine translation"}]


def test_document_statistics(owner, project, en):
    scope = {"corpus_id": en["id"], "document_id": document(owner, en, "a")}
    vocab = owner.get(f"/api/projects/{project['id']}/vocab-lists").json()["items"][0][
        "id"
    ]
    for sc in (scope, {"corpus_id": en["id"], "filter": {"genre": "news"}}):

        def run(m, sc=sc, **kw):
            return stats.run_stat(owner, m, {"scope": sc, **kw})

        assert sum(r["values"]["freq"] for r in run("frequency")["rows"]) == 12
        ng = run("ngrams", n=2)
        assert ng["totals"]["tokens"] == 12 and all(
            "plans" not in r["values"]["ngram"] for r in ng["rows"]
        )
        kw = stats.run_stat(
            owner,
            "keywords",
            {
                "target": sc,
                "reference": {"corpus_id": en["id"]},
                "items": ["plans", "mistakes"],
            },
        )
        assert (kw["totals"]["target_tokens"], kw["totals"]["ref_tokens"]) == (12, 21)
        assert [r["values"]["title"] for r in run("text_metrics")["rows"]] == ["a"]
        assert run("vocab_profile", list_id=vocab)["totals"]["words"] == 12
        for sketch in [
            run("word_sketch", lemma="make", min_freq=1),
            run("sketch_diff", lemma_a="make", lemma_b="take", min_freq=1),
        ]:
            objects = {
                r["values"]["collocate"]
                for r in sketch["rows"]
                if r["values"]["relation"] == "object"
            }
            assert objects == {"decision", "mistakes"}


def test_note_stat_row_label(owner, project, en):
    from services.worker.kb_tasks import _ref_lines

    scope = {"corpus_id": en["id"]}
    vocab = owner.get(f"/api/projects/{project['id']}/vocab-lists").json()["items"][0][
        "id"
    ]
    refs = []
    for method, body in [
        ("distribution", {"scope": scope, "query": "make"}),
        ("text_metrics", {"scope": scope}),
        ("vocab_profile", {"scope": scope, "by": "document", "list_id": vocab}),
        (
            "compare",
            {
                "items": [
                    {"scope": scope, "query": q, "label": q + " 的频次"}
                    for q in ("make", "take")
                ]
            },
        ),
        ("word_sketch", {"scope": scope, "lemma": "make", "min_freq": 1}),
        (
            "sketch_diff",
            {"scope": scope, "lemma_a": "make", "lemma_b": "take", "min_freq": 1},
        ),
    ]:
        result = stats.run_stat(owner, method, body)
        row = result["rows"][0]
        v = row["values"]
        label = (
            f"{v['relation_label']} · {v['collocate']}"
            if method in ("word_sketch", "sketch_diff")
            else v["label"]
            if method == "compare"
            else "a"
        )
        refs.append(
            (
                {
                    "kind": "stat",
                    "ref": {"stat_id": result["id"], "row_key": row["key"]},
                },
                label,
            )
        )
    note = create_note(owner, project, "研究记录")
    for body, label in refs:
        response = owner.post(f"/api/kb/documents/{note['id']}/refs", json=body)
        assert response.status_code == 200, response.text
        ref = response.json()["ref"]
        assert ref["row_label"] == label
        assert _ref_lines("stat", ref)[1][0].endswith("：" + label)


def test_invalid_ref_preflight(owner, project):
    url = f"/api/projects/{project['id']}/kb/refs/validate"
    assert owner.post(url, json={"refs": []}).json() == {"valid": True}
    r = owner.post(
        url,
        json={
            "refs": [
                {
                    "kind": "stat",
                    "ref": {"stat_id": "00000000-0000-0000-0000-000000000000"},
                }
            ]
        },
    )
    assert r.status_code == 404 and r.json()["error"]["code"] == "NOT_FOUND"
