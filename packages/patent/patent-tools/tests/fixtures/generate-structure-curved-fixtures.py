"""生成结构线稿真实渲染测试用的圆角/样条 STEP fixture。

用法：freecadcmd generate-structure-curved-fixtures.py
- structure-fillet.step：40×24×10 底板四立边 3 mm 圆角（GeomCircle 曲线边）。
- structure-spline.step：闭合 BSpline 轮廓拉伸 10 mm（GeomBSplineCurve 曲线边）。
"""

import os
import FreeCAD as App
import Part

HERE = os.path.dirname(os.path.abspath(__file__))

# Filleted box: rounded vertical edges produce visible circular curve paths.
box = Part.makeBox(40, 24, 10, App.Vector(-20, -12, 0))
vertical = []
for edge in box.Edges:
    p = edge.Vertexes[0].Point
    q = edge.Vertexes[-1].Point
    if abs(p.x - q.x) < 1e-6 and abs(p.y - q.y) < 1e-6 and abs(p.z - q.z) > 1:
        vertical.append(edge)
fillet = box.makeFillet(3.0, vertical)
fillet.exportStep(os.path.join(HERE, "structure-fillet.step"))
print("FILLET_SOLIDS", len(fillet.Solids), "EDGES", len(fillet.Edges), "FACES", len(fillet.Faces))

# Spline prism: closed periodic BSpline profile extruded in z.
points = [App.Vector(0, 0, 0), App.Vector(10, 6, 0), App.Vector(20, 0, 0), App.Vector(10, -6, 0)]
curve = Part.BSplineCurve()
curve.interpolate(points, PeriodicFlag=True)
spline = Part.Face(Part.Wire([curve.toShape()])).extrude(App.Vector(0, 0, 10))
spline.exportStep(os.path.join(HERE, "structure-spline.step"))
print("SPLINE_SOLIDS", len(spline.Solids), "EDGES", len(spline.Edges), "FACES", len(spline.Faces))
