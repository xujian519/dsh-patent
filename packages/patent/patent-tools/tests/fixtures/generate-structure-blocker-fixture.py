"""生成装配遮挡与消隐测试用的第三个 STEP fixture（签入产物见同目录 .step）。

用法：freecadcmd generate-structure-blocker-fixture.py

产出一个确定性的挡块（box 20×6×10 mm，x∈[-10,10]、y∈[-20,-14]、z∈[0,10]），
导出为 structure-blocker.step。它位于 structure-bracket.step 底板前侧（y=-12）
之外 2 mm，专用于验证 front 视图的射线消隐、锚点遮挡与装配体逐零件边归属。
"""

import os

import FreeCAD as App
import Part

HERE = os.path.dirname(os.path.abspath(__file__))
OUTPUT = os.path.join(HERE, "structure-blocker.step")

shape = Part.makeBox(20, 6, 10, App.Vector(-10, -20, 0))

shape.exportStep(OUTPUT)

check = Part.read(OUTPUT)
print("FIXTURE_SOLIDS", len(check.Solids))
print("FIXTURE_VOLUME", round(check.Volume, 3))
print("FIXTURE_PATH", OUTPUT)
