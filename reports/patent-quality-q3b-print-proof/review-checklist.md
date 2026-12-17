# Q3b 打印样张评审记录表

- 打印日期：
- 打印设备 / 纸张：
- 实际打印缩放：100%（校验条量测：____ mm）
- 评审人：

| 样本 | 预期状态 | 可辨性（可辨/勉强/不可辨） | 备注 |
|---|---|---|---|
| `below-1.0` | below-minimum（0.8571 mm） |  |  |
| `at-1.0` | ok（1 mm） |  |  |
| `band-1.0-to-1.5` | ok（1.3333 mm） |  |  |
| `at-1.5` | ok（1.5 mm） |  |  |
| `above-1.5` | ok（1.619 mm） |  |  |
| `scaled-text-at-1.0` | ok（1 mm） |  |  |
| `wide-page-297x420` | ok（1.2121 mm） |  |  |
| `rotated-text` | ok（1.2 mm） |  |  |
| `outlined-with-metadata` | ok（1 mm） |  |  |
| `outlined-no-metadata` | not-measured（未量测 mm） |  |  |
| `raster-72dpi` | not-measured（未量测 mm） |  |  |
| `raster-150dpi` | not-measured（未量测 mm） |  |  |
| `real-03-fig1` | ok（1.1429 mm） |  |  |
| `real-03-fig2` | below-minimum（0.8571 mm） |  |  |
| `real-03-fig3` | below-minimum（0.8571 mm） |  |  |
| `real-hongjiang-fig1` | ok（1.0269 mm） |  |  |
| `real-um005-fig1` | not-measured（未量测 mm） |  |  |

## 结论

- 1.0 mm 阈值是否合适：
- 1.0–1.5 mm 提示带是否需要调整：
- 路径轮廓 + 元数据（`outlined-with-metadata`）是否可作为可量测来源：
- 路径轮廓无元数据 / 位图（`not-measured`）是否应保持 formal 拒绝：
- 其他意见：
