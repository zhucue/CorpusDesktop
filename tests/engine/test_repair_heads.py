"""services/worker/repair_heads.py (contracts/p15.md §7.3) on corpora imported through the upload API with the real
parsers and engine, stored with the heads the import wrote before engine.nlp._joined: numbered from the start of each
part that Stanza found in a supplied sentence. Needs TEST_DATABASE_URL and CWB; the last test also Stanza."""

import os
import re
from types import SimpleNamespace

import pytest

if not os.environ.get("TEST_DATABASE_URL"):
    pytest.skip("needs TEST_DATABASE_URL", allow_module_level=True)

from sqlalchemy import text

from engine import nlp
from engine.model import Document, Sentence
from services.api.db import session, transaction
from services.worker import repair_heads
from tests.api.conftest import (  # noqa: F401 (fixtures)
    clean,
    database,
    drain,
    make_user,
    owner,
    project,
    upload,
)
from tests.api.test_annotations import act, make_layer

pytestmark = pytest.mark.cwb

TMX = """<?xml version="1.0" encoding="UTF-8"?>
<tmx version="1.4"><header srclang="en" datatype="plaintext" segtype="sentence" adminlang="en"
 creationtool="t" creationtoolversion="1" o-tmf="none"/><body>{}</body></tmx>"""
UNIT = '<tu><tuv xml:lang="en"><seg>{}</seg></tuv><tuv xml:lang="zh"><seg>{}</seg></tuv></tu>'
PAIRS = [
    ("It rains.", "下雨了。"),
    ("Stop now. He left early. Why?", "别说了。他早走了。为什么？"),
    ("Go home. Sleep well.", "回家。好好睡。"),
]
CONLLU = """# text = Go home . Sleep well .
1\tGo\tgo\tVERB\t_\t_\t0\troot\t_\t_
2\thome\thome\tADV\t_\t_\t1\tadvmod\t_\t_
3\t.\t.\tPUNCT\t_\t_\t1\tpunct\t_\t_
4\tSleep\tsleep\tVERB\t_\t_\t0\troot\t_\t_
5\twell\twell\tADV\t_\t_\t4\tadvmod\t_\t_
6\t.\t.\tPUNCT\t_\t_\t4\tpunct\t_\t_

"""


def split_process(lang, texts):
    """In place of Stanza: a part ends at . or ?; its first word is the root, the others depend on it."""
    for t in texts:
        sents = []
        for part in re.finditer(r"[^.?]+[.?]?", t):
            tokens = []
            for m in re.finditer(r"\w+|[.?]", part[0]):
                word = SimpleNamespace(
                    text=m[0],
                    upos="X",
                    lemma=m[0].lower(),
                    head=1 if tokens else 0,
                    deprel="dep" if tokens else "root",
                )
                start = part.start() + m.start()
                tokens.append(
                    SimpleNamespace(
                        text=m[0],
                        start_char=start,
                        end_char=start + len(m[0]),
                        words=[word],
                    )
                )
            sents.append(SimpleNamespace(tokens=tokens))
        yield SimpleNamespace(sentences=sents)


def as_before(sents, base):
    """engine.nlp._joined as the import was: heads numbered within each part."""
    return [t for sent in sents for t in nlp._tokens(sent, base)]


def new_corpus(client, project_, files, language="en", name="平行"):
    c = client.post(
        f"/api/projects/{project_['id']}/corpora",
        json={"name": name, "language": language, "parallel": name == "平行"},
    ).json()
    r = upload(client, c["id"], files)
    assert r.status_code == 200, r.text
    drain()
    c["docs"] = {
        d["language"]: d["id"]
        for d in client.get(f"/api/corpora/{c['id']}/documents").json()["items"]
    }
    return c


def import_before(monkeypatch, client, project_, pairs=PAIRS):
    with monkeypatch.context() as m:
        m.setattr(nlp, "_joined", as_before)
        body = TMX.format("".join(UNIT.format(*p) for p in pairs))
        return new_corpus(client, project_, {"pair.tmx": body})


def tokens(doc_id):
    """[[(form, head, deprel)]] by sentence."""
    with session() as db:
        rows = db.execute(
            text(
                "SELECT s.idx, t.form, t.head, t.deprel FROM tokens t JOIN sentences s ON s.id = t.sentence_id"
                " WHERE s.document_id = :d ORDER BY s.idx, t.idx"
            ),
            {"d": doc_id},
        ).all()
    out = {}
    for s, *t in rows:
        out.setdefault(s, []).append(tuple(t))
    return [out[k] for k in sorted(out)]


def heads(doc_id):
    return [[t[1] for t in s] for s in tokens(doc_id)]


def dump(*tables):
    """Every row of the tables, to see that nothing at all was written."""
    with session() as db:
        return {
            t: db.execute(text(f"SELECT x::text FROM {t} x ORDER BY 1")).scalars().all()
            for t in tables
        }


def execute(sql, **values):
    with transaction() as db:
        assert db.execute(text(sql), values).rowcount


def annotations(layer):
    """{(sentence, token): (head, model_head, label, status, revision)} of a layer of one document"""
    with session() as db:
        rows = db.execute(
            text(
                "SELECT sentence_index, token_index, head, model_head, label, status, revision FROM annotations"
                " WHERE layer_id = :l ORDER BY 1, 2"
            ),
            {"l": layer["id"]},
        ).all()
    return {(s, t): tuple(rest) for s, t, *rest in rows}


OLD = [[0, 1, 1], [0, 1, 1, 0, 1, 1, 1, 0, 1], [0, 1, 1, 0, 1, 1]]
NEW = [[0, 1, 1], [0, 1, 1, 0, 4, 4, 4, 0, 8], [0, 1, 1, 0, 4, 4]]


@pytest.fixture
def workspace(request):
    """A logged-in owner and their project."""
    return request.getfixturevalue("owner"), request.getfixturevalue("project")


@pytest.fixture
def stanza(monkeypatch):
    monkeypatch.setattr(nlp, "_process", split_process)


def test_import_numbers_heads_within_the_sentence(stanza, workspace):
    body = TMX.format("".join(UNIT.format(*p) for p in PAIRS))
    c = new_corpus(*workspace, {"pair.tmx": body})
    assert heads(c["docs"]["en"]) == NEW


def test_repair_writes_heads_once(stanza, monkeypatch, workspace):
    c = import_before(monkeypatch, *workspace)
    en, zh = c["docs"]["en"], c["docs"]["zh"]
    assert heads(en) == OLD
    before, chinese = tokens(en), tokens(zh)
    everything = dump("tokens", "annotations", "corpora", "documents", "jobs")

    [count] = repair_heads.run(dry_run=True, say=lambda line: None).values()
    assert (count["sentences"], count["repaired"], count["tokens"]) == (2, 2, 6)
    assert dump(*everything) == everything

    said = []
    [again] = repair_heads.run(say=said.append).values()
    assert again == count and "已修正 2" in said[-1]
    assert heads(en) == NEW and tokens(zh) == chinese
    assert [[(f, d) for f, _, d in s] for s in tokens(en)] == [
        [(f, d) for f, _, d in s] for s in before
    ]

    repaired = dump(*everything)
    assert {k: v for k, v in repaired.items() if k != "tokens"} == {
        k: v for k, v in everything.items() if k != "tokens"
    }
    [count] = repair_heads.run(say=lambda line: None).values()
    assert (count["repaired"], count["unchanged"], count["tokens"]) == (0, 2, 0)
    assert dump(*everything) == repaired


def test_small_batches_give_the_same(stanza, monkeypatch, workspace):
    c = import_before(monkeypatch, *workspace)
    monkeypatch.setattr(repair_heads, "BATCH", 1)
    [count] = repair_heads.run(say=lambda line: None).values()
    assert count["repaired"] == 2 and heads(c["docs"]["en"]) == NEW


def test_skipped_sentences_stay(stanza, monkeypatch, workspace):
    """CoNLL-U documents, Chinese, and sentences whose tokens do not come back as stored."""
    c = import_before(monkeypatch, *workspace)
    en, zh = c["docs"]["en"], c["docs"]["zh"]
    given = new_corpus(*workspace, {"a.conllu": CONLLU}, name="依存")
    sentence = "SELECT id FROM sentences WHERE document_id = :d AND idx = :s"
    execute(
        f"UPDATE tokens SET lemma = 'other' WHERE sentence_id = ({sentence}) AND idx = 1",
        d=en,
        s=2,
    )
    execute(f"UPDATE tokens SET head = 0 WHERE sentence_id = ({sentence})", d=zh, s=1)
    conllu, chinese = tokens(given["docs"]["en"]), tokens(zh)
    counts = {str(k): v for k, v in repair_heads.run(say=lambda line: None).items()}
    parallel, ud = counts[c["id"]], counts[given["id"]]
    assert (parallel["sentences"], parallel["repaired"]) == (3, 1)
    assert parallel[repair_heads.NOT_STANZA] == parallel[repair_heads.DIFFERENT] == 1
    assert (ud["sentences"], ud["repaired"], ud[repair_heads.CONLLU]) == (1, 0, 1)
    assert heads(en) == [*NEW[:2], OLD[2]]
    assert tokens(given["docs"]["en"]) == conllu and tokens(zh) == chinese


def test_dependency_layers_follow_unless_edited(stanza, monkeypatch, workspace):
    c = import_before(monkeypatch, *workspace)
    en = c["docs"]["en"]
    dep, pos = (
        {**make_layer(*workspace, c, kind, document_ids=[en]), "_doc": en}
        for kind in ("dep", "pos")
    )
    # tokens 5–7 of sentence 1 (left early .) are in its second part and hold the copied head 1, now 4
    assert (
        act(workspace[0], dep, 1, 5, "modify", head=6).status_code == 200
    )  # another head
    assert (
        act(workspace[0], dep, 1, 6, "modify", label="obj").status_code == 200
    )  # label only
    assert act(workspace[0], dep, 1, 7, "confirm").status_code == 200
    assert (
        act(workspace[0], dep, 2, 5, "modify", head=4).status_code == 200
    )  # already right
    before, tags = annotations(dep), annotations(pos)
    assert before[1, 5][:2] == (6, 1) and before[1, 7][3] == "confirmed"

    [count] = repair_heads.run(dry_run=True, say=lambda line: None).values()
    assert annotations(dep) == before
    said = []
    [done] = repair_heads.run(say=said.append).values()
    assert done == count
    after = annotations(dep)
    assert after[1, 5] == (6, 4, *before[1, 5][2:4], before[1, 5][4] + 1)  # head kept
    assert after[1, 6] == (4, 4, "obj", "modified", before[1, 6][4] + 1)
    assert after[1, 7] == (4, 4, *before[1, 7][2:4], before[1, 7][4] + 1)
    assert after[1, 9][:2] == (8, 8)
    assert after[2, 5][:2] == (4, 4) and after[2, 6][:2] == (4, 4)
    changed = {(1, 5), (1, 6), (1, 7), (1, 9), (2, 5), (2, 6)}
    assert {k for k in after if after[k] != before[k]} == changed
    assert annotations(pos) == tags
    assert (count["layer_rows"], count["layer_head"], count["layer_model_head"]) == (
        6,
        4,
        6,
    )
    assert count["layer_kept"] == 1 and "1 层" in said[-1]

    state = dump("tokens", "annotations", "annotation_layers")
    [again] = repair_heads.run(say=lambda line: None).values()
    assert again["layer_rows"] == again["layer_head"] == again["layer_model_head"] == 0
    assert dump(*state) == state


@pytest.mark.nlp
def test_with_stanza(monkeypatch, workspace):
    """Real annotation: every repaired head lies in the part of its own sentence, and equals a fresh import."""
    pairs = [
        ("Stop talking now. He left the house early. Why did she cry?", "别说了。"),
        ("I don't know. Ask him.", "我不知道。问他。"),
        ("It was raining when we left.", "我们走时在下雨。"),
    ]
    c = import_before(monkeypatch, *workspace, pairs)
    en = c["docs"]["en"]
    before = tokens(en)
    [count] = repair_heads.run(say=lambda line: None).values()
    assert (count["sentences"], count["repaired"]) == (2, 2)
    assert count["deprels"] == 0
    after = tokens(en)
    assert after != before and after[2] == before[2]
    for (source, _), stored in zip(pairs, after):
        fresh = Document("", "en", source, {}, [Sentence(0, len(source), [])])
        nlp.annotate(fresh)
        assert stored == [(t.form, t.head, t.deprel) for t in fresh.sentences[0].tokens]
        ends = [i for i, t in enumerate(stored, 1) if t[0] in ".?"]
        part = [sum(e < i for e in ends) for i in range(1, len(stored) + 1)]
        for i, (_, head, _) in enumerate(stored):
            assert head == 0 or part[head - 1] == part[i]
