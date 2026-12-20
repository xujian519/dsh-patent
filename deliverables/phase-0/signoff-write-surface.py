#!/usr/bin/env python3
import json
import re
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PATTERNS = {
    'write': re.compile(r'writeFile\(|writeFileAtomic\(|appendFile\(|rename\(|publishCurrentPointer|putContentAddressed|putArtifact\(|createArtifactStore\('),
    'model': re.compile(r'@deepseek-ai/dsh-llm|ctx\.llm|llm\.stream|model\.stream|completeText|generateText'),
    'network': re.compile(r'fetch\(|node:http|node:https|undici|ctx\.subprocess|child_process'),
    'indirectWrite': re.compile(r'\b(?:JsonFileStore|JsonFileWorkflowRunStore|JsonFileFlexiblePlanStore|JsonFileCheckpointStore|writeRunArtifacts|writeFigureAcceptanceFile|appendFigureAcceptanceVersion|putApprovalReceipt)\b'),
}


def classify(path: str):
    if path in {
        'packages/patent/patent-core/src/graph/checkpoint.ts',
        'packages/patent/patent-workflow/src/flexible-plan-store.ts',
        'packages/patent/patent-workflow/src/workflow-store.ts',
    }:
        return ('workflow-state', 'adapter-or-deny', 'T2-3', '受管工作流状态与检查点不能直接写旧目录，由公共记录适配或拒绝')
    if path == 'packages/patent/patent-tools/src/tool/patent-flexible-plan.ts':
        return ('workflow-output', 'adapter-or-deny', 'T2-3', '灵活计划工具通过同一工作流收据和制品适配写入')
    if path in {
        'packages/patent/patent-core/src/index.ts',
        'packages/patent/patent-core/src/graph/index.ts',
        'packages/patent/patent-data/src/index.ts',
    }:
        return ('support-reexport', 'no-default-write', 'none', '只再导出基础存储接口，写入目标由调用方分类')
    if path == 'packages/patent/patent-core/src/workflow/types.ts':
        return ('type-declaration', 'no-runtime-write', 'none', '只声明工作流状态类型，不执行文件写入')
    if path.startswith('packages/patent/patent-workflow/src/artifacts/'):
        return ('case-artifact', 'adapter', 'T1C-2/T2-3', '受管制品适配器接管写入，旧 artifacts 索引仅作兼容读取')
    if path == 'packages/patent/patent-workbench/src/revision-writer.ts':
        return ('figure-publication', 'adapter', 'T1F-2', '专业逻辑保留，受管模式只生成候选并由公共层提交')
    if path in {
        'packages/patent/patent-tools/src/figure/acceptance.ts',
        'packages/patent/patent-tools/src/figure/capabilities.ts',
        'packages/patent/patent-tools/src/figure/pdir/artifact-build.ts',
        'packages/patent/patent-tools/src/figure/pdir/index.ts',
        'packages/patent/patent-tools/src/figure/pdir/source-store.ts',
        'packages/patent/patent-tools/src/tool/record-figure-review.ts',
        'packages/patent/patent-tools/src/tool/verify-patent-figure.ts',
    }:
        return ('figure-evidence', 'adapter', 'T1C-2/T1F-2', '图面证据经受管端口登记，不写旧索引')
    if path == 'packages/patent/patent-tools/src/tool/patent-workflow-run.ts':
        return ('workflow-output', 'adapter', 'T2-3', '受管运行结果和审核收据经操作上下文提交')
    if path == 'packages/patent/patent-tools/src/tool/internal/workflow-helpers.ts':
        return ('workflow-runtime', 'adapter-or-deny', 'T2-3', '移除独立案卷根解析，受管模式由适配器提供路径和制品接口')
    if path == 'packages/patent/patent-tools/src/tool/matter-log-append.ts':
        return ('case-log', 'adapter', 'T2-4', '改为写不可变事件后重建派生日志视图')
    if path.startswith('packages/patent/patent-filing/src/filing/') or path == 'packages/patent/patent-filing/src/index.ts':
        return ('formal-document-output', 'adapter', 'T2-1/T2-2', '拆分专业成文与发布，受管模式只写暂存')
    if path.startswith('packages/patent/patent-document/src/'):
        return ('document-render-output', 'adapter-or-deny', 'T2-4', '受管门禁与输出适配未完成前拒绝直接发布')
    if path in {
        'packages/patent/patent-teams/src/mailbox.ts',
        'packages/patent/patent-teams/src/team-lock.ts',
    }:
        return ('entry-local-state', 'not-case-content', 'none', '团队邮箱、租约和锁属于运行状态，不进入案件包')
    if path == 'packages/patent/patent-core/src/persist-utils.ts':
        return ('support-utility', 'no-default-write', 'none', '自身不决定目标；每个调用方必须分别纳入清单')
    if path in {
        'packages/patent/patent-tools/src/tool/patent-pdf-download.ts',
        'packages/patent/patent-tools/src/tool/patent-pdf-download-transfer.ts',
        'packages/patent/tool-literature/src/tool/paper-download.ts',
    }:
        return ('external-input', 'deny-until-adapter', 'T5-2', '需操作上下文、网络限制和正式导入后才能写案件')
    if path.startswith('packages/patent/patent-tools/src/figure/') or path.startswith('packages/patent/patent-tools/src/tool/'):
        if path.endswith(('generate-patent-figure.ts','assemble-patent-figures.ts','add-patent-figure-references.ts','figure-delivery.ts','figure-panels.ts','figure-render-plan.ts','figure-submission.ts','structure-render.ts')):
            return ('figure-generation', 'deny-until-adapter', 'T5-2', '专业生成可复用，但受管输出适配前不得直接写正式目录')
    if path in {'packages/patent/patent-core/src/model-port.ts','packages/patent/patent-core/src/types.ts','packages/patent/patent-workflow/src/types.ts'}:
        return ('model-api', 'guard', 'T1C-3', '模型请求必须在终端准入核对案件来源与限制')
    if path.startswith('packages/patent/patent-teams/src/'):
        return ('team-runtime', 'guard-and-local-state', 'T1C-3/T5-2', '团队运行状态留本机，模型或外部调用经过统一限制')
    if path in {
        'packages/patent/patent-tools/src/figure/image-capability.ts',
        'packages/patent/patent-tools/src/tool/analyze-patent-figure.ts',
        'packages/patent/patent-tools/src/tool/claim-chart-build.ts',
        'packages/patent/patent-tools/src/tool/internal/approval-gate.ts',
        'packages/patent/patent-tools/src/tool/triz-contradiction-analysis.ts',
        'packages/patent/patent-tools/src/wiring.ts',
        'packages/patent/patent-rule/src/index.ts',
    }:
        return ('model-tool', 'guard', 'T1C-3', '模型调用或重试经过 llm/request-admission，工具执行检查调用上下文')
    if path.startswith('packages/patent/patent-tools/src/figure/'):
        return ('figure-render-temp', 'staging-only', 'T1C-2/T5-2', '渲染中间结果只能写操作暂存或宿主缓存')
    if path.startswith('packages/patent/patent-data/src/') or path.startswith('packages/patent/patent-law/src/') or path.startswith('packages/patent/tool-literature/src/runtime/'):
        return ('retrieval-or-external', 'guard', 'T1C-3/T5-2', '外部检索、下载或子进程调用核对用途与网络限制')
    if path in {
        'packages/patent/patent-core/src/network-fetch.ts',
        'packages/patent/patent-tools/src/tool/evaluate-evidence.ts',
        'packages/patent/patent-tools/src/tool/workbench-link-patent-case.ts',
    }:
        return ('network-or-loopback', 'guard-or-local-state', 'T1C-3/T5-2', '外部网络受案件限制；本机工作台桥接只写任务投影')
    raise KeyError(path)


def main() -> int:
    paths = {}
    for path in sorted((ROOT / 'packages/patent').rglob('*.ts')):
        if '/tests/' in str(path) or '/lib/' in str(path):
            continue
        text = path.read_text(errors='replace')
        surfaces = [name for name, pattern in PATTERNS.items() if pattern.search(text)]
        if surfaces:
            paths[path.relative_to(ROOT).as_posix()] = surfaces
    entries = []
    failures = []
    for relative, surfaces in paths.items():
        try:
            target, disposition, stage, note = classify(relative)
        except KeyError:
            failures.append('unclassified: ' + relative)
            continue
        entries.append({
            'path': relative,
            'surfaces': surfaces,
            'target': target,
            'managedDisposition': disposition,
            'stage': stage,
            'note': note,
        })
    entries.extend([
        {
            'path': 'packages/fs/tool-fs',
            'surfaces': ['write'],
            'target': 'generic-filesystem-tools',
            'managedDisposition': 'guard',
            'stage': 'T1C-3',
            'note': '案件包内部路径拒绝；日常文件写只形成外部变更',
        },
        {
            'path': 'packages/web/web-fetch-http',
            'surfaces': ['network'],
            'target': 'generic-network-tools',
            'managedDisposition': 'guard',
            'stage': 'T1C-3',
            'note': '携带受管案件材料时在调用前核对模型与网络限制',
        },
        {
            'path': 'packages/bundle/web-app/presets/patent.patch.yml',
            'surfaces': ['delivery-gate'],
            'target': 'official-mode-gate',
            'managedDisposition': 'adapter',
            'stage': 'T2-4',
            'note': '受管门禁改查操作、输入摘要和持久校验，保留 legacy 分支',
        },
    ])
    summary = {
        'files': len(entries),
        'bySurface': dict(sorted(Counter(surface for item in entries for surface in item['surfaces']).items())),
        'byDisposition': dict(sorted(Counter(item['managedDisposition'] for item in entries).items())),
        'byStage': dict(sorted(Counter(item['stage'] for item in entries).items())),
    }
    result = {
        'schemaVersion': 1,
        'root': 'packages/patent and named host integrations',
        'summary': summary,
        'entries': entries,
        'passed': not failures,
        'failures': failures,
    }
    print(json.dumps(result, ensure_ascii=False, indent=2, sort_keys=True))
    return 0 if not failures else 1


if __name__ == '__main__':
    raise SystemExit(main())
