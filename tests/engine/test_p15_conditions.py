"""Acceptance 3 of contracts/p15.md §8.3: conditions never add hits. On the English and the Chinese EEB corpus and on a
parallel corpus, 20 words, 10 phrases and 3 lone span labels are searched without and with every condition of a
search, and with every two of them together, planned and counted as the search endpoint does.

Needs TEST_DATABASE_URL, CWB and the local benchmark data; Stanza for the two corpora with English (marked nlp)."""

# ruff: noqa: F811 (fixtures are arguments of the same name)

import os
from collections import Counter
from itertools import combinations, pairwise
from types import SimpleNamespace
from uuid import UUID
from xml.sax.saxutils import escape

import pytest

if not os.environ.get("TEST_DATABASE_URL"):
    pytest.skip("needs TEST_DATABASE_URL", allow_module_level=True)

from sqlalchemy import insert, select, text

from engine import nlp
from engine.words import project as project_words
from services.api.db import session, transaction
from services.api.models import Document, SpanAnnotation, User
from services.api.search import (
    AlignedInput,
    CollocateInput,
    LayersInput,
    Scope,
    SearchDefinition,
    aligned_keep,
    plan_request,
)
from services.worker.tasks import _load_documents, source_of
from tests.api.conftest import (  # noqa: F401 (fixtures)
    clean,
    database,
    drain,
    make_user,
    owner,
    project,
    upload,
)
from tests.api.test_annotations import label_set, make_layer
from tests.api.test_p13_acceptance_api import _corpus as import_benchmark
from tests.engine.antconc import loader
from tests.engine.imported import EEB_BOTH, built  # noqa: F401 (fixture)

pytestmark = pytest.mark.cwb

WORDS, PHRASES = 20, 10
LABELS = ("时态", "搭配", "用词")
TIMEOUT = 120


def occurrences(docs):
    """{(word,) or (word, next word): [(document, sentence, place in it)]}; phrases within a sentence only."""
    out = {}
    for doc_id, doc in docs:
        for s in doc.sentences:
            forms = [t.form.lower() for t in s.tokens]
            for i in range(len(forms)):
                for key in {tuple(forms[i : i + 1]), tuple(forms[i : i + 2])}:
                    out.setdefault(key, []).append((doc_id, s, i))
    return out


def chosen(found, size, n):
    """n words or phrases spread over the 200 most frequent ones, phrases first among those with a comma or the
    like inside some of their hits."""
    keys = [k for k in found if len(k) == size]
    keys.sort(key=lambda k: (-len(found[k]), k))
    if size == 2:
        crossed = [
            k for k in keys if any(s.tokens[i + 1].punct for _, s, i in found[k])
        ]
        keys = crossed[: n // 2] + [k for k in keys if k not in crossed[: n // 2]]
        return keys[: n // 2] + keys[n // 2 : 200 : 400 // n][: n - n // 2]
    return keys[:200][:: 200 // n]


def example(found, key):
    """An occurrence with two more words of its sentence after it, no punctuation between those two: the word and
    the phrase to ask for beside it."""
    size = len(key)
    for doc_id, s, i in found[key]:
        after = s.tokens[i + size : i + size + 3]
        for a, b in pairwise(after):
            if not b.punct:
                return doc_id, s.tokens[i], a.form, f"{a.form} {b.form}"
    return None


class Asked:
    """A search put together from conditions on its first word and beside it."""

    def __init__(self, first, rest=""):
        self.first, self.rest = first, rest
        self.pos, self.attrs, self.span, self.beside = "", {}, "", ""
        self.options = {}

    def text(self):
        attrs = ",".join(f"{k}={v}" for k, v in self.attrs.items())
        first = self.first + self.pos + (attrs and f"{{{attrs}}}") + self.span
        return " ".join(x for x in (first, self.rest) if x) + self.beside


def conditions(word, label, beside, phrase, other, n):
    """{name: what it does to an Asked} for a start whose first word is word (None: a lone label)."""

    def option(**kw):
        return lambda q: q.options.update(kw)

    def add(tail):
        return lambda q: setattr(q, "beside", q.beside + tail)

    out = {
        "+": add(f" +{phrase if n % 2 else beside}"),
        "-": add(f" -{beside if n % 2 else phrase}"),
        "collocate": option(
            collocate=CollocateInput(word=beside, window_left=5, window_right=5)
        ),
        "no_cross": option(no_cross=True),
    }
    if other:
        out["aligned"] = option(aligned=AlignedInput(op="+-"[n % 2], query=other))
    if word is not None:
        out["pos"] = lambda q: setattr(q, "pos", f"/{word.pos}")
        out["pos layer"] = lambda q: q.attrs.update(pos=word.pos)
        out["span layer"] = lambda q: setattr(q, "span", f"[{label}]")
        if word.lemma:
            out["lemma"] = lambda q: q.attrs.update(lemma=word.lemma)
    return out


def stored(corpus_id):
    """[(document id, projected document)] in index order."""
    with session() as db:
        rows = db.execute(
            select(Document.id, Document.token_count)
            .where(Document.corpus_id == corpus_id)
            .order_by(Document.created_at, Document.id)
        ).all()
    run = SimpleNamespace(progress=lambda *a: None)
    return [
        (str(i), project_words(d, source_of(d))) for i, d in _load_documents(rows, run)
    ]


def span_layer(client, project_, corpus_id, user_id, docs, examples):
    """Confirmed spans: the second to fourth word of every seventh sentence, and the word of each example."""
    r = client.post(
        f"/api/projects/{project_['id']}/layers",
        json={
            "corpus_id": corpus_id,
            "kind": "span",
            "name": "片段",
            "label_set_id": label_set(client, "learner-errors")["id"],
        },
    )
    assert r.status_code == 200, r.text
    marks = [
        (doc_id, s.tokens[1].start, s.tokens[3].end, LABELS[n % 3])
        for doc_id, doc in docs
        for n, s in enumerate(doc.sentences[::7])
        if len(s.tokens) > 3
    ]
    marks += [(d, w.start, w.end, LABELS[n % 3]) for n, (d, w, *_) in examples]
    layer = r.json()["id"]
    with transaction() as db:
        db.execute(
            insert(SpanAnnotation),
            [
                {
                    "layer_id": UUID(layer),
                    "annotator_id": user_id,
                    "document_id": UUID(doc),
                    "start_cp": a,
                    "end_cp": b,
                    "label": label,
                    "source": "human",
                    "status": "confirmed",
                    "updated_by": user_id,
                }
                for doc, a, b, label in marks
            ],
        )
    return layer


def check(client, project_, corpus_id, parallel):
    docs = stored(corpus_id)
    found = occurrences(docs)
    languages = {doc_id: doc.language for doc_id, doc in docs}
    starts = chosen(found, 1, WORDS) + chosen(found, 2, PHRASES)
    assert len(starts) == WORDS + PHRASES
    examples = [(n, example(found, key)) for n, key in enumerate(starts)]
    assert all(e for _, e in examples)
    user_id = UUID(client.user_id)
    spans = span_layer(client, project_, corpus_id, user_id, docs, examples)
    pos = make_layer(client, project_, {"id": corpus_id}, "pos")["id"]
    with transaction() as db:  # a layer that differs from the index
        db.execute(
            text(
                "UPDATE annotations SET status = 'modified', label = 'INTJ'"
                " WHERE layer_id = CAST(:l AS uuid) AND token_index % 5 = 0"
            ),
            {"l": pos},
        )
    layers = LayersInput(pos=pos, span=spans)
    with session() as db:
        user = db.get(User, user_id)
        keeps, sequence = {}, None

        def count(query, **options):
            nonlocal sequence
            scope = Scope(corpus_id=corpus_id)
            _, plan = plan_request(
                db,
                user,
                SearchDefinition(scope=scope, query=query, layers=layers, **options),
            )
            sequence = sequence or plan.words()
            key = str(options.get("aligned"))
            if key not in keeps:
                keeps[key] = aligned_keep(db, plan, TIMEOUT)
            return len(plan.rows(db, sequence, keeps[key], timeout=TIMEOUT))

        def asked(start, *changes):
            q = Asked(*start)
            for change in changes:
                change(q)
            return count(q.text(), **q.options), q

        # a frequent word of the other language, for the translation condition
        tops = {}
        if parallel:
            for code in set(languages.values()):
                words = Counter(
                    t.form.lower()
                    for i, doc in docs
                    if languages[i] != code
                    for s in doc.sentences
                    for t in s.tokens
                )
                tops[code] = [w for w, _ in words.most_common(40)]
        cases = []
        for n, (doc_id, word, beside, phrase) in examples:
            other = tops[languages[doc_id]][n] if parallel else None
            first = (starts[n][0], " ".join(starts[n][1:]))
            cases.append(
                (first, conditions(word, LABELS[n % 3], beside, phrase, other, n))
            )
        for n, label in enumerate(LABELS):
            doc_id, _, beside, phrase = examples[n][1]
            other = tops[languages[doc_id]][n] if parallel else None
            cases.append(
                ((f"[{label}]",), conditions(None, label, beside, phrase, other, n))
            )
        found_with, reduced = Counter(), Counter()
        for n, (start, changes) in enumerate(cases):
            plain, _ = asked(start)
            assert plain == len(found[starts[n]]) if n < WORDS else plain > 0, start
            one = {}
            for name, change in changes.items():
                one[name], q = asked(start, change)
                assert one[name] <= plain, (q.text(), q.options)
                found_with[name] += one[name] > 0
                reduced[name] += one[name] < plain
            for a, b in combinations(changes, 2):
                both, q = asked(start, changes[a], changes[b])
                assert both <= min(one[a], one[b]), (q.text(), q.options)
            # a phrase that is left out: the box only takes hits away
            _, _, phrase = examples[n % len(examples)][1][1:]
            left_out = f"{' '.join(x for x in start if x)} -{phrase}"
            free = count(left_out, no_cross=False)
            assert count(left_out, no_cross=True) <= free <= plain, left_out
        # each condition found something, and took something away
        for name in changes_of(cases):
            assert found_with[name] and reduced[name], (name, found_with, reduced)


def changes_of(cases):
    return {name for _, changes in cases for name in changes}


@pytest.mark.parametrize("built", EEB_BOTH, indirect=True)
def test_conditions_never_add_hits(built, owner, project, monkeypatch):
    """The corpus imported again with the annotation it has in built."""
    annotated = {doc.text: doc.sentences for _, doc in built.docs}

    def annotate(docs, progress=None):
        for d in docs:
            d.sentences = annotated[d.text]

    monkeypatch.setattr(nlp, "annotate_many", annotate)
    corpus_id = import_benchmark(owner, project, built.key)["corpus_id"]
    check(owner, project, corpus_id, parallel=False)


def tmx(documents=10):
    """The first official replies whose English and Chinese files have the same number of paragraphs, as a TMX file;
    the Chinese without the spaces of its segmentation."""

    def paragraphs(path):
        return [x.strip() for x in loader.read_text(path).splitlines() if x.strip()]

    zh = {p.name: paragraphs(p) for p in loader.corpus_files("lcq_zh_seg")}
    pairs, used = [], 0
    for p in sorted(loader.corpus_files("lcq_en"), key=lambda p: p.name):
        en = paragraphs(p)
        if used < documents and len(en) == len(zh.get(p.name, ())):
            pairs += zip(en, zh[p.name])
            used += 1
    assert used == documents
    units = "".join(
        f'<tu><tuv xml:lang="en"><seg>{escape(a)}</seg></tuv>'
        f'<tuv xml:lang="zh"><seg>{escape("".join(b.split()))}</seg></tuv></tu>'
        for a, b in pairs
    )
    head = '<header srclang="en" datatype="plaintext" segtype="paragraph"/>'
    return f'<tmx version="1.4">{head}<body>{units}</body></tmx>', len(pairs)


@pytest.mark.nlp
def test_conditions_never_add_hits_in_a_parallel_corpus(owner, project):
    content, pairs = tmx()
    r = owner.post(
        f"/api/projects/{project['id']}/corpora",
        json={"name": "答复", "language": "auto"},
    )
    corpus_id = r.json()["id"]
    r = upload(owner, corpus_id, {"replies.tmx": content})
    assert r.status_code == 200, r.text
    drain()
    job = owner.get(f"/api/jobs/{r.json()['id']}").json()
    assert job["state"] == "succeeded", job
    view = owner.get(f"/api/corpora/{corpus_id}").json()
    assert view["status"] == "ready" and view["parallel"] is True
    assert view["stats"]["sentences"] == 2 * pairs
    check(owner, project, corpus_id, parallel=True)
