"""Write a REFI-QDA 1.0 project. Only one source and its XML are in memory at once."""

import re
from collections import defaultdict
from datetime import UTC, datetime
from decimal import Decimal
from shutil import copyfileobj
from tempfile import TemporaryFile
from uuid import NAMESPACE_URL, uuid5
from zipfile import ZIP_DEFLATED, ZipFile

from lxml import etree as xml

from engine.methods import FIELD_LABELS, PLATFORM_NAME
from engine.parsers.lines import LANGUAGES

NS = "urn:QDA-XML:project:1.0"
INVALID = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]")


def clean(value):
    return INVALID.sub("", str(value))


def guid(kind, *parts):
    return str(uuid5(NAMESPACE_URL, NS + ":" + kind + ":" + ":".join(map(str, parts))))


def _unique(value, used):
    base = name = clean(value)
    n = 1
    while name in used:
        n += 1
        name = f"{base}（{n}）"
    used.add(name)
    return name


def _codebook(layers):
    book = xml.Element("CodeBook")
    codes = xml.SubElement(book, "Codes")
    names = {}
    used = set()
    folders = set()
    for layer in layers:
        key = layer["id"]
        parent = codes
        if len(layers) > 1:
            parent = xml.SubElement(
                codes,
                "Code",
                guid=guid("layer", key),
                name=_unique(layer["name"], folders),
                isCodable="false",
            )
        labels = layer["labels"]
        nodes = {}
        for label in labels:
            code = label["id"]
            name = _unique(label["name"], used)
            names[key, code] = name
            node = nodes[code] = xml.Element(
                "Code", guid=guid("code", key, code), name=name, isCodable="true"
            )
            color = label.get("color")
            if color and re.fullmatch(r"#(?:[0-9a-fA-F]{3}){1,2}", color):
                node.set(
                    "color",
                    color
                    if len(color) == 7
                    else "#" + "".join(c * 2 for c in color[1:]),
                )
            if label.get("description"):
                xml.SubElement(node, "Description").text = clean(label["description"])
        for label in labels:
            container = nodes.get(label.get("parent"), parent)
            node = nodes[label["id"]]
            # Older label sets can have a missing parent or a cycle.
            if container is node or node in container.iterancestors():
                container = parent
            container.append(node)
    return book, names


def _variables(documents):
    types = {}
    values = {}
    languages = defaultdict(list)
    fields = {}
    used = set()
    for doc in documents:
        languages[doc["language"]].append(doc["id"])
    for doc in documents:
        meta = values[doc["id"]] = {}
        for key, val in doc["metadata"].items():
            if (
                re.fullmatch(
                    r"idx|index|__index_level_\d+__|unnamed: ?\d+|行号",
                    key,
                    re.IGNORECASE,
                )
                or val is None
                or val == ""
            ):
                continue
            # Two distinct fields (e.g. l1 and native_language) can share a display name.
            if key not in fields:
                fields[key] = _unique(FIELD_LABELS.get(key, key), used)
            meta[fields[key]] = val
        if len(languages) > 1:
            lang = doc["language"]
            meta.setdefault("语言", LANGUAGES.get(lang, lang))
        for name, val in meta.items():
            kind = {int: "Integer", float: "Float"}.get(type(val), "Text")
            previous = types.get(name, kind)
            types[name] = (
                "Text"
                if "Text" in (kind, previous)
                else "Float"
                if "Float" in (kind, previous)
                else "Integer"
            )
    return types, values, languages


def _source(doc, title, text, spans, names, user, types, meta):
    key = doc["id"]
    source = xml.Element(
        "TextSource", guid=key, name=title, plainTextPath=f"internal://{key}.txt"
    )
    selections = defaultdict(list)
    for span in spans:
        selections[span["start_cp"], span["end_cp"]].append(span)
    for (start, end), items in sorted(selections.items()):
        if not 0 <= start < end <= len(text):
            raise ValueError("标注位置超出文档范围")
        selection = xml.SubElement(
            source,
            "PlainTextSelection",
            guid=guid("selection", key, start, end),
            creatingUser=user,
            name=clean(text[start : min(end, start + 60)]),
            startPosition=str(start),
            endPosition=str(end),
        )
        notes = []
        for item in items:
            parts = [f"{k}：{v}" for k, v in (item.get("attrs") or {}).items()]
            if item.get("note"):
                parts.append("备注：" + item["note"])
            if parts:
                prefix = (
                    names[item["layer_id"], item["label"]] + "："
                    if len(items) > 1
                    else ""
                )
                notes.append(prefix + "；".join(parts))
        if notes:
            xml.SubElement(selection, "Description").text = clean("\n".join(notes))
        for item in items:
            code = guid("code", item["layer_id"], item["label"])
            coding = xml.SubElement(
                selection,
                "Coding",
                guid=guid("coding", key, start, end, code, item.get("id")),
                creatingUser=user,
            )
            xml.SubElement(coding, "CodeRef", targetGUID=code)
    for name, value in meta.items():
        v = xml.SubElement(source, "VariableValue")
        xml.SubElement(v, "VariableRef", targetGUID=guid("variable", name))
        kind = types[name]
        xml.SubElement(v, kind + "Value").text = (
            format(Decimal(str(value)), "f") if kind == "Float" else clean(value)
        )
    return source


def write_project(
    path,
    *,
    name,
    description,
    user_id,
    user_name,
    documents,
    layers,
    spans,
    read_text,
    created=None,
    newline="\n",
    progress=None,
):
    """documents contain metadata only. spans are keyed by document UUID string."""
    user = guid("user", user_id)
    stamp = (created or datetime.now(UTC)).astimezone(UTC).isoformat()
    book, names = _codebook(layers)
    types, values, languages = _variables(documents)
    used = set()
    with (
        ZipFile(path, "w", compression=ZIP_DEFLATED) as archive,
        TemporaryFile(dir=path.parent) as tmp,
    ):
        with xml.xmlfile(tmp, encoding="UTF-8") as out:
            out.write_declaration()
            with out.element(
                "Project",
                nsmap={None: NS},
                name=clean(name),
                origin=PLATFORM_NAME,
                creatingUserGUID=user,
                creationDateTime=stamp,
            ):
                with out.element("Users"):
                    out.write(xml.Element("User", guid=user, name=clean(user_name)))
                if names:
                    out.write(book)
                if types:
                    with out.element("Variables"):
                        for field, kind in types.items():
                            out.write(
                                xml.Element(
                                    "Variable",
                                    guid=guid("variable", field),
                                    name=clean(field),
                                    typeOfVariable=kind,
                                )
                            )
                with out.element("Sources"):
                    for i, doc in enumerate(documents, 1):
                        key = doc["id"]
                        title = _unique(doc["title"], used)
                        text = read_text(doc)
                        archive.writestr(
                            f"sources/{key}.txt",
                            text.replace("\n", newline).encode("utf-8"),
                        )
                        out.write(
                            _source(
                                doc,
                                title,
                                text,
                                spans.get(key, ()),
                                names,
                                user,
                                types,
                                values[key],
                            )
                        )
                        if progress:
                            progress(i)
                if len(languages) > 1:
                    with out.element("Sets"):
                        for lang, ids in languages.items():
                            with out.element(
                                "Set",
                                name=clean(LANGUAGES.get(lang, lang)),
                                guid=guid("set", lang),
                            ):
                                for key in ids:
                                    out.write(
                                        xml.Element("MemberSource", targetGUID=key)
                                    )
                with out.element("Description"):
                    out.write(clean(description))
        tmp.seek(0)
        with archive.open("project.qde", "w") as target:
            copyfileobj(tmp, target)
