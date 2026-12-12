"""P15 batch U1 slice (contracts/p15.md §2.3, §2.5 items 1 and 2): corpora imported through the upload API with the
production parser and annotation (Stanza, jieba), read back from the database as the index job reads them,
projected with engine.words and built as a main index, next to the AntConc word sequence of the same documents.
Every position of the two has the same word and offsets; on the EEB corpora a tag only narrows a word.

Needs TEST_DATABASE_URL, CWB and, for the EEB corpora, the local benchmark data. The English one is annotated by
Stanza, about five minutes: marked nlp, so -m "not nlp" leaves it out."""

import os
import unicodedata
from array import array
from collections import Counter
from types import SimpleNamespace

import pytest

if not os.environ.get("TEST_DATABASE_URL"):
    pytest.skip("needs TEST_DATABASE_URL", allow_module_level=True)

from sqlalchemy import select

from engine import antconc, cwb, query, words
from services.api.db import session
from services.api.models import Document
from services.worker.antconc_tasks import source_of
from services.worker.tasks import _load_documents
from tests.api.conftest import (  # noqa: F401 (fixtures)
    clean,
    database,
    drain,
    make_user,
    owner,
    project,
    upload,
)
from tests.api.test_p13_acceptance_api import _corpus as import_benchmark
from tests.engine import test_antconc_acceptance as acc
from tests.engine.antconc import loader
from tests.engine.test_words import FIX

pytestmark = pytest.mark.cwb

# the AntConc word list of each benchmark corpus; CoNLL-U samples by language
EEB = {"eeb_en": "eeb.t2.wordlist_en", "eeb_zh_icu": "eeb.t2.wordlist_zh"}
CONLLU = {"ud_en_ewt_sample": "en", "zh_sample": "zh"}
TOP = 200
EEB_EN = pytest.param("eeb_en", marks=pytest.mark.nlp)
EEB_BOTH = [EEB_EN, "eeb_zh_icu"]

_built = {}


@pytest.fixture(params=[*EEB_BOTH, *CONLLU])
def built(request, tmp_path_factory):
    key = request.param
    if key not in _built:
        if key in EEB:
            acc._available(loader.get(EEB[key]))
        client = request.getfixturevalue("owner")
        project_ = request.getfixturevalue("project")
        _built[key] = _build(key, client, project_, tmp_path_factory.mktemp(key))
    return _built[key]


def _build(key, client, project_, root):
    if key in EEB:
        corpus_id = import_benchmark(client, project_, key)["corpus_id"]
    else:
        corpus_id = _import_conllu(client, project_, key)
    view = client.get(f"/api/corpora/{corpus_id}").json()
    with session() as db:
        rows = db.execute(
            select(Document.id, Document.token_count)
            .where(Document.corpus_id == corpus_id)
            .order_by(Document.created_at, Document.id)
        ).all()
    run = SimpleNamespace(progress=lambda *a: None)
    docs = [(str(i), d) for i, d in _load_documents(rows, run)]
    sequence = antconc.build(
        root, key, ((i, antconc.document_words(d, source_of(d))) for i, d in docs)
    )
    # the same word sequence as the one the import built
    assert sequence.version == view["antconc_index"]["version"]
    info = cwb.build(
        root,
        key,
        (words.project(d, source_of(d)) for _, d in docs),
        (i for i, _ in docs),
    )
    return SimpleNamespace(
        key=key, root=root, docs=docs, view=view, info=info, sequence=sequence
    )


def _import_conllu(client, project_, key):
    name = key.replace("_", "-") + ".conllu"
    r = client.post(
        f"/api/projects/{project_['id']}/corpora",
        json={"name": key, "language": CONLLU[key]},
    )
    corpus_id = r.json()["id"]
    r = upload(client, corpus_id, {name: (FIX / name).read_text(encoding="utf-8")})
    assert r.status_code == 200, r.text
    drain()
    job = client.get(f"/api/jobs/{r.json()['id']}").json()
    assert job["state"] == "succeeded", job
    return corpus_id


def _read(root, key, *attrs):
    """Attribute values and document-relative (start, end) of every position of an index, in corpus order."""
    args = ["-r", str(root / "registry"), "-C", key.upper()]
    for a in attrs:
        args += ["-P", a]
    lines = cwb._run(["cwb-decode", *args]).split("\n")[:-1]
    spans = array("i")
    spans.frombytes((cwb._home(root, key) / "offsets.bin").read_bytes())
    return [line.split("\t") for line in lines], list(zip(spans[0::2], spans[1::2]))


def _main_words(b):
    """[(document id, [(form, start, end)])] of the projected main index. CWB stores NFC, so a form is read from
    the text when its NFC is the stored value (the parts of a multiword token are not in the text)."""
    rows, spans = _read(b.root, b.key, "word")
    assert len(rows) == len(spans) == b.info.tokens
    ranges = cwb.doc_ranges(b.root, b.key)
    out = []
    for i, d in b.docs:
        first, last = ranges.get(i, (0, -1))
        items = []
        for (value,), (start, end) in zip(
            rows[first : last + 1], spans[first : last + 1]
        ):
            text = d.text[start:end]
            same = unicodedata.normalize("NFC", text) == value
            items.append((text if same else value, start, end))
        out.append((i, items))
    assert sum(len(items) for _, items in out) == len(rows)
    return out


def test_main_index_has_the_antconc_words(built):
    """§2.5 item 1: as many positions, and at each one the same lower case, start and end; the sentences stay."""
    rows, spans = _read(built.root, antconc.index_key(built.key), "word", "lower")
    assert len(rows) == len(spans) == built.sequence.tokens == built.info.tokens > 0
    main = [item for _, items in _main_words(built) for item in items]
    assert [(form.lower(), a, b) for form, a, b in main] == [
        (antconc._read(lower), a, b) for (_, lower), (a, b) in zip(rows, spans)
    ]
    assert [form for form, _, _ in main] == [antconc._read(word) for word, _ in rows]
    stats = built.view["stats"]
    assert built.info.documents == stats["documents"]
    assert built.info.sentences == stats["sentences"]
    assert built.info.tokens < stats["tokens"]  # punctuation and numbers are gone


@pytest.mark.parametrize("built", EEB_BOTH, indirect=True)
def test_main_index_has_the_word_list_of_antconc(built):
    """The word list counted on the main index is the one AntConc exported."""
    it = loader.get(EEB[built.key])
    forms = [(i, [form for form, _, _ in items]) for i, items in _main_words(built)]
    table = antconc.frequency(antconc.WordList.from_words(forms))
    for entry in it["expected"]:
        acc.check_word(it, table, entry)


def _hits(b, cqp):
    return len(cwb.query_rows(b.root, b.key, cqp, restrict=None))


@pytest.mark.parametrize("built", EEB_BOTH, indirect=True)
def test_a_tag_only_narrows_a_word(built):
    """§2.5 item 2: for the most frequent words and every tag they occur with, `词/词性` finds at most what `词`
    finds, and the raw values of pos (empty included) add up to it."""
    rows, _ = _read(built.root, built.key, "word", "pos")
    freq, tags = Counter(), {}
    for form, pos in rows:
        freq[form.lower()] += 1
        tags.setdefault(form.lower(), Counter())[pos] += 1
    tagset = cwb.tagset(built.root, built.key)

    def hits(cqp):
        return _hits(built, cqp)

    checked = 0
    for word, n in freq.most_common(TOP):
        # quoted, a Chinese string is a whole word in the present syntax
        whole = f'"{word}"' if query._CJK.search(word) else word
        assert hits(query.compile(query.parse(whole, tagset=tagset))) == n, word
        raw = {pos: hits(f'[word="{word}" %c & pos="{pos}"]') for pos in tags[word]}
        assert raw == dict(tags[word]) and sum(raw.values()) == n, word
        for pos in tags[word]:
            if pos == "_":
                continue
            tagged = hits(query.compile(query.parse(f"{whole}/{pos}", tagset=tagset)))
            assert tags[word][pos] <= tagged <= n, (word, pos)
            checked += 1
    assert checked >= TOP


@pytest.mark.parametrize("built", [EEB_EN], indirect=True)
def test_lemmas_guessed_for_symbols_do_not_hide_a_word(built):
    """GREEN@, GREEN@SAI … have the Stanza lemmas Greenf, Greenfsai …; their word GREEN has the lemma green. The
    lemma is asked as {lemma=green} will be (§5.2): the index's, ignoring case."""
    assert _hits(built, '[word="green" %c]') == 508
    assert _hits(built, '[lemma="green" %c]') == 508
