"""AntConc profile query syntax (contracts/p13.md §4.7 "匹配").

Supported constructs on the AntConc word sequence (every token is a run of Unicode letters, matched lower-cased;
no Unicode normalisation is applied, §2.3):
  language      whole word, case-insensitive
  "must"        same as must (case-insensitive whole word)
  st*e, *waste  word-internal `*` = 0 or more letters, `?` = 1 letter
  *             any single word
  a|b           alternatives for one word position
  a b           adjacent words within one document (crossing punctuation and line breaks, never documents)

Every other query feature (POS `/tag`, `{…}` attributes or lemmas, `[…]` span labels or character choices, `$N` gaps,
`+` / `-` same-sentence conditions, `+` / `#` / `@` wildcards, `\\` escapes, parentheses) raises
AntConcQueryUnsupported (HTTP 422 ANTCONC_QUERY_UNSUPPORTED). Plain syntax errors (empty query, unclosed or empty
quotes, stray `|`) raise QueryError (HTTP 422 QUERY_INVALID).

Reusable by statistics (collocation node, hit breakdown, recompute) and by search / KWIC (slice 2b).
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass, field

from engine.query import _HAN, QueryError, QueryToken, cqp_literal

UNSUPPORTED_MESSAGE = "AntConc 口径不支持词性等条件，可切换到平台口径"
ESCAPE = "#"  # engine.antconc.ESCAPE: prefix of non-NFC values in the CWB `lower` attribute

_UNSUPPORTED_CHARS = set("/{}[]$+\\()#@~^")
_STOP_CHARS = set('|"') | _UNSUPPORTED_CHARS


class AntConcQueryUnsupported(QueryError):
    """A query construct the AntConc profile refuses (contracts/p13.md §4.7)."""

    def __init__(self, position: int, message: str = UNSUPPORTED_MESSAGE):
        super().__init__(position, message)


@dataclass(frozen=True)
class AntConcAtom:
    kind: str  # "word" | "exact" | "wild" | "any"
    text: str  # lower-cased form or pattern ("*" for "any")


@dataclass
class AntConcQuery:
    text: str
    slots: list[list[AntConcAtom]]
    tokens: list[QueryToken] = field(default_factory=list)
    _matchers: list[Callable[[str], bool]] = field(init=False, repr=False)

    def __post_init__(self) -> None:
        self._matchers = [_compile_slot(slot) for slot in self.slots]

    @property
    def width(self) -> int:
        return len(self.slots)

    @property
    def single_plain_word(self) -> str | None:
        """Lower-cased query string when the query is one word without wildcards or alternation (for §4.7
        substring matching in slice 2b); None otherwise."""
        if len(self.slots) != 1 or len(self.slots[0]) != 1:
            return None
        atom = self.slots[0][0]
        if atom.kind not in ("word", "exact"):
            return None
        if any(c.isspace() or c in "*?|" for c in atom.text):
            return None
        return atom.text

    @property
    def can_substring(self) -> bool:
        """Whether §4.7 allows substring matching / `substring_hits` (single non-wildcard word with Han)."""
        w = self.single_plain_word
        return w is not None and bool(_HAN.search(w))

    def match_words(
        self, lower_words: Sequence[str], *, match: str = "word"
    ) -> list[tuple[int, int]]:
        """(start, end) inclusive word indices of every match inside one document's lower-cased word sequence."""
        if match == "substring":
            if not self.can_substring:
                raise ValueError("按字符匹配只用于单个、不带通配符、含汉字的查询串")
            sub = self.single_plain_word
            assert sub is not None
            return [(i, i) for i, w in enumerate(lower_words) if sub in w]
        if match != "word":
            raise ValueError(f"未知匹配方式：{match}")
        k = len(self._matchers)
        limit = len(lower_words) - k + 1
        if limit <= 0:
            return []
        if k == 1:
            m0 = self._matchers[0]
            return [(i, i) for i, w in enumerate(lower_words) if m0(w)]
        m0 = self._matchers[0]
        rest = self._matchers[1:]
        hits: list[tuple[int, int]] = []
        for i in range(limit):
            if m0(lower_words[i]) and all(
                fn(lower_words[i + offset]) for offset, fn in enumerate(rest, 1)
            ):
                hits.append((i, i + k - 1))
        return hits

    def compile_cqp(
        self,
        escaped_lower: Iterable[tuple[str, str]] = (),
        *,
        match: str = "word",
    ) -> str | None:
        """CQP sequence over positional attribute `lower` of an AntConc CWB index (`within doc` added by caller).
        escaped_lower: (decoded_lower, stored_escaped) pairs for non-NFC lexicon entries starting with `#`.
        Returns None when a substring query cannot match any entry in the corpus lexicon."""
        escaped = list(escaped_lower)
        if match == "substring":
            if not self.can_substring:
                raise ValueError("按字符匹配只用于单个、不带通配符、含汉字的查询串")
            sub = self.single_plain_word
            assert sub is not None
            patterns: list[str] = []
            if unicodedata.is_normalized("NFC", sub):
                patterns.append(f"([^#].*)?{cqp_literal(sub)}.*")
            for raw, stored in escaped:
                if sub in raw:
                    patterns.append(cqp_literal(stored))
            if not patterns:
                return None
            unique = list(dict.fromkeys(patterns))
            if len(unique) == 1:
                return f'[lower="{unique[0]}"]'
            joined = "|".join(f"({p})" for p in unique)
            return f'[lower="{joined}"]'
        if match != "word":
            raise ValueError(f"未知匹配方式：{match}")
        parts = [_cqp_slot(slot, escaped) for slot in self.slots]
        return " ".join(parts)


_DOT_ABOVE = "\u0307"  # U+0130 `İ.lower()` -> `'i\u0307'`; the unique multi-codepoint `.lower()` of a Unicode letter


def _wild_regex(pattern: str) -> re.Pattern[str]:
    collapsed = re.sub(r"\*+", "*", pattern)
    n = len(collapsed)
    parts: list[str] = []
    for idx, c in enumerate(collapsed):
        if c == "*":
            parts.append(r"(?:[^\u0307]\u0307?)*")
        elif c == "?":
            parts.append(r"[^\u0307]\u0307?")
        elif c == "i" and (idx + 1 >= n or collapsed[idx + 1] != _DOT_ABOVE):
            parts.append(r"i(?!\u0307)")
        else:
            parts.append(re.escape(c))
    body = "".join(parts)
    return re.compile(rf"\A{body}\Z", re.DOTALL)


def _compile_slot(slot: list[AntConcAtom]) -> Callable[[str], bool]:
    if any(a.kind == "any" for a in slot):
        return lambda _w: True
    exact = {a.text for a in slot if a.kind in ("word", "exact")}
    wilds = [_wild_regex(a.text) for a in slot if a.kind == "wild"]
    if not wilds:
        if len(exact) == 1:
            target = next(iter(exact))
            return lambda w, t=target: w == t
        frozen = frozenset(exact)
        return lambda w, s=frozen: w in s
    if not exact and len(wilds) == 1:
        rx = wilds[0]
        return lambda w, m=rx.match: m(w) is not None
    frozen = frozenset(exact)
    return lambda w, s=frozen, rs=tuple(wilds): w in s or any(r.match(w) for r in rs)


def _stored_lower(low: str) -> str:
    if unicodedata.is_normalized("NFC", low):
        return low
    return ESCAPE + ".".join(f"{ord(c):x}" for c in low)


def _cqp_wild(pattern: str) -> str:
    """CQP regex for `lower` matching `pattern` on normal (non-`#`-prefixed) lexicon entries."""
    collapsed = re.sub(r"\*+", "*", pattern)
    n = len(collapsed)
    out: list[str] = []
    for idx, c in enumerate(collapsed):
        if c == "*":
            # At position 0, prevent matching `#f98e` hex-escaped non-NFC lexicon strings; each letter in `lower`
            # is one non-U+0307 code point optionally followed by U+0307 (from `İ.lower()`).
            out.append(
                f"([^#{_DOT_ABOVE}]{_DOT_ABOVE}?([^{_DOT_ABOVE}]{_DOT_ABOVE}?)*)?"
                if idx == 0
                else f"([^{_DOT_ABOVE}]{_DOT_ABOVE}?)*"
            )
        elif c == "?":
            out.append(
                f"[^#{_DOT_ABOVE}]{_DOT_ABOVE}?"
                if idx == 0
                else f"[^{_DOT_ABOVE}]{_DOT_ABOVE}?"
            )
        elif c == "i" and (idx + 1 >= n or collapsed[idx + 1] != _DOT_ABOVE):
            out.append(f"i(?!{_DOT_ABOVE})")
        else:
            out.append(cqp_literal(c))
    return "".join(out)


def _cqp_slot(slot: list[AntConcAtom], escaped: list[tuple[str, str]]) -> str:
    if any(a.kind == "any" for a in slot):
        return "[]"
    patterns: list[str] = []
    for atom in slot:
        if atom.kind in ("word", "exact"):
            if not atom.text.startswith(ESCAPE):
                patterns.append(cqp_literal(_stored_lower(atom.text)))
        else:
            if unicodedata.is_normalized("NFC", atom.text):
                patterns.append(_cqp_wild(atom.text))
            if escaped:
                rx = _wild_regex(atom.text)
                for raw, stored in escaped:
                    if rx.match(raw):
                        patterns.append(cqp_literal(stored))
    unique = list(dict.fromkeys(patterns))
    if not unique:
        return '[lower="#_"]'
    if len(unique) == 1:
        return f'[lower="{unique[0]}"]'
    joined = "|".join(f"({p})" for p in unique)
    return f'[lower="{joined}"]'


def _lex(text: str) -> list[tuple[QueryToken, AntConcAtom | str]]:
    out: list[tuple[QueryToken, AntConcAtom | str]] = []
    i, n = 0, len(text)
    chunk_start = True
    while i < n:
        c = text[i]
        if c.isspace():
            i += 1
            chunk_start = True
            continue
        if c in _UNSUPPORTED_CHARS or (c == "-" and chunk_start):
            raise AntConcQueryUnsupported(i)
        start = i
        chunk_start = False
        if c == "|":
            out.append((QueryToken("or", "|", i), "|"))
            i += 1
            continue
        if c == '"':
            j = text.find('"', i + 1)
            if j < 0:
                raise QueryError(i, "引号未闭合")
            if j == i + 1:
                raise QueryError(i, "引号内为空")
            inner = text[i + 1 : j]
            if "\\" in inner:
                raise AntConcQueryUnsupported(i + 1 + inner.index("\\"))
            i = j + 1
            if i < n and text[i] in _UNSUPPORTED_CHARS:
                raise AntConcQueryUnsupported(i)
            out.append(
                (
                    QueryToken("exact", text[start:i], start),
                    AntConcAtom("exact", inner.lower()),
                )
            )
            continue
        j = i
        while j < n and not text[j].isspace() and text[j] not in _STOP_CHARS:
            j += 1
        if j < n and text[j] in _UNSUPPORTED_CHARS:
            raise AntConcQueryUnsupported(j)
        raw = text[i:j]
        i = j
        low = raw.lower()
        if set(low) == {"*"}:
            tok = QueryToken("any", raw, start)
            atom = AntConcAtom("any", "*")
        elif "*" in low or "?" in low:
            tok = QueryToken("word", raw, start)
            atom = AntConcAtom("wild", low)
        else:
            tok = QueryToken("word", raw, start)
            atom = AntConcAtom("word", low)
        out.append((tok, atom))
    return out


def _atom_text(a: AntConcAtom) -> str:
    if a.kind == "any":
        return "*"
    if a.kind == "exact" and (
        any(c.isspace() or c in "*?|" for c in a.text) or a.text.startswith("-")
    ):
        return f'"{a.text}"'
    return a.text


def parse(text: str) -> AntConcQuery:
    """Parse an AntConc-profile query (§4.7) without Unicode normalisation."""
    text = "" if text is None else text
    lexed = _lex(text)
    if not lexed:
        raise QueryError(0, "查询为空")
    slots: list[list[AntConcAtom]] = []
    pending_or = False
    for tok, val in lexed:
        if val == "|":
            if pending_or or not slots:
                raise QueryError(tok.position, "| 两侧须为词")
            pending_or = True
        else:
            assert isinstance(val, AntConcAtom)
            if pending_or:
                slots[-1].append(val)
                pending_or = False
            else:
                slots.append([val])
    if pending_or:
        raise QueryError(lexed[-1][0].position, "| 两侧须为词")
    norm = " ".join("|".join(_atom_text(a) for a in slot) for slot in slots)
    return AntConcQuery(norm, slots, [tok for tok, _ in lexed])
