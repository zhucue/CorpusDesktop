"""Search the fixture once and pass its rows to the counting routines."""

from engine import antconc, query, stats


def _hits(
    seq,
    text,
    case_sensitive,
    layers,
    match="word",
    no_cross=None,
    script_variants=False,
):
    ast = query.parse(text, seq.tagset, match=match)
    if no_cross is None:
        no_cross = query.default_no_cross(ast, False)
    parsed = (
        query.parse(query.script_variants(text, seq.tagset), seq.tagset)
        if script_variants
        else ast
    )
    rows = seq.search_rows(
        parsed,
        sort="position",
        cancel=stats._CANCEL.get(),
        match=match,
        no_cross=no_cross,
        case_sensitive=case_sensitive,
        layers=layers,
    )
    return rows, ast, no_cross


def breakdown(seq, query_text, *args, no_cross=None, **kw):
    rows, ast, nc = _hits(
        seq,
        query_text,
        kw.get("case_sensitive", False),
        kw.get("layers"),
        kw.get("match", "word"),
        no_cross,
        kw.get("script_variants", False),
    )
    return antconc.breakdown(
        seq,
        query_text,
        *args,
        hits=rows,
        parsed=ast,
        no_cross=nc,
        tokens=seq.tokens,
        **kw,
    )


def collocations(seq, node, *args, layers=None, **kw):
    rows, _, _ = _hits(seq, node, kw.get("unit", antconc.WORDS).case_sensitive, layers)
    return antconc.collocations(seq, node, *args, hits=rows, **kw)
