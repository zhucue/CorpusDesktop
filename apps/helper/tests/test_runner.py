import hashlib
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from corpus_helper.manifest import identity, library_name, manifest
from corpus_helper.runner import GLOBAL, TOOL, TOOLS, build_steps, compare, plan


def sample(role="target"):
    return {
        "name": "立法会答复 英文",
        "role": role,
        "get": "download",
        "files": 1,
        "tokens": 2,
        "download": {
            "scope": {"corpus_id": role},
            "index_version": "v1",
            "doc_sig": "s1",
        },
    }


def recipe(tool, extra=()):
    corpora = [sample()]
    if tool == "Keyword":
        corpora.append(sample("reference"))
    steps = [
        {"id": name, "values": []}
        for name in ("corpus", "build", "settings", "run", "export")
    ]

    def rows(values):
        return [{"area": a, "control": k, "value": v} for a, k, v in values]

    steps[1]["values"] = rows(build_steps(corpora))
    steps[2]["values"] = rows(
        [
            (GLOBAL + "Stoplist/Allowlist", "Stoplist 一组的勾选框", "不启用"),
            (tool, "Search Query", "government"),
            *extra,
        ]
    )
    return {
        "version": 1,
        "supported": True,
        "tool": tool,
        "method": "search",
        "corpora": corpora,
        "steps": steps,
        "expect": {"panel": corpora},
    }


class Mapping(unittest.TestCase):
    def test_seven_pages(self):
        for tool in TOOLS:
            controls = plan(recipe(tool))["main"]
            self.assertEqual(controls["Search Query"], "government")
            self.assertEqual(
                controls.get("Page Size"), None if tool == "Plot" else "All hits"
            )

    def test_cluster_single_size_and_legacy_case(self):
        for value in ("两格都设为 3", "3"):
            settings = plan(recipe("Cluster", [("Cluster", "Cluster Size", value)]))
            self.assertEqual(settings["main"]["Cluster Size"], 3)
        for tool in ("N-Gram", "Collocate"):
            for row in (
                (TOOL + tool + " Settings", "视为小写的勾选框", "勾"),
                (tool, "Case", "不勾"),
            ):
                self.assertFalse(plan(recipe(tool, [row]))["main"]["Case"])

    def test_threshold_is_not_measure(self):
        area = TOOL + "Keyword List Settings"
        result = plan(
            recipe(
                "Keyword",
                [
                    (area, "Likelihood Measure", "Log-Likelihood (4-term)"),
                    (area, "Likelihood Measure", "p<0.05 (3.84)"),
                ],
            )
        )
        self.assertEqual(
            result["Tool Settings"]["Likelihood Measure Threshold"], "p<0.05 (3.84)"
        )
        self.assertEqual(
            result["Tool Settings"]["Likelihood Measure"], "Log-Likelihood (4-term)"
        )

    def test_unknowns_are_not_skipped(self):
        for row in (
            ("KWIC", "Unmapped", "勾"),
            ("Plot", "Case", "勾"),
            ("KWIC", "Words", "maybe"),
        ):
            with self.assertRaisesRegex(ValueError, "界面与预期不同"):
                plan(recipe("KWIC", [row]))
        r = recipe("Word")
        r["steps"][1]["values"][2]["value"] = "unknown"
        with self.assertRaisesRegex(ValueError, "界面与预期不同"):
            plan(r)

    def test_mismatch_and_counts(self):
        settings = {"main": {"Case": False}}
        actual = {
            "settings": {"main": {"Case": False}},
            "corpora": {"target": sample()},
        }
        names = {"target": sample()["name"]}
        compare(settings, actual, [sample()], names)
        self.assertTrue(actual["corpora"]["target"]["counts_match"])
        actual["corpora"]["target"]["tokens"] += 1
        compare(settings, actual, [sample()], names)
        self.assertFalse(actual["corpora"]["target"]["counts_match"])
        actual["settings"]["main"]["Case"] = True
        with self.assertRaisesRegex(RuntimeError, "设置不一致"):
            compare(settings, actual, [sample()], names)
        with self.assertRaisesRegex(RuntimeError, "设置不一致"):
            compare({}, actual, [sample()], {"target": "wrong"})


class Evidence(unittest.TestCase):
    def setUp(self):
        root = Path(__file__).resolve().parents[3] / "tmp/p13-3/h1"
        root.mkdir(parents=True, exist_ok=True)
        tmp = TemporaryDirectory(dir=root)
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)

    def test_identity_and_name(self):
        doc = self.folder / "0001.txt"
        doc.write_text("one two")
        c = sample()
        scope, version = identity(c, [doc])
        first, _ = library_name(c, version, [], set())
        self.assertTrue(first.startswith("Platform_"))
        self.assertLessEqual(len(first), 16)
        used = {first}
        record = {"name": first, "version": version, "scope": scope}
        self.assertEqual(library_name(c, version, [record], used), (first, record))
        self.assertNotEqual(library_name(c, version, [], used)[0], first)
        doc.write_text("two three")
        updated = identity(c, [doc])[1]
        self.assertNotEqual(updated, version)
        self.assertNotEqual(library_name(c, updated, [record], used)[0], first)
        self.assertIsNone(library_name(c, version, [record], set())[1])

    def test_manifest(self):
        executable = self.folder / "exe"
        executable.write_bytes(b"executable")
        png = self.folder / "image.png"
        png.write_bytes(b"png")
        txt = self.folder / "result.txt"
        txt.write_bytes(b"Type\tFreq\r\na\t4\r\nb\t1\r\n")
        result = manifest(
            executable,
            "4.4.1",
            {"tool": "Word"},
            png,
            (200, 100),
            2,
            txt,
            "begin",
            "end",
        )
        self.assertEqual(result["window"]["logical"], [100, 50])
        self.assertEqual(result["export"]["rows"], 2)
        for key, file in (
            ("export", txt),
            ("screenshot", png),
            ("antconc", executable),
        ):
            self.assertEqual(
                result[key]["sha256"], hashlib.sha256(file.read_bytes()).hexdigest()
            )
