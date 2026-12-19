#!/usr/bin/env python3
"""申请文件体例引擎：把结构化内容按 .docx 模板的体例成文。

体例真相源是**模板文件本身**（分节 / 页眉 / 页脚 PAGE 域 / 页面设置 / 段落与文字体例），
由 :mod:`style` 从模板反解。本模块只做三件事：

1. 校验 spec 与 content 的接缝（节类型、来源键、附图下标、编号口径）；
2. 按 spec 的节序，清空模板各节里的占位段落（分节符段落一律保留）；
3. 按节插入内容（正文段 / 标题 / 表格 / 图片）；
4. 套用模板反解出的体例。

用法::

    python3 build.py --spec spec/申请文件.json --content content.json \\
        --template 申请文件模板.docx --out 申请文件.docx

``content.json`` 的结构（由 ``build_patent_filing`` 工具产出，字段含义同该工具的内容模型）::

    {
      "abstract":      ["段落", ...],
      "claims":        ["1. …", ...],
      "specification": [{"kind": "h3"|"h4"|"p"|"table", "text": ..., "rows": ...}, ...],
      "figures":       ["/abs/fig1.png", ...],
      "abstractFigureIndex": 0
    }

``spec`` 可选键 ``specification_title`` 声明说明书名称的取法（``from`` 取 content 的哪个序列、
``pattern`` 的第 1 个捕获组即名称、``max_chars`` 上限、``section`` 落在哪一节）：给出时在该节
最前面写名称行（左右居中、显式零缩进）并在其后空一行，名称行不占段落编号
（《专利审查指南》第一部分第一章 4.2）。

``abstractFigureIndex`` 是可选字段：声明 ``figure_index_from`` 的单图节（本 spec 的「摘要附图」）
按它取图，缺省回落到 spec 的 ``figure_index``。

标准输出是一份 JSON 报告（``status``/``sections``/``numbering_total``/
``upstream_numbering_seen``/``template_style``）；失败时以非零退出码结束，错误写 stderr。
"""

from __future__ import annotations

import argparse
import copy
import hashlib
import json
import math
import os
import re
import sys
from pathlib import Path

from docx import Document
from docx.image.image import Image as DocxImage
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm
from docx.text.paragraph import Paragraph

from style import resolve_style, template_style

WP = qn("w:p")


def engine_version() -> str:
    """从随包 package.json 读取引擎版本；读不到时记为 unknown。"""
    package = Path(__file__).resolve().parents[2] / "package.json"
    try:
        data = json.loads(package.read_text(encoding="utf-8"))
        version = data.get("version")
        if isinstance(version, str) and version:
            return version
    except (OSError, ValueError):
        pass
    return "unknown"


# 附图源件尺寸与字号量测（build.py 侧最小实现，口径与 patent-tools/figure/svg-viewport 一致）
SVG_OPEN = re.compile(r"<svg\b[^>]*>", re.IGNORECASE)
SVG_ATTRIBUTE = re.compile(r"""([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')""")
SVG_TAG = re.compile(r"<!--.*?-->|<\?.*?\?>|<!(?:DOCTYPE|doctype)[^>]*>|<(/?)([A-Za-z][\w:-]*)([^>]*)>", re.DOTALL)
CSS_LENGTH = re.compile(r"^\s*(-?\d+(?:\.\d+)?)\s*([a-z%]*)\s*$", re.IGNORECASE)
CSS_UNIT_MM = {
    "": 25.4 / 96,
    "px": 25.4 / 96,
    "mm": 1.0,
    "cm": 10.0,
    "in": 25.4,
    "pt": 25.4 / 72,
    "pc": 25.4 / 6,
}
NON_BODY_TEXT_ROLES = {"caption", "sheet-number", "view-name"}
IDENTITY_MATRIX = (1.0, 0.0, 0.0, 1.0, 0.0, 0.0)
DEFAULT_ABSTRACT_MIN_FONT_SIZE_MM = 1.0

# 表题段形态：由 contentFromDraft 按「表 N · 名称」生成。表题不进入 [NNNN] 段落编号序列
# （不编号也不占号），与 HTML 通道的 <caption> 一致。
CAPTION_PATTERN = re.compile(r"^表 \d+ · ")


# --------------------------------------------------------------------------- 体例原语

def _pPr(style: dict, align: str | None = None, indent: bool = True):
    """段落属性：行距 + 首行缩进 + 对齐，全部取自模板反解的体例。

    子元素顺序遵循 ECMA-376 的 ``CT_PPr`` 序列（spacing → ind → jc）。此前把 ``w:jc``
    写在最前，schema 层不合规；Word 的容错度本机无从实测，不该由成品来赌。

    ``indent=False`` 写**显式零缩进**：模板 Normal 样式自带
    ``<w:ind w:firstLine="560" w:firstLineChars="200"/>``，整段不写 ``w:ind`` 的段落会
    继承该值而被静默推右，故顶格段（如说明书名称行）必须显式写 0。
    """
    pPr = OxmlElement("w:pPr")
    sp = OxmlElement("w:spacing")
    sp.set(qn("w:line"), str(int(round(style["line_spacing"] * 240))))
    sp.set(qn("w:lineRule"), "auto")
    pPr.append(sp)
    ind = OxmlElement("w:ind")
    ind.set(qn("w:firstLine"),
            str(int(round(style["first_line_indent"] * 20))) if indent else "0")
    ind.set(qn("w:firstLineChars"), "0")
    pPr.append(ind)
    if align:
        jc = OxmlElement("w:jc")
        jc.set(qn("w:val"), align)
        pPr.append(jc)
    return pPr


def _rPr(style: dict, bold: bool = False, size_pt: float | None = None):
    """文字属性：中西文字体 + 字号，全部取自模板反解的体例。"""
    rPr = OxmlElement("w:rPr")
    fonts = OxmlElement("w:rFonts")
    for attr, key in (("w:ascii", "ascii"), ("w:hAnsi", "ascii"),
                      ("w:eastAsia", "eastAsia"), ("w:cs", "cs")):
        if key in style:
            fonts.set(qn(attr), style[key])
    rPr.append(fonts)
    if bold:
        rPr.append(OxmlElement("w:b"))
    half = str(int(round((size_pt if size_pt is not None else style["size_pt"]) * 2)))
    for tag in ("w:sz", "w:szCs"):
        el = OxmlElement(tag)
        el.set(qn("w:val"), half)
        rPr.append(el)
    return rPr


def paragraph(style: dict, text: str = "", *, bold=False, align=None, size_pt=None,
              indent=True):
    p = OxmlElement("w:p")
    p.append(_pPr(style, align, indent))
    if text:
        run = OxmlElement("w:r")
        run.append(_rPr(style, bold, size_pt))
        t = OxmlElement("w:t")
        t.set(qn("xml:space"), "preserve")
        t.text = text
        run.append(t)
        p.append(run)
    return p


def table(style: dict, rows: list[list[str]], width_twips: int | None = None):
    """一个表格：网格定义 + 表宽 + 全框线 + 首行表头。

    ``w:tblGrid`` 是 Word 与 python-docx 都读的网格定义（缺它时 python-docx 取
    ``table.columns`` 直接抛 ``InvalidXmlError``），按等宽列写入；``width_twips`` 给出时
    同时写表宽（``w:tblW``）。
    """
    tbl = OxmlElement("w:tbl")
    pr = OxmlElement("w:tblPr")
    if width_twips is not None and rows:
        tbl_w = OxmlElement("w:tblW")
        tbl_w.set(qn("w:w"), str(int(width_twips)))
        tbl_w.set(qn("w:type"), "dxa")
        pr.append(tbl_w)
    borders = OxmlElement("w:tblBorders")
    for side in ("top", "left", "bottom", "right", "insideH", "insideV"):
        e = OxmlElement(f"w:{side}")
        e.set(qn("w:val"), "single")
        e.set(qn("w:sz"), "4")
        e.set(qn("w:color"), "000000")
        borders.append(e)
    pr.append(borders)
    tbl.append(pr)
    if rows:
        columns = len(rows[0])
        grid = OxmlElement("w:tblGrid")
        if width_twips is not None and columns:
            base, rest = divmod(int(width_twips), columns)
            widths = [base] * columns
            widths[-1] += rest
        else:
            widths = [0] * columns
        for width in widths:
            col = OxmlElement("w:gridCol")
            col.set(qn("w:w"), str(width))
            grid.append(col)
        tbl.append(grid)
    for r_i, row in enumerate(rows):
        tr = OxmlElement("w:tr")
        for cell in row:
            tc = OxmlElement("w:tc")
            tcp = OxmlElement("w:tcPr")
            jc = OxmlElement("w:jc")
            jc.set(qn("w:val"), "center")
            tcp.append(jc)
            tc.append(tcp)
            tc.append(paragraph(style, cell, bold=(r_i == 0), align="center",
                                size_pt=style.get("table_size_pt", style["size_pt"])))
            tr.append(tc)
        tbl.append(tr)
    return tbl


# --------------------------------------------------------------------------- 附图度量

def _svg_attributes(tag: str) -> dict:
    """SVG 标签属性（小写名 → 原值）；同时接受单/双引号。"""
    attrs = {}
    for match in SVG_ATTRIBUTE.finditer(tag):
        value = match.group(2) if match.group(2) is not None else match.group(3)
        attrs[match.group(1).lower()] = value
    return attrs


def _parse_length_mm(raw: str | None) -> float | None:
    """SVG 绝对长度 → 毫米；无单位与 px 按 96 dpi，百分比等相对值返回 None。"""
    if raw is None:
        return None
    match = CSS_LENGTH.match(raw)
    if match is None:
        return None
    unit = match.group(2).lower()
    factor = CSS_UNIT_MM.get(unit)
    if factor is None:
        return None
    try:
        value = float(match.group(1))
    except ValueError:
        return None
    if not math.isfinite(value) or value <= 0:
        return None
    return value * factor


def _parse_view_box(raw: str | None) -> tuple[float, float, float, float] | None:
    if raw is None:
        return None
    parts = [part for part in re.split(r"[\s,]+", raw.strip()) if part]
    if len(parts) != 4:
        return None
    try:
        values = tuple(float(part) for part in parts)
    except ValueError:
        return None
    if not all(math.isfinite(value) for value in values):
        return None
    if values[2] <= 0 or values[3] <= 0:
        return None
    return values


def _svg_viewport(svg_text: str) -> dict | None:
    """源 SVG 根元素视口（毫米）与用户单位 → 毫米的纵向换算比。"""
    open_match = SVG_OPEN.search(svg_text)
    if open_match is None:
        return None
    attrs = _svg_attributes(open_match.group(0))
    width_mm = _parse_length_mm(attrs.get("width"))
    height_mm = _parse_length_mm(attrs.get("height"))
    view_box = _parse_view_box(attrs.get("viewbox"))
    if view_box is not None:
        if width_mm is None:
            width_mm = view_box[2] * CSS_UNIT_MM["px"]
        if height_mm is None:
            height_mm = view_box[3] * CSS_UNIT_MM["px"]
        if width_mm is None or height_mm is None:
            return None
        if (attrs.get("preserveaspectratio") or "").strip() == "none":
            user_unit_to_mm_y = height_mm / view_box[3]
        else:
            user_unit_to_mm_y = min(width_mm / view_box[2], height_mm / view_box[3])
    else:
        user_unit_to_mm_y = CSS_UNIT_MM["px"]
    if width_mm is None or height_mm is None:
        return None
    return {
        "width_mm": width_mm,
        "height_mm": height_mm,
        "user_unit_to_mm_y": user_unit_to_mm_y,
        "has_view_box": view_box is not None,
    }


def _matrix_multiply(left: tuple, right: tuple) -> tuple:
    """2D 仿射矩阵相乘：left × right，点按列向量右乘。"""
    a1, b1, c1, d1, e1, f1 = left
    a2, b2, c2, d2, e2, f2 = right
    return (
        a1 * a2 + c1 * b2,
        b1 * a2 + d1 * b2,
        a1 * c2 + c1 * d2,
        b1 * c2 + d1 * d2,
        a1 * e2 + c1 * f2 + e1,
        b1 * e2 + d1 * f2 + f1,
    )


def _parse_transform(raw: str | None) -> tuple:
    matrix = IDENTITY_MATRIX
    if not raw:
        return matrix
    for name, args in re.findall(r"([A-Za-z]+)\s*\(([^)]*)\)", raw):
        parts = [part for part in re.split(r"[\s,]+", args.strip()) if part]
        try:
            values = [float(part) for part in parts]
        except ValueError:
            continue
        kind = name.lower()
        if kind == "translate" and len(values) in (1, 2):
            step = (1.0, 0.0, 0.0, 1.0, values[0], values[1] if len(values) == 2 else 0.0)
        elif kind == "scale" and len(values) in (1, 2):
            sx = values[0]
            sy = values[1] if len(values) == 2 else values[0]
            step = (sx, 0.0, 0.0, sy, 0.0, 0.0)
        elif kind == "rotate" and len(values) in (1, 3):
            angle = math.radians(values[0])
            cos_a, sin_a = math.cos(angle), math.sin(angle)
            rotation = (cos_a, sin_a, -sin_a, cos_a, 0.0, 0.0)
            if len(values) == 3:
                cx, cy = values[1], values[2]
                step = _matrix_multiply(
                    _matrix_multiply((1.0, 0.0, 0.0, 1.0, cx, cy), rotation),
                    (1.0, 0.0, 0.0, 1.0, -cx, -cy),
                )
            else:
                step = rotation
        elif kind == "matrix" and len(values) == 6:
            step = tuple(values)
        else:
            continue
        matrix = _matrix_multiply(matrix, step)
    return matrix


def _matrix_y_scale(matrix: tuple) -> float:
    return math.hypot(matrix[2], matrix[3])


def _style_font_size(attrs: dict) -> str | None:
    raw = attrs.get("font-size")
    if raw is not None:
        return raw
    style = attrs.get("style")
    if style is None:
        return None
    match = re.search(r"(?:^|;)\s*font-size\s*:\s*([^;]+)", style, re.IGNORECASE)
    return match.group(1) if match else None


def _font_size_mm_in_root(raw: str, user_unit_to_mm_y: float, y_scale: float) -> float | None:
    match = CSS_LENGTH.match(raw)
    if match is None:
        return None
    unit = match.group(2).lower()
    try:
        value = float(match.group(1))
    except ValueError:
        return None
    if not math.isfinite(value) or value <= 0:
        return None
    if unit in ("", "px"):
        return value * y_scale * user_unit_to_mm_y
    factor = CSS_UNIT_MM.get(unit)
    if factor is None:
        return None
    return value * factor * y_scale


def _svg_outlined_text(svg_text: str, text_count: int) -> bool:
    """无 ``<text>`` 时是否检出转轮廓文字线索（``aria-label`` 或图号 metadata）。"""
    if text_count > 0:
        return False
    return bool(
        re.search(r"""<path\b[^>]*\baria-label\s*=""", svg_text, re.IGNORECASE)
        or re.search(r"""\bdata-dsh-caption\s*=""", svg_text, re.IGNORECASE)
    )


def _svg_text_metrics(svg_text: str, viewport: dict) -> dict:
    """SVG 内 ``<text>`` 计数与最小正文字号（根坐标系，毫米）。"""
    stack: list[tuple[str, tuple]] = []
    current = IDENTITY_MATRIX
    text_count = 0
    min_font_mm: float | None = None
    for match in SVG_TAG.finditer(svg_text):
        tag = match.group(2)
        if tag is None:
            continue
        closing = match.group(1) == "/"
        tag_name = tag.lower()
        attrs_raw = match.group(3) or ""
        self_closing = attrs_raw.rstrip().endswith("/")
        if closing:
            if stack:
                _, current = stack.pop()
            continue
        attrs = _svg_attributes(attrs_raw)
        matrix = _matrix_multiply(current, _parse_transform(attrs.get("transform")))
        if tag_name == "text":
            text_count += 1
            role = attrs.get("data-dsh-role")
            if role is None or role not in NON_BODY_TEXT_ROLES:
                raw = _style_font_size(attrs) or "16"
                size_mm = _font_size_mm_in_root(
                    raw, viewport["user_unit_to_mm_y"], _matrix_y_scale(matrix)
                )
                if size_mm is not None:
                    min_font_mm = size_mm if min_font_mm is None else min(min_font_mm, size_mm)
        if self_closing:
            continue
        stack.append((tag_name, current))
        current = matrix
    return {"text_count": text_count, "min_font_mm": min_font_mm}


def _first_shape_y_scale(svg_text: str, viewport: dict) -> float | None:
    """首个绘图元素到根坐标的纵向比例（含视口用户单位换算）。"""
    stack: list[tuple[str, tuple]] = []
    current = IDENTITY_MATRIX
    shape_tags = {
        "path", "polygon", "polyline", "line", "rect", "circle", "ellipse", "use",
    }
    for match in SVG_TAG.finditer(svg_text):
        tag = match.group(2)
        if tag is None:
            continue
        closing = match.group(1) == "/"
        tag_name = tag.lower()
        attrs_raw = match.group(3) or ""
        self_closing = attrs_raw.rstrip().endswith("/")
        if closing:
            if stack:
                _, current = stack.pop()
            continue
        attrs = _svg_attributes(attrs_raw)
        matrix = _matrix_multiply(current, _parse_transform(attrs.get("transform")))
        if tag_name in shape_tags:
            return _matrix_y_scale(matrix) * viewport["user_unit_to_mm_y"]
        if self_closing:
            continue
        stack.append((tag_name, current))
        current = matrix
    return None


def _file_sha256(path: Path) -> str:
    """文件字节的 sha256（小写十六进制）。"""
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(65536), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _canonical_json(value) -> str:
    """键排序、无多余空白的 JSON，用于跨调用稳定的布局摘要。"""
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def _svg_caption_in_image(svg_text: str | None) -> bool:
    """源图内是否带可见图号角色或图号追踪 metadata。"""
    if svg_text is None:
        return False
    return bool(
        re.search(r"""<text\b[^>]*\bdata-dsh-role\s*=\s*["'][^"']*\bcaption\b""", svg_text, re.IGNORECASE)
        or re.search(r"""\bdata-dsh-caption\s*=""", svg_text, re.IGNORECASE)
    )


def section_box_mm(doc, section_index: int) -> dict:
    """模板该节的实际版心（毫米）：纸张尺寸与页宽/页高减去页边距后的可用区。"""
    try:
        section = doc.sections[section_index]
        page_width = float(section.page_width) / 36000.0
        page_height = float(section.page_height) / 36000.0
        left = float(section.left_margin) / 36000.0
        right = float(section.right_margin) / 36000.0
        top = float(section.top_margin) / 36000.0
        bottom = float(section.bottom_margin) / 36000.0
    except (IndexError, TypeError, ValueError) as exc:
        raise SystemExit(f"模板第 {section_index + 1} 节的纸张与页边距无法读取：{exc}") from exc
    area_width = page_width - left - right
    area_height = page_height - top - bottom
    if page_width <= 0 or page_height <= 0 or area_width <= 0 or area_height <= 0:
        raise SystemExit(
            f"模板第 {section_index + 1} 节的版心不可用：纸张 {page_width:.2f}×{page_height:.2f} mm，"
            f"可用区 {area_width:.2f}×{area_height:.2f} mm"
        )
    return {
        "page_width_mm": page_width,
        "page_height_mm": page_height,
        "area_width_mm": area_width,
        "area_height_mm": area_height,
    }


def _sidecar_font_size_mm(source: Path, generation_scale: float) -> float | None:
    """读取生成侧 ``figure-input.json`` 中声明的字号（毫米，换算到 SVG 根坐标）。"""
    candidates = [
        source.with_suffix(".figure-input.json"),
        source.parent / f"{source.stem}.figure-input.json",
    ]
    seen = set()
    for candidate in candidates:
        if candidate in seen:
            continue
        seen.add(candidate)
        try:
            if not candidate.is_file():
                continue
            data = json.loads(candidate.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if not isinstance(data, dict):
            continue
        candidates_values = []
        sections = data.get("sections")
        if isinstance(sections, dict):
            candidates_values.append(sections.get("label_font_size_mm"))
        candidates_values.append(data.get("label_font_size_mm"))
        candidates_values.append(data.get("font_size_mm"))
        generation_metrics = data.get("generation_metrics")
        if isinstance(generation_metrics, dict):
            candidates_values.append(generation_metrics.get("font_size_mm"))
        for value in candidates_values:
            if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) and value > 0:
                return float(value) * generation_scale
    return None


def inspect_figure_source(source: Path | None, prepared: Path) -> dict:
    """汇总来源摘要、落版缩放比与纸面字号。"""
    prepared_image = DocxImage.from_file(str(prepared))
    pixel_width = int(prepared_image.px_width)
    pixel_height = int(prepared_image.px_height)
    dpi_x = float(prepared_image.horz_dpi)
    dpi_y = float(prepared_image.vert_dpi)
    native_width_mm = float(prepared_image.width) / 36000.0
    native_height_mm = float(prepared_image.height) / 36000.0

    summary = {
        "kind": "raster",
        "path": str(source) if source is not None else prepared.name,
        "pixel_width": pixel_width,
        "pixel_height": pixel_height,
        "dpi_x": dpi_x,
        "dpi_y": dpi_y,
        "width_mm": native_width_mm,
        "height_mm": native_height_mm,
        "has_generation_metadata": False,
    }
    svg_text = None
    viewport = None
    if source is not None and source.suffix.lower() == ".svg" and source.is_file():
        try:
            svg_text = source.read_text(encoding="utf-8")
            viewport = _svg_viewport(svg_text)
        except OSError:
            svg_text = None
    text_metrics = _svg_text_metrics(svg_text, viewport) if svg_text is not None and viewport is not None else None
    if viewport is not None:
        text_count = text_metrics["text_count"] if text_metrics is not None else 0
        summary.update({
            "kind": "svg",
            "width_mm": viewport["width_mm"],
            "height_mm": viewport["height_mm"],
            "text_count": text_count,
            "outlined_text": _svg_outlined_text(svg_text or "", text_count),
        })
    font_size_mm = None
    font_size_source = "not-measured"
    if source is not None and source.is_file() and svg_text is not None and viewport is not None:
        generation_scale = _first_shape_y_scale(svg_text, viewport)
        if generation_scale is None:
            generation_scale = 1.0
        metadata_font = _sidecar_font_size_mm(source, generation_scale)
        if metadata_font is not None:
            font_size_mm = metadata_font
            font_size_source = "figure-input-json"
            summary["has_generation_metadata"] = True
        elif text_metrics is not None and text_metrics["min_font_mm"] is not None:
            font_size_mm = text_metrics["min_font_mm"]
            font_size_source = "svg-text"
    elif text_metrics is not None and text_metrics["min_font_mm"] is not None:
        font_size_mm = text_metrics["min_font_mm"]
        font_size_source = "svg-text"
    source_ref_path = source if source is not None and source.is_file() else prepared
    source_ref = f"sha256:{_file_sha256(source_ref_path)}"
    # 准备位图的纵横比决定落版尺寸；源摘要的物理尺寸决定落版缩放比的分母。
    effective_aspect = native_height_mm / native_width_mm if native_width_mm > 0 else 0.0
    return {
        "source": summary,
        "aspect": effective_aspect,
        "source_width_mm": summary["width_mm"],
        "source_height_mm": summary["height_mm"],
        "scale_source": "svg-viewport" if summary["kind"] == "svg" else "raster-dpi",
        "font_size_mm": font_size_mm,
        "font_size_source": font_size_source,
        "source_ref": source_ref,
        "caption_in_image": _svg_caption_in_image(svg_text),
    }


def place_figure(
    sec: dict,
    image: Path,
    source: Path | None,
    template_box: dict,
    role: str,
) -> tuple[float, dict]:
    """按模板实际版心（或节级 box 与版心取小）适配图形，返回宽度（厘米）与度量记录。"""
    info = inspect_figure_source(source, image)
    source_width = float(info["source_width_mm"])
    source_height = float(info["source_height_mm"])
    if not math.isfinite(source_width) or not math.isfinite(source_height) or source_width <= 0 or source_height <= 0:
        raise SystemExit(f"附图源件尺寸不可用：{info['source']['path']}（{source_width!r}×{source_height!r} mm）")
    box = sec.get("figure_box_mm")
    if box is not None:
        page_w, page_h = float(box[0]), float(box[1])
        box_w = min(page_w, template_box["area_width_mm"])
        box_h = min(page_h, template_box["area_height_mm"])
        width_basis = "section-box"
    else:
        page_w = template_box["page_width_mm"]
        page_h = template_box["page_height_mm"]
        box_w = template_box["area_width_mm"]
        box_h = template_box["area_height_mm"]
        width_basis = "template-width"
    box_w = min(box_w, 165.0)
    box_h = min(box_h, 245.0)
    rotation = 0
    quarter_turn = rotation in (90, 270)
    aspect = float(info["aspect"]) if float(info["aspect"]) > 0 else source_height / source_width
    if quarter_turn:
        placed_h = min(box_w, box_h * aspect)
        placed_w = placed_h / aspect
    else:
        placed_w = min(box_w, box_h / aspect)
        placed_h = placed_w * aspect
    placed_scale = placed_w / source_width if not quarter_turn else placed_h / source_width
    offset_x = (box_w - placed_w) / 2.0
    offset_y = (box_h - placed_h) / 2.0 if box is not None else 0.0
    caption_role = "in-image" if info["caption_in_image"] else "none"
    layout = {
        "role": role,
        "page_policy": "abstract-box" if role == "abstract-view" else "document-one-per-page",
        "rotation_deg": rotation,
        "caption_role": caption_role,
        "page_width_mm": round(page_w, 4),
        "page_height_mm": round(page_h, 4),
        "area_width_mm": round(box_w, 4),
        "area_height_mm": round(box_h, 4),
        "source_width_mm": round(source_width, 4),
        "source_height_mm": round(source_height, 4),
        "placed_width_mm": round(placed_w, 4),
        "placed_height_mm": round(placed_h, 4),
        "scale": round(placed_scale, 6),
        "translate_x_mm": round(offset_x, 4),
        "translate_y_mm": round(offset_y, 4),
        "source_ref": info["source_ref"],
    }
    layout["layout_digest"] = f"sha256:{hashlib.sha256(_canonical_json(layout).encode('utf-8')).hexdigest()}"
    source_font = info["font_size_mm"]
    paper_font = source_font * placed_scale if source_font is not None else None
    metric = {
        "width_basis": width_basis,
        "placed_width_mm": round(placed_w, 4),
        "placed_height_mm": round(placed_h, 4),
        "placed_scale": round(placed_scale, 6),
        "scale_source": info["scale_source"],
        "source": info["source"],
        "paper_font_size_mm": round(paper_font, 4) if paper_font is not None else None,
        "font_size_source": info["font_size_source"],
        "paper_char_height_mm": None,
        "char_height_source": "not-measured",
        "layout": layout,
    }
    if box is not None:
        metric["box_mm"] = [float(box[0]), float(box[1])]
    return placed_w / 10.0, metric


def page_break(style: dict):
    p = OxmlElement("w:p")
    p.append(_pPr(style))
    run = OxmlElement("w:r")
    br = OxmlElement("w:br")
    br.set(qn("w:type"), "page")
    run.append(br)
    p.append(run)
    return p


# --------------------------------------------------------------------------- 分节机制

class Template:
    """模板的各节边界。

    一个段落若其 pPr 内含 sectPr，它就是**该节的最后一段**；文档末节由 body 级
    sectPr 结束。插入内容时必须锚定到正确的分节符，否则内容会落进前一节——
    这是本项目已记录的真实缺陷（图 1–图 5 曾落进「说明书」节）。
    """

    def __init__(self, path: Path):
        self.doc = Document(str(path))
        self.body = self.doc.element.body
        paras = [el for el in self.body if el.tag == WP]
        self.enders = [
            p for p in paras
            if p.find(qn("w:pPr")) is not None
            and p.find(qn("w:pPr")).find(qn("w:sectPr")) is not None
        ]
        bounds, prev = [], 0
        for ender in self.enders:
            idx = paras.index(ender)
            bounds.append((prev, idx))
            prev = idx + 1
        bounds.append((prev, len(paras)))
        self.paras = paras
        self.bounds = bounds
        self.body_sect = self.body.find(qn("w:sectPr"))

    def anchor(self, index: int):
        """第 index 节的插入锚点：该节分节符段落；末节返回 None（插到 body 级 sectPr 前）。"""
        return self.enders[index] if index < len(self.enders) else None

    def clear(self, index: int):
        """清空第 index 节的占位段落，保留其分节符段落。"""
        start, stop = self.bounds[index]
        ender = self.anchor(index)
        for p in self.paras[start:stop]:
            if p is ender:
                continue
            p.getparent().remove(p)
        return ender

    def insert(self, anchor, element):
        if anchor is not None:
            anchor.addprevious(element)
        elif self.body_sect is not None:
            self.body_sect.addprevious(element)
        else:
            self.body.append(element)

    def remove_section(self, index: int):
        """删除第 index 节的分节边界，使该节并入相邻节（用于无附图时可省略的节）。

        非末节删掉该节的分节符段落；末节的分节符是 body 级 sectPr（不能删），
        改为把前一节分节符里的页眉/页脚引用搬到 body 级 sectPr，再删掉前一节的
        分节符——合并后的节沿用前一节的页眉。调用方按索引降序删除，前面的索引
        因此仍然有效。
        """
        if index < len(self.enders):
            ender = self.enders[index]
            ender.getparent().remove(ender)
            self.enders.pop(index)
            return
        if not self.enders or self.body_sect is None:
            raise SystemExit("删除末节失败：模板没有可合并的前一节分节符")
        prev = self.enders[-1]
        prev_sect = prev.find(qn("w:pPr")).find(qn("w:sectPr"))
        refs = [
            ref for tag in ("w:headerReference", "w:footerReference")
            for ref in prev_sect.findall(qn(tag))
        ]
        for tag in ("w:headerReference", "w:footerReference"):
            for old in self.body_sect.findall(qn(tag)):
                self.body_sect.remove(old)
        for ref in reversed(refs):
            self.body_sect.insert(0, copy.deepcopy(ref))
        prev.getparent().remove(prev)
        self.enders.pop()

    def add_picture(self, anchor, image: Path, width_cm: float, style: dict):
        holder = OxmlElement("w:p")
        # 图片段写**显式零缩进**：居中内容若带首行缩进，渲染器会把整幅图右移一个缩进量。
        # t63 受控 A/B（同一份 docx，只把含 w:drawing 的段落 firstLine 480→0）：LibreOffice
        # 实测图位 x 由 123.05 pt 变为 99.05 pt，差值恰为 24.00 pt（＝480 twips）。
        holder.append(_pPr(style, "center", indent=False))
        self.insert(anchor, holder)
        Paragraph(holder, self.doc).add_run().add_picture(str(image), width=Cm(width_cm))


# --------------------------------------------------------------------------- 主流程

# spec 的节类型与正文节点类别的封闭集合；未定义取值一律报错，不回落成别的类型。
SECTION_KINDS = ("text", "mixed", "figure")
NODE_KINDS = ("h3", "h4", "p", "table")
NUMBERING_POLICIES = ("none", "paragraph")


def single_figure_index(sec: dict, content: dict):
    """单图节的图序：spec 声明 ``figure_index_from`` 时从 content 取（「摘要附图」由模型指定
    第几张），content 未给该键时回落到 spec 的 ``figure_index``。

    Args:
        sec: spec 里的一个 ``kind`` 为 ``figure`` 且不带 ``figure_all`` 的节。
        content: 结构化内容模型。

    Returns:
        ``(图序, 来源名)``；来源名用于报错文案。
    """
    source = sec.get("figure_index_from")
    if source in content:
        return content[source], f"content.{source}"
    return sec.get("figure_index"), "figure_index"


def validate_spec(spec: dict, content: dict) -> re.Pattern:
    """校验 spec 与 content 的接缝，返回段落编号的匹配式。

    spec 是随包资产、content 由模型产出，两者都在本模块的输入边界上。缺键与未定义取值
    必须在这里报错，不能回落：``sec.get("kind", "text")`` 那样写会把一个拼错的节类型变成
    一个被清空、什么都没写的节，而成文与验收都报成功——空摘要就是这样交付出去的。

    Args:
        spec: 文书 spec。
        content: 结构化内容模型。

    Returns:
        由 ``spec.assertions.numbering_pattern`` 编译的段落编号匹配式。
    """
    for key in ("sections", "style", "figure_width_cm", "heading_bold", "assertions"):
        if key not in spec:
            raise SystemExit(f"spec 缺 {key}")
    pattern = spec["assertions"]["numbering_pattern"]
    numbering = re.compile(pattern)
    if numbering.groups != 1:
        raise SystemExit(f"spec 的 numbering_pattern {pattern!r} 必须恰好含 1 个捕获组")

    for i, sec in enumerate(spec["sections"], 1):
        for key in ("key", "from", "kind"):
            if key not in sec:
                raise SystemExit(f"spec 第 {i} 节缺 {key}")
        where = f"第 {i} 节（key={sec['key']}）"
        if sec["kind"] not in SECTION_KINDS:
            raise SystemExit(f"spec {where} 的 kind {sec['kind']!r} 未定义；可用：{'、'.join(SECTION_KINDS)}")
        if "figure_box_mm" in sec:
            box = sec["figure_box_mm"]
            valid_box = (
                isinstance(box, list)
                and len(box) == 2
                and all(
                    isinstance(value, (int, float))
                    and not isinstance(value, bool)
                    and math.isfinite(value)
                    and value > 0
                    for value in box
                )
            )
            if not valid_box:
                raise SystemExit(f"spec {where} 的 figure_box_mm 必须是两个正数 [宽, 高]（毫米）")
        if sec["from"] not in content:
            raise SystemExit(f"spec {where} 的 from {sec['from']!r} 不在 content 里")
        if sec["kind"] in ("text", "mixed"):
            if sec.get("numbering") not in NUMBERING_POLICIES:
                raise SystemExit(
                    f"spec {where} 的 numbering {sec.get('numbering')!r} 未定义；可用：{'、'.join(NUMBERING_POLICIES)}"
                )
        if sec["kind"] == "figure" and not sec.get("figure_all"):
            # 可选节在来源为空时会被省略；此时没有图序可校验。
            if sec.get("optional") and len(content["figures"]) == 0:
                continue
            index, origin = single_figure_index(sec, content)
            if not isinstance(index, int) or isinstance(index, bool) or not 0 <= index < len(content["figures"]):
                raise SystemExit(
                    f"spec {where} 的 {origin} {index!r} 超出 content.figures（{len(content['figures'])} 张）"
                )
        if sec["kind"] == "mixed":
            for node in content[sec["from"]]:
                if node.get("kind") not in NODE_KINDS:
                    raise SystemExit(
                        f"spec {where} 的 content 节点 kind {node.get('kind')!r} 未定义；可用：{'、'.join(NODE_KINDS)}"
                    )
    title = spec.get("specification_title")
    if title is not None:
        if not isinstance(title, dict):
            raise SystemExit("spec 的 specification_title 不是对象")
        for key in ("from", "pattern"):
            if key not in title:
                raise SystemExit(f"spec 的 specification_title 缺 {key}")
        if title["from"] not in content:
            raise SystemExit(
                f"spec 的 specification_title.from {title['from']!r} 不在 content 里"
            )
        try:
            title_pattern = re.compile(title["pattern"])
        except re.error as exc:
            raise SystemExit(f"spec 的 specification_title.pattern 不是合法正则：{exc}")
        if title_pattern.groups != 1:
            raise SystemExit("spec 的 specification_title.pattern 必须恰好含 1 个捕获组")
        index = next(
            (i for i, sec in enumerate(spec["sections"])
             if sec["key"] == title.get("section", "specification")),
            None,
        )
        if index is None:
            raise SystemExit(
                f"spec 的 specification_title.section {title.get('section', 'specification')!r}"
                " 不在 spec 的节里"
            )
    return numbering


def specification_title(spec: dict, content: dict) -> str | None:
    """说明书名称（spec 声明 ``specification_title`` 时），否则 ``None``。

    名称由 ``pattern`` 的第 1 个捕获组决定，取自 ``from`` 指明的正文序列的第 1 项——本 spec
    取权利要求第 1 项，使**说明书名称与权利要求 1 的主题名称必然一致**（《专利法实施细则》
    第二十条第一款要求名称与请求书一致，这里是它的可执行化）。取不到、为空或超过
    ``max_chars`` 一律报错：名称是法定记载事项，不能静默回落成"没有名称"。

    Args:
        spec: 文书 spec。
        content: 结构化内容模型。

    Returns:
        名称文本；spec 未声明该键时 ``None``。
    """
    rule = spec.get("specification_title")
    if rule is None:
        return None
    source = content[rule["from"]]
    first = source[0] if source else ""
    found = re.compile(rule["pattern"]).search(first)
    if found is None:
        raise SystemExit(
            f"spec 的 specification_title.pattern {rule['pattern']!r} 在 "
            f"content.{rule['from']}[0] {first[:40]!r} 上不匹配，说明书名称无法确定"
        )
    title = found.group(1).strip()
    limit = int(rule.get("max_chars", 25))
    if not title or len(title) > limit:
        raise SystemExit(
            f"说明书名称 {title!r} 为空或超过 spec 声明的 max_chars={limit}，"
            "请核对 spec.specification_title"
        )
    return title


def omitted_sections(spec: dict, content: dict) -> list[int]:
    """无内容且声明 optional 的节：无附图申请省略「摘要附图」与「说明书附图」。"""
    return [
        index for index, sec in enumerate(spec["sections"])
        if sec.get("optional") and sec["from"] in content and len(content[sec["from"]]) == 0
    ]


def table_width_twips(doc) -> int:
    """文档首节的版心宽度（twips）：页宽减左右页边距；取不到时 0。

    1 twip = 635 EMU；模板实测 11906 − 1800 × 2 = 8306。
    """
    try:
        section = doc.sections[0]
        usable = section.page_width - section.left_margin - section.right_margin
    except (IndexError, TypeError, ValueError):
        return 0
    return int(usable // 635) if usable else 0


def build(
    spec: dict,
    content: dict,
    template_path: Path,
    out_path: Path,
    abstract_min_font_size_mm: float = DEFAULT_ABSTRACT_MIN_FONT_SIZE_MM,
    delivery_profile: str = "review",
    draft_digest: str | None = None,
) -> dict:
    """按模板体例成文。

    Args:
        spec: 文书 spec（节序、编号口径、附图宽度、结构性断言）。
        content: 结构化内容模型。
        template_path: 模板 .docx 路径（体例真相源）。
        out_path: 产物 .docx 路径。
        delivery_profile: ``review`` 或 ``formal``；写入交付档元数据。
        draft_digest: formal 成文的草案版本化摘要；写入元数据。

    Returns:
        报告：各节承载的段落/图片数、段落编号总数、从源件读到的上游编号数、模板体例。
    """
    if delivery_profile not in ("review", "formal"):
        raise SystemExit(f"delivery_profile 必须是 review 或 formal：{delivery_profile!r}")
    if delivery_profile == "formal" and not (
        isinstance(draft_digest, str) and re.fullmatch(r"sha256:[0-9a-f]{64}", draft_digest)
    ):
        raise SystemExit("formal 成文需要 sha256:<64 位小写十六进制> 的 draft_digest")
    if not math.isfinite(abstract_min_font_size_mm) or abstract_min_font_size_mm <= 0:
        raise SystemExit(
            f"abstract_min_font_size_mm 必须是正的有限数（毫米）：{abstract_min_font_size_mm!r}"
        )
    style = resolve_style(spec, template_path)
    numbering_pattern = validate_spec(spec, content)
    tpl = Template(template_path)
    if len(tpl.bounds) != len(spec["sections"]):
        raise SystemExit(
            f"模板分节数 {len(tpl.bounds)} 与 spec 声明的节数 {len(spec['sections'])} 不一致"
        )

    report = {"sections": [], "figure_metrics": [], "template_style": template_style(template_path)}
    numbering = 0
    upstream_seen = 0
    upstream_mismatch: list[str] = []
    heading_bold = spec["heading_bold"]
    title = specification_title(spec, content)
    title_section = (spec.get("specification_title") or {}).get("section", "specification")
    table_width = table_width_twips(tpl.doc)
    omitted = omitted_sections(spec, content)

    for i, sec in enumerate(spec["sections"]):
        if i in omitted:
            # 不落内容也不报告：该节的边界在循环后删除，成品里没有这一节。
            continue
        anchor = tpl.clear(i)
        kind = sec["kind"]
        added = {"key": sec["key"], "paragraphs": 0, "figures": 0}

        if kind == "text":
            for text in content[sec["from"]]:
                tpl.insert(anchor, paragraph(style, text))
                added["paragraphs"] += 1

        elif kind == "mixed":
            if title is not None and sec["key"] == title_section:
                # 《审查指南》第一部分第一章 4.2：说明书第一页第一行写明发明名称（左右居中、
                # 前面不冠"名称"字样），名称与正文之间空一行；名称行不占段落编号。
                tpl.insert(anchor, paragraph(style, title, align="center", indent=False))
                tpl.insert(anchor, paragraph(style, ""))
                added["paragraphs"] += 1
            for node in content[sec["from"]]:
                node_kind = node["kind"]
                if node_kind == "table":
                    tpl.insert(anchor, table(style, node["rows"], table_width))
                elif node_kind in ("h3", "h4"):
                    tpl.insert(anchor, paragraph(style, node["text"], bold=heading_bold))
                else:
                    text = node["text"]
                    if sec.get("numbering") == "paragraph" and not CAPTION_PATTERN.match(text):
                        numbering += 1
                        expected = f"[{numbering:04d}]"
                        # 上游渲染引擎也会写编号。先剥后写，既幂等，也让本引擎保持
                        # 对 docx 的最终决定权；若上游编号与本引擎的序号不一致，
                        # 说明 HTML 与 docx 会分叉，直接报错而不是静默覆盖。
                        found = numbering_pattern.match(text)
                        if found:
                            upstream_seen += 1
                            if found.group(0).strip() != expected:
                                upstream_mismatch.append(
                                    f"第 {numbering} 段：上游为 {found.group(0).strip()}，本引擎为 {expected}"
                                )
                            text = text[found.end():].lstrip()
                        text = f"{expected} {text}"
                    tpl.insert(anchor, paragraph(style, text))
                added["paragraphs"] += 1

        elif kind == "figure":
            figures = content["figures"]
            source_figures = content.get("source_figures")
            if not isinstance(source_figures, list) or len(source_figures) != len(figures):
                source_figures = [None] * len(figures)
            if sec.get("figure_all"):
                selected = list(enumerate(figures))
            else:
                index = single_figure_index(sec, content)[0]
                selected = [(index, figures[index])]
            for n, (figure_index, image) in enumerate(selected):
                if n > 0 and sec.get("one_per_page"):
                    tpl.insert(None if anchor is None else anchor, page_break(style))
                source_raw = source_figures[figure_index] if 0 <= figure_index < len(source_figures) else None
                source_path = Path(source_raw) if isinstance(source_raw, str) and source_raw else None
                role = "abstract-view" if sec["key"] == "abstract_figure" else "main-page"
                width_cm, metric = place_figure(
                    sec,
                    Path(image),
                    source_path,
                    section_box_mm(tpl.doc, i),
                    role,
                )
                metric = {
                    "section": sec["key"],
                    "figure_index": figure_index,
                    "figure_number": figure_index + 1,
                    **metric,
                }
                if sec["key"] == "abstract_figure":
                    paper_font = metric["paper_font_size_mm"]
                    if paper_font is None:
                        status = "not-measured"
                    elif paper_font < abstract_min_font_size_mm:
                        status = "below-minimum"
                    else:
                        status = "ok"
                    metric["shadow"] = {
                        "metric": "paper_font_size_mm",
                        "threshold_mm": abstract_min_font_size_mm,
                        "status": status,
                    }
                report["figure_metrics"].append(metric)
                tpl.add_picture(anchor, Path(image), width_cm, style)
                added["figures"] += 1

        else:
            raise SystemExit(f"引擎缺节类型 {kind!r} 的处理分支（spec 第 {i + 1} 节）")

        report["sections"].append(added)

    # 降序删除可选节的边界：前面的节索引不受影响。
    for index in sorted(omitted, reverse=True):
        tpl.remove_section(index)

    core = tpl.doc.core_properties
    if delivery_profile == "review":
        core.category = "review"
        core.subject = "待确认稿，非提交件"
        core.comments = "待确认稿，非提交件"
    else:
        core.category = "formal"
        core.subject = f"正式提交件 draftDigest={draft_digest}"
        core.comments = f"正式提交件 draftDigest={draft_digest}"

    if upstream_mismatch:
        raise SystemExit(
            "上游 HTML 的段落编号与本引擎序号不一致，HTML 与 docx 会分叉：\n  "
            + "\n  ".join(upstream_mismatch[:10])
        )
    report["numbering_total"] = numbering
    report["upstream_numbering_seen"] = upstream_seen
    write_atomically(tpl.doc, out_path)
    return report


def write_atomically(doc, out_path: Path) -> None:
    """把成品写到同目录的临时件后改名，避免交付路径上留下半写的 .docx。

    直接 ``save(out_path)`` 会在保存途中覆盖已存在的成品：失败时那里留着的是一个截断的
    zip，而文件名与成功产物无从区分。

    Args:
        doc: 待保存的 ``docx.Document``。
        out_path: 成品目标路径。
    """
    target = Path(out_path)
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_name(f".{target.name}.part")
    try:
        doc.save(str(tmp))
        os.replace(tmp, target)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise


def main(argv=None):
    ap = argparse.ArgumentParser(description="按模板体例把结构化内容成文为 .docx")
    ap.add_argument("--spec", required=True, type=Path)
    ap.add_argument("--content", required=True, type=Path)
    ap.add_argument("--template", required=True, type=Path)
    ap.add_argument("--out", required=True, type=Path)
    ap.add_argument(
        "--abstract-min-font-size-mm",
        type=float,
        default=DEFAULT_ABSTRACT_MIN_FONT_SIZE_MM,
    )
    ap.add_argument("--delivery-profile", choices=("review", "formal"), default="review")
    ap.add_argument("--draft-digest")
    args = ap.parse_args(argv)

    spec = json.loads(args.spec.read_text(encoding="utf-8"))
    content = json.loads(args.content.read_text(encoding="utf-8"))
    report = build(
        spec,
        content,
        args.template,
        args.out,
        args.abstract_min_font_size_mm,
        args.delivery_profile,
        args.draft_digest,
    )
    print(json.dumps({
        "status": "ok",
        "out": str(args.out),
        "engine_version": engine_version(),
        **report,
    }, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
