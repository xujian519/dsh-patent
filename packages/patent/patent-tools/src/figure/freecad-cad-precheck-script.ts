/**
 * FreeCAD CAD 几何预检脚本构建器。
 *
 * 脚本对宿主已物化的导出模型逐个执行 `Part.read`，只回传可观察的几何事实与
 * 文件摘要；是否通过由宿主准入规则判定。模型路径来自宿主临时目录，不能由模型
 * 请求任意指定。
 * @module @deepseek-ai/dsh-patent-tools/figure/freecad-cad-precheck-script
 */

/** 预检脚本写出的机器可读结果文件名。 */
export const CAD_PRECHECK_FILENAME = 'cad-precheck.json'

/** 预检算法版本；结果与准入报告都记录它。 */
export const CAD_PRECHECK_ALGORITHM_VERSION = 1

/** 预检算法身份。 */
export const CAD_PRECHECK_ALGORITHM_NAME = 'freecad-cad-precheck'

type ScriptModel = {
  readonly index: number
  readonly path: string
}

type ScriptPayload = {
  readonly outputFilename: string
  readonly algorithmName: string
  readonly algorithmVersion: number
  readonly models: readonly ScriptModel[]
}

/**
 * 构建自包含的 FreeCAD 几何预检脚本。
 * @param models - 工作目录内的模型绝对路径与稳定下标。
 * @param algorithmVersion - 本次宿主规则绑定的算法版本。
 * @returns 可交给 freecadcmd 执行的 Python 源码。
 */
export function buildCadPrecheckScript(
  models: readonly ScriptModel[],
  algorithmVersion: number = CAD_PRECHECK_ALGORITHM_VERSION,
): string {
  const payload: ScriptPayload = {
    outputFilename: CAD_PRECHECK_FILENAME,
    algorithmName: CAD_PRECHECK_ALGORITHM_NAME,
    algorithmVersion,
    models: models.map(model => ({ index: model.index, path: model.path })),
  }
  const payloadLiteral = JSON.stringify(JSON.stringify(payload))
  return PYTHON_TEMPLATE.replace('__PAYLOAD_LITERAL__', () => payloadLiteral)
}

const PYTHON_TEMPLATE = String.raw`import hashlib
import json
import math
import os
import time

import FreeCAD
import Part


PARAMS = json.loads(__PAYLOAD_LITERAL__)


def finite(value):
    number = float(value)
    return number if math.isfinite(number) else None


def file_sha256(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        while True:
            block = handle.read(1024 * 1024)
            if not block:
                break
            digest.update(block)
    return digest.hexdigest()


def closed_shell(shape):
    shells = list(shape.Shells)
    if not shells:
        return False
    try:
        return all(bool(shell.isClosed()) for shell in shells)
    except BaseException:
        return False


def manifold_edges(shape):
    faces = list(shape.Faces)
    edges = list(shape.Edges)
    if not faces or not edges:
        return False
    try:
        if not bool(shape.isValid()):
            return False
        for edge in edges:
            adjacent = len(shape.ancestorsOfType(edge, Part.Face))
            # OCCT represents a cylindrical seam as one face adjacent to one edge.
            # Counts above two are non-manifold; the separate closed-shell check
            # distinguishes open boundary edges from legitimate seams.
            if adjacent < 1 or adjacent > 2:
                return False
        return True
    except BaseException:
        return False


def read_freecad_version():
    try:
        parts = [str(item) for item in FreeCAD.Version()[:3]]
        return ".".join(parts)
    except BaseException:
        return "unknown"


def inspect_model(model):
    started = time.perf_counter()
    path = model["path"]
    result = {
        "index": model["index"],
        "sha256": file_sha256(path),
        "shapeNull": True,
        "isValid": False,
        "faces": 0,
        "edges": 0,
        "closedShell": False,
        "manifold": False,
        "volumeMm3": None,
        "boundingBoxMm": None,
        "durationMs": 0.0,
    }
    try:
        shape = Part.read(path)
        if bool(shape.isNull()):
            result["error"] = "Part.read returned a null shape"
        else:
            bounds = shape.BoundBox
            result.update({
                "shapeNull": False,
                "isValid": bool(shape.isValid()),
                "faces": len(shape.Faces),
                "edges": len(shape.Edges),
                "closedShell": closed_shell(shape),
                "manifold": manifold_edges(shape),
                "volumeMm3": finite(shape.Volume),
                "boundingBoxMm": [
                    finite(bounds.XLength),
                    finite(bounds.YLength),
                    finite(bounds.ZLength),
                ],
            })
    except BaseException as error:
        result["error"] = str(error) or error.__class__.__name__
    result["durationMs"] = max(0.0, (time.perf_counter() - started) * 1000.0)
    return result


started = time.perf_counter()
models = [inspect_model(model) for model in PARAMS["models"]]
report = {
    "schemaVersion": 1,
    "algorithm": {
        "name": PARAMS["algorithmName"],
        "version": PARAMS["algorithmVersion"],
    },
    "freecadVersion": read_freecad_version(),
    "durationMs": max(0.0, (time.perf_counter() - started) * 1000.0),
    "models": models,
}
output_path = os.path.join(os.getcwd(), PARAMS["outputFilename"])
temporary_path = output_path + ".tmp"
with open(temporary_path, "w", encoding="utf-8") as handle:
    json.dump(report, handle, ensure_ascii=False, allow_nan=False, sort_keys=True)
os.replace(temporary_path, output_path)
`
