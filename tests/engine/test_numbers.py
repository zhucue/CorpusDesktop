import json
from pathlib import Path

import pytest

from engine.numbers import cell, fmt_stat

CASES = json.loads(
    (Path(__file__).parents[1] / "fixtures/p17/numbers.json").read_text("utf8")
)


@pytest.mark.parametrize("case", CASES)
def test_p17_number_display(case):
    params = dict(case.get("params", {}), effect=case.get("effect"))
    assert (
        cell(case, case["value"], {"method": case["method"], "params": params})
        == case["expected"]
    )
    if case["type"] == "number":
        assert (
            fmt_stat(
                case["key"],
                case["value"],
                case.get("method"),
                case.get("effect"),
                case.get("params"),
            )
            == case["expected"]
        )


def test_legacy_columns():
    column = {"key": "freq"}
    assert (
        cell(column, 2001, {"stat_columns": [{**column, "type": "number"}]}) == "2,001"
    )
    assert cell(column, 2001, {}) == "2001"
    assert cell({"key": "sample_pct"}, 1, {"sample": {}}) == "100.0%"
    assert cell({"key": "ci_low"}, 0.51010916, {"sample": {}}) == "51.0%"
    assert cell({"key": "n"}, 1000, {"search": {}}) == "1,000"
