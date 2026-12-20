"""生成 P1 圆柱识别真实渲染测试用的 STEP 夹具。

用法：freecadcmd generate-structure-cylinder-fixtures.py

产出：
- structure-sleeve.step：空心套筒（外 r8 h20 立方圆柱，内 r4 通孔）
- structure-counterbore.step：50×30×10 板 + 沉头孔（大径 r6 深 5，小径 r3 通孔）
- structure-stepped-shaft.step：台阶轴（r6 h20 + r3 h20 同轴叠放）
- structure-blind-cup.step：杯形盲孔件（外 r10 h16，内 r6 深 10 盲孔）
- structure-closed-cavity.step：40×30×30 实体内部封闭圆柱腔（r5 h10）
- structure-tilted-cylinder.step：绕 Y 轴倾斜 45° 的 r4 h20 圆柱
"""

import os

import FreeCAD as App
import Part

HERE = os.path.dirname(os.path.abspath(__file__))


def export(name, shape):
    output = os.path.join(HERE, name)
    shape.exportStep(output)
    check = Part.read(output)
    print("FIXTURE", name, "SOLIDS", len(check.Solids), "VOLUME", round(check.Volume, 3))


sleeve = Part.makeCylinder(8, 20, App.Vector(0, 0, 0)).cut(
    Part.makeCylinder(4, 20, App.Vector(0, 0, 0))
).removeSplitter()
export("structure-sleeve.step", sleeve)

plate = Part.makeBox(50, 30, 10, App.Vector(-25, -15, 0))
plate = plate.cut(Part.makeCylinder(6, 5, App.Vector(0, 0, 5)))
plate = plate.cut(Part.makeCylinder(3, 10, App.Vector(0, 0, 0))).removeSplitter()
export("structure-counterbore.step", plate)

shaft = Part.makeCylinder(6, 20, App.Vector(0, 0, 0)).fuse(
    Part.makeCylinder(3, 20, App.Vector(0, 0, 20))
).removeSplitter()
export("structure-stepped-shaft.step", shaft)

cup = Part.makeCylinder(10, 16, App.Vector(0, 0, 0)).cut(
    Part.makeCylinder(6, 10, App.Vector(0, 0, 6))
).removeSplitter()
export("structure-blind-cup.step", cup)

block = Part.makeBox(40, 30, 30, App.Vector(-20, -15, 0))
block = block.cut(Part.makeCylinder(5, 10, App.Vector(0, 0, 10))).removeSplitter()
export("structure-closed-cavity.step", block)

tilted = Part.makeCylinder(4, 20, App.Vector(0, 0, -10)).rotate(App.Vector(0, 0, 0), App.Vector(0, 1, 0), 45)
tilted = tilted.removeSplitter()
export("structure-tilted-cylinder.step", tilted)
