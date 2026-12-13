"""Comparison of several query × scope items (contracts/p10.md §四). Pure computation: the worker passes each
item's hits and tokens per document and the documents' metadata.

Group tests use exact rates, average tied ranks and a two-sided normal approximation without continuity
correction (contracts/p15-b.md §6). The choice of test depends on the document ids in each scope.
  spearman (numeric `by`): per item, ρ = Pearson correlation of the average ranks of (field value, per million)
    over the documents with the field; p two-sided from t = ρ √((n − 2)/(1 − ρ²)) with n − 2 d.f. (SciPy
    spearmanr). n < 3 or a constant variable: ρ and p null; |ρ| = 1: p = 0.
"""

import math
from collections import Counter
from fractions import Fraction

from engine.antconc import effect_size, log_likelihood
from engine.stats import Table, _col, _number, _row, significance

TESTS = ("none", "groups", "spearman")


def ranks(values) -> list[float]:
    """Average ranks (1-based) of values."""
    order = sorted(range(len(values)), key=lambda i: values[i])
    out = [0.0] * len(values)
    i = 0
    while i < len(order):
        j = i
        while j + 1 < len(order) and values[order[j + 1]] == values[order[i]]:
            j += 1
        for k in range(i, j + 1):
            out[order[k]] = (i + j) / 2 + 1
        i = j + 1
    return out


SMALL = "篇数少时近似的 p 值不可靠，可导出整洁数据，在 SPSS 或 R 中看精确显著性。"
OVERLAP = "两组文档有部分重叠，只做描述性对比"


def _result(**fields):
    return (
        dict.fromkeys(
            ("method", "u", "v", "z", "p", "r", "n", "n1", "n2", "zeros", "reason")
        )
        | fields
    )


def _normal(result, delta, var):
    z = delta / math.sqrt(var)
    return result | {
        "z": z,
        "p": math.erfc(abs(z) / math.sqrt(2)),
        "r": abs(z) / math.sqrt(result["n"]),
    }


def _ties(values):
    return sum(t**3 - t for t in Counter(values).values())


def mann_whitney(x, y) -> dict:
    n1, n2 = len(x), len(y)
    n = n1 + n2
    out = _result(method="mann_whitney", n1=n1, n2=n2, n=n)
    values = list(x) + list(y)
    if min(n1, n2) < 5:
        return out | {
            "reason": f"文档太少（{n1} 篇、{n2} 篇），每组至少 5 篇才检验。" + SMALL
        }
    if len(set(values)) == 1:
        return out | {"reason": "各文档的频次全部相同，无法检验"}
    u1 = sum(ranks(values)[:n1]) - n1 * (n1 + 1) / 2
    u = min(u1, n1 * n2 - u1)
    var = n1 * n2 / 12 * (n + 1 - _ties(values) / (n * (n - 1)))
    return _normal(out | {"u": u}, u - n1 * n2 / 2, var)


def wilcoxon(x, y):
    diffs = [a - b for a, b in zip(x, y, strict=True) if a != b]
    n = len(diffs)
    out = _result(method="wilcoxon", n=n, zeros=len(x) - n)
    if not n:
        return out | {"reason": "两项在每篇文档里的频次都相同，无法检验"}
    if n < 6:
        return out | {
            "reason": f"两项频次不同的文档只有 {n} 篇，至少 6 篇才检验。" + SMALL
        }
    values = list(map(abs, diffs))
    v = sum(r for d, r in zip(diffs, ranks(values)) if d > 0)
    total = n * (n + 1) / 2
    var = n * (n + 1) * (2 * n + 1) / 24 - _ties(values) / 48
    return _normal(out | {"v": v}, min(v, total - v) - total / 2, var)


def _groups(items, relation):
    if relation == "overlap":
        return _result(reason=OVERLAP)
    a, b = (
        {d: Fraction(it["hits"].get(d, 0), n) for d, n in it["sizes"].items() if n}
        for it in items
    )
    if relation == "same":
        docs = [d for d in a if d in b]
        return wilcoxon([a[d] for d in docs], [b[d] for d in docs])
    return mann_whitney(list(a.values()), list(b.values()))


def _betacf(a, b, x):
    """Continued fraction of the regularized incomplete beta function (Lentz)."""
    tiny, eps = 1e-300, 1e-16
    qab, qap, qam = a + b, a + 1, a - 1
    c, d = 1.0, 1 - qab * x / qap
    d = 1 / (d if abs(d) > tiny else tiny)
    h = d
    for m in range(1, 1000):
        m2 = 2 * m
        aa = m * (b - m) * x / ((qam + m2) * (a + m2))
        d = 1 + aa * d
        d = 1 / (d if abs(d) > tiny else tiny)
        c = 1 + aa / c
        c = c if abs(c) > tiny else tiny
        h *= d * c
        aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2))
        d = 1 + aa * d
        d = 1 / (d if abs(d) > tiny else tiny)
        c = 1 + aa / c
        c = c if abs(c) > tiny else tiny
        delta = d * c
        h *= delta
        if abs(delta - 1) < eps:
            break
    return h


def betainc(a, b, x) -> float:
    """Regularized incomplete beta I_x(a, b)."""
    if x <= 0:
        return 0.0
    if x >= 1:
        return 1.0
    ln = (
        math.lgamma(a + b)
        - math.lgamma(a)
        - math.lgamma(b)
        + a * math.log(x)
        + b * math.log1p(-x)
    )
    front = math.exp(ln)
    if x < (a + 1) / (a + b + 2):
        return front * _betacf(a, b, x) / a
    return 1 - front * _betacf(b, a, 1 - x) / b


def t_two_sided(t, df) -> float:
    """P(|T| ≥ |t|) for Student's t with df degrees of freedom."""
    return betainc(df / 2, 0.5, df / (df + t * t))


def spearman(x, y) -> dict:
    n = len(x)
    out = {"rho": None, "p": None, "n": n}
    if n < 3:
        return out
    rx, ry = ranks(x), ranks(y)
    mx, my = sum(rx) / n, sum(ry) / n
    sxy = sum((a - mx) * (b - my) for a, b in zip(rx, ry))
    sxx = sum((a - mx) ** 2 for a in rx)
    syy = sum((b - my) ** 2 for b in ry)
    if not sxx or not syy:
        return out
    rho = max(-1.0, min(1.0, sxy / math.sqrt(sxx * syy)))
    out["rho"] = rho
    if abs(rho) == 1:
        out["p"] = 0.0
    else:
        out["p"] = t_two_sided(rho * math.sqrt((n - 2) / (1 - rho * rho)), n - 2)
    return out


def doc_pm(hits: dict, sizes: dict) -> dict:
    """Hits per million tokens of each document with tokens."""
    return {d: hits.get(d, 0) / n * 1e6 for d, n in sizes.items() if n}


def _field_value(meta, field, numeric):
    v = (meta or {}).get(field)
    if v in (None, ""):
        return None
    if numeric:
        n = (
            v
            if isinstance(v, int | float) and not isinstance(v, bool)
            else _number(str(v))
        )
        return n if isinstance(n, int | float) else None
    return str(v)


def table(items, by=None, numeric=False, test="none", *, parallel=False) -> Table:
    """items: [{label, scope_name, query, hits {doc: n}, sizes {doc: tokens}, meta {doc: metadata},
    search_query, search_scope, search_layers, corpus_id, base_filter}] in request order; a `by` row's searches narrow the
    item's corpus to the field value (base_filter = the item scope's metadata filter)."""
    if test not in TESTS:
        raise ValueError(f"未知检验：{test}")
    if test == "groups" and len(items) != 2:
        raise ValueError("两组比较需要恰好两项")
    if test == "spearman" and not (by and numeric):
        raise ValueError("Spearman 检验需要按数值字段对比")
    totals = {"items": len(items)}
    rows = []
    if len(items) == 2:
        left, right = (set(i["sizes"]) for i in items)
        relation = (
            "same"
            if left == right
            else "disjoint"
            if left.isdisjoint(right)
            else "overlap"
        )
        if test == "groups":
            totals["test"] = _groups(items, relation)
    if not by:
        for i, it in enumerate(items, 1):
            hits, sizes = it["hits"], it["sizes"]
            h, n = sum(hits.get(d, 0) for d in sizes), sum(sizes.values())
            docs = len(sizes)
            values = {
                "label": it["label"],
                "scope": it["scope_name"],
                "query": it["query"],
                "hits": h,
                "tokens": n,
                "per_million": h / n * 1e6 if n else 0.0,
                "documents": docs,
                "doc_freq_pct": sum(1 for d in sizes if hits.get(d)) / docs * 100
                if docs
                else 0.0,
            }
            link = {"search_scope": it["search_scope"]}
            if it.get("search_layers"):
                link["search_layers"] = it["search_layers"]
            rows.append(_row(str(i), values, it["search_query"], **link))
        if len(items) == 2:
            (a, c), (b, d) = (
                (r["values"]["hits"], r["values"]["tokens"]) for r in rows
            )
            diff = dict.fromkeys(
                ("ll", "log_ratio", "significance", "smoothed", "ratio")
            )
            diff.update(documents=relation, parallel=parallel)
            if relation == "same":
                if b and d and c:
                    diff["ratio"] = (a / c) / (b / d)
            elif relation == "disjoint" and a + b and 0 < c >= a and 0 < d >= b:
                ll = log_likelihood(a, b, c, d, "ll4")
                diff.update(
                    ll=ll,
                    log_ratio=effect_size(a, b, c, d, "log_ratio"),
                    significance=significance(ll) if test == "none" else None,
                    smoothed=not (a and b),
                )
            totals["comparison"] = diff
        columns = [
            _col("label", "项", "string"),
            _col("scope", "范围", "string"),
            _col("query", "查询式", "string"),
            _col("hits", "命中数"),
            _col("tokens", "词数"),
            _col("per_million", "每百万词"),
            _col("documents", "文档数"),
            _col("doc_freq_pct", "文档频率 %"),
        ]
    else:
        per_value = {}  # value → item index → [hits, tokens]
        for i, it in enumerate(items):
            for d, n in it["sizes"].items():
                v = _field_value(it["meta"].get(d), by, numeric)
                if v is None:
                    continue
                cell = per_value.setdefault(v, {}).setdefault(i, [0, 0])
                cell[0] += it["hits"].get(d, 0)
                cell[1] += n
        order = sorted(per_value, key=lambda v: (isinstance(v, str), v))
        for v in order:
            values, searches = {"value": v}, []
            for i, it in enumerate(items):
                h, n = per_value[v].get(i, [0, 0])
                values[f"hits_{i + 1}"] = h
                values[f"per_million_{i + 1}"] = h / n * 1e6 if n else None
                searches.append(
                    {
                        "label": it["label"],
                        "search_query": it["search_query"],
                        "search_scope": {
                            "corpus_id": it["corpus_id"],
                            **{
                                k: value
                                for k, value in it["search_scope"].items()
                                if k in ("document_id", "position")
                            },
                            "filter": {**(it.get("base_filter") or {}), by: v},
                        },
                    }
                )
                if it.get("search_layers"):
                    searches[-1]["search_layers"] = it["search_layers"]
            rows.append(_row(str(v), values, None, searches=searches))
        columns = [_col("value", by, "number" if numeric else "string")]
        for i, it in enumerate(items, 1):
            columns += [
                _col(f"hits_{i}", f"{it['label']} 命中数"),
                _col(f"per_million_{i}", f"{it['label']} 每百万词"),
            ]
    if test == "spearman":
        results = []
        for it in items:
            pairs = [
                (v, pm)
                for d, pm in doc_pm(it["hits"], it["sizes"]).items()
                if (v := _field_value(it["meta"].get(d), by, True)) is not None
            ]
            res = spearman([p[0] for p in pairs], [p[1] for p in pairs])
            results.append({"label": it["label"], **res})
        totals["test"] = {"method": "spearman", "field": by, "items": results}
    return Table(columns, rows, len(rows), totals)
