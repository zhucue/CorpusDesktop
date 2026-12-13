"""P15 batch U1 slice (contracts/p15.md §2.3, §2.5 items 1 and 2): corpora imported through the upload API with the
production parser and annotation (Stanza, jieba), read back from the database as the index job reads them,
projected with engine.words and built as an index. Every position has the word and offsets of the AntConc words of
the documents (antconc.document_words); on the EEB corpora a tag only narrows a word. Searches run
as the search endpoint runs them (tests/engine/searching.py).

Needs TEST_DATABASE_URL, CWB and, for the EEB corpora, the local benchmark data. The English one is annotated by
Stanza, about five minutes: marked nlp, so -m "not nlp" leaves it out."""

# ruff: noqa: F811 (fixtures are arguments of the same name)

import os
from array import array
from collections import Counter

import pytest

if not os.environ.get("TEST_DATABASE_URL"):
    pytest.skip("needs TEST_DATABASE_URL", allow_module_level=True)

from engine import antconc, cwb, query
from services.worker.tasks import source_of
from tests.api.conftest import (  # noqa: F401 (fixtures)
    clean,
    database,
    make_user,
    owner,
    project,
)
from tests.engine import test_antconc_acceptance as acc
from tests.engine.antconc import loader
from tests.engine.imported import EEB, EEB_BOTH, EEB_EN, built  # noqa: F401 (fixture)
from tests.engine.searching import Search

pytestmark = pytest.mark.cwb

TOP = 200


def _read(root, key, *attrs):
    """Attribute values and document-relative (start, end) of every position of an index, in corpus order."""
    args = ["-r", str(root / "registry"), "-C", key.upper()]
    for a in attrs:
        args += ["-P", a]
    lines = cwb._run(["cwb-decode", *args]).split("\n")[:-1]
    spans = array("i")
    spans.frombytes((cwb._home(root, key) / "offsets.bin").read_bytes())
    return [line.split("\t") for line in lines], list(zip(spans[0::2], spans[1::2]))


def test_main_index_has_the_antconc_words(built):
    """§2.5 item 1: as many positions, and at each one the same word, lower case, start and end; the documents and
    sentences stay."""
    documents = [antconc.document_words(d, source_of(d)) for _, d in built.docs]
    words = [w for d in documents for w in d]
    rows, spans = _read(built.root, built.key, "word", "lower")
    assert len(rows) == built.info.tokens > 0
    assert rows == [[query.stored(f), query.stored(f.lower())] for f, _, _ in words]
    assert spans == [(a, b) for _, a, b in words]
    entries = antconc.word_sequence(built.root, built.key).entries
    assert [n for _, _, n in entries] == [len(d) for d in documents]
    assert [d for d, _, _ in entries] == [i for i, _ in built.docs]
    # the index the import built for the platform is this one
    assert built.info.index_version == built.view["index_version"]
    stats = built.view["stats"]
    assert built.info.documents == stats["documents"]
    assert built.info.sentences == stats["sentences"]
    # words, without the punctuation and numbers among the tokens
    tokens = sum(len(s.tokens) for _, d in built.docs for s in d.sentences)
    assert built.info.tokens == stats["tokens"] < tokens


@pytest.mark.parametrize("built", EEB_BOTH, indirect=True)
def test_main_index_has_the_word_list_of_antconc(built):
    """The word list counted on the main index is the one AntConc exported."""
    it = loader.get(EEB[built.key])
    table = antconc.frequency(antconc.word_sequence(built.root, built.key).word_list())
    for entry in it["expected"]:
        acc.check_word(it, table, entry)


@pytest.mark.parametrize("built", EEB_BOTH, indirect=True)
def test_a_tag_only_narrows_a_word(built):
    """§2.5 item 2: for the most frequent words and every tag they occur with, `词/词性` finds at most what `词`
    finds and at least the words with that very tag; `{pos=}` with every tag of a word finds all that have one."""
    rows, _ = _read(built.root, built.key, "word", "pos")
    freq, tags = Counter(), {}
    for form, pos in rows:
        freq[form.lower()] += 1
        tags.setdefault(form.lower(), Counter())[pos] += 1
    search = Search(built.root, built.key)
    checked = 0
    for word, n in freq.most_common(TOP):
        assert search.count(word) == search.count(f'"{word}"') == n, word
        assert sum(tags[word].values()) == n, word
        none = query.PUNCT_TAGS | {
            "_"
        }  # a tag of punctuation cannot be asked for (§5.3)
        tagged = {pos: k for pos, k in tags[word].items() if pos not in none}
        for pos, k in tagged.items():
            assert k <= search.count(f"{word}/{pos}") <= n, (word, pos)
            checked += 1
        if tagged:
            every = search.count(f"{word}{{pos={'|'.join(tagged)}}}")
            assert every == sum(tagged.values()), word
    assert checked >= TOP


@pytest.mark.parametrize("built", [EEB_EN], indirect=True)
def test_lemmas_guessed_for_symbols_do_not_hide_a_word(built):
    """GREEN@, GREEN@SAI … have the Stanza lemmas Greenf, Greenfsai …; their word GREEN has the lemma green."""
    search = Search(built.root, built.key)
    assert search.count("green") == search.count("{lemma=green}") == 508


@pytest.mark.parametrize("built", EEB_BOTH, indirect=True)
def test_breakdown_links(built):
    """P15-B §4: use the original token annotations and reopen every link in the first hundred rows."""
    from engine import stats
    from tests.engine import hit_inputs

    zh = built.key == "eeb_zh_icu"
    cases = (
        [
            ("waste/NOUN", {}),
            ("th*/DET", {}),
            ("waste|recycling", {}),
            ("food $1-1 recycling", {}),
            ("food $2 recycling", {}),
            ("to", {}),
            ("waste +food", {}),
            ("The", {"case_sensitive": True}),
            ("recycling", {}),
            ("of -the", {"no_cross": False}),
        ]
        if not zh
        else [
            ("回*", {}),
            ("廚|餘", {}),
            ("廚 $1-1 回收", {}),
            ("廚 $2 回收", {}),
            ("回收 +廚", {}),
            ("环保署", {"script_variants": True}),
            ("收", {"match": "substring"}),
            ("/v", {}),
            ("/n", {}),
            ("綠", {"case_sensitive": True}),
        ]
    )
    meta = {doc: {"group": i % 3} for i, (doc, _) in enumerate(built.docs)}
    search = Search(built.root, built.key)
    counts = Counter()
    for text, opts in cases:
        for by in ["word", "pos", "lemma", "left1", "right1", "meta:group"]:
            table = hit_inputs.breakdown(
                search.seq, text, by, doc_meta=meta, numeric=True, **opts
            )
            assert table.totals["hits"], (text, opts)
            if by == "pos" and text in ("/v", "/n"):
                assert any(
                    r["key"] == text[1:] and r["search_query"] == '/"' + text[1:] + '"'
                    for r in table.rows
                )
            for row in table.rows[:100]:
                q = row["search_query"]
                if q is None:
                    assert (
                        stats.NO_VALUE in row["key"]
                        or (by == "lemma" and "|" in text)
                        or (
                            by in ("pos", "lemma")
                            and ("$2" in text or opts.get("match") == "substring")
                        )
                    ), (text, by, row)
                    counts[by, "null"] += 1
                    continue
                scope = search
                if by == "meta:group":
                    scope = Search(
                        built.root,
                        built.key,
                        [d for d, v in meta.items() if v["group"] == row["bin_value"]],
                    )
                if opts.get("script_variants"):
                    q = query.script_variants(q, search.seq.tagset)
                near = row.get("search_collocate")
                hits = scope.count(
                    q,
                    no_cross=row["search_no_cross"],
                    match=row.get("search_match", opts.get("match", "word")),
                    case_sensitive=opts.get("case_sensitive", False),
                    collocate=antconc.CollocateFilter(**near) if near else None,
                )
                assert hits == row["values"]["freq"], (built.key, text, by, row, hits)
                counts[by, "ok"] += 1
    print("CHECKED", built.key, dict(counts))
