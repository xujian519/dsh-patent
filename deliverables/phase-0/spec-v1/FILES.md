# 案件格式 v1 规范文件

状态：阶段 0 草案，尚未作为已发布包格式冻结。

- case-format-v1.schema.json：公共记录外层和九类公共记录的 JSON Schema 2020-12 草案。
- operation-intent.schema.json：只保存在设备级数据根的操作意图 Schema 草案。
- error-codes.json：稳定公共错误类别。
- canonical-json-vectors.json：规范 JSON 排序、数值和转义黄金向量。
- validate-spec.py：不依赖第三方包的内部一致性检查；核对 Schema 内部引用、allOf 分支的 unevaluatedProperties 放置、错误码唯一性和黄金向量摘要，不能替代正式记录校验器。

运行：

~~~text
python3 deliverables/phase-0/spec-v1/validate-spec.py
~~~
