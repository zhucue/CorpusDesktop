"""Small indexes and searches for the engine tests: documents written as rows of tokens, projected and built as the
index job does, searched as the search endpoint does."""

from engine import antconc, cwb, query
from engine.model import Context, Document, Sentence, Token
from engine.words import project

WORDS = Context(unit="word", size=antconc.WORD_CONTEXT_SIZE)


def document(text, *sentences, language="en", title="t"):
    """Each sentence is a list of tokens (form, pos, lemma, head, deprel), later fields optional, found in the
    text one after another."""
    out, pos = [], 0
    for rows in sentences:
        toks = []
        for form, *fields in rows:
            start = text.index(form, pos)
            pos = start + len(form)
            toks.append(Token(start, pos, form, *fields))
        out.append(Sentence(toks[0].start, toks[-1].end, toks))
    return Document(title, language, text, {}, out)


def build(root, docs, source="text", key="t"):
    """Index documents as d0, d1 …; source: one for all or one per document."""
    sources = [source] * len(docs) if isinstance(source, str) else source
    words = [project(d, s) for d, s in zip(docs, sources)]
    return cwb.build(root, key, words, [f"d{i}" for i in range(len(docs))])


class Search:
    """Searches in one index; layers: an engine.antconc.LayerSource."""

    def __init__(self, root, key="t", docs=None, **criteria):
        self.root, self.key = root, key
        self.seq = antconc.word_sequence(root, key, docs)
        self.criteria = criteria

    def rows(self, text, *, no_cross=None, match="word", sort="position", **kw):
        ast = query.parse(text, self.seq.tagset, match=match)
        criteria = {**self.criteria, **kw}
        if no_cross is None:
            no_cross = query.default_no_cross(ast, criteria.get("keep") is not None)
        return self.seq.search_rows(
            ast, sort=sort, match=match, no_cross=no_cross, **criteria
        )

    def count(self, text, **kw):
        return len(self.rows(text, **kw))

    def matches(self, text, **kw):
        """The text of each hit, without what stands between it and the next word."""
        texts = cwb.DocText(self.root, self.key)
        hits = self.seq.hits(self.rows(text, **kw), texts, WORDS)
        return [texts.text(h.doc_id, h.start_cp, h.end_cp) for h in hits]

    def places(self, text, **kw):
        """(document, first word, last word) of each hit, words counted from 0 in their document."""
        first = {d: a for d, a, _ in self.seq.entries}
        return [
            (r.doc_id, r.match - first[r.doc_id], r.matchend - first[r.doc_id])
            for r in self.rows(text, **kw)
        ]
