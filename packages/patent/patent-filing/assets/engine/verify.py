#!/usr/bin/env python3
"""申请文件成品验收：对生成/交付的 .docx 跑体例断言与内容断言。

退出码：0 全部通过；1 有 error。

用法::

    python3 verify.py --spec spec/申请文件.json --docx 申请文件.docx
    python3 verify.py --spec spec/申请文件.json --docx 申请文件.docx \\
        --template 申请文件模板.docx     # 额外做"模板体例未漂移"核对
    python3 verify.py --spec spec/申请文件.json --docx 申请文件.docx \\
        --content-policy content-hygiene.json --delivery-profile formal

断言分三类：

* **体例**：分节数 / 各节页眉 / 行距 / 首行缩进 / 字号 / 无非黑色文字。
  这些是"静默缺陷"高发区——模型看不出来，源件的 `docs check` 也不覆盖。
* **内容**：说明书各部分齐备（无附图时「附图说明」由 spec 的 optional 声明豁免）/ 说明书名称（spec 声明 ``specification_title`` 时：第一行
  ＝权利要求 1 的主题名称、左右居中、其后空一行）/ 权利要求项数 / ``[NNNN]`` 编号连续
  （**按 spec 的 numbering 政策生效**：没有节声明编号时该断言无主体）/ 附图数量 /
  每一节都承载了内容（空节是静默缺陷：成文时某一节的类型或来源键错了，成品会少一整节，
  而分节数、页眉、编号连续性全都照样通过）。
* **内容卫生**：按版本化共享策略扫描内部痕迹、正文占位、著录项允许占位与效果来源提示；
  ``formal`` 拒绝内部痕迹与正文占位，``review`` 只记录发现。

标准输出是一份 JSON（``passed`` / ``errors`` / ``info``）。
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import posixpath
import re
import sys
import zipfile
from pathlib import Path
from xml.etree import ElementTree

from docx import Document
from docx.oxml.ns import qn
from docx.text.paragraph import Paragraph

from style import template_style

try:
    from PIL import Image
except ImportError:  # pragma: no cover - 随包运行时包含 Pillow；缺库时记为未测
    Image = None

WP = qn("w:p")
DRAWING = qn("w:drawing")
SECTPR = qn("w:sectPr")
EXTENT = qn("wp:extent")
BLIP = qn("a:blip")
SRCRECT = qn("a:srcRect")
REL_NS = "{http://schemas.openxmlformats.org/package/2006/relationships}"
EMU_PER_MM = 36000.0
EXTENT_TOLERANCE_MM = 0.1
DEFAULT_POLICY_PATH = Path(__file__).resolve().parent.parent / "spec" / "content-hygiene.json"
HYGIENE_CATEGORIES = ("internalTraces", "bodyPlaceholders", "bibliographicPlaceholders", "effectSourceHints")


def _load_policy(path: Path | None, expected_digest: str | None) -> tuple[dict, str]:
    """读取内容卫生策略并核对摘要；摘要覆盖策略原始字节。"""
    policy_path = path or DEFAULT_POLICY_PATH
    raw = policy_path.read_bytes()
    actual = hashlib.sha256(raw).hexdigest()
    if expected_digest is not None:
        expected = expected_digest[7:] if expected_digest.startswith("sha256:") else expected_digest
        if expected != actual:
            raise SystemExit(f"内容卫生策略摘要不一致：期望 {expected}，实际 {actual}")
    try:
        policy = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise SystemExit(f"内容卫生策略不是合法 JSON：{exc}") from exc
    if not isinstance(policy, dict):
        raise SystemExit("内容卫生策略必须是 JSON 对象")
    unknown = sorted(set(policy) - {"version", *HYGIENE_CATEGORIES})
    if unknown:
        raise SystemExit(f"内容卫生策略含未知字段：{', '.join(unknown)}")
    version = policy.get("version")
    if type(version) is not int or version != 1:
        raise SystemExit("内容卫生策略版本不受支持；只接受 version=1")
    normalized = {"version": 1}
    for category in HYGIENE_CATEGORIES:
        terms = policy.get(category)
        if not isinstance(terms, list):
            raise SystemExit(f"内容卫生策略的 {category} 必须是非空字符串数组")
        cleaned = []
        for term in terms:
            if not isinstance(term, str) or not term.strip():
                raise SystemExit(f"内容卫生策略的 {category} 含空词条或非字符串项")
            trimmed = term.strip()
            if trimmed not in cleaned:
                cleaned.append(trimmed)
        normalized[category] = cleaned
    return normalized, f"sha256:{actual}"


def _scan_hygiene(body_text: str, policy: dict) -> dict:
    """按策略四类词表扫描成品正文，保留词表顺序。"""
    return {
        category: [term for term in dict.fromkeys(policy[category]) if term in body_text]
        for category in HYGIENE_CATEGORIES
    }


def _iter_body(doc):
    """按 body 顺序产出 ('p', element) / ('tbl', element)。"""
    for el in doc.element.body:
        if el.tag == WP:
            yield "p", el
        elif el.tag == qn("w:tbl"):
            yield "tbl", el


def _iter_paragraph_elements(doc):
    """按 body 顺序产出全部段落元素，包括表格单元格里的段落。

    ``python-docx`` 的 ``doc.paragraphs`` 不含表格单元格，只遍历它会让表格里的字号、
    颜色、内部复核标记与权利要求项逃过验收。
    """
    for kind, el in _iter_body(doc):
        if kind == "p":
            yield el
        else:
            yield from el.iter(WP)


def _text(el) -> str:
    return "".join(t.text or "" for t in el.iter(qn("w:t")))


def section_layout(doc):
    """各节的 (段落数, 图片数)，用于判断内容是否落进了正确的节。"""
    layout, current = [], 0
    layout.append([0, 0])
    for kind, el in _iter_body(doc):
        if kind == "p":
            pPr = el.find(qn("w:pPr"))
            if pPr is not None and pPr.find(qn("w:sectPr")) is not None:
                current += 1
                layout.append([0, 0])
                continue
            if el.findall(".//" + qn("w:drawing")):
                layout[current][1] += 1
            elif _text(el).strip():
                layout[current][0] += 1
        else:
            layout[current][0] += 1
    return layout


def section_paragraphs(doc):
    """按 body 顺序产出各节的段落元素列表（分节符段落归入它所结束的那一节）。

    ``section_layout`` 只给每节的 (段数, 图数)；核对"说明书第一行是不是名称"需要拿到具体
    元素，故另出本函数。
    """
    sections: list[list] = [[]]
    for kind, el in _iter_body(doc):
        if kind != "p":
            continue
        pPr = el.find(qn("w:pPr"))
        sections[-1].append(el)
        if pPr is not None and pPr.find(qn("w:sectPr")) is not None:
            sections.append([])
    return sections


def _effective_footer(section, kind, sections, index):
    """取一节的有效页脚；链接到上一节时沿链回溯。"""
    attribute = {
        "default": "footer",
        "first_page": "first_page_footer",
        "even_page": "even_page_footer",
    }[kind]
    footer = getattr(section, attribute)
    if footer.is_linked_to_previous and index > 0:
        return _effective_footer(sections[index - 1], kind, sections, index - 1)
    return footer


def _footer_has_page(footer):
    """页脚 XML 是否含独立的 PAGE 域（不把 NUMPAGES 当成 PAGE）。"""
    return any(
        re.search(r"\bPAGE\b", instr.text or "")
        for instr in footer._element.iter(qn("w:instrText"))
    )


def _engine_version() -> str:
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


def _inspect_image(blob: bytes) -> dict:
    """解码实际嵌入图片并返回格式、像素尺寸、像素摘要与物理宽高比。"""
    if Image is None:
        return {"format": "other", "unmeasured_reason": "pillow-unavailable"}
    try:
        with Image.open(io.BytesIO(blob)) as image:
            fmt = (image.format or "").lower()
            if fmt == "jpg":
                fmt = "jpeg"
            if fmt not in ("png", "jpeg"):
                fmt = "other"
            width, height = image.size
            rgba = image.convert("RGBA")
            prefix = f"rgba8:{width}x{height}:".encode("ascii")
            digest = hashlib.sha256(prefix + rgba.tobytes()).hexdigest()
            dpi = image.info.get("dpi")
            dpi_x = dpi_y = 72.0
            if isinstance(dpi, (tuple, list)) and len(dpi) >= 2:
                try:
                    candidate_x = float(dpi[0])
                    candidate_y = float(dpi[1])
                    if candidate_x > 0 and candidate_y > 0:
                        dpi_x, dpi_y = candidate_x, candidate_y
                except (TypeError, ValueError):
                    pass
            aspect = (height / dpi_y) / (width / dpi_x) if width > 0 and height > 0 else None
            return {
                "format": fmt,
                "width_px": width,
                "height_px": height,
                "pixel_sha256": digest,
                "aspect": aspect,
            }
    except Exception as exc:  # noqa: BLE001 - 解码失败统一记为未测
        return {"format": "other", "unmeasured_reason": f"image-decode-failed:{type(exc).__name__}"}


def _read_relationships(archive: zipfile.ZipFile) -> tuple[dict, list[str]]:
    """读取 document.xml.rels，返回关系表与结构错误。"""
    names = set(archive.namelist())
    if "word/_rels/document.xml.rels" not in names:
        return {}, []
    errors: list[str] = []
    try:
        root = ElementTree.fromstring(archive.read("word/_rels/document.xml.rels"))
    except ElementTree.ParseError as exc:
        return {}, [f"文档关系部件无法解析：{exc}"]
    relationships: dict[str, dict] = {}
    for node in root:
        if node.tag != f"{REL_NS}Relationship":
            continue
        rid = node.get("Id")
        rtype = node.get("Type") or ""
        target = node.get("Target") or ""
        mode = (node.get("TargetMode") or "").lower()
        if not rid:
            errors.append("文档关系缺少 Id")
            continue
        if rid in relationships:
            errors.append(f"关系 ID {rid} 重复定义")
            continue
        relationships[rid] = {"type": rtype, "target": target, "external": mode == "external"}
    return relationships, errors


def _resolve_target(target: str) -> str:
    """把关系 Target 解析为 ZIP 内条目名。"""
    normalized = target.replace("\\", "/")
    if normalized.startswith("/"):
        return posixpath.normpath(normalized.lstrip("/"))
    return posixpath.normpath(posixpath.join("word", normalized))


def _iter_document_drawings(doc):
    """按正文顺序产出 (节序号, 绘制元素)。"""
    section_index = 0
    for kind, el in _iter_body(doc):
        paragraphs = [el] if kind == "p" else list(el.iter(WP))
        for paragraph in paragraphs:
            for drawing in paragraph.iter(DRAWING):
                yield section_index, drawing
            pPr = paragraph.find(qn("w:pPr"))
            if pPr is not None and pPr.find(SECTPR) is not None:
                section_index += 1


def _drawing_fields(drawing) -> tuple[str | None, float | None, float | None, bool]:
    """读取绘制对象的关系 ID、显示尺寸与裁切状态。"""
    blip = next(drawing.iter(BLIP), None)
    embed = None
    if blip is not None:
        embed = blip.get(qn("r:embed")) or blip.get(qn("r:link"))
    extent = next(drawing.iter(EXTENT), None)
    width_mm = height_mm = None
    if extent is not None:
        try:
            cx = float(extent.get("cx") or 0)
            cy = float(extent.get("cy") or 0)
            if cx > 0 and cy > 0:
                width_mm = cx / EMU_PER_MM
                height_mm = cy / EMU_PER_MM
        except ValueError:
            pass
    cropped = False
    for rect in drawing.iter(SRCRECT):
        for side in ("l", "t", "r", "b"):
            value = rect.get(side)
            if value not in (None, "", "0"):
                cropped = True
    return embed, width_mm, height_mm, cropped


def _section_area_mm(section) -> tuple[float, float]:
    """由节页面与页边距计算正文可用区尺寸（毫米）。"""
    try:
        width = (int(section.page_width) - int(section.left_margin) - int(section.right_margin)) / EMU_PER_MM
        height = (int(section.page_height) - int(section.top_margin) - int(section.bottom_margin)) / EMU_PER_MM
    except (TypeError, ValueError):
        return 0.0, 0.0
    return width, height


def _load_expectations(path: Path | None) -> dict | None:
    """读取落版期望 JSON；结构不合法时直接退出。"""
    if path is None:
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise SystemExit(f"落版期望文件无法解析：{exc}") from exc
    if not isinstance(data, dict) or not isinstance(data.get("drawings"), list):
        raise SystemExit("落版期望文件必须是含 drawings 数组的 JSON 对象")
    for index, entry in enumerate(data["drawings"]):
        if not isinstance(entry, dict):
            raise SystemExit(f"落版期望 drawings[{index}] 必须是 JSON 对象")
    return data


def _verify_document_figures(
    docx_path: Path,
    doc,
    effective: list[dict],
    expectations: dict | None,
    errors: list[str],
) -> dict:
    """核对成品 DOCX 的图片关系、实际顺序、显示尺寸、缺图重图、摘要指定与内容一致性。"""
    unmeasured: list[str] = []
    drawings_info: list[dict] = []
    try:
        archive = zipfile.ZipFile(str(docx_path))
    except (OSError, zipfile.BadZipFile) as exc:
        errors.append(f"成品 DOCX 无法作为 ZIP 打开以核对图片关系：{exc}")
        return {"drawings": drawings_info, "unmeasured": unmeasured}
    with archive:
        names = set(archive.namelist())
        relationships, rel_errors = _read_relationships(archive)
        errors.extend(rel_errors)
        if expectations is not None:
            for item in expectations.get("unmeasured", []):
                if isinstance(item, str) and item not in unmeasured:
                    unmeasured.append(item)
        actual: list[dict] = []
        for order, (section_index, drawing) in enumerate(_iter_document_drawings(doc)):
            embed, width_mm, height_mm, cropped = _drawing_fields(drawing)
            section_key = effective[section_index].get("key") if section_index < len(effective) else None
            where = f"正文第 {order + 1} 幅"
            media_name = None
            media_sha = None
            identity = None
            if not embed:
                errors.append(f"{where}缺少图片关系 ID（r:embed）")
            elif embed not in relationships:
                errors.append(f"{where}的关系 ID {embed} 不存在（关系 ID 错指）")
            else:
                relationship = relationships[embed]
                if relationship["external"]:
                    errors.append(f"{where}的关系 ID {embed} 指向外部目标 {relationship['target']}")
                elif not relationship["type"].endswith("/image"):
                    errors.append(f"{where}的关系 ID {embed} 不是图片关系")
                else:
                    media_name = _resolve_target(relationship["target"])
                    if not media_name.startswith("word/media/") or ".." in media_name:
                        errors.append(f"{where}的关系 ID {embed} 指向 word/media 之外：{media_name}")
                        media_name = None
                    elif media_name not in names:
                        errors.append(f"{where}的关系 ID {embed} 指向的媒体 {media_name} 不存在")
                        media_name = None
                    else:
                        blob = archive.read(media_name)
                        media_sha = hashlib.sha256(blob).hexdigest()
                        identity = _inspect_image(blob)
                        if "pixel_sha256" not in identity:
                            reason = identity.get("unmeasured_reason", "unknown")
                            unmeasured.append(f"{where}像素摘要未测：{reason}")
            if width_mm is None or height_mm is None:
                errors.append(f"{where}缺少有效的显示尺寸（wp:extent）")
            if cropped:
                errors.append(f"{where}在页内被裁剪（存在非零 a:srcRect）")
            spec_section = effective[section_index] if section_index < len(effective) else None
            if width_mm is not None and height_mm is not None:
                box = spec_section.get("figure_box_mm") if spec_section is not None else None
                if isinstance(box, list) and len(box) == 2:
                    limit_width, limit_height = float(box[0]), float(box[1])
                    limit_label = f"{limit_width:g}×{limit_height:g} mm 版心"
                else:
                    sections = doc.sections
                    limit_width, limit_height = _section_area_mm(sections[section_index]) if section_index < len(sections) else (0.0, 0.0)
                    limit_label = f"{limit_width:.2f}×{limit_height:.2f} mm 可用区"
                if limit_width > 0 and limit_height > 0 and (
                    width_mm > limit_width + EXTENT_TOLERANCE_MM or height_mm > limit_height + EXTENT_TOLERANCE_MM
                ):
                    errors.append(
                        f"{where}显示尺寸 {width_mm:.2f}×{height_mm:.2f} mm 超出{limit_label}（页内裁切）"
                    )
                if identity is not None and identity.get("aspect") is not None:
                    actual_aspect = height_mm / width_mm if width_mm > 0 else 0.0
                    expected_aspect = float(identity["aspect"])
                    if expected_aspect > 0 and abs(actual_aspect / expected_aspect - 1.0) > 0.02:
                        errors.append(
                            f"{where}显示尺寸宽高比 {actual_aspect:.4f} 与嵌入图片物理宽高比 {expected_aspect:.4f} 不一致（拉伸或裁切）"
                        )
            actual.append({
                "order": order,
                "section": section_key,
                "relationship_id": embed,
                "media": media_name,
                "media_sha256": media_sha,
                "width_mm": width_mm,
                "height_mm": height_mm,
                "image": identity,
                "cropped": cropped,
            })
            drawings_info.append({
                "order": order,
                "section": section_key,
                "relationship_id": embed,
                "media": media_name,
                "media_sha256": media_sha,
                "width_mm": width_mm,
                "height_mm": height_mm,
                **({"width_px": identity["width_px"]} if identity and "width_px" in identity else {}),
                **({"height_px": identity["height_px"]} if identity and "height_px" in identity else {}),
                **({"pixel_sha256": identity["pixel_sha256"]} if identity and "pixel_sha256" in identity else {}),
                "cropped": cropped,
            })
        _verify_figure_expectations(actual, effective, expectations, errors, unmeasured)
        _verify_figure_generic(actual, effective, expectations, errors)
    return {"drawings": drawings_info, "unmeasured": unmeasured}


def _verify_figure_expectations(
    actual: list[dict],
    effective: list[dict],
    expectations: dict | None,
    errors: list[str],
    unmeasured: list[str],
) -> None:
    """按成文期望逐幅核对图序、摘要指定、显示尺寸与内容身份。"""
    if expectations is None:
        if actual:
            unmeasured.append("未提供落版期望，未核对摘要图号、图序与显示尺寸漂移")
        return
    expected_drawings = expectations["drawings"]
    if len(actual) != len(expected_drawings):
        detail = "缺图" if len(actual) < len(expected_drawings) else "重图/多图"
        errors.append(f"成品正文附图 {len(actual)} 幅 ≠ 期望 {len(expected_drawings)} 幅（{detail}）")
    abstract_number = expectations.get("abstractFigureNumber")
    for index in range(min(len(actual), len(expected_drawings))):
        observed = actual[index]
        wanted = expected_drawings[index]
        if not isinstance(wanted, dict):
            continue
        figure_number = wanted.get("figureNumber")
        where = f"正文第 {index + 1} 幅（期望图{figure_number}）"
        role = wanted.get("role")
        if role == "abstract-view" and abstract_number is not None and figure_number != abstract_number:
            errors.append(f"{where}的落版期望与摘要附图号 {abstract_number} 不一致")
        wanted_section = wanted.get("section")
        if isinstance(wanted_section, str) and observed.get("section") is not None and observed["section"] != wanted_section:
            errors.append(f"{where}位于节 {observed['section']}，期望 {wanted_section}（摘要指定或节归属错误）")
        for expected_key, observed_key, label in (
            ("widthMm", "width_mm", "宽"),
            ("heightMm", "height_mm", "高"),
        ):
            expected_value = wanted.get(expected_key)
            actual_value = observed.get(observed_key)
            if isinstance(expected_value, (int, float)) and actual_value is not None:
                if abs(float(actual_value) - float(expected_value)) > EXTENT_TOLERANCE_MM:
                    errors.append(
                        f"{where}实际显示{label} {float(actual_value):.2f} mm 与期望 {float(expected_value):.2f} mm 不一致（实际尺寸漂移）"
                    )
        expected_sha = wanted.get("mediaSha256")
        if isinstance(expected_sha, str) and observed.get("media_sha256") is not None and observed["media_sha256"] != expected_sha:
            expected_image = wanted.get("image") or {}
            actual_identity = observed.get("image") or {}
            pixel_match = (
                isinstance(expected_image.get("pixelSha256"), str)
                and expected_image.get("pixelSha256") == actual_identity.get("pixel_sha256")
                and expected_image.get("widthPx", actual_identity.get("width_px"))
                == actual_identity.get("width_px")
                and expected_image.get("heightPx", actual_identity.get("height_px"))
                == actual_identity.get("height_px")
            )
            if not pixel_match:
                prefix = "摘要附图" if role == "abstract-view" else "附图"
                errors.append(
                    f"{where}（{prefix}）嵌入图 sha256 {observed['media_sha256']} 与期望 {expected_sha} 不一致（换图、调序或同名不同内容）"
                )


def _verify_figure_generic(
    actual: list[dict],
    effective: list[dict],
    expectations: dict | None,
    errors: list[str],
) -> None:
    """无期望时仍核对摘要附图来自说明书附图且主图不重复。"""
    if expectations is not None:
        return
    abstract_key = None
    figures_key = None
    for section in effective:
        if section.get("key") == "abstract_figure":
            abstract_key = "abstract_figure"
        if section.get("key") == "figures":
            figures_key = "figures"
    if abstract_key is not None and figures_key is not None:
        abstract_drawings = [entry for entry in actual if entry.get("section") == abstract_key]
        main_drawings = [entry for entry in actual if entry.get("section") == figures_key]
        main_hashes = {entry.get("media_sha256") for entry in main_drawings if entry.get("media_sha256")}
        if len(abstract_drawings) == 1:
            abstract_sha = abstract_drawings[0].get("media_sha256")
            if abstract_sha is not None and main_hashes and abstract_sha not in main_hashes:
                errors.append("摘要附图不在说明书附图中（摘要指定错误）")
    main_seen: set[str] = set()
    for entry in actual:
        if entry.get("section") != "figures":
            continue
        digest = entry.get("media_sha256")
        if not digest:
            continue
        if digest in main_seen:
            errors.append(f"说明书附图重复使用同一图片（重图）：{entry.get('media') or digest[:12]}")
        main_seen.add(digest)


def verify(
    spec: dict,
    docx_path: Path,
    template_path: Path | None = None,
    content_policy: dict | None = None,
    content_policy_digest: str = "",
    delivery_profile: str = "formal",
    expectations: dict | None = None,
) -> dict:
    """对成品 .docx 跑断言。

    Args:
        spec: 文书 spec，读取其 ``assertions`` 与 ``style``。
        docx_path: 待验收的 .docx 路径。
        template_path: 提供时额外核对成品体例与模板反解体例是否一致（模板漂移防线）。
        content_policy: 已解析的内容卫生策略；缺省读随包共享 JSON。
        content_policy_digest: 策略正文摘要。
        delivery_profile: ``formal`` 拒绝内部痕迹与正文占位，``review`` 只记录。

    Returns:
        ``errors`` 为断言失败列表（空即通过），``info`` 为实测摘要。
    """
    errors: list[str] = []
    d = Document(str(docx_path))
    a = spec["assertions"]
    style = spec["style"]
    body_text = "\n".join(_text(el) for el in _iter_paragraph_elements(d))

    # 无附图申请省略 optional 的「摘要附图」「说明书附图」两节：成品节数少于 spec
    # 声明的节数时，按「全部 optional 节都省略」核对；其他差额一律报错。
    optional = [sec for sec in spec["sections"] if sec.get("optional")]
    if len(d.sections) == len(spec["sections"]):
        effective = list(spec["sections"])
    elif len(d.sections) == len(spec["sections"]) - len(optional) and optional:
        effective = [sec for sec in spec["sections"] if not sec.get("optional")]
    else:
        effective = list(spec["sections"])
        errors.append(
            f"分节数 {len(d.sections)} 与 spec 声明 {len(spec['sections'])} 不符"
            f"（可选节 {len(optional)} 个：只能全部保留或全部省略）"
        )
    spec_to_effective = {id(sec): index for index, sec in enumerate(effective)}
    no_figures = len(d.sections) < len(spec["sections"])

    # spec 声明 specification_title 时，说明书第一行是"顶格"的名称行：按段核对缩进时要豁免它
    # （它显式写 0），并对它单独做三项断言（文本＝权1 主题名称／左右居中／其后空一行）。
    title_rule = spec.get("specification_title")
    title_sections: list[list] = []
    title_index = None
    title_element = None
    if title_rule is not None:
        title_sections = section_paragraphs(d)
        title_section = next(
            (sec for sec in spec["sections"]
             if sec["key"] == title_rule.get("section", "specification")),
            None,
        )
        title_index = None if title_section is None else spec_to_effective.get(id(title_section))
        if title_index is not None and title_index < len(title_sections):
            filled = [el for el in title_sections[title_index] if _text(el).strip()]
            title_element = filled[0] if filled else None

    # 顶格豁免**锚定在"居中"这一要求上**：只有"说明书节第一段 + 左右居中"才是《审查指南》
    # 一部一章 4.2 的名称行。否则（例如旧件的第一段恰是"技术领域"标题）不该把那条段落的缩进
    # 期望值改成 0 —— 那会给一份体例正常的旧件多报一条假的缩进错。
    title_exempt = False
    if title_element is not None:
        _pPr = title_element.find(qn("w:pPr"))
        _jc = _pPr.find(qn("w:jc")) if _pPr is not None else None
        title_exempt = _jc is not None and _jc.get(qn("w:val")) == "center"

    # ---- 体例：分节与页眉
    headers = []
    for s in d.sections:
        paras = s.header.paragraphs
        headers.append(paras[0].text.strip() if paras else "")
    expected_headers = [sec["header"] for sec in effective]
    if len(d.sections) != len(expected_headers):
        errors.append(f"分节数 {len(d.sections)} ≠ 期望 {len(expected_headers)}（可选节按实际内容取舍）")
    if headers != expected_headers:
        errors.append(f"各节页眉不匹配：{headers} ≠ {expected_headers}")

    # ---- 体例：页脚页码（spec 声明 page_numbers 时）
    footer_kinds = []
    if a.get("page_numbers"):
        odd_even = bool(getattr(d.settings, "odd_and_even_pages_header_footer", False))
        for i, section in enumerate(d.sections):
            kinds = [("default", "默认")]
            if section.different_first_page_header_footer:
                kinds.append(("first_page", "首页"))
            if odd_even:
                kinds.append(("even_page", "偶数页"))
            for kind, label in kinds:
                if not _footer_has_page(_effective_footer(section, kind, d.sections, i)):
                    errors.append(f"第 {i + 1} 节的{label}页脚缺少 PAGE 域")

    # ---- 体例：段落格式（含表格单元格）
    n_par = 0
    for el in _iter_paragraph_elements(d):
        p = Paragraph(el, d)
        if not p.text.strip():
            continue
        n_par += 1
        pf = p.paragraph_format
        if pf.line_spacing is not None and abs(pf.line_spacing - style["line_spacing"]) > 1e-6:
            errors.append(f"行距 {pf.line_spacing} ≠ {style['line_spacing']}：{p.text[:18]!r}")
        # 图片段与名称行都要求**显式零缩进**：居中内容带首行缩进会被渲染器整体右移一个
        # 缩进量（t63 受控 A/B 实测 24.00 pt）。期望值随段落性质变化，断言不放宽。
        has_drawing = bool(el.findall(".//" + qn("w:drawing")))
        expected_indent = (
            0.0 if has_drawing or (title_exempt and el is title_element)
            else style["first_line_indent"]
        )
        if pf.first_line_indent is not None and abs(pf.first_line_indent.pt - expected_indent) > 1e-6:
            errors.append(f"首行缩进 {pf.first_line_indent.pt}pt ≠ {expected_indent}：{p.text[:18]!r}")
        for r in p.runs:
            if r.font.size and round(r.font.size.pt, 2) not in a["max_sizes_pt"]:
                errors.append(f"字号 {r.font.size.pt}pt 不在 {a['max_sizes_pt']}：{p.text[:18]!r}")
            if a.get("forbid_colors") and r.font.color and r.font.color.rgb:
                if str(r.font.color.rgb) != "000000":
                    errors.append(f"非黑色文字 {r.font.color.rgb}（Word 内置标题体例？）：{p.text[:18]!r}")

    # ---- 内容：说明书五部分 / 权项 / 编号
    optional_headings = set(a.get("optional_spec_headings", [])) if no_figures else set()
    for h in a["spec_headings"]:
        if h in optional_headings:
            continue
        if not re.search(rf"^\s*{re.escape(h)}\s*$", body_text, re.M):
            errors.append(f"说明书缺法定部分标题：{h}")

    claims = re.findall(a["claim_pattern"], body_text, re.M)
    if not claims:
        errors.append("未识别到任何权利要求项")

    numbers = [int(x) for x in re.findall(a["numbering_pattern"], body_text, re.M)]
    # 连续性断言只在 **spec 确实声明了段落编号** 时有主体：spec 的 numbering 政策与
    # assertions.continuity 是同一体例决定的两处声明，后者按前者生效 —— 既避免"声明不编号却
    # 仍要求编号"的自相矛盾，也避免这条断言被静默关掉（声明编号时行为与改动前逐字相同）。
    expects_numbering = any(
        sec.get("numbering") == "paragraph"
        for sec in spec["sections"] if sec.get("kind") in ("text", "mixed")
    )
    if a.get("continuity") and expects_numbering:
        if not numbers:
            errors.append("说明书中没有任何 [NNNN] 段落编号")
        elif numbers != list(range(1, len(numbers) + 1)):
            errors.append(f"段落编号不连续（共 {len(numbers)} 条）")

    # ---- 内容：说明书名称（spec 声明 specification_title 时）
    if title_rule is not None:
        seed = next(
            (line for line in body_text.splitlines() if re.match(r"^\s*1[.、]\s*", line)),
            None,
        )
        expected = None
        if seed is None:
            errors.append(
                "spec 声明了 specification_title，但成品里找不到权利要求 1 的正文，无法核对说明书名称"
            )
        else:
            found = re.search(title_rule["pattern"], seed)
            if found is None:
                errors.append(
                    f"说明书名称规则 {title_rule['pattern']!r} 在权利要求 1 {seed[:24]!r} 上不匹配"
                )
            else:
                expected = found.group(1).strip()
        if title_element is None:
            errors.append("成品里找不到说明书名称行（spec 声明的节没有正文段）")
        else:
            text = _text(title_element).strip()
            if expected is not None and text != expected:
                errors.append(f"说明书第一行 {text!r} ≠ 权利要求 1 的主题名称 {expected!r}")
            pPr = title_element.find(qn("w:pPr"))
            jc = pPr.find(qn("w:jc")) if pPr is not None else None
            jc_val = jc.get(qn("w:val")) if jc is not None else None
            if jc_val != "center":
                errors.append(f"说明书名称未左右居中（w:jc={jc_val}）：{text[:18]!r}")
            ind = pPr.find(qn("w:ind")) if pPr is not None else None
            ind_val = ind.get(qn("w:firstLine")) if ind is not None else None
            if ind_val != "0":
                errors.append(
                    f"说明书名称段未显式写零首行缩进（模板 Normal 自带 560 twips）：{text[:18]!r}"
                )
            assert title_index is not None
            block = title_sections[title_index]
            pos = block.index(title_element)
            following = block[pos + 1] if pos + 1 < len(block) else None
            if following is None or _text(following).strip():
                errors.append(f"说明书名称与正文之间未空一行：{text[:18]!r}")

    # ---- 内容卫生（共享版本化策略）
    if content_policy is None:
        content_policy, content_policy_digest = _load_policy(None, None)
    hygiene = _scan_hygiene(body_text, content_policy)
    if delivery_profile == "formal":
        for term in hygiene["internalTraces"]:
            errors.append(f"内部痕迹未清除：{term!r}")
        for term in hygiene["bodyPlaceholders"]:
            errors.append(f"正文占位未清除：{term!r}")

    # ---- 结构归属
    layout = section_layout(d)
    for i, sec in enumerate(effective):
        if i >= len(layout):
            break
        paragraphs, figures = layout[i]
        if paragraphs == 0 and figures == 0:
            errors.append(f"节 {sec['key']} 未承载任何内容（段落 0，图片 0）")

    # ---- 附图：每图一页、摘要附图恰一张、图号文字与图序一致
    figure_breaks = 0
    figure_captions: list[int] = []
    if len(d.inline_shapes) != sum(entry[1] for entry in layout):
        errors.append(
            f"图片总数 {len(d.inline_shapes)} 与各节归属合计 {sum(entry[1] for entry in layout)} 不一致"
        )
    all_sections = section_paragraphs(d)
    for i, sec in enumerate(effective):
        if sec["key"] != "figures" or i >= len(layout):
            continue
        count = layout[i][1]
        section_elements = all_sections[i] if i < len(all_sections) else []
        figure_breaks = sum(
            1 for el in section_elements
            for br in el.findall(".//" + qn("w:br"))
            if br.get(qn("w:type")) == "page"
        )
        if count > 0 and figure_breaks != count - 1:
            errors.append(
                f"说明书附图每图一页：{count} 张图之间有 {figure_breaks} 个分页符，应为 {count - 1} 个"
            )
        seen_captions: set[int] = set()
        previous_figure = False
        images_seen = 0
        for el in section_elements:
            has_drawing = bool(el.findall(".//" + qn("w:drawing")))
            text = _text(el).strip()
            if has_drawing:
                images_seen += 1
                previous_figure = True
                continue
            page_break = any(
                br.get(qn("w:type")) == "page"
                for br in el.findall(".//" + qn("w:br"))
            )
            if not text:
                if page_break:
                    previous_figure = False
                continue
            found = re.match(r"^\s*图\s*(\d+)\s*$", text)
            if found:
                number = int(found.group(1))
                if number in seen_captions:
                    errors.append(f"文档图号重复：图{number}")
                if not previous_figure:
                    errors.append(f"文档图号「{text}」未紧随对应附图：图号应位于该图正下方")
                if number != images_seen:
                    errors.append(f"文档图号「{text}」与图序不一致：此前已有 {images_seen} 幅图片")
                seen_captions.add(number)
                figure_captions.append(number)
                previous_figure = False
            else:
                if re.match(r"^\s*图\s*\d+\s*[A-Za-z](?:\s*/\s*[A-Za-z0-9]+)*\s*$", text):
                    errors.append(f"文档图号无法识别为整数图号：{text!r}（图1A/1B 不得静默改号）")
                previous_figure = False
        if figure_captions and (
            len(figure_captions) != count or figure_captions != list(range(1, count + 1))
        ):
            errors.append(f"图号文字与图序不一致：{figure_captions}")
    if not no_figures:
        abstract_index = next((i for i, sec in enumerate(effective) if sec["key"] == "abstract_figure"), None)
        if abstract_index is not None and abstract_index < len(layout) and layout[abstract_index][1] != 1:
            errors.append(f"摘要附图节应恰有 1 张图，实测 {layout[abstract_index][1]} 张")

    # ---- 成品附图：关系、顺序、尺寸、摘要指定与内容一致性
    document_figures = _verify_document_figures(docx_path, d, effective, expectations, errors)

    info = {
        "sections": len(d.sections),
        "headers": headers,
        "specification_title": None if title_element is None else _text(title_element).strip(),
        "numbering_expected": expects_numbering,
        "paragraphs": n_par,
        "claims": len(claims),
        "numbering": f"1..{len(numbers)}" if numbers else "无",
        "tables": len(d.tables),
        "figures": len(d.inline_shapes),
        "layout": {sec["key"]: {"paragraphs": v[0], "figures": v[1]}
                   for i, (sec, v) in enumerate(zip(effective, layout))},
        "template": None,
        "content_hygiene": {
            "delivery_profile": delivery_profile,
            "policy_digest": content_policy_digest,
            **hygiene,
        },
        "engine_version": _engine_version(),
        "unmeasured": document_figures["unmeasured"],
        "document_figures": document_figures["drawings"],
    }

    # ---- 模板体例未漂移（可选）
    if template_path is not None:
        derived = template_style(template_path)
        info["template"] = {"sections": derived["section_count"],
                            "sizes_pt": derived["sizes_pt"],
                            "line_spacings": derived["line_spacings"]}
        if derived["section_count"] != a["section_count"]:
            errors.append(f"模板分节数 {derived['section_count']} ≠ spec 声明 {a['section_count']}")
        if style["size_pt"] != derived["size_pt"]:
            errors.append(f"spec 字号 {style['size_pt']}pt ≠ 模板字号 {derived['size_pt']}pt")
        if style["line_spacing"] != derived["line_spacing"]:
            errors.append(f"spec 行距 {style['line_spacing']} ≠ 模板行距 {derived['line_spacing']}")

    return {"passed": not errors, "errors": errors, "info": info}


def main(argv=None):
    ap = argparse.ArgumentParser(description="申请文件成品验收")
    ap.add_argument("--spec", required=True, type=Path)
    ap.add_argument("--docx", required=True, type=Path)
    ap.add_argument("--template", type=Path)
    ap.add_argument("--content-policy", type=Path)
    ap.add_argument("--content-policy-sha256")
    ap.add_argument("--delivery-profile", choices=("review", "formal"), default="formal")
    ap.add_argument("--expectations", type=Path)
    args = ap.parse_args(argv)

    spec = json.loads(args.spec.read_text(encoding="utf-8"))
    policy, digest = _load_policy(args.content_policy, args.content_policy_sha256)
    expectations = _load_expectations(args.expectations)
    result = verify(spec, args.docx, args.template, policy, digest, args.delivery_profile, expectations)
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result["passed"] else 1


if __name__ == "__main__":
    sys.exit(main())
