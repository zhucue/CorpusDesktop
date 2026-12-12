"""AntConc words of a document carrying the annotations of its tokens (contracts/p15.md §一, §2.2). No database
or file access.

The words are those of engine.antconc.document_words. A word belongs to the token holding its first character
(source "text"), or to the token it was read from ("conllu", "tokens"), and takes from it:
  pos, deprel   the token's
  lemma         the first word of a token takes the token's lemma when that is all letters; every other word its
                lower case (well, known of well-known; pm of PM2.5). In source "text" the token must also consist
                of letters and apostrophes only (t of n't → not), or the word run on into the next token (don of
                do + n't → do): Stanza guesses the lemmas of tokens with other symbols (GREEN@ → Greenf), which
                would hide the word from its own lemma. Empty when the token has none, so that a corpus without
                lemmas is still recognised as such
  head          the number, within the sentence, of the first word of the token's head; 0 = root. A head token
                without words leaves head and deprel empty
  sentence      the token's
A word outside every token is kept, with its lower case as lemma, in the last sentence starting at or before it
(the first one when there is none). Tokens without words (punctuation, numbers, symbols) disappear with their
annotations; sentences without words stay, empty.
"""

import copy
from bisect import bisect_right
from dataclasses import dataclass, replace

from engine import antconc
from engine.model import Document, Sentence, Token

APOSTROPHES = frozenset("'’")


@dataclass
class Word(Token):
    token: int = 0  # 1-based number of its token within the sentence, 0 = none


def project(doc: Document, source: str) -> Document:
    """The document with the tokens of its sentences replaced by words; source from antconc.word_source."""
    words = [[] for _ in doc.sentences]
    for word, n, i in _placed(doc, source):
        words[n].append((word, i))
    out = copy.copy(doc)  # keeps import_settings, which the worker sets on the instance
    out.sentences = [
        replace(s, tokens=_words(s, ws, source)) for s, ws in zip(doc.sentences, words)
    ]
    return out


def _placed(doc: Document, source: str):
    """((form, start, end), sentence index, token index or None) of every word, in document_words order."""
    if source != "text":
        # one token at a time: the parts of a multiword token share a span, so offsets do not tell them apart
        one = Sentence(0, 0, [])
        part = replace(doc, sentences=[one])
        for n, s in enumerate(doc.sentences):
            for i, t in enumerate(s.tokens):
                one.tokens = [t]
                for w in antconc.document_words(part, source):
                    yield w, n, i
        return
    tokens = [
        (t.start, t.end, n, i)
        for n, s in enumerate(doc.sentences)
        for i, t in enumerate(s.tokens)
    ]
    starts = [s.start for s in doc.sentences]
    k = 0
    for w in antconc.document_words(doc, source):
        start = w[1]
        while k < len(tokens) and tokens[k][1] <= start:
            k += 1
        if k < len(tokens) and tokens[k][0] <= start:
            yield w, tokens[k][2], tokens[k][3]
        else:
            yield w, max(bisect_right(starts, start) - 1, 0), None


def _lemma(t: Token, word: tuple, is_first: bool, source: str) -> str | None:
    form, _, end = word
    if not t.lemma:
        return None
    plain = all(c.isalpha() or c in APOSTROPHES for c in t.form)
    if is_first and t.lemma.isalpha() and (source != "text" or plain or end > t.end):
        return t.lemma
    return form.lower()


def _words(s: Sentence, placed: list, source: str) -> list[Word]:
    first = {}  # token index → number of its first word
    for k, (_, i) in enumerate(placed, 1):
        first.setdefault(i, k)
    out = []
    for k, (word, i) in enumerate(placed, 1):
        form, start, end = word
        if i is None:
            out.append(Word(start, end, form, lemma=form.lower()))
            continue
        t = s.tokens[i]
        lemma = _lemma(t, word, k == first[i], source)
        head, deprel = t.head, t.deprel
        if head:
            head = first.get(head - 1)
            if head is None:
                deprel = None
        out.append(Word(start, end, form, t.pos, lemma, head, deprel, i + 1))
    return out
