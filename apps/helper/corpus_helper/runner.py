"""Translate the static controls in engine/replicate.py without importing the server."""

import json
import re
import shutil

from .manifest import digest, identity, library_name, manifest, now, write

TOOLS = {"Word", "Keyword", "N-Gram", "Collocate", "Cluster", "Plot", "KWIC"}
IGNORE = (
    "Ignore header / Ignore footer / Ignore non-embedded tags / Ignore embedded tags"
)
GLOBAL = "Settings › Global Settings › "
TOOL = "Settings › Tool Settings › "
CHECKS = {
    "Hide punctuation",
    "Stoplist",
    "Allowlist",
    "Full Regex",
    "Words",
    "Case",
    "Regex",
    "Adv Search",
    "AI Search",
    "Overlay",
    "Show files with no hits",
    "Invert Order",
    "Show negative keywords",
    "Only include ngrams with whitespace separators",
    "Only include clusters with whitespace separators",
    "Group KPF singletons",
    "Fold KPF groups",
    "Hide file names in display",
    "Hide search term in display",
}
NUMBERS = {
    "Min. Freq",
    "Min. Range",
    "N-Gram Size",
    "Open Slots",
    "Cluster Size",
    "Window Span From",
    "To",
    "Context Size",
    "Normalized frequency multiplier",
    "Floating-point precision",
    "Dispersion bin size",
}
CHOICES = {
    "Source",
    "Sort by",
    "Search Term Position",
    "Results Set",
    "View Style",
    "Dispersion measure",
    "Effect Size Measure",
    "Likelihood Measure",
}
STOP = "先清空原有的词，再粘贴词表或拖入复现包里的「停用词表.txt」，然后启用"


def require(condition, detail):
    if not condition:
        raise ValueError(f"界面与预期不同：{detail}")


def build_steps(corpora):
    expected = []
    for c in corpora:
        if c["get"] == "online":
            raise RuntimeError("语料文本不可用：离线复制件没有 2006_BE06")
        role = c["role"].title()
        area = f"Corpus Builder (Files) · {role}"
        expected += [
            (area, "库名", c["name"]),
            (
                area,
                "Add Directory",
                f"解压出的「{c['name']}」文件夹（{c['files']} 个 .txt）",
            ),
            (area, "Indexer", "simple_word_indexer"),
            (area, "File Encoding", "UTF-8"),
            (
                area + " › Show Token Definition Settings",
                "Character Classes",
                "选中，只勾 Letters，点 Apply",
            ),
            (area, IGNORE, "都不勾"),
            (area, "One text per file", "选中"),
            (area, "Create", f"点击，完成对话框中选 {role}"),
        ]
    return expected


def plan(recipe):
    tool = recipe["tool"]
    require(recipe["supported"] and recipe["version"] == 1 and tool in TOOLS, tool)
    roles = ["target", "reference"] if tool == "Keyword" else ["target"]
    require([c["role"] for c in recipe["corpora"]] == roles, "corpora")
    require([c["role"] for c in recipe["expect"]["panel"]] == roles, "panel")
    steps = recipe["steps"]
    require(
        [s["id"] for s in steps] == ["corpus", "build", "settings", "run", "export"],
        "steps",
    )
    require(not any(steps[i]["values"] for i in (0, 3, 4)), "steps.values")
    actual = [(v["area"], v["control"], v["value"]) for v in steps[1]["values"]]
    require(actual == build_steps(recipe["corpora"]), "Corpus Builder")
    result = {
        "Stoplist/Allowlist": {},
        "Statistics": {},
        "Tool Settings": {},
        "main": {},
    }
    page = {"Keyword": "Keyword List", "KWIC": "KWIC"}.get(tool, tool) + " Settings"
    areas = {GLOBAL + k: k for k in ("Stoplist/Allowlist", "Statistics")}
    areas.update({tool: "main", TOOL + page: "Tool Settings"})
    if tool == "KWIC":
        for suffix in ("（Display Options）", "（Other Options）"):
            areas[TOOL + page + suffix] = "Tool Settings"
    for row in steps[2]["values"]:
        area, key, val = row["area"], row["control"], row["value"]
        require(area in areas, area)
        group = areas[area]
        if key == "视为小写的勾选框":
            require(
                group == "Tool Settings"
                and tool in {"N-Gram", "Collocate"}
                and val == "勾",
                row,
            )
            group, key, val = "main", "Case", "不勾"
        if key == "Stoplist 一组的勾选框":
            key = "Stoplist"
        if key in CHECKS:
            require(
                val in {"勾", "不勾", "勾选", "不启用", "启用"}
                or (val == STOP and key == "Stoplist"),
                row,
            )
            val = val in {"勾", "勾选", "启用", STOP}
        elif key in NUMBERS:
            if key == "Cluster Size":
                val = val.removeprefix("两格都设为 ")
            suffix = {"Window Span From": "L", "To": "R"}.get(key, "")
            require(re.fullmatch(r"[0-9]+" + suffix, val), row)
            val = val if suffix else int(val)
        elif key == "Search Query":
            val = (
                ""
                if val == "空"
                and recipe["method"] in {"frequency", "keywords", "ngrams"}
                else val
            )
        elif key == "Sort Options":
            require(
                val in ("Sort to right", "Sort to right（Sort 1–3 为 1R、2R、3R）"), row
            )
            val = "Sort to right"
            result[group].update({"Sort 1": "1R", "Sort 2": "2R", "Sort 3": "3R"})
        elif key == "Order by freq / Order by value":
            require(val == "选 Order by freq", row)
            key, val = "Order", "Order by freq"
        elif key in {"Likelihood Measure", "Effect Size Measure"}:
            if val == "All values" or val.startswith("p<"):
                key += " Threshold"
        else:
            require(key in CHOICES, row)
        controls = result[group]
        require(key not in controls or (key == "Case" and controls[key] == val), row)
        controls[key] = val
    require(
        result["Stoplist/Allowlist"].get("Stoplist") == bool(recipe.get("stoplist")),
        "Stoplist",
    )
    require("Search Query" in result["main"], "Search Query")
    if tool != "Plot":
        result["main"]["Page Size"] = "All hits"
    return result


def compare(expected, readback, panel, names):
    for area, controls in expected.items():
        for key, value in controls.items():
            got = readback["settings"].get(area, {}).get(key)
            if got != value:
                raise RuntimeError(
                    f"设置不一致：{area} / {key} 需要 {value!r}，读到 {got!r}"
                )
    for p in panel:
        got = readback["corpora"][p["role"]]
        if got["name"] != names[p["role"]]:
            raise RuntimeError(f"设置不一致：{p['role']} 载入了 {got['name']}")
        # P13 §11.5 keeps numerical disagreement separate from execution failure.
        got["counts_match"] = all(got[key] == p[key] for key in ("files", "tokens"))


def prepare(ac, recipe, folders, out, registry, versions):
    entries = (
        json.loads(registry.read_text(encoding="utf8")) if registry.exists() else []
    )
    names, builders = {}, {}
    for c in recipe["corpora"]:
        role = c["role"]
        scope = c["download"]["scope"]
        version = versions.get(role)
        folder = folders.get(role)
        if not version or folder:
            if not folder or not folder.is_dir():
                raise RuntimeError("语料文本不可用")
            files = sorted(folder.iterdir())
            if (
                not files
                or len(files) != c["files"]
                or any(
                    not p.is_file() or p.is_symlink() or p.suffix.lower() != ".txt"
                    for p in files
                )
            ):
                raise RuntimeError("语料文本不可用：请指定仅含对应文本的文件夹")
            if not version:
                version = identity(c, files)[1]
        records = [x for x in entries if x["exe"] == str(ac.exe)]
        name, item = library_name(
            c, version, records, {p.stem for p in ac.user.glob("*.db")}
        )
        if item:
            ac.load(name, role)
        else:
            if not folder:
                raise RuntimeError("语料文本不可用：登记的库已移除")
            directory = out / name
            if directory.exists():
                if (
                    directory.is_symlink()
                    or directory.is_junction()
                    or identity(c, sorted(directory.iterdir())) != identity(c, files)
                ):
                    raise RuntimeError("语料文本不可用：任务文件夹冲突")
            else:
                directory.mkdir()
                for p in files:
                    shutil.copyfile(p, directory / p.name)
            build = ac.build(name, directory, role)
            item = {
                "name": name,
                "exe": str(ac.exe),
                "version": version,
                "scope": scope,
                "scope_name": c["name"],
                "created_at": now(),
                "settings": build,
            }
            entries.append(item)
            write(registry, entries)
        names[role], builders[role] = name, item["settings"]
    return names, builders


def execute(
    ac,
    recipe,
    folders,
    stoplist,
    out,
    *,
    registry=None,
    versions=None,
    progress=lambda step: None,
):
    started = now()
    settings = plan(recipe)
    out.mkdir(parents=True, exist_ok=True)
    tool = recipe["tool"]
    stem = tool + "-" + started[:23].replace(":", "").replace(".", "")
    if recipe.get("stoplist"):
        words = recipe["stoplist"]["words"]
        if stoplist and stoplist.read_text(encoding="utf-8-sig").splitlines() != words:
            raise RuntimeError("设置不一致：停用词表")
        stoplist = out / (stem + "-stoplist.txt")
        with stoplist.open("x", encoding="utf8") as f:
            f.write("\n".join(words))
    elif stoplist:
        raise RuntimeError("设置不一致：复现步骤未启用停用词表")
    progress("build")
    ac.launch()
    names, builders = prepare(
        ac, recipe, folders, out, registry or out / "libraries.json", versions or {}
    )
    progress("settings")
    ac.configure(tool, settings, stoplist)

    def verify():
        readback = ac.readback(tool, settings)
        compare(settings, readback, recipe["expect"]["panel"], names)
        readback["builder"] = builders
        if stoplist:
            if stoplist.read_text(encoding="utf8").splitlines() != words:
                raise RuntimeError("设置不一致：停用词表")
            readback["stoplist_file"] = {
                "words": len(words),
                "sha256": digest(stoplist),
            }
        return readback

    progress("run")
    verify()
    ac.start()
    progress("export")
    readback = verify()
    png, txt, meta = (out / (stem + ext) for ext in (".png", ".txt", ".json"))
    captured = now()
    image, scale = ac.screenshot()
    image.save(png)
    ac.export(txt)
    # In a batch the platform classifies empty uploads as ARTIFACTS_INCOMPLETE.
    if not versions and not txt.stat().st_size:
        raise RuntimeError("产物不全：导出为空")
    data = manifest(
        ac.exe, ac.version, readback, png, image.size, scale, txt, started, captured
    )
    if len(json.dumps(data, ensure_ascii=False, indent=2).encode()) > 1024**2:
        raise RuntimeError("上传失败：清单过大，请缩小语料范围后重新运行")
    write(meta, data)
    return meta
