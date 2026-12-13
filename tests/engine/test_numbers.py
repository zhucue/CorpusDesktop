import json
from pathlib import Path

import pytest

from engine.numbers import fmt_stat

CASES = json.loads(
    (Path(__file__).parents[1] / "fixtures/p17/numbers.json").read_text("utf8")
)


@pytest.mark.parametrize("case", CASES)
def test_p17_number_display(case):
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
