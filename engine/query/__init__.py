"""Query syntax (contracts/p15.md §5.3) → AST → CQP on the main index (engine.cwb). One corpus position is one word
(engine.words), so punctuation, numbers and symbols take no place in a query.

  语言, The           a whole word, ignoring case; "The" is the same word, left alone by 简繁通查 (script_variants)
  st*e, th??         inside a word `*` = 0 or more letters, `?` = one letter; `*` alone = any word
  语言/n, /v          word + POS, any word with the POS (resolved against the corpus tagset, see below)
  a b                adjacent words; a $3 b, a $2-5 b = 0 to 3, 2 to 5 words between them
  a|b                alternatives for one word; each may carry /POS, none {…} or […]
  {k=v, …}           attributes, alone or attached to a word, quoted word or /POS; keys pos, dep, lemma; values v|w.
                     lemma is always that of the index (lemma_lower); pos and dep are those of the index unless an
                     annotation layer is chosen, then the caller finds the words (slot_cqp(layered=…))
  [标签]              span labels (contracts/p5.md §三): [标签], [标签:k=v,k2=a|b], [上级:标签], alone or attached.
                     Answered by the caller from a span layer. A main query of one bare […] counts the spans
                     themselves (pure_span)
  +x, -x             after the main query: the sentence of the hit's first word has / lacks x; no {…} or […] in x

A word, also a lemma value, consists of letters (str.isalpha). Others raise QueryError with code QUERY_NOT_WORD and,
where the query can be put right, the whole corrected query as `suggestion`; other mistakes have code QUERY_INVALID.

POS depends on the corpus tagset (parse(tagset=...), from cwb.tagset): "upos" (Stanza / CoNLL-U): UPOS names
or CCL short tags (n → NOUN|PROPN …); "jieba" (Chinese via engine.nlp): a one-letter tag matches every jieba
tag starting with it (n → n|ng|nr|ns|nt|nz…), longer jieba tags match exactly (nr), UPOS names map to jieba
groups (NOUN, VERB …); "mixed" (both in one corpus): the union of both readings.

Index values (stored / restored): CWB normalises values to NFC, which would merge words that differ only there
(U+F98E 年 and U+5E74 年 are two AntConc types). A value that NFC changes is stored as its code points after ESCAPE,
which no word holds; queries are therefore not normalised.
"""

import functools
import re
import unicodedata
from collections.abc import Iterable
from collections.abc import Sequence as Words
from dataclasses import dataclass, field

ESCAPE = "#"
MATCHES = ("word", "substring")
NOT_WORD = "标点、数字和符号不计为词，无法检索"
SUBSTRING_MESSAGE = "按字符匹配只用于单个、不带通配符的中文词"
PUNCT_TAGS = frozenset(
    ("PUNCT", "w")
)  # POS that only mark punctuation: no word has them
_APOSTROPHES = frozenset("'’")
_DOT_ABOVE = "\u0307"  # U+0130 İ is the one letter whose lower case has two code points: i + U+0307

UPOS = (
    "ADJ",
    "ADP",
    "ADV",
    "AUX",
    "CCONJ",
    "DET",
    "INTJ",
    "NOUN",
    "NUM",
    "PART",
    "PRON",
    "PROPN",
    "PUNCT",
    "SCONJ",
    "SYM",
    "VERB",
    "X",
)
POS_ALIASES = {  # CCL / PKU style short tags → UPOS
    "n": ("NOUN", "PROPN"),
    "v": ("VERB",),
    "a": ("ADJ",),
    "d": ("ADV",),
    "r": ("PRON",),
    "p": ("ADP",),
    "c": ("CCONJ", "SCONJ"),
    "u": ("PART",),
    "m": ("NUM",),
    "e": ("INTJ",),
    "w": ("PUNCT",),
}

# jieba / ICTCLAS tags produced by engine.nlp for Chinese: the default dictionary's tags, `eng` (Latin words),
# `x` (other non-dictionary strings) and `w` (punctuation and symbols, assigned by engine.nlp).
JIEBA_TAGS = (
    "a",
    "ad",
    "ag",
    "an",
    "b",
    "c",
    "d",
    "df",
    "dg",
    "e",
    "eng",
    "f",
    "g",
    "h",
    "i",
    "j",
    "k",
    "l",
    "m",
    "mg",
    "mq",
    "n",
    "ng",
    "nr",
    "nrfg",
    "nrt",
    "ns",
    "nt",
    "nz",
    "o",
    "p",
    "q",
    "r",
    "rg",
    "rr",
    "rz",
    "s",
    "t",
    "tg",
    "u",
    "ud",
    "ug",
    "uj",
    "ul",
    "uv",
    "uz",
    "v",
    "vd",
    "vg",
    "vi",
    "vn",
    "vq",
    "w",
    "x",
    "y",
    "z",
    "zg",
)
# A one-letter tag matches every jieba tag starting with it (`n` → n, nr, ns, nt, nz, ng …), `eng` excepted.
JIEBA_ALIASES = {
    k: tuple(t for t in JIEBA_TAGS if t.startswith(k) and t != "eng")
    for k in "abcdefghijklmnopqrstuvwxyz"
    if k in JIEBA_TAGS
}
_PROPER = ("nr", "nrfg", "nrt", "ns", "nt", "nz")
UPOS_JIEBA = {  # UPOS names on a jieba-tagged corpus
    "NOUN": tuple(t for t in JIEBA_ALIASES["n"] if t not in _PROPER),
    "PROPN": _PROPER,
    "VERB": JIEBA_ALIASES["v"],
    "ADJ": JIEBA_ALIASES["a"],
    "ADV": JIEBA_ALIASES["d"],
    "PRON": JIEBA_ALIASES["r"],
    "ADP": JIEBA_ALIASES["p"],
    "CCONJ": JIEBA_ALIASES["c"],
    "SCONJ": JIEBA_ALIASES["c"],
    "PART": JIEBA_ALIASES["u"],
    "NUM": JIEBA_ALIASES["m"],
    "INTJ": JIEBA_ALIASES["e"],
    "PUNCT": ("w",),
    "SYM": ("w",),
    "X": ("x", "eng"),
}
TAGSETS = (
    "upos",
    "jieba",
    "mixed",
)  # mixed: both in one corpus (e.g. a zh–en TMX); tags of either apply

_CJK = re.compile(r"[㐀-䶿一-鿿豈-﫿\U00020000-\U0003134f぀-ヿㇰ-ㇿｦ-ﾟ가-힯]")
_TERM_STOP = re.compile(
    r'[\s|"{}\[\]()]'
)  # any white space, the full-width one included
ATTR_KEYS = ("pos", "dep", "lemma")


class QueryError(ValueError):
    """code: QUERY_INVALID | QUERY_NOT_WORD (with the corrected query as suggestion, if there is one) |
    VALIDATION_ERROR (the query does not suit match="substring")."""

    def __init__(
        self,
        position: int,
        message: str,
        code: str = "QUERY_INVALID",
        suggestion: str | None = None,
    ):
        super().__init__(f"{message}（位置 {position}）")
        self.position = position
        self.message = message
        self.code = code
        self.suggestion = suggestion


@dataclass
class QueryToken:
    kind: str  # word | exact | pos | any | or | gap | cond | attr | span
    text: str
    position: int


@dataclass
class Atom:
    kind: str  # string | exact | any
    text: str = ""
    pos: tuple[str, ...] = ()  # resolved UPOS tags; empty = no POS constraint
    attrs: dict[str, tuple[str, ...]] = field(default_factory=dict)  # pos / dep / lemma
    span: dict | None = None  # {"path": (label…), "attrs": {key: (value…)}}

    source: str = field(default="", compare=False, repr=False)

    @property
    def low(self) -> str:
        """Lower-cased word or pattern: what the index attribute `lower` is compared with."""
        return self.text.lower()

    @property
    def wild(self) -> bool:
        return self.kind == "string" and ("*" in self.text or "?" in self.text)

    @property
    def plain(self) -> bool:
        """One word without wildcards, POS, attributes or span label."""
        return (
            self.kind != "any"
            and not self.wild
            and not (self.pos or self.attrs or self.span)
        )


@dataclass
class Gap:
    min: int
    max: int


@dataclass
class Sequence:
    text: str
    items: list  # list[list[Atom] | Gap]; list[Atom] = alternatives for one slot

    @property
    def slots(self) -> list[list[Atom]]:
        return [item for item in self.items if not isinstance(item, Gap)]


@dataclass
class Condition:
    op: str  # + | -
    query: Sequence


@dataclass
class QueryAST:
    anchor: Sequence
    conditions: list[Condition] = field(default_factory=list)
    tokens: list[QueryToken] = field(default_factory=list)

    @property
    def can_substring(self) -> bool:
        """Whether match="substring" applies: one plain word with Han characters, each condition one plain word
        (also after script_variants, whose alternatives are spellings of the word)."""
        return (
            _plain_word(self.anchor)
            and any(has_han(a.text) for a in self.anchor.items[0])
            and all(_plain_word(c.query) for c in self.conditions)
        )


def _plain_word(seq: Sequence) -> bool:
    return len(seq.items) == 1 and all(a.plain for a in seq.items[0])


@dataclass
class _Term:
    """A word of the query text: text[start:stop] with its quotes, up to `end` with what is attached to it."""

    atom: Atom
    index: int  # of its token
    start: int
    stop: int
    end: int
    parts: list[str]  # the words it counts as; [its text] for a proper word

    @property
    def bad(self) -> bool:
        return self.parts != [self.atom.text]


_LETTER = re.compile(r"[^\W\d_]")


def _word_parts(word: str, wild: bool, conllu: bool = False) -> list[str]:
    """The words a query word counts as: its runs of letters (wild: with `*` and `?`). conllu: the documents
    are CoNLL-U, where n't is a token of its own and gives the words n and t."""
    if conllu and (m := re.search(r"n['’]t$", word, re.IGNORECASE)):
        return [*_word_parts(word[: m.start()], wild), word[m.start()], word[-1]]
    parts, run = [], ""
    for c in word:
        letter = c.isalpha() or (c == _DOT_ABOVE and run.endswith("i"))
        if letter or (wild and c in "*?"):
            run += c
        elif run:
            parts.append(run)
            run = ""
    return [*parts, run] if run else parts


def _not_word(text: str, parts: list[str]) -> str:
    """Message for a word that is not made of letters only."""
    if not any(_LETTER.search(p) for p in parts):
        return NOT_WORD
    if len(parts) == 1:
        return f"「{text}」中只有 {parts[0]} 计为词，请改写"
    return f"「{text}」计为 {'、'.join(parts)} 共 {len(parts)} 个词，请分开写"


# ---------------------------------------------------------------- parse


def _resolve_upos(tag: str) -> tuple[str, ...] | None:
    if tag.upper() in UPOS:
        return (tag.upper(),)
    return POS_ALIASES.get(tag)


def _resolve_jieba(tag: str) -> tuple[str, ...] | None:
    if tag in JIEBA_ALIASES:
        return JIEBA_ALIASES[tag]
    if tag in JIEBA_TAGS:
        return (tag,)
    return UPOS_JIEBA.get(tag.upper())


def _resolve_pos(tag: str, position: int, tagset: str = "upos") -> tuple[str, ...]:
    if tagset not in TAGSETS:
        raise ValueError(f"未知词性体系：{tagset}")
    if len(tag) > 2 and tag.startswith('"') and tag.endswith('"'):
        exact = tag[1:-1]
        if (tagset != "jieba" and exact in UPOS) or (
            tagset != "upos" and exact in JIEBA_TAGS
        ):
            return (exact,)
    found = []
    if tagset in ("upos", "mixed"):
        found += _resolve_upos(tag) or ()
    if tagset in ("jieba", "mixed"):
        found += [t for t in _resolve_jieba(tag) or () if t not in found]
    if found:
        return tuple(found)
    hint = {
        "upos": f"{'、'.join(POS_ALIASES)} 或 UPOS 标签",
        "jieba": f"{'、'.join(JIEBA_ALIASES)}、jieba 标签（如 nr、vn）或 UPOS 标签",
        "mixed": f"{'、'.join(POS_ALIASES)}、UPOS 或 jieba 标签",
    }[tagset]
    raise QueryError(position, f"未知词性 {tag}；可用 {hint}")


def resolve_pos(tag: str, tagset: str = "upos") -> tuple[str, ...]:
    """Query-style POS (`n`, `NOUN`, `nr`) → index tags for a tagset; raises QueryError at position 0."""
    return _resolve_pos(tag, 0, tagset)


def infer_tagset(tags) -> str:
    """Tagset of an index from its POS values (None / "" ignored); "mixed" when unclear."""
    seen = {t for t in tags if t}
    if seen and seen <= set(UPOS):
        return "upos"
    if seen and seen <= set(JIEBA_TAGS):
        return "jieba"
    return "mixed"


def _lex(text: str, tagset: str, conllu: bool, out: list, terms: list) -> None:
    """Fills out with (QueryToken, Atom | Gap | "|" | "+" | "-" | None) and terms with the words. Both hold what
    was read before a QueryError."""
    i, n = 0, len(text)
    chunk_start = True  # at start of a whitespace-separated chunk

    def term(kind, word, start, stop):
        """A word, its /POS and what is attached to it."""
        nonlocal i
        atom = Atom(kind, word)
        parts = _word_parts(word, kind == "string", conllu) if word else [word]
        found = _Term(atom, len(out), start, stop, stop, parts)
        terms.append(found)
        if i < n and text[i] == "/":
            i, atom.pos = _lex_pos(text, i, tagset)
        name = "exact" if kind == "exact" else "word" if word else "pos"
        out.append((QueryToken(name, text[start:i], start), atom))
        i = _attach_attrs(text, i, tagset, atom, out)
        found.end = i

    while i < n:
        c = text[i]
        if c.isspace():
            i += 1
            chunk_start = True
            continue
        start = i
        if c in "+-" and chunk_start:
            out.append((QueryToken("cond", c, i), c))
            i += 1
            chunk_start = False
            continue
        chunk_start = False
        if c == "|":
            out.append((QueryToken("or", c, i), "|"))
            i += 1
        elif c in "()":
            raise QueryError(i, "不支持括号嵌套；标点不计为词，无法检索")
        elif c == "{":
            i, attrs = _lex_attrs(text, i, tagset)
            out.append(
                (QueryToken("attr", text[start:i], start), Atom("any", attrs=attrs))
            )
        elif c == "[":
            i, span = _lex_span(text, i)
            atom = Atom("any", span=span)
            out.append((QueryToken("span", text[start:i], start), atom))
            i = _attach_attrs(text, i, tagset, atom, out)
        elif c in "}]":
            raise QueryError(i, f"多余的 {c}")
        elif c == "$":
            m = re.compile(r"\$(\d+)(?:-(\d+))?").match(text, i)
            if not m:
                raise QueryError(i, "$ 后应为数字，如 $3 或 $2-5")
            lo, hi = (
                (int(m.group(1)), int(m.group(2)))
                if m.group(2)
                else (0, int(m.group(1)))
            )
            if lo > hi or hi > 50:
                raise QueryError(i, "间隔应为 $N 或 $N-M（N≤M≤50）")
            out.append((QueryToken("gap", m.group(0), i), Gap(lo, hi)))
            i = m.end()
        elif c == '"':
            j = text.find('"', i + 1)
            if j < 0:
                raise QueryError(i, "引号未闭合")
            if j == i + 1:
                raise QueryError(i, "引号内为空")
            i = j + 1
            term("exact", text[start + 1 : j], start, i)
        else:
            while i < n and not _TERM_STOP.match(text[i]) and text[i] != "/":
                i += 1
            word = text[start:i]
            if set(word) == {"*"}:
                atom = Atom("any")
                if i < n and text[i] == "/":
                    i, atom.pos = _lex_pos(text, i, tagset)
                out.append((QueryToken("any", text[start:i], start), atom))
                i = _attach_attrs(text, i, tagset, atom, out)
            else:
                term("string" if word else "any", word, start, i)


def _attach_attrs(text: str, i: int, tagset: str, atom: Atom, out: list) -> int:
    """`{…}` / `[…]` right after a term: attributes / span label go on that atom; the lexed token carries no
    value."""
    while i < len(text) and text[i] in "{[":
        start = i
        if text[i] == "{":
            if atom.attrs:
                raise QueryError(i, "属性约束重复")
            i, atom.attrs = _lex_attrs(text, i, tagset)
            out.append((QueryToken("attr", text[start:i], start), None))
        else:
            if atom.span:
                raise QueryError(i, "片段标签重复")
            i, atom.span = _lex_span(text, i)
            out.append((QueryToken("span", text[start:i], start), None))
    return i


def _lex_span(text: str, i: int) -> tuple[int, dict]:
    """`[标签]`, `[上级:标签]`, `[标签:k=v,k2=a|b]` → (end, {"path", "attrs"})."""
    j = text.find("]", i)
    if j < 0:
        raise QueryError(i, "缺少 ]")
    body = text[i + 1 : j]
    parts = [p.strip() for p in body.split(":")]
    attrs = {}
    if len(parts) > 1 and "=" in parts[-1]:
        for item in parts.pop().split(","):
            key, _, raw = item.partition("=")
            key = key.strip()
            values = tuple(dict.fromkeys(v.strip() for v in raw.split("|")))
            if not key or not all(values) or key in attrs:
                raise QueryError(i, "片段属性写作 [标签:k=v,k2=v2]")
            attrs[key] = values
    if not 1 <= len(parts) <= 2 or not all(parts) or any("=" in p for p in parts):
        raise QueryError(i, "片段标签写作 [标签]、[上级:标签] 或 [标签:k=v]")
    if any(re.search(r"[\s{}\[\]|]", p) for p in parts):
        raise QueryError(i, "片段标签不能含空白或 {}[]|")
    return j + 1, {"path": tuple(parts), "attrs": attrs}


def _lex_attrs(text: str, i: int, tagset: str) -> tuple[int, dict]:
    j = text.find("}", i)
    if j < 0:
        raise QueryError(i, "缺少 }")
    attrs, pos = {}, i + 1
    for part in text[i + 1 : j].split(","):
        key, eq, raw = part.partition("=")
        key = key.strip().lower()
        at = pos + len(part) - len(part.lstrip())
        pos += len(part) + 1
        if not eq or key not in ATTR_KEYS:
            raise QueryError(at, f"属性写作 {{k=v}}，k 为 {'、'.join(ATTR_KEYS)}")
        if key in attrs:
            raise QueryError(at, f"属性 {key} 重复")
        values = [v.strip() for v in raw.split("|")]
        if not all(values) or any(re.search(r"\s", v) for v in values):
            raise QueryError(at, f"{key} 的取值为空或含空白")
        if (
            key == "pos"
        ):  # query-style tags (n, VERB, nr) expand as in `/pos`; other labels stay literal
            found = []
            for v in values:
                try:
                    tags = _resolve_pos(v, at, tagset)
                except QueryError:
                    tags = (v[1:-1] if len(v) > 2 and v[0] == v[-1] == '"' else v,)
                found += [t for t in tags if t not in found]
            if set(found) <= PUNCT_TAGS:
                raise QueryError(at, NOT_WORD, "QUERY_NOT_WORD")
            values = found
        if key == "lemma":
            for v in values:
                parts = _word_parts(v, wild=False)
                if parts != [v]:
                    raise QueryError(at, _not_word(v, parts), "QUERY_NOT_WORD")
        attrs[key] = tuple(dict.fromkeys(values))
    return j + 1, attrs


def _lex_pos(text: str, i: int, tagset: str) -> tuple[int, tuple[str, ...]]:
    j = i + 1
    if text[j : j + 1] == '"':
        j = text.find('"', j + 1) + 1
        if not j:
            raise QueryError(i + 1, "引号未闭合")
    else:
        while j < len(text) and not _TERM_STOP.match(text[j]):
            j += 1
    tag = text[i + 1 : j]
    if not tag:
        raise QueryError(i, "/ 后缺少词性")
    tags = _resolve_pos(tag, i + 1, tagset)
    if set(tags) <= PUNCT_TAGS:
        raise QueryError(i + 1, NOT_WORD, "QUERY_NOT_WORD")
    return j, tags


ALT_ATTRS = "属性约束与片段标签不能用于 | 并列的词；取值可写成 {pos=a|b}"


def _sequence(text: str, toks: list) -> Sequence:
    items: list = []
    pending_or = False
    for tok, val in toks:
        if val is None:  # `{…}` attached to the previous term
            items[-1][-1].source += tok.text
            if len(items[-1]) > 1:
                raise QueryError(tok.position, ALT_ATTRS)
            continue
        if isinstance(val, Atom):
            val.source = tok.text
        if isinstance(val, Gap):
            if pending_or or not items or isinstance(items[-1], Gap):
                raise QueryError(tok.position, "间隔须在两个词之间")
            items.append(val)
        elif val == "|":
            if pending_or or not items or isinstance(items[-1], Gap):
                raise QueryError(tok.position, "| 两侧须为词")
            pending_or = True
        else:
            if pending_or:
                if val.attrs or val.span or items[-1][-1].attrs or items[-1][-1].span:
                    raise QueryError(tok.position, ALT_ATTRS)
                items[-1].append(val)
                pending_or = False
            else:
                items.append([val])
    if pending_or:
        raise QueryError(toks[-1][0].position, "| 两侧须为词")
    if isinstance(items[-1], Gap):
        raise QueryError(toks[-1][0].position, "间隔须在两个词之间")
    return Sequence(text.strip(), items)


def parse(
    text: str, tagset: str = "upos", *, match: str = "word", conllu: bool = False
) -> QueryAST:
    """tagset: POS tags of the corpus searched ("upos" | "jieba" | "mixed"); `/tag` resolves against it.
    match: "substring" checks that the query suits matching by character. conllu: every document searched is
    CoNLL-U, for the words listed in messages and suggestions."""
    if match not in MATCHES:
        raise ValueError(f"未知匹配方式：{match}")
    text = text or ""
    lexed, terms = [], []
    ast = error = None
    try:
        _lex(text, tagset, conllu, lexed, terms)
        ast = _ast(text, lexed)
    except QueryError as e:
        error = e
    bad = next((t for t in terms if t.bad), None)
    if bad is not None and (error is None or bad.start <= error.position):
        raise QueryError(
            bad.start,
            _not_word(bad.atom.text, bad.parts),
            "QUERY_NOT_WORD",
            None if error else _suggestion(text, lexed, terms, tagset, match, conllu),
        )
    if error is not None:
        raise error
    if match == "substring" and not suits_substring(ast):
        raise QueryError(0, SUBSTRING_MESSAGE, "VALIDATION_ERROR")
    return ast


def suits_substring(ast: QueryAST) -> bool:
    """Whether a query as typed can be matched by character: QueryAST.can_substring, and no `|`."""
    return ast.can_substring and all(len(x.items[0]) == 1 for x in _sequences(ast))


def _sequences(ast: QueryAST) -> list[Sequence]:
    return [ast.anchor, *(c.query for c in ast.conditions)]


def _ast(text: str, lexed: list) -> QueryAST:
    if not lexed:
        raise QueryError(0, "查询为空")
    if lexed[0][0].kind == "cond":
        raise QueryError(0, "缺少主查询；条件写在主查询之后")
    groups: list[tuple[str | None, int, list]] = [(None, 0, [])]
    for tok, val in lexed:
        if tok.kind == "cond":
            groups.append((val, tok.position, []))
        else:
            groups[-1][2].append((tok, val))
    bounds = [g[1] for g in groups[1:]] + [len(text)]
    parts = []
    for (op, pos, toks), end in zip(groups, bounds):
        if not toks:
            raise QueryError(pos, f"{op} 后缺少条件")
        src = text[(pos + 1 if op else 0) : end]
        parts.append((op, _sequence(src, toks)))
        if op and any(t.kind in ("attr", "span") for t, _ in toks):
            at = next(t.position for t, _ in toks if t.kind in ("attr", "span"))
            raise QueryError(at, "属性约束与片段标签只能用于主查询，不能用于 +/- 条件")
    return QueryAST(
        parts[0][1],
        [Condition(op, seq) for op, seq in parts[1:]],
        [t for t, _ in lexed],
    )


def _suggestion(text, lexed, terms, tagset, match, conllu) -> str | None:
    """The whole query with every word that is not made of letters only written as the words it counts as, what
    was attached to it repeated on each; None when that is no query or would count something else."""
    kinds = [tok.kind for tok, val in lexed if val is not None]
    order = [n for n, (_, val) in enumerate(lexed) if val is not None]
    out, last = [], 0
    for t in terms:
        if not t.bad:
            continue
        atom, at = t.atom, order.index(t.index)
        if not any(_LETTER.search(p) for p in t.parts):
            return None  # nothing is left of the word
        if len(t.parts) > 1 and ("or" in kinds[max(at - 1, 0) : at + 2]):
            return None  # one place holds one word
        if len(t.parts) > 1 and "lemma" in atom.attrs:
            return None
        if _APOSTROPHES & set(atom.text) and (
            atom.pos or {"pos", "dep"} & set(atom.attrs)
        ):
            return None  # do + n't: the parts are two tokens with their own tags
        q = '"' if atom.kind == "exact" else ""
        out.append(text[last : t.start])
        out.append(" ".join(q + p + q + text[t.stop : t.end] for p in t.parts))
        last = t.end
    fixed = "".join(out) + text[last:]
    try:
        parse(fixed, tagset, match=match, conllu=conllu)
    except QueryError:
        return None
    return fixed


def default_no_cross(ast: QueryAST, aligned: bool) -> bool:
    """Whether hits stay inside a sentence and between punctuation when the request does not say
    (contracts/p15.md §5.5): as soon as a word carries /POS, {…} or […], there is a + / - condition, or a
    translation condition (aligned)."""
    return (
        aligned
        or bool(ast.conditions)
        or any(a.pos or a.attrs or a.span for slot in ast.anchor.slots for a in slot)
    )


# ---------------------------------------------------------------- simplified / traditional

_HAN = re.compile(r"[㐀-䶿一-鿿豈-﫿\U00020000-\U0003134f]")


def has_han(text: str) -> bool:
    return bool(_HAN.search(text))


ZH_CONVERSIONS = ("s2t", "s2tw", "t2s")  # OpenCC configurations


@functools.cache
def _opencc(config: str):
    import opencc  # opencc-python-reimplemented (Apache-2.0): OpenCC dictionaries in pure Python

    return opencc.OpenCC(config)


def zh_spellings(s: str) -> list[str]:
    """s and its simplified / traditional spellings (OpenCC s2t, s2tw, t2s), without repeats."""
    return list(dict.fromkeys([s, *(_opencc(c).convert(s) for c in ZH_CONVERSIONS)]))


def script_variants(
    text: str, tagset: str = "upos", convert=zh_spellings, *, replace=False
) -> str:
    """Query text with each word that contains Han characters followed by its other spellings as `|`
    alternatives (`语言/n` → `语言/n|語言/n`), in the main query and in +/- conditions; repeats dropped. Quoted
    words are exact spellings and stay as they are. A word carrying `{…}` or `[…]` is left as it is (alternatives
    cannot carry them). replace: the other spellings stand in place of the word. The text must parse."""
    toks = parse(text, tagset).tokens
    out, last = [], 0
    for i, tok in enumerate(toks):
        if tok.kind != "word" or not _HAN.search(tok.text):
            continue
        nxt = toks[i + 1] if i + 1 < len(toks) else None
        if (
            nxt
            and nxt.kind in ("attr", "span")
            and nxt.position == tok.position + len(tok.text)
        ):
            continue
        others = [v for v in convert(tok.text) if v != tok.text]
        if not others:
            continue
        end = tok.position + len(tok.text)
        kept = text[last : tok.position] if replace else text[last:end] + "|"
        out.append(kept + "|".join(others))
        last = end
    return "".join(out) + text[last:]


# ---------------------------------------------------------------- hit breakdown


def pos_slot(tag, tagset):
    return f"/{tag}" if resolve_pos(tag, tagset) == (tag,) else f'/"{tag}"'


def literal_word(word, variants):
    return f'"{word}"' if variants and has_han(word) else word


def _with_attr(source, key, value):
    """Change one attribute without dropping the other attributes or a span."""
    match = re.search(r"\{([^}]*)\}", source)
    attr = f"{key}={value}"
    if match is None:
        return source + "{" + attr + "}"
    keep = [
        part
        for part in match[1].split(",")
        if part.partition("=")[0].strip().lower() != key
    ]
    return source[: match.start(1)] + ",".join([*keep, attr]) + source[match.end(1) :]


def merge_items(anchor, values, kind, tagset, case_sensitive, variants, layered):
    """Intersect a fixed-width hit with its row, slot by slot (P15-B §4)."""
    slots = []
    for slot in anchor.items:
        if isinstance(slot, Gap):
            if slot.min != slot.max:
                if kind != "word" or any(
                    a.attrs or a.pos or a.span for group in anchor.slots for a in group
                ):
                    return None
                return " ".join(literal_word(v, variants) for v in values)
            slots.extend([[Atom("any")]] * slot.min)
        else:
            slots.append(slot)

    parts = []
    for group, v in zip(slots, values, strict=True):
        alternatives = []
        for atom in group:
            source = atom.source
            if kind == "word":
                word = atom.text if case_sensitive else atom.low
                if atom.kind != "any" and word != v:
                    patterns = [word]
                    if (
                        variants
                        and atom.kind == "string"
                        and has_han(word)
                        and not (atom.attrs or atom.span)
                    ):
                        patterns += zh_spellings(word)
                    if not any(
                        w == v or (atom.wild and _wild_regex(w).fullmatch(v))
                        for w in patterns
                    ):
                        continue
                suffix = source[
                    len(atom.text) + (2 if atom.kind == "exact" else 0) :
                ].lstrip("*")
                term = literal_word(v, variants) + suffix
            elif kind == "pos" and not layered:
                if (atom.pos and v not in atom.pos) or (
                    "pos" in atom.attrs and v not in atom.attrs["pos"]
                ):
                    continue
                head, tail = (
                    re.split(r"(?=[\[{])", source, maxsplit=1)
                    if atom.attrs or atom.span
                    else (source, "")
                )
                term = head.partition("/")[0] + pos_slot(v, tagset) + tail
            else:
                if len(group) > 1 or (
                    layered
                    and variants
                    and atom.kind == "string"
                    and has_han(atom.text)
                ):
                    return None
                # Adding an attribute suppresses variant expansion. Retain the spelling
                # of a Chinese lemma that was matched via the other script.
                if (
                    kind == "lemma"
                    and variants
                    and atom.kind == "string"
                    and not (atom.attrs or atom.span)
                    and has_han(atom.text)
                ):
                    patterns = zh_spellings(atom.text if case_sensitive else atom.low)
                    if any(
                        w == v or (atom.wild and _wild_regex(w).fullmatch(v))
                        for w in patterns
                    ):
                        source = literal_word(v, True) + source[len(atom.text) :]
                    elif len(patterns) > 1:
                        return None
                term = _with_attr(source, kind, f'"{v}"' if layered else v)
            if term not in alternatives:
                alternatives.append(term)
        if not alternatives:
            return None
        parts.append("|".join(alternatives))
    return " ".join(parts)


# ---------------------------------------------------------------- compile

_CQP_META = set('\\.^$|?*+()[]{}"')


def cqp_literal(s: str) -> str:
    """Regex-escaped body of a CQP double-quoted string."""
    return "".join("\\" + c if c in _CQP_META else c for c in s)


# attributes of the index whose values are written by stored()
STORED = frozenset({"word", "lower", "lemma", "lemma_lower"})


def stored(value: str) -> str:
    """Index value of a word, lower case or lemma: as is, or escaped when NFC would change it (ESCAPE)."""
    if unicodedata.is_normalized("NFC", value):
        return value
    return ESCAPE + ".".join(f"{ord(c):x}" for c in value)


def restored(value: str) -> str:
    if value.startswith(ESCAPE):
        return "".join(chr(int(h, 16)) for h in value[1:].split("."))
    return value


def _wild_regex(pattern: str) -> re.Pattern[str]:
    """Lower-cased words matching a lower-cased pattern; a letter is one code point, or i + U+0307 (İ)."""
    collapsed = re.sub(r"\*+", "*", pattern)
    parts = []
    for i, c in enumerate(collapsed):
        if c == "*":
            parts.append(r"(?:[^\u0307]\u0307?)*")
        elif c == "?":
            parts.append(r"[^\u0307]\u0307?")
        elif c == "i" and collapsed[i + 1 : i + 2] != _DOT_ABOVE:
            parts.append(r"i(?!\u0307)")
        else:
            parts.append(re.escape(c))
    return re.compile("".join(parts), re.DOTALL)


def _wild_cqp(pattern: str) -> str:
    """_wild_regex for the values of `lower` that are stored as they are (ESCAPE never matches at the start)."""
    letter, dot = f"[^{_DOT_ABOVE}]", f"{_DOT_ABOVE}?"
    first = f"[^{ESCAPE}{_DOT_ABOVE}]"
    out = []
    for i, c in enumerate(collapsed := re.sub(r"\*+", "*", pattern)):
        if c == "*":
            rest = f"({letter}{dot})*"
            out.append(rest if i else f"({first}{dot}{rest})?")
        elif c == "?":
            out.append((letter if i else first) + dot)
        elif c == "i" and collapsed[i + 1 : i + 2] != _DOT_ABOVE:
            out.append(f"i(?!{_DOT_ABOVE})")
        else:
            out.append(cqp_literal(c))
    return "".join(out)


def _values(values: Iterable[str]) -> str:
    return "|".join(cqp_literal(v) for v in values)


def _word_cqp(atom: Atom, escaped, case_sensitive) -> str:
    """Regular expression on the selected word attribute for the word of an atom; matches nothing when the index cannot have it."""
    spelling = atom.text if case_sensitive else atom.low
    if not atom.wild:
        return cqp_literal(stored(spelling))
    patterns = []
    if unicodedata.is_normalized("NFC", spelling):
        patterns.append(_wild_cqp(spelling))
    rx = _wild_regex(spelling)
    patterns += [cqp_literal(kept) for value, kept in escaped if rx.fullmatch(value)]
    return "|".join(f"({p})" for p in patterns) if patterns else ESCAPE


INDEX_ATTRS = {"pos": "pos", "dep": "deprel", "lemma": "lemma_lower"}


def slot_cqp(
    slot: list[Atom],
    *,
    escaped=(),
    no_punct: bool = False,
    layered=frozenset(),
    case_sensitive=False,
) -> str:
    """CQP token expression for the alternatives of one slot. escaped: (value, stored form) of the escaped entries
    of the `lower` lexicon, for wildcards. no_punct: no punctuation before the word. layered: the attribute keys
    left out because a layer answers them; span labels always are."""
    alternatives = []
    for atom in slot:
        tests = []
        if atom.kind != "any":
            attr = "word" if case_sensitive else "lower"
            tests.append(f'{attr}="{_word_cqp(atom, escaped, case_sensitive)}"')
        if atom.pos:
            tests.append(f'pos="{_values(atom.pos)}"')
        for key, values in atom.attrs.items():
            if key in layered:
                continue
            attr = INDEX_ATTRS[key]
            if key == "lemma":
                if case_sensitive:
                    attr = "lemma"
                values = [stored(v if case_sensitive else v.lower()) for v in values]
            tests.append(f'{attr}="{_values(values)}"')
        alternatives.append(" & ".join(tests))
    test = "" if "" in alternatives else " | ".join(dict.fromkeys(alternatives))
    if no_punct:
        if " | " in test:
            test = f"({test})"
        test = f'{test} & punct="0"' if test else 'punct="0"'
    return f"[{test}]"


def sequence_cqp(
    seq: Sequence,
    *,
    escaped=(),
    no_cross: bool = False,
    words=None,
    case_sensitive=False,
) -> str:
    """CQP for a sequence. no_cross: no punctuation before any word after the first (the caller adds `within s`).
    words: {slot number: name of a CQP query result holding the words of that slot}."""
    out, slot = [], -1
    for item in seq.items:
        inside = no_cross and slot >= 0
        if isinstance(item, Gap):
            any_word = '[punct="0"]' if inside else "[]"
            out.append(f"{any_word}{{{item.min},{item.max}}}")
            continue
        slot += 1
        if words and slot in words:
            out.append(f"<<{words[slot]}>>")
        else:
            out.append(
                slot_cqp(
                    item,
                    escaped=escaped,
                    no_punct=inside,
                    case_sensitive=case_sensitive,
                )
            )
    return " ".join(out)


def match_words(
    seq: Sequence, lower_words: Words[str], *, case_sensitive=False
) -> list[tuple[int, int]]:
    """(first, last) word of every match of a sequence of words, wildcards, alternatives and gaps in the
    lower-cased words of a document: one per first word, the shortest. ValueError for anything that needs an
    annotation."""

    def matcher(slot):
        if any(a.pos or a.attrs or a.span for a in slot):
            raise ValueError("词序列没有标注，不支持词性、属性与片段标签")
        if any(a.kind == "any" for a in slot):
            return lambda w: True
        same = frozenset(
            (a.text if case_sensitive else a.low) for a in slot if not a.wild
        )
        wild = [
            _wild_regex(a.text if case_sensitive else a.low) for a in slot if a.wild
        ]
        return lambda w: w in same or any(rx.fullmatch(w) for rx in wild)

    items = [x if isinstance(x, Gap) else matcher(x) for x in seq.items]
    n, out = len(lower_words), []
    for start in range(n):
        ends = {start}
        for item in items:
            if isinstance(item, Gap):
                ends = {e + k for e in ends for k in range(item.min, item.max + 1)}
            else:
                ends = {e + 1 for e in ends if e < n and item(lower_words[e])}
            if not ends:
                break
        else:
            out.append((start, min(ends) - 1))
    return out


def pure_span(ast: QueryAST) -> bool:
    """The main query is one bare `[…]` (no word, POS or attributes): the hits are the spans, also when there are
    conditions."""
    items = ast.anchor.items
    if len(items) != 1 or len(items[0]) != 1:
        return False
    atom = items[0][0]
    return atom.kind == "any" and bool(atom.span) and not atom.pos and not atom.attrs
