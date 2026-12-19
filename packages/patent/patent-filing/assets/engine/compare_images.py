#!/usr/bin/env python3
"""比较本系统参考位图与官方转换件中的图片，输出 JSON 结论。

用法::

    python3 compare_images.py --reference ref.png --candidate official.jpg \\
        --mean-max 2.0 --fraction-max 0.005

官方 WORD 转 XML 编辑器会把 DOCX 中的图片转换为 300 dpi JPG；重编码会引入
压缩误差，因此按同一像素尺寸（或等比缩放后）的 RGB 平均绝对差与显著差异像素
比例判定，而不是比较文件字节。缺 Pillow、无法解码或比例不一致时返回
``unmeasured``/``different``，绝不把未知差异判为相同。
"""

from __future__ import annotations

import argparse
import json
import sys

try:
    from PIL import Image, ImageChops, ImageStat
except ImportError:  # pragma: no cover - 随包运行时包含 Pillow
    Image = None
    ImageChops = None
    ImageStat = None


def _flatten(path: str):
    image = Image.open(path).convert("RGBA")
    background = Image.new("RGBA", image.size, (255, 255, 255, 255))
    return Image.alpha_composite(background, image).convert("RGB")


def compare(reference_path: str, candidate_path: str, mean_max: float, fraction_max: float) -> dict:
    if Image is None:
        return {"status": "unmeasured", "reason": "pillow-missing"}
    try:
        reference = _flatten(reference_path)
        candidate = _flatten(candidate_path)
    except Exception as exc:  # noqa: BLE001 - 解码失败必须转成可报告结论
        return {"status": "unmeasured", "reason": f"image-decode-failed: {exc}"}
    if reference.size != candidate.size:
        reference_ratio = reference.width / reference.height
        candidate_ratio = candidate.width / candidate.height
        if abs(reference_ratio - candidate_ratio) / max(reference_ratio, candidate_ratio) > 0.02:
            return {
                "status": "different",
                "reason": f"aspect-ratio-mismatch: {reference.size} vs {candidate.size}",
            }
        candidate = candidate.resize(reference.size, Image.Resampling.LANCZOS)
    diff = ImageChops.difference(reference, candidate)
    total = reference.width * reference.height
    if total == 0:
        return {"status": "different", "reason": "empty-image"}
    mean = sum(ImageStat.Stat(diff).mean) / 3
    histogram = diff.convert("L").histogram()
    changed = sum(histogram[33:])
    fraction = changed / total
    metrics = {
        "referenceSize": list(reference.size),
        "meanAbsDiff": round(mean, 4),
        "changedPixelFraction": round(fraction, 6),
    }
    if mean <= mean_max and fraction <= fraction_max:
        return {"status": "same", "reason": f"meanAbsDiff={metrics['meanAbsDiff']}", **metrics}
    return {
        "status": "different",
        "reason": f"meanAbsDiff={metrics['meanAbsDiff']} changedPixelFraction={metrics['changedPixelFraction']}",
        **metrics,
    }


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--reference", required=True)
    parser.add_argument("--candidate", required=True)
    parser.add_argument("--mean-max", type=float, default=2.0)
    parser.add_argument("--fraction-max", type=float, default=0.005)
    args = parser.parse_args(argv)
    result = compare(args.reference, args.candidate, args.mean_max, args.fraction_max)
    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
