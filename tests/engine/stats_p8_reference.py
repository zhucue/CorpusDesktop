"""Pure-Python reference for the P8 options of the statistics (contracts/p8.md §一~§四, contracts/p15.md §6.2) on the
UD English fixture, independent of the engine: dispersion (DP, DPnorm, Juilland D, range), keyword effect sizes,
collocation effect sizes, hit breakdown, and translation Dice / LL on a small hand-made alignment.

Regenerate tests/golden/p8-stats.json:
    PYTHONPATH=. uv run --no-project --with lxml python tests/engine/stats_p8_reference.py
"""

import json
import math
import statistics
from collections import Counter, defaultdict
from pathlib import Path

from engine_reference import document_hits, load_docs, words_of
from stats_reference import collocations, frequency, g2, keywords, ranked

ROOT = Path(__file__).resolve().parents[2]
GOLDEN = ROOT / "tests/golden/p8-stats.json"
TOP = 20

CASES = [
    {
        "name": "dispersion-document",
        "method": "frequency",
        "params": {"parts": "document"},
    },
    {
        "name": "dispersion-segments",
        "method": "frequency",
        "params": {"parts": "segments"},
    },
    {
        "name": "dispersion-field",
        "method": "frequency",
        "params": {"parts": "field:part"},
    },
    {
        "name": "keywords-positive-pct-diff",
        "method": "keywords",
        "params": {"effect": "pct_diff", "threshold": "all", "min_freq": 3},
    },
    {
        "name": "keywords-negative-log-ratio",
        "method": "keywords",
        "params": {
            "effect": "log_ratio",
            "threshold": "all",
            "show_negative": True,
            "min_range": 2,
        },
    },
    {
        "name": "keywords-odds-ratio",
        "method": "keywords",
        "params": {"effect": "odds_ratio", "threshold": "p01", "min_freq": 3},
    },
    {
        "name": "keywords-items",
        "method": "keywords",
        "params": {
            "likelihood": "ll2",
            "effect": "log_ratio",
            "items": ["Google", "the", "zzz", "of"],
        },
    },
    {
        "name": "collocations-the-mi3",
        "method": "collocations",
        "params": {"node": "the", "effect": "mi3", "threshold": "all", "min_freq": 3},
    },
    {
        "name": "collocations-the-z",
        "method": "collocations",
        "params": {"node": "the", "effect": "z", "threshold": "p001", "min_freq": 3},
    },
    {
        "name": "collocations-verb-delta-p",
        "method": "collocations",
        "params": {
            "node": "/v",
            "window_left": 3,
            "window_right": 3,
            "effect": "delta_p_coll",
            "threshold": "p05",
            "min_freq": 2,
        },
    },
    {
        "name": "collocations-verb-delta-p-node",
        "method": "collocations",
        "params": {
            "node": "/v",
            "window_left": 3,
            "window_right": 3,
            "effect": "delta_p_node",
            "threshold": "p05",
            "min_freq": 2,
        },
    },
    {
        "name": "breakdown-v-word",
        "method": "breakdown",
        "params": {"query": "/v", "by": "word"},
    },
    {
        "name": "breakdown-the-n-lemma",
        "method": "breakdown",
        "params": {"query": "the /n", "by": "lemma"},
    },
    {
        "name": "breakdown-the-pos",
        "method": "breakdown",
        "params": {"query": "the $1 /n", "by": "pos"},
    },
    {
        "name": "breakdown-of-left1",
        "method": "breakdown",
        "params": {"query": "of", "by": "left1"},
    },
    {
        "name": "breakdown-the-right1",
        "method": "breakdown",
        "params": {"query": "the", "by": "right1"},
    },
    {
        "name": "breakdown-cond-left1",
        "method": "breakdown",
        "params": {"query": "I +/v -not", "by": "left1"},
    },
    {
        "name": "breakdown-the-meta",
        "method": "breakdown",
        "params": {"query": "the", "by": "meta:part"},
    },
]

# translations: hit sentence → aligned target sentences; target sentence → tokens; the scope's other aligned
# sentences (source → targets) for N and b
TR_TOKENS = {
    "t1": ["I", "translate", "books", "."],
    "t2": ["She", "translated", "the", "book", "."],
    "t3": ["Translation", "is", "hard", "."],
    "t4": ["I", "translate", "poems", "."],
    "t5": ["The", "book", "is", "red", "."],
    "t6": ["I", "like", "the", "translation", "."],
    "t7": ["He", "reads", "books", "."],
    "t8": ["translate", "this", "."],
    "t9": ["The", "sky", "is", "blue", "."],
}
TR_HITS = {"s1": ["t1", "t4"], "s2": ["t2"], "s3": ["t6"], "s4": [], "s5": ["t8"]}
TR_OTHERS = {"s6": ["t3"], "s7": ["t5"], "s8": ["t7"], "s9": ["t9"], "s10": ["t2"]}


def part_of(d):
    return "a" if d < 8 else "b"


def ref_dispersion(f_parts, sizes):
    names = list(sizes)
    n = len(names)
    total = sum(sizes.values())
    f = sum(f_parts.get(p, 0) for p in names)
    r = sum(1 for p in names if f_parts.get(p, 0) > 0)
    out = {"part_range": r, "part_range_pct": 100.0 * r / n}
    if n < 2:
        return dict.fromkeys([*out, "dp", "dp_norm", "juilland_d"])
    if f == 0:
        return {**out, "dp": None, "dp_norm": None, "juilland_d": None}
    s = {p: sizes[p] / total for p in names}
    dp = sum(abs(f_parts.get(p, 0) / f - s[p]) for p in names) / 2
    rel = [f_parts.get(p, 0) / sizes[p] for p in names]
    cv = statistics.pstdev(rel) / statistics.fmean(rel)
    return {
        **out,
        "dp": dp,
        "dp_norm": dp / (1 - min(s.values())),
        "juilland_d": 1 - cv / math.sqrt(n - 1),
    }


def frequency_dispersion(docs, parts):
    """Parts are documents, the values of a field, or ten equal parts of all words in corpus order."""
    words = [(d, w.low) for d, doc in enumerate(docs) for s in words_of(doc) for w in s]
    per_part, sizes = defaultdict(Counter), Counter()
    for i, (d, w) in enumerate(words):
        if parts == "document":
            key = d
        elif parts == "segments":
            key = i * 10 // len(words)
        else:
            key = part_of(d)
        sizes[key] += 1
        per_part[w][key] += 1
    rows, totals = frequency(docs)
    for row in rows:
        row["values"].update(ref_dispersion(per_part[row["key"]], sizes))
    return rows, {**totals, "parts": len(sizes)}


def breakdown(docs, text, by, case_sensitive=False):
    """A neighbour behind a sentence end or punctuation is none when the hits themselves may not cross them."""
    big_n, hits, counts, docs_with = 0, 0, Counter(), defaultdict(set)
    inside = "/" in text or "+" in text or "-" in text
    for d, doc in enumerate(docs):
        words, sentence, found = document_hits(text, doc)
        big_n += len(words)
        hits += len(found)

        def joined(k, words=words, sentence=sentence):
            """Whether nothing stands between the words k − 1 and k."""
            if not 0 < k < len(words):
                return False
            apart = words[k].punct or sentence[k] != sentence[k - 1]
            return not (inside and apart)

        def low(word):
            return word if case_sensitive else word.lower()

        for i, j in found:
            if by == "left1":
                key = low(words[i - 1].form) if joined(i) else None
            elif by == "right1":
                key = low(words[j].form) if joined(j) else None
            elif by == "pos":
                key = " ".join(w.pos for w in words[i:j])
            elif by in ("word", "lemma"):
                field = {"word": "form", "lemma": "lemma"}[by]
                key = " ".join(low(getattr(w, field)) for w in words[i:j])
            else:
                key = part_of(d)
            if key is not None:
                counts[key] += 1
                docs_with[key].add(d)
    keys = sorted(counts, key=lambda k: (-counts[k], k))
    ranks = ranked(keys, counts.get)
    rows = [
        {
            "key": k,
            "values": {
                "rank": ranks[k],
                "item": k,
                "freq": counts[k],
                "range": len(docs_with[k]),
                "per_million": counts[k] * 1e6 / big_n,
                "pct": 100 * counts[k] / hits,
            },
        }
        for k in keys
    ]
    return rows, {"tokens": big_n, "hits": hits, "counted": sum(counts.values())}


def translations(measure, min_freq):
    def words(targets):
        return {
            w for t in targets for w in TR_TOKENS[t] if any(ch.isalpha() for ch in w)
        }

    aligned_hits = {s: words(ts) for s, ts in TR_HITS.items() if ts}
    universe = {**aligned_hits, **{s: words(ts) for s, ts in TR_OTHERS.items()}}
    n, big_n = len(aligned_hits), len(universe)
    a = Counter(w for ws in aligned_hits.values() for w in ws)
    b = Counter(w for ws in universe.values() for w in ws)
    rows = {}
    for w, o in a.items():
        if o < min_freq or o / n <= b[w] / big_n:
            continue
        rows[w] = {
            "item": w,
            "cooc": o,
            "pct": 100 * o / n,
            "target_freq": b[w],
            "dice": 2 * o / (n + b[w]),
            "ll": g2(o, n - o, b[w] - o, big_n - n - b[w] + o),
        }
    keys = sorted(
        rows, key=lambda w: (-round(rows[w][measure], 10), -rows[w]["cooc"], w)
    )
    return [{"key": w, "values": rows[w]} for w in keys], {
        "n": n,
        "N": big_n,
        "b": dict(sorted(b.items())),
    }


def run(case, docs):
    p, method = dict(case["params"]), case["method"]
    if "likelihood" in p:
        p["likelihood_kind"] = p.pop("likelihood")
    if method == "frequency":
        return frequency_dispersion(docs, p["parts"])
    if method == "keywords":
        return keywords(docs[:8], docs[8:], **p)
    if method == "collocations":
        return collocations(docs, **p)
    if method == "breakdown":
        return breakdown(docs, p.pop("query"), **p)
    return translations(p["measure"], p["min_freq"])


def golden():
    docs = load_docs()
    out = {
        "fixture": "tests/fixtures/ud-en-ewt-sample.conllu",
        "notes": "part = a for documents 1-8, b for 9-16; keywords: target = part a, reference = part b; "
        "translations: hand-made alignment in stats_p8_reference.py",
        "cases": [],
    }
    cases = CASES + [
        {
            "name": "translations-dice",
            "method": "translations",
            "params": {"measure": "dice", "min_freq": 1},
        },
        {
            "name": "translations-ll",
            "method": "translations",
            "params": {"measure": "ll", "min_freq": 2},
        },
    ]
    for case in cases:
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
