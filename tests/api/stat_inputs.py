"""Build a nested statistics request from the counting fixtures."""


def stat_body(method, params):
    body = dict(params)
    if method == "compare":
        body["items"] = [
            {
                "label": i["label"],
                "search": {"definition": {k: v for k, v in i.items() if k != "label"}},
            }
            if "search" not in i
            else i
            for i in body["items"]
        ]
    if method == "tidy_export" and "queries" in body:
        body["searches"] = [
            {"definition": {"query": q, "scope": body["scope"]}}
            for q in body.pop("queries")
        ]
    if (
        method in ("collocations", "distribution", "breakdown", "translations")
        and "search" not in body
    ):
        if method == "collocations" and "node" in body:
            body["query"] = body.pop("node")
        if method == "distribution" and "field" in body:
            field = body.pop("field")
            body["by"] = field if field == "position" else f"meta:{field}"
        definition = {
            key: body.pop(key)
            for key in (
                "scope",
                "query",
                "layers",
                "case_sensitive",
                "aligned",
                "no_cross",
                "match",
                "collocate",
                "script_variants",
            )
            if key in body
        }
        body["search"] = {"definition": definition}
        if "index_version" in body:
            body["search"]["index_version"] = body.pop("index_version")
    return body
