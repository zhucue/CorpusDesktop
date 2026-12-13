"""Decimal display shared with fmtStat (tests/fixtures/p17/numbers.json)."""

import re
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation, localcontext

EFFECTS = {
    "dice": "Dice",
    "log_ratio": "Log Ratio",
    "pct_diff": "%DIFF",
    "odds_ratio": "Odds Ratio",
    "mi": "MI",
    "mi3": "MI3",
    "t": "T",
    "z": "Z",
    "logdice": "LogDice",
    "delta_p_node": "ΔP 搭配词→节点",
    "delta_p_coll": "ΔP 节点→搭配词",
}
COUNTS = {
    "rank",
    "freq",
    "freq_left",
    "freq_right",
    "freq_scaled",
    "counted",
    "coll_freq",
    "doc_freq",
    "range",
    "part_range",
    "target_range",
    "ref_range",
    "doc_count",
    "hits",
    "tokens",
    "types",
    "words",
    "sentences",
    "documents",
    "target_freq",
    "ref_freq",
    "cooc",
    "freq_a",
    "freq_b",
    "count",
    "estimate",
    "estimate_low",
    "estimate_high",
    "n",
}
PAGED = {
    "frequency",
    "keywords",
    "ngrams",
    "collocations",
    "breakdown",
    "translations",
}
SHARES = {"sample_pct", "ci_low", "ci_high"}


def fmt_stat(key, value, method=None, effect=None, params=None):
    if value is None or value == "":
        return "—"
    if isinstance(value, bool):
        return str(value)
    try:
        n = Decimal(str(value))
    except InvalidOperation:
        return str(value)
    if not n.is_finite() or abs(n.adjusted()) > 320:
        return str(value)
    percent = method == "sample" and key in SHARES
    if percent:
        n *= 100
        places = 1
    elif (
        method == "distribution"
        and (params or {}).get("by") == "document"
        and key in ("per_million", "dispersion")
    ):
        places = 3
    elif key == "value":
        places = 10
    elif key in COUNTS or re.fullmatch(r"hits_\d+", key):
        places = 0
    elif key in ("ttr", "sttr", "lexical_density") or (
        method in PAGED and key == "effect" and (effect or "").startswith("delta_p")
    ):
        places = 4
    else:
        places = 3 if method in PAGED else 2
    with localcontext() as ctx:
        ctx.prec = max(28, n.adjusted() + places + 2)
        rounded = n.copy_abs().quantize(
            Decimal(1).scaleb(-places), rounding=ROUND_HALF_UP
        )
    text = f"{rounded:,.{places}f}"
    if key == "value":
        text = text.replace(",", "").rstrip("0").rstrip(".")
    return ("−" if n < 0 and rounded else "") + text + ("%" if percent else "")


def display_value(method, params, key, value):
    """The sketch side stored as a/b/common is shown as the lemma or 共同."""
    if method == "sketch_diff" and key == "group":
        return {
            "a": params.get("lemma_a", "A"),
            "b": params.get("lemma_b", "B"),
            "common": "共同",
        }.get(value, value)
    return value


def column_type(column, ref):
    if "type" in column:
        return column["type"]
    # Early samples and concordances have no separate result columns.
    if "sample" in ref:
        return "string" if column["key"] == "name" else "number"
    if "search" in ref and not ref.get("method") and column["key"] == "n":
        return "number"
    # Older excerpts kept the types only in the original result columns.
    return next(
        (
            c.get("type", "string")
            for c in ref.get("stat_columns", [])
            if c["key"] == column["key"]
        ),
        "string",
    )


def cell(column, value, ref):
    key = column["key"]
    if value == "" and ref.get("method"):
        return "—"
    params = ref.get("params") or {}
    value = display_value(ref.get("method"), params, key, value)
    if column_type(column, ref) != "number":
        return "—" if value is None else str(value)
    effect = (ref.get("totals") or {}).get("effect") or params.get("effect")
    return fmt_stat(
        key, value, "sample" if "sample" in ref else ref.get("method"), effect, params
    )
