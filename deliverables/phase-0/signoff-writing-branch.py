#!/usr/bin/env python3
import json
import subprocess
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
REF = 'codex/patent-writing-studio'

HOST_MAP = {
    'packages/patent/patent-writing/src/authorization/index.ts': (
        'extract-to-patent-case', 'T1A/T1B', '保留逐次授权、撤销和拒绝测试；路径、设备和主体登记改由 patent-case 管理'),
    'packages/patent/patent-writing/src/case-identification/index.ts': (
        'replace-with-patent-case', 'T1D', '不迁入 case-index.json 实现；Matter 身份、接管和目录关联由 patent-case 负责'),
    'packages/patent/patent-writing/src/coordination/win32-lock.ts': (
        'replace-with-patent-case', 'T1B-2', '仅可复用原生锁测试思路，设备级短锁由 patent-case 持有'),
    'packages/patent/patent-writing/src/coordination/writer-lock.ts': (
        'replace-with-patent-case', 'T1B-2', '长期整案写者锁废止，改为设备级短操作锁和跨设备分支'),
    'packages/patent/patent-writing/src/database/index.ts': (
        'do-not-migrate', 'none', '旧 workspace.sqlite、当前指针和现场文件版本表不是正式格式；索引模式在 patent-case 重做'),
    'packages/patent/patent-writing/src/document/index.ts': (
        'rewrite', 'T4-2', '保留文稿语义、恢复和重命名经验；拆分数据库、写锁、目标文件发布和版本事务到 patent-case'),
    'packages/patent/patent-writing/src/document-tools/analysis.ts': (
        'keep-domain', 'T4-2', '确定性的文本分析和定位保留，输入改为公共版本的暂存副本'),
    'packages/patent/patent-writing/src/document-tools/index.ts': (
        'keep-adapt-contract', 'T4-2/T4-4', '文稿工具和界面注册保留，接口改接公共版本与候选'),
    'packages/patent/patent-writing/src/filesystem/admission.ts': (
        'replace-with-patent-case', 'T1B', '改为 patent-case 存储准入、设备共享根和路径核验；保留拒绝场景测试'),
    'packages/patent/patent-writing/src/index.ts': (
        'rewrite', 'T4-1/T4-2', '保留 owner-only Remote 外壳与专业入口；服务改为注入 ctx.patentCase，不再拥有案件存储'),
    'packages/patent/patent-writing/src/materials/index.ts': (
        'rewrite', 'T4-2', '保留有界材料读取和定位语义，改从公共版本快照读取，不直接扫描案卷根'),
    'packages/patent/patent-writing/src/model-inputs/assembly.ts': (
        'keep-adapt-contract', 'T4-3', '请求装配和来源绑定保留，限制查询改为公共记录并通过 llm/request-admission 执行'),
    'packages/patent/patent-writing/src/model-inputs/index.ts': (
        'split', 'T1C/T4-3', '案件限制与代次迁入 patent-case；任务清单、会话和执行守卫保留在模型运行服务'),
    'packages/patent/patent-writing/src/model-inputs/sessions.ts': (
        'keep-adapt-contract', 'T4-3', '清洁会话与追加日志保留在本机模型运行层，引用公共限制代次和材料摘要'),
    'packages/patent/patent-writing/src/model-inputs/support.ts': (
        'keep-adapt-contract', 'T4-3', '纯校验、克隆和摘要辅助保留；类型改接公共策略和记录标识'),
    'packages/patent/patent-writing/src/path.ts': (
        'do-not-migrate', 'none', '路径解析由 patent-case 和宿主集成层统一负责'),
    'packages/patent/patent-writing/src/recovery/index.ts': (
        'keep-adapt-contract', 'T4-2', '应用私有恢复稿隔离和编辑序号保留，身份、路径和基准改接公共案件与版本'),
    'packages/patent/patent-writing/src/service-helpers.ts': (
        'rewrite', 'T4-1/T4-3', '移除独立授权、写锁和文件发布辅助，改用公共操作上下文与受控服务接口'),
    'packages/patent/patent-writing/src/types/index.ts': (
        'split', 'T0/T4', '公共标识、状态和策略类型迁入 patent-case；文稿、恢复和模型专业类型留在撰写服务'),
}

UI_KEEP = {
    'CreateDocumentForm.tsx': '保留表单交互，创建动作改由撰写服务和公共操作提交',
    'DocumentFindBar.tsx': '保留查找界面',
    'DocumentRecoveryBanner.tsx': '保留恢复提示，数据改接本机恢复服务',
    'DocumentSafetyNotices.tsx': '保留安全提示，映射公共稳定错误',
    'DocumentToolsPanel.tsx': '保留文稿工具面板，远程接口改接新契约',
    'MaterialReaderPanel.tsx': '保留材料阅读界面，材料来自公共版本快照',
    'MaterialsDock.tsx': '保留材料侧栏与布局',
    'MaterialsDock.module.css': '保留样式',
    'PaneDivider.tsx': '保留窗格分隔交互',
    'PanelIcon.tsx': '保留界面图标',
    'WritingWorkbench.module.css': '保留样式',
    'WritingWorkbench.tsx': '保留整体工作台界面，状态来源改为公共案件投影',
    'document-find.ts': '保留纯查找逻辑',
    'failure-text.ts': '保留错误展示映射并补充稳定公共错误',
    'index.ts': '保留客户端插件入口，更新注入的新 Remote 和服务标识',
    'locales.ts': '保留本地化字典并更新新错误和状态',
    'materials-locales.ts': '保留材料本地化字典',
    'tools-locales.ts': '保留文稿工具本地化字典',
    'useDocumentFind.ts': '保留查找 hook',
}
UI_REWRITE = {
    'DocumentConflictPanel.tsx': ('rewrite', '保留比较界面，分支语义改为公共资源版本和提交决定'),
    'conflict-coordinator.ts': ('rewrite', '用公共分支、基准和决定替换旧版当前稿/数据库比较'),
    'controller-helpers.ts': ('keep-adapt-contract', '保留辅助逻辑，客户端调用改接公共案件契约'),
    'controller.ts': ('rewrite', '远程调用、保存、恢复和冲突协调改由撰写服务与 patent-case 新接口驱动'),
    'material-search.ts': ('keep-adapt-contract', '保留搜索交互，材料身份和位置绑定公共版本'),
    'materials-controller.ts': ('rewrite', '材料来源从案卷目录读取改为案件资源版本和暂存读取'),
    'materials-store.ts': ('rewrite', '材料状态改以公共 Matter、Resource、Revision 标识为键'),
    'recovery-coordinator.ts': ('keep-adapt-contract', '恢复协调保留，基准版本和提交结果采用公共标识'),
    'store-state.ts': ('rewrite', '移除旧 caseRoot/Document/Database 状态，改用公共案件投影'),
    'store.ts': ('rewrite', '状态存储改为公共客户端模型和明确操作结果'),
    'tools-controller.ts': ('keep-adapt-contract', '保留工具界面控制，远程操作改接新契约'),
}

ADR_MAP = {
    'docs/adr/ADR-010-patent-writing-authorization.zh.md': (
        'retain-rewrite', 'T1A/T1C/T4-3', '保留逐次授权、撤销和迟到结果原则；案件目录和主体登记移入 patent-case access'),
    'docs/adr/ADR-011-patent-case-identification.zh.md': (
        'supersede', 'T0/T1D', '由 V0.3 D05/D07/D08/D43 和本格式替代；目录名与旧 caseId 只作兼容别名'),
    'docs/adr/ADR-012-patent-host-service-ownership.zh.md': (
        'retain-adjust', 'T4', '专业服务仍拥有专业能力，但必须注入 patent-case；不得再自行拥有案件根和发布存储'),
    'docs/adr/ADR-013-patent-data-authority.zh.md': (
        'split-supersede', 'T0/T4', '应用私有恢复稿原则保留；workspace.sqlite 权威、当前指针和版本表由 V0.3 替代'),
    'docs/adr/ADR-014-patent-version-publication.zh.md': (
        'supersede-retain', 'T1B/T4', '不覆盖发布和操作幂等保留；长期单写者由公共提交、资源版本和暂存发布替代'),
    'docs/adr/ADR-015-patent-filesystem-access.zh.md': (
        'supersede', 'T1B/T1C', '由 patent-case 存储准入、共享设备根和真实操作上下文替代；文件系统拒绝测试迁移'),
    'docs/adr/ADR-016-patent-model-inputs.zh.md': (
        'split', 'T1C/T4-3', '限制规则和代次迁入公共层；任务清单、清洁会话和模型请求执行守卫保留在模型运行服务'),
}


def classify(path: str):
    if path in HOST_MAP:
        return HOST_MAP[path]
    if path in ADR_MAP:
        return ADR_MAP[path]
    prefix = 'packages/client/ui-patent-writing/src/client/'
    if path.startswith(prefix):
        name = path[len(prefix):]
        if name in UI_REWRITE:
            action, note = UI_REWRITE[name]
            return (action, 'T4-4', note)
        if name in UI_KEEP:
            return ('keep-ui', 'T4-4', UI_KEEP[name])
    if path == 'packages/client/ui-patent-writing/src/css-modules.d.ts':
        return ('keep-ui', 'T4-4', '保留样式模块类型声明')
    if path == 'packages/client/ui-patent-writing/src/index.ts':
        return ('keep-ui', 'T4-4', '保留客户端包入口')
    raise KeyError(path)


def main() -> int:
    listed = subprocess.check_output(
        ['git', 'ls-tree', '-r', '--name-only', REF],
        cwd=ROOT,
        text=True,
    ).splitlines()
    selected = [
        path for path in listed
        if path.startswith('packages/patent/patent-writing/src/')
        or path.startswith('packages/client/ui-patent-writing/src/')
        or (path.startswith('docs/adr/ADR-') and path.endswith('.zh.md') and path.split('ADR-', 1)[1][:3] in {
            '010', '011', '012', '013', '014', '015', '016',
        })
    ]
    entries = []
    failures = []
    for path in sorted(selected):
        try:
            action, stage, note = classify(path)
        except KeyError:
            failures.append('unclassified: ' + path)
            continue
        entries.append({
            'path': path,
            'action': action,
            'stage': stage,
            'note': note,
        })
    summary = {
        'files': len(entries),
        'hostFiles': sum(path['path'].startswith('packages/patent/patent-writing/src/') for path in entries),
        'uiFiles': sum(path['path'].startswith('packages/client/ui-patent-writing/src/') for path in entries),
        'adrs': sum(path['path'].startswith('docs/adr/') for path in entries),
        'byAction': dict(sorted(Counter(item['action'] for item in entries).items())),
    }
    result = {
        'schemaVersion': 1,
        'sourceRef': REF,
        'summary': summary,
        'entries': entries,
        'passed': not failures,
        'failures': failures,
    }
    print(json.dumps(result, ensure_ascii=False, indent=2, sort_keys=True))
    return 0 if not failures else 1


if __name__ == '__main__':
    raise SystemExit(main())
