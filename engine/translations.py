"""Translation statistics of a query in a parallel corpus (contracts/p8.md §四, p15.md §6.4). Pure computation over the
words of the sentences aligned to the hits and to the scope.

Units are source-side sentences, so that the 2x2 table is consistent and a row's count equals the sentences
found by opening the search with its translation condition (Tatoeba links one sentence to several):
  U = scope sentences with at least one aligned sentence (either direction) in the target language, N = |U|
  n = hit sentences in U; a(w) = hit sentences whose aligned target sentences contain w
  b(w) = sentences of U whose aligned target sentences contain w
  Dice = 2a / (n + b); LL = 2 Σ O ln(O/E) over the table a, n − a, b − a, N − n − b + a (E = row × col / N)
Only words positively associated with the hits are listed (a/n > b/N); rows sort by the measure, then a, then
the word. Lemma units skip words without a lemma. Case variants merge by default
(contracts/p11.md §一: the worker passes lower-cased values and `spellings`); a row then shows the most frequent
spelling. case_sensitive counts them as spelled and also applies to the translation condition.
"""

from collections import Counter

from engine import antconc, query
from engine.antconc import WORDS, Unit
from engine.stats import Table, _col, _ll2x2, _rank

MEASURES = ("dice", "ll")


class Spellings:
    """Spellings counted under each merged value."""

    def __init__(self):
        self.by_key = {}

    def add(self, key, value):
        self.by_key.setdefault(key, Counter())[value] += 1

    def all(self, key) -> list:
        """Every spelling, most frequent first (ties: the lower-cased one, then the smaller string)."""
        items = self.by_key.get(key, {}).items()
        return [v for v, _ in sorted(items, key=lambda x: (-x[1], x[0] != key, x[0]))]


def cooccurrence(targets: dict, values: dict) -> tuple[Counter, int]:
    """({value: sentences whose aligned sentences contain it}, sentences with an aligned one). targets: {sentence:
    its aligned sentences}; values: {aligned sentence: the values of its words}."""
    found, n = Counter(), 0
    for aligned in targets.values():
        n += bool(aligned)
        found.update(set().union(*(values.get(t, ()) for t in aligned)))
    return found, n


def candidates(a: Counter, min_freq: int) -> list[str]:
    """Values whose background count b is needed."""
    return [w for w, f in a.items() if f >= min_freq]


def dice(a, n, b):
    return 2 * a / (n + b) if n + b else 0.0


def table(
    a: Counter,
    n: int,
    b: dict,
    N: int,
    *,
    query_text: str,
    no_cross: bool = False,
    script_variants: bool = False,
    unit: Unit = WORDS,
    tagset="mixed",
    measure="dice",
    stopwords=None,
    min_freq=2,
    totals: dict | None = None,
    spellings: dict | None = None,
) -> Table:
    """spellings: {merged value: its spellings, most frequent first} when case variants were merged."""
    spellings = spellings or {}
    if measure not in MEASURES:
        raise ValueError(f"未知候选译法指标：{measure}")
    stats = {}
    for w in candidates(a, min_freq):
        o = a[w]
        bw = max(b.get(w, 0), o)  # b counts the hit sentences too
        if o * N <= n * bw:  # not more frequent among the hits than overall
            continue
        stats[w] = {
            "item": spellings[w][0] if spellings.get(w) else w,
            "cooc": o,
            "pct": o / n * 100 if n else 0.0,
            "target_freq": bw,
            "dice": dice(o, n, bw),
            "ll": _ll2x2(o, n, bw, N),
        }
    items = sorted(
        stats,
        key=lambda w: (-_rank(stats[w][measure]), -stats[w]["cooc"], stats[w]["item"]),
    )
    rows = []
    totals = dict(totals or {})
    for i, w, hidden in antconc.listed_words(items, stopwords, totals):
        item = stats[w]["item"]
        q = unit.slot(w, tagset)
        if q and unit.name == "word":
            q = query.literal_word(q, script_variants)
        cond = {"op": "+", "query": q} if q else None
        row = antconc._row(
            item,
            stats[w],
            i + 1,
            hidden,
            query_text if cond else None,
            unit.case_sensitive,
        )
        row.update(search_aligned=cond, search_no_cross=no_cross)
        rows.append(row)
    last = items[antconc.ROW_LIMIT - 1] if len(items) > antconc.ROW_LIMIT else None
    antconc._cut(
        totals, len(items), last and {measure: stats[last][measure], "key": last}
    )
    columns = [
        _col("item", "译文词", "string"),
        _col("cooc", "共现句数"),
        _col("pct", "占命中句 %"),
        _col("target_freq", "目标侧句数"),
        _col("dice", "Dice"),
        _col("ll", "LL"),
    ]
    return Table(columns, rows, len(items), totals)
