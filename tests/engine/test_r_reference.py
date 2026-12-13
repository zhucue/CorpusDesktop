"""The committed R output is independent of the Python implementation."""

import csv
from fractions import Fraction
from pathlib import Path

import pytest

from engine import agreement, compare
from services.api.samples import wilson

ROOT = Path(__file__).parents[1] / "fixtures/p15/r"


def read(name):
    with (ROOT / name).open(encoding="utf8") as f:
        return list(csv.DictReader(f))


@pytest.mark.parametrize("expected", read("expected.csv"), ids=lambda row: row["case"])
def test_reference(expected):
    case = expected["case"]
    rows = [r for r in read("cases.csv") if r["case"] == case]
    method = rows[0]["method"]
    x, y = ([Fraction(row[k]) for row in rows if row[k]] for k in ["x", "y"])
    actual = {}
    if method == "wilson":
        actual["low"], actual["high"] = wilson(int(x[0]), int(y[0]))
    elif method == "kappa":
        actual["statistic"] = agreement.cohen_kappa(x, y)
    elif method == "spearman":
        result = compare.spearman(x, y)
        actual.update(statistic=result["rho"], p=result["p"])
    else:
        result = (
            compare.mann_whitney(x, y) if method == "mw" else compare.wilcoxon(x, y)
        )
        stat = float(expected["statistic"])
        if method == "mw":
            expected["statistic"] = min(stat, len(x) * len(y) - stat)
        actual.update(
            statistic=result["u" if method == "mw" else "v"],
            z=result["z"],
            p=result["p"],
        )
        assert result["r"] == pytest.approx(
            abs(float(expected["z"])) / result["n"] ** 0.5, abs=1e-9
        )
    for k, v in actual.items():
        target = float(expected[k])
        limit = abs(target) * 1e-9 if k == "p" else 1e-7 if k == "z" else 1e-9
        err = abs(v - target)
        print("R_DIFF", case, k, err, err / abs(target) if target else err)
        assert err <= limit
