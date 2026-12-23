"""Pure-Python reference for the statistics of contracts/p15.md §六 (definitions: contracts/p13.md §4.1–§4.6) on the UD
English fixture, independent of the engine: the words are those of engine_reference.words_of, the hits those of
engine_reference.document_hits.

Regenerate tests/golden/p2-stats.json:
    PYTHONPATH=. uv run --no-project --with lxml python tests/engine/stats_reference.py
"""

import json
import math
from collections import Counter, defaultdict
from pathlib import Path

from engine_reference import document_hits, load_docs, words_of

from engine.query import parse

ROOT = Path(__file__).resolve().parents[2]
GOLDEN = ROOT / "tests/golden/p2-stats.json"
TOP = 20

CASES = [
    {"name": "frequency-word", "method": "frequency", "params": {"unit": "word"}},
    {
        "name": "frequency-word-exact",
        "method": "frequency",
        "params": {"unit": "word", "case_sensitive": True, "min_range": 2},
    },
    {"name": "frequency-lemma", "method": "frequency", "params": {"unit": "lemma"}},
    {
        "name": "frequency-lemma-verbs",
        "method": "frequency",
        "params": {"unit": "lemma", "pos": "v", "min_freq": 2},
    },
    {"name": "frequency-pos", "method": "frequency", "params": {"unit": "pos"}},
    {"name": "frequency-deprel", "method": "frequency", "params": {"unit": "deprel"}},
    {
        "name": "bigrams-word",
        "method": "ngrams",
        "params": {"n": 2, "unit": "word", "min_freq": 2},
    },
    {
        "name": "trigrams-word-contains",
        "method": "ngrams",
        "params": {"n": 3, "unit": "word", "contains": "The"},
    },
    {
        "name": "bigrams-lemma",
        "method": "ngrams",
        "params": {"n": 2, "unit": "lemma", "min_range": 2},
    },
    {
        "name": "trigrams-word-pattern",
        "method": "ngrams",
        "params": {"n": 3, "unit": "word", "pos_pattern": ["DET", None, "n"]},
    },
    {
        "name": "collocations-the",
        "method": "collocations",
        "params": {
            "node": "the",
            "min_freq": 3,
            "threshold": "p05",
            "effect": "mi",
        },
    },
    {
        "name": "collocations-verb",
        "method": "collocations",
        "params": {
            "node": "/v",
            "min_freq": 3,
            "threshold": "all",
            "effect": "logdice",
        },
    },
    {
        "name": "collocations-of-lemma-nouns",
        "method": "collocations",
        "params": {
            "node": "of",
            "window_left": 0,
            "window_right": 3,
            "unit": "lemma",
            "pos": "n",
            "likelihood": "ll2",
            "threshold": "p05",
            "effect": "t",
        },
    },
    {
        "name": "keywords-ll",
        "method": "keywords",
        "params": {"unit": "word", "min_freq": 3, "threshold": "p05"},
    },
    {
        "name": "keywords-log-ratio",
        "method": "keywords",
        "params": {
            "unit": "word",
            "min_freq": 3,
            "likelihood": "ll2",
            "threshold": "all",
            "effect": "log_ratio",
        },
    },
    {
        "name": "keywords-lemma",
        "method": "keywords",
        "params": {"unit": "lemma", "effect": "dice", "min_range": 2},
    },
    {
        "name": "distribution-newdoc",
        "method": "distribution",
        "params": {"query_text": "the", "field": "newdoc"},
    },
    {
        "name": "distribution-position",
        "method": "distribution",
        "params": {"query_text": "the", "field": "position", "bins": 10},
    },
]


# ---------------------------------------------------------------- items


def tags_of(tag):
    """The POS a tag stands for; None without one."""
    return parse(f"/{tag}").anchor.items[0][0].pos if tag else None


def spelled(word, unit, tags=None):
    """What a word is counted as, as written; None for a word that is not counted."""
    if tags and word.pos not in tags:
        return None
    field = {"word": "form", "lemma": "lemma", "pos": "pos", "deprel": "deprel"}[unit]
    return getattr(word, field)


def merged(value, unit, exact):
    return value if exact or unit not in ("word", "lemma") else value.lower()


def shown(key, spellings):
    """The most frequent spelling; the key when several are (contracts/p13.md §2.3)."""
    most = max(spellings.values())
    top = [v for v, f in spellings.items() if f == most]
    return top[0] if len(top) == 1 else key


class Counts:
    """Occurrences, documents and spellings of items; n: all words of the documents, counted or not."""

    def __init__(self, docs, unit="word", pos=None, exact=False):
        self.freq, self.docs_with, self.names = Counter(), defaultdict(set), {}
        self.n, self.docs = 0, len(docs)
        tags = tags_of(pos)
        for d, doc in enumerate(docs):
            for words in words_of(doc):
                self.n += len(words)
                for w in words:
                    value = spelled(w, unit, tags)
                    if value is not None:
                        self.add(merged(value, unit, exact), value, d)

    def add(self, key, value, d):
        self.freq[key] += 1
        self.docs_with[key].add(d)
        self.names.setdefault(key, Counter())[value] += 1

    def range(self, key):
        return len(self.docs_with.get(key, ()))


def ranked(keys, value):
    """{key: rank}: equal values share a rank, the next one counts every key before it."""
    out, rank, before = {}, 0, None
    for i, k in enumerate(keys, 1):
        if value(k) != before:
            rank, before = i, value(k)
        out[k] = rank
    return out


def frequency(
    docs, unit="word", pos=None, min_freq=1, min_range=1, case_sensitive=False
):
    c = Counts(docs, unit, pos, case_sensitive)
    keys = [k for k, f in c.freq.items() if f >= min_freq and c.range(k) >= min_range]
    keys.sort(key=lambda k: (-c.freq[k], k))
    ranks = ranked(keys, c.freq.get)
    rows = [
        {
            "key": k,
            "values": {
                "rank": ranks[k],
                "item": shown(k, c.names[k]),
                "freq": c.freq[k],
                "range": c.range(k),
                "per_million": c.freq[k] * 1e6 / c.n,
                "norm_range": c.range(k) / c.docs,
            },
        }
        for k in keys
    ]
    return rows, {"tokens": c.n, "types": len(c.freq), "docs": c.docs}


# ---------------------------------------------------------------- n-grams


def ngrams(
    docs,
    n=2,
    unit="word",
    pos_pattern=None,
    contains=None,
    min_freq=1,
    min_range=1,
    case_sensitive=False,
):
    """Runs of n words in a document; of lemmas or with a POS pattern only those in one sentence without punctuation
    between their words."""
    pattern = [tags_of(t) for t in pos_pattern or [None] * n]
    inside = unit != "word" or any(pattern)
    freq, docs_with, names, total = Counter(), defaultdict(set), {}, 0
    for d, doc in enumerate(docs):
        words, parted = [], set()
        for sentence in words_of(doc):
            for i, w in enumerate(sentence):
                if i == 0 or w.punct:
                    parted.add(len(words))
                words.append(w)
        for i in range(len(words) - n + 1):
            if inside and parted & set(range(i + 1, i + n)):
                continue
            plain = [spelled(w, unit) for w in words[i : i + n]]
            total += 1
            if None in plain or any(
                t and w.pos not in t for t, w in zip(pattern, words[i : i + n])
            ):
                continue
            key = " ".join(merged(v, unit, case_sensitive) for v in plain)
            freq[key] += 1
            docs_with[key].add(d)
            names.setdefault(key, Counter())[" ".join(plain)] += 1
    want = contains and (contains if case_sensitive else contains.lower())
    keys = [
        k
        for k in freq
        if freq[k] >= min_freq
        and len(docs_with[k]) >= min_range
        and (not want or want in k.split(" "))
    ]
    keys.sort(key=lambda k: (-freq[k], k))
    ranks = ranked(keys, freq.get)
    rows = [
        {
            "key": k,
            "values": {
                "rank": ranks[k],
                "ngram": shown(k, names[k]),
                "freq": freq[k],
                "range": len(docs_with[k]),
                "per_million": freq[k] * 1e6 / total,
                "norm_range": len(docs_with[k]) / len(docs),
            },
        }
        for k in keys
    ]
    n_words = sum(len(s) for doc in docs for s in words_of(doc))
    return rows, {"tokens": n_words, "ngram_tokens": total, "types": len(freq)}


# ---------------------------------------------------------------- significance and effect sizes


def g2(a, b, c, d):
    """G² of the table [[a, b], [c, d]] over its four cells."""
    n = a + b + c + d
    total = 0.0
    for o, row, col in (
        (a, a + b, a + c),
        (b, a + b, b + d),
        (c, c + d, a + c),
        (d, c + d, b + d),
    ):
        if o:
            total += o * math.log(o * n / (row * col))
    return 2 * total


def likelihood(kind, o11, o21, r1, r2):
    if kind == "ll4":
        return g2(o11, r1 - o11, o21, r2 - o21)
    c1, n = o11 + o21, r1 + r2
    return 2 * sum(
        o * math.log(o * n / (r * c1)) for o, r in ((o11, r1), (o21, r2)) if o
    )


def critical(threshold, m):
    """The χ² value (1 degree of freedom) exceeded with the probability the threshold names, by bisection."""
    if threshold == "all" or m == 0:
        return None
    level = {"p05": 0.05, "p01": 0.01, "p001": 0.001, "p0001": 0.0001}
    alpha = level[threshold.removesuffix("_bonf")]
    if threshold.endswith("_bonf"):
        alpha /= m
    low, high = 0.0, 1000.0
    for _ in range(200):
        middle = (low + high) / 2
        if math.erfc(math.sqrt(middle / 2)) > alpha:
            low = middle
        else:
            high = middle
    return high


def keyword_effect(kind, a, b, r1, r2):
    sa, sb = a or 0.5, b or 0.5
    if kind == "dice":
        return 2 * a / (r1 + a + b)
    if kind == "log_ratio":
        return math.log2(sa / r1) - math.log2(sb / r2)
    if kind == "pct_diff":
        return 100 * (a * 1e6 / r1 - sb * 1e6 / r2) / (sb * 1e6 / r2)
    return (sa * (r2 - sb)) / (sb * (r1 - sa))


def keywords(
    target,
    reference,
    unit="word",
    likelihood_kind="ll4",
    threshold="p05_bonf",
    effect="dice",
    show_negative=False,
    min_freq=1,
    min_range=1,
    items=None,
):
    """A word below the minimums of the reference counts as absent from it."""
    t, r = Counts(target, unit), Counts(reference, unit)
    if items is not None:
        chosen = [(i.lower(), i) for i in items]
        chosen = [(k, i, t.freq[k], r.freq[k]) for k, i in dict(chosen).items()]
    else:
        chosen = []
        for k, a in t.freq.items():
            if a < min_freq or t.range(k) < min_range:
                continue
            listed = r.freq[k] >= min_freq and r.range(k) >= min_range
            b = r.freq[k] if listed else 0
            more = a * r.n - b * t.n
            if more < 0 if show_negative else more > 0:
                chosen.append((k, shown(k, t.names[k]), a, b))
    m = len(chosen)
    limit = critical(threshold, m) if items is None else None
    rows = []
    for k, name, a, b in chosen:
        ll = likelihood(likelihood_kind, a, b, t.n, r.n)
        if limit is not None and ll < limit:
            continue
        values = {
            "word": name,
            "target_freq": a,
            "ref_freq": b,
            "target_range": t.range(k),
            "ref_range": r.range(k) if b else 0,
            "target_pm": a * 1e6 / t.n,
            "ref_pm": b * 1e6 / r.n,
            "target_norm_range": t.range(k) / t.docs,
            "ref_norm_range": (r.range(k) if b else 0) / r.docs,
            "likelihood": ll,
            "effect": keyword_effect(effect, a, b, t.n, r.n),
        }
        if effect == "log_ratio":
            error = math.sqrt(1 / (a or 0.5) + 1 / (b or 0.5)) / math.log(2)
            values["log_ratio_ci_low"] = values["effect"] - 1.959963984540054 * error
            values["log_ratio_ci_high"] = values["effect"] + 1.959963984540054 * error
        rows.append({"key": k, "values": values})
    if items is None:
        rows.sort(key=lambda x: (-round(x["values"]["likelihood"], 9), x["key"]))
    for i, row in enumerate(rows, 1):
        row["values"]["rank"] = i
    return rows, {
        "target_tokens": t.n,
        "target_types": len(t.freq),
        "ref_tokens": r.n,
        "ref_types": len(r.freq),
        "m": m,
        "critical": limit,
    }


# ---------------------------------------------------------------- collocates


def collocation_effect(kind, o11, r1, c1, n):
    o12, o21 = r1 - o11, c1 - o11
    e11 = r1 * c1 / n
    return {
        "mi": lambda: math.log2(o11) - math.log2(e11),
        "mi3": lambda: 3 * math.log2(o11) - math.log2(e11),
        "t": lambda: (o11 - e11) / math.sqrt(o11),
        "z": lambda: (o11 - e11) / math.sqrt(e11),
        "dice": lambda: 2 * o11 / (r1 + c1),
        "logdice": lambda: 15 + math.log2(o11) - math.log2(r1 + c1),
        "delta_p_coll": lambda: o11 / r1 - o21 / (n - r1),
        "delta_p_node": lambda: o11 / c1 - o12 / (n - c1),
    }[kind]()


def collocations(
    docs,
    node,
    window_left=5,
    window_right=5,
    unit="word",
    pos=None,
    likelihood_kind="ll4",
    threshold="p05_bonf",
    effect="mi",
    min_freq=1,
    min_range=1,
):
    """One window for every hit of the node, running over sentences and punctuation to the ends of the document."""
    tags = tags_of(pos)
    near = Counter(), Counter()
    docs_with, hits, r1 = defaultdict(set), 0, 0
    for d, doc in enumerate(docs):
        words, _, found = document_hits(node, doc)
        hits += len(found)
        for i, j in found:
            windows = words[max(0, i - window_left) : i], words[j : j + window_right]
            for side, window in enumerate(windows):
                if len(window) != (window_left, window_right)[side]:
                    continue
                r1 += len(window)
                for w in window:
                    value = spelled(w, unit, tags)
                    if value is not None:
                        near[side][value.lower()] += 1
                        docs_with[value.lower()].add(d)
    c = Counts(docs, unit, pos)
    scale = window_left + window_right
    n = c.n * scale
    table, excluded = [], 0
    for k, with_k in docs_with.items():
        o11 = near[0][k] + near[1][k]
        if o11 < min_freq or len(with_k) < min_range:
            continue
        c1 = c.freq[k] * scale
        if (
            min(r1 - o11, c1 - o11, n - r1 - c1 + o11) < 0
            or n == r1
            or (n == c1 and effect == "delta_p_node")
        ):
            excluded += 1
            continue
        ll = likelihood(likelihood_kind, o11, c1 - o11, r1, n - r1)
        table.append((k, o11, c1, ll))
    limit = critical(threshold, len(table))
    table = [x for x in table if limit is None or x[3] >= limit]
    table.sort(key=lambda x: (-round(x[3], 3), x[0]))
    rounded = {k: round(ll, 3) for k, _, _, ll in table}
    ranks = ranked([k for k, *_ in table], rounded.get)
    rows = [
        {
            "key": k,
            "values": {
                "rank": ranks[k],
                "collocate": shown(k, c.names[k]),
                "freq": o11,
                "freq_left": near[0][k],
                "freq_right": near[1][k],
                "range": len(docs_with[k]),
                "freq_scaled": c1,
                "likelihood": ll,
                "effect": collocation_effect(effect, o11, r1, c1, n),
            },
        }
        for k, o11, c1, ll in table
    ]
    return rows, {
        "tokens": c.n,
        "node_hits": hits,
        "r1": r1,
        "scale": scale,
        "critical": limit,
        "excluded": excluded,
    }


# ---------------------------------------------------------------- distribution


def distribution(docs, node, field, bins=10):
    hits, tokens = Counter(), Counter()
    for doc in docs:
        words, _, found = document_hits(node, doc)
        size = len(words)
        for i, _ in found:
            key = doc.external_id if field == "newdoc" else i * bins // size
            hits[key] += 1
        if field == "newdoc":
            tokens[doc.external_id] += size
        else:
            for p in range(size):
                tokens[p * bins // size] += 1

    def label(k):
        return (
            k if field == "newdoc" else f"{100 * k / bins:g}–{100 * (k + 1) / bins:g}%"
        )

    keys = sorted(tokens) if field == "newdoc" else list(range(bins))
    rows = [
        {
            "key": label(k),
            "values": {
                "bin": label(k),
                "hits": hits[k],
                "tokens": tokens[k],
                "per_million": hits[k] / tokens[k] * 1e6,
            },
        }
        for k in keys
    ]
    return rows, {"tokens": sum(tokens.values())}


def run(case, docs):
    p, method = dict(case["params"]), case["method"]
    if "likelihood" in p:
        p["likelihood_kind"] = p.pop("likelihood")
    if method == "frequency":
        return frequency(docs, **p)
    if method == "ngrams":
        return ngrams(docs, **p)
    if method == "collocations":
        return collocations(docs, **p)
    if method == "keywords":
        return keywords(docs[:8], docs[8:], **p)
    return distribution(docs, p["query_text"], p["field"], p.get("bins", 10))


def golden():
    docs = load_docs()
    out = {
        "fixture": "tests/fixtures/ud-en-ewt-sample.conllu",
        "notes": "keywords: target = documents 1-8, reference = documents 9-16; distribution field newdoc = `# newdoc id`",
        "cases": [],
    }
    for case in CASES:
        rows, totals = run(case, docs)
        out["cases"].append(
            {**case, "row_count": len(rows), "totals": totals, "rows": rows[:TOP]}
        )
    return out


if __name__ == "__main__":
    data = golden()
    GOLDEN.write_text(
        json.dumps(data, ensure_ascii=False, indent=1) + "\n",
        encoding="utf-8",
        newline="\n",
    )
    for c in data["cases"]:
        print(c["name"], c["row_count"], [r["key"] for r in c["rows"][:5]])
