"""Pure-Python reference for the words of a document and for the hits of a query, written from contracts/p15.md
independently of engine.words, engine.antconc, CQP and engine.query's matching; only the syntax tree comes from
engine.query.parse.

Words (§1.1, §1.2, §5.1): words_of gives, per sentence, the runs of letters with the annotations of the token holding
their first character. Hits (§5.3, §5.5): one per first word, ending at the shortest possible end; + and - keep the hits
whose sentence does or does not contain the condition. no_cross: a hit stays in a sentence and no word of it but the
first has punctuation before it; by default as soon as the query carries a POS or a condition.

Regenerate tests/golden/p1-queries.json:  PYTHONPATH=. uv run --no-project --with lxml python tests/engine/engine_reference.py
"""

import itertools
import json
import re
import unicodedata
from pathlib import Path
from typing import NamedTuple

from engine.parsers import parse as parse_file
from engine.query import Gap, parse

ROOT = Path(__file__).resolve().parents[2]
FIXTURE = ROOT / "tests/fixtures/ud-en-ewt-sample.conllu"
GOLDEN = ROOT / "tests/golden/p1-queries.json"

QUERIES = [
    "the",
    '"The"',
    "Google",
    "/v",
    "/PROPN",
    "have/v",
    "the /n",
    "in the",
    "the $2 of",
    "a $1-3 /n",
    "the|a /adj",
    "is|was|are /adv|/adj",
    "* of the",
    "Google +search",
    "the -of",
    "I +/v -not",
    "th??",
    "go*",
    '"s"',  # was "'s": a word holds letters only
    "/det /adj /noun -/propn",
]


class Word(NamedTuple):
    form: str
    pos: str | None
    lemma: str | None
    head: int | None  # number of the head word in the sentence; 0 root
    deprel: str | None
    start: int
    end: int
    punct: bool  # punctuation between the word before it and this one

    @property
    def low(self):
        return self.form.lower()


# ---------------------------------------------------------------- words


def _letter_runs(s):
    """[(start, end)] of the runs of letters, in the sense of str.isalpha."""
    out, at = [], 0
    for letters, run in itertools.groupby(s, str.isalpha):
        end = at + len(list(run))
        if letters:
            out.append((at, end))
        at = end
    return out


def _placed(doc, source):
    """[(sentence number, token number or None, form, start, end)] of every word."""
    out = []
    if source == "text":
        owner = {}  # character → the first token holding it
        for n, s in enumerate(doc.sentences):
            for i, t in enumerate(s.tokens):
                for cp in range(t.start, t.end):
                    owner.setdefault(cp, (n, i))
        for a, b in _letter_runs(doc.text):
            if a in owner:
                n, i = owner[a]
            else:
                before = [k for k, s in enumerate(doc.sentences) if s.start <= a]
                n, i = (before or [0])[-1], None
            out.append((n, i, doc.text[a:b], a, b))
        return out
    for n, s in enumerate(doc.sentences):
        for i, t in enumerate(s.tokens):
            surface = doc.text[t.start : t.end]
            for a, b in _letter_runs(t.form):
                # a part of a multiword token (à of au) has the place of the whole token
                inside = (t.start + a, t.start + b)
                start, end = inside if surface == t.form else (t.start, t.end)
                out.append((n, i, t.form[a:b], start, end))
    return out


SYMBOLS_IN_WORDS = "'’-‐‑&@·‧•・"


def _is_punctuation(text, cp, abbreviation_dots):
    """Whether the character between two words parts them (§5.1)."""
    c = text[cp]
    if not unicodedata.category(c).startswith("P") or cp in abbreviation_dots:
        return False
    left = text[cp - 1] if cp else " "
    right = text[cp + 1] if cp + 1 < len(text) else " "
    if c in SYMBOLS_IN_WORDS:
        return not (left.isalnum() and right.isalnum())
    if c in ".,:/" and left.isdigit() and right.isdigit():
        return False
    return not (c in "%‰" and left.isdigit())


def _lemma(token, number, form, end, source):
    """The lemma of the number-th word (from 0) of a token (§1.2)."""
    lemma = token.lemma
    if lemma is None or lemma in ("", "_"):
        return None
    usable = number == 0 and all(ch.isalpha() for ch in lemma)
    if usable and source == "text" and end <= token.end:
        usable = all(ch.isalpha() or ch in "'’" for ch in token.form)
    return lemma if usable else form.lower()


def words_of(doc, source="conllu"):
    """[[Word]]: the words of every sentence of a document."""
    placed = _placed(doc, source)
    dots = {
        t.end - 1
        for s in doc.sentences
        for t in s.tokens
        if doc.text[t.end - 1] == "." and any(ch.isalpha() for ch in t.form)
    }
    number = {}  # (sentence, token) → number of its first word in the sentence
    count = [0] * len(doc.sentences)
    for n, i, *_ in placed:
        count[n] += 1
        number.setdefault((n, i), count[n])
    out = [[] for _ in doc.sentences]
    for k, (n, i, form, start, end) in enumerate(placed):
        punct = False
        if k:
            pn, pi, _, _, before = placed[k - 1]
            if i is None or (pn, pi) != (n, i):
                punct = any(
                    _is_punctuation(doc.text, cp, dots) for cp in range(before, start)
                )
        if i is None:
            out[n].append(Word(form, None, form.lower(), None, None, start, end, punct))
            continue
        t = doc.sentences[n].tokens[i]
        nth = len(out[n]) + 1 - number[(n, i)]
        head, deprel = t.head, t.deprel
        if head:
            head = number.get((n, head - 1))
            deprel = deprel if head else None
        lemma = _lemma(t, nth, form, end, source)
        out[n].append(Word(form, t.pos, lemma, head, deprel, start, end, punct))
    return out


# ---------------------------------------------------------------- hits


def _word_ok(atom, w) -> bool:
    if atom.pos and w.pos not in atom.pos:
        return False
    if atom.kind == "any":
        return True
    pattern, word = atom.text.lower(), w.low
    if atom.kind == "exact":
        return word == pattern
    rx = "".join({"*": ".*", "?": "."}.get(c) or re.escape(c) for c in pattern)
    return re.fullmatch(rx, word) is not None


def matches(items, words, parted=()) -> list[tuple[int, int]]:
    """[(i, j)]: the hits words[i:j] of a sequence. parted: the numbers of the words a hit cannot run on into."""
    parted = set(parted)

    def ends(k, i, first):
        """Every end of items[k:] starting at word i."""
        if k == len(items):
            yield i
            return
        item = items[k]
        if isinstance(item, Gap):
            for g in range(item.max + 1):
                if i + g > len(words) or (g and i + g - 1 in parted):
                    break
                if g >= item.min:
                    yield from ends(k + 1, i + g, False)
        elif (
            i < len(words)
            and (first or i not in parted)
            and any(_word_ok(a, words[i]) for a in item)
        ):
            yield from ends(k + 1, i + 1, False)

    out = []
    for i in range(len(words)):
        found = list(ends(0, i, True))
        if found:
            out.append((i, min(found)))
    return out


def stays_inside(ast) -> bool:
    """The default of no_cross (§5.5), for the queries used here (no {…}, no […])."""
    return bool(ast.conditions) or any(
        atom.pos
        for item in ast.anchor.items
        if not isinstance(item, Gap)
        for atom in item
    )


def document_hits(text, doc, source="conllu", no_cross=None):
    """(words of the document, sentence of each, [(i, j)]) with the hits words[i:j] of a query."""
    ast = parse(text)
    if no_cross is None:
        no_cross = stays_inside(ast)
    sents = words_of(doc, source)
    words = [w for s in sents for w in s]
    sentence = [n for n, s in enumerate(sents) for _ in s]
    parted = []
    if no_cross:
        parted = [
            k
            for k, w in enumerate(words)
            if w.punct or (k and sentence[k] != sentence[k - 1])
        ]
    found = []
    for i, j in matches(ast.anchor.items, words, parted):
        own = sents[sentence[i]]
        inner = [k for k, w in enumerate(own) if w.punct]  # a phrase in a condition
        if all(
            bool(matches(c.query.items, own, inner)) == (c.op == "+")
            for c in ast.conditions
        ):
            found.append((i, j))
    return words, sentence, found


def counts(query: str, docs, **kw) -> dict:
    hits, sents, documents = 0, set(), set()
    for d, doc in enumerate(docs):
        _, sentence, found = document_hits(query, doc, **kw)
        hits += len(found)
        sents |= {(d, sentence[i]) for i, _ in found}
        if found:
            documents.add(d)
    return {"hits": hits, "sentences": len(sents), "documents": len(documents)}


def load_docs():
    return parse_file(FIXTURE, language="en", metadata={})[0]


if __name__ == "__main__":
    docs = load_docs()
    golden = {
        "fixture": "tests/fixtures/ud-en-ewt-sample.conllu",
        "source": "UD_English-EWT en_ewt-ud-test.conllu, first 16 documents "
        "(https://github.com/UniversalDependencies/UD_English-EWT, CC BY-SA 4.0)",
        "queries": [{"query": q, **counts(q, docs)} for q in QUERIES],
    }
    GOLDEN.write_text(
        json.dumps(golden, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
        newline="\n",
    )
    for q in golden["queries"]:
        print(q)
