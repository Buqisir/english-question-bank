from graphlib import CycleError, TopologicalSorter
import json
from pathlib import Path
import re
import sys
from xml.etree import ElementTree as ET

SVG = "{http://www.w3.org/2000/svg}"
XLINK_HREF = "{http://www.w3.org/1999/xlink}href"
STATIC_TAGS = {
    SVG + tag for tag in (
        "svg", "g", "defs", "path", "rect", "circle", "ellipse", "line",
        "polygon", "polyline", "use", "text", "tspan", "clipPath", "pattern",
        "linearGradient", "radialGradient", "stop", "filter", "feGaussianBlur",
    )
}
ID = r"[A-Za-z_][A-Za-z0-9_.:-]*"
FRAGMENT = re.compile(f"#({ID})")
PAINT_URL = re.compile(r"""url\(\s*(['"]?)\s*#(""" + ID + r""")\s*\1\s*\)""", re.I)
PAINT_ATTRIBUTES = {"fill", "stroke", "clip-path", "filter"}
STYLE_DECLARATION = re.compile(
    r"(?:(?:width|height)\s*:\s*\d+(?:\.\d+)?px|opacity\s*:\s*[01](?:\.\d+)?"
    r"|object-fit\s*:\s*contain|flex-shrink\s*:\s*0)"
)


def checked_svg(svg):
    if not svg.startswith(b"<svg") or re.search(br"<\?|<!DOCTYPE", svg, re.I):
        raise ValueError("SVG root, DTD or processing instruction is invalid")
    root = ET.fromstring(svg)
    if root.tag != SVG + "svg":
        raise ValueError("root must be an SVG element")
    elements_by_id = {}
    fragment_uses, paint_references = {}, []
    for element in root.iter():
        if element.tag not in STATIC_TAGS:
            raise ValueError(f"non-static SVG element {element.tag}")
        if element_id := element.get("id"):
            elements_by_id.setdefault(element_id, []).append(element)
        references = [
            element.attrib[name] for name in ("href", XLINK_HREF) if name in element.attrib
        ]
        if element.tag == SVG + "use":
            fragment = FRAGMENT.fullmatch(references[0]) if len(references) == 1 else None
            if not fragment:
                raise ValueError("use requires exactly one same-document fragment")
            fragment_uses[element] = fragment[1]
        elif references:
            raise ValueError("href is allowed only on a static use element")
        for name, value in element.attrib.items():
            if name == XLINK_HREF:
                continue
            if name.startswith("{") or name.lower().startswith("on") or name.lower() == "src" or (name.lower() == "href" and name != "href"):
                raise ValueError(f"unsafe SVG attribute {name}")
            if name == "style":
                if not all(STYLE_DECLARATION.fullmatch(item.strip()) for item in value.rstrip(";").split(";")):
                    raise ValueError("inline SVG style is not a static declaration")
            elif "\\" in value or "/*" in value:
                raise ValueError("encoded SVG attribute value")
            elif "url(" in value.lower():
                fragment = PAINT_URL.fullmatch(value) if name in PAINT_ATTRIBUTES else None
                if not fragment:
                    raise ValueError(f"SVG {name} must reference a local paint resource")
                paint_references.append(fragment[2])

    use_targets = set(fragment_uses.values())
    for target_id in use_targets.union(paint_references):
        if len(elements_by_id.get(target_id, [])) != 1:
            raise ValueError(f"SVG reference target {target_id} is missing or ambiguous")
    use_graph = {}
    for target_id in use_targets:
        target = elements_by_id[target_id][0]
        if target.tag not in {SVG + "path", SVG + "g"}:
            raise ValueError(f"SVG use target {target_id} is not a static path or group")
        use_graph[target_id] = tuple(fragment_uses[child] for child in target.iter(SVG + "use"))
    try:
        TopologicalSorter(use_graph).prepare()
    except CycleError as error:
        raise ValueError("cyclic SVG use references") from error
    return root


def paper_export_reference(root):
    references = {
        match[1] for element in root.iter()
        if (match := re.fullmatch(r"_([A-Z0-9]+-0)__[\w-]+", element.get("id", "")))
    }
    if len(references) != 1:
        raise ValueError("SVG must carry a single Paper export node identifier")
    return references.pop()


if __name__ == "__main__":
    for file_path, export_reference in json.load(sys.stdin):
        asset = Path(file_path)
        try:
            svg = checked_svg(asset.read_bytes())
            if export_reference and paper_export_reference(svg) != export_reference:
                raise ValueError("Paper export node differs from provenance")
        except (OSError, ValueError, ET.ParseError) as error:
            sys.exit(f"{asset.name}: {error}")
