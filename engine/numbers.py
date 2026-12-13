"""Decimal display shared with fmtStat (tests/fixtures/p17/numbers.json)."""

import re
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation, localcontext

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


def fmt_stat(key, value, method=None, effect=None):
    if value is None:
        return "—" if method == "sample" else ""
    if isinstance(value, bool) or value == "":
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


def cell(key, value, ref):
    if key in (
        "item",
        "name",
        "label",
        "left",
        "match",
        "right",
        "source",
        "aligned",
        "relation",
        "word",
        "collocate",
    ):
        return "" if value is None else str(value)
    effect = (ref.get("totals") or {}).get("effect") or (ref.get("params") or {}).get(
        "effect"
    )
    return fmt_stat(
        key, value, "sample" if "sample" in ref else ref.get("method"), effect
    )
