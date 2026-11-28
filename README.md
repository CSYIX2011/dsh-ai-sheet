# AI 表格 · DeepSeek Harness 插件

面向 DeepSeek Harness（DSH）的本地表格插件：在 DSH 左侧打开表格应用，并把表格能力交给模型。

- 左侧「AI 表格」入口 → 启动页 → 系统浏览器打开本地表格应用；
- 表格网页与 DSH 共用同一份本机数据：新建、编辑、导入、撤销、分享；
- 表格读写、行列/工作表操作、xlsx/xls、docx/pdf 表格导入全部注册为 DSH 工具；
- 修改类工具单次调用原子生效；有依赖的多步修改可合并为一次原子批量，或用 begin/commit/rollback 事务包裹；
- 新增「AI表格模式」预设：标准模式全部能力 + 表格工具；
- 每个模型步骤自动注入「浏览器最近打开的表格 / 活动工作表 / 尺寸」上下文；
- 安装 [dsh-better-sidebar](https://www.npmjs.com/package/dsh-better-sidebar) 时，右侧侧边栏会多一个「AI 表格」页签，直接内嵌当前 `/ai-sheet/` 页面（可刷新、可在浏览器打开）；没装时自动跳过。

> 本仓库随包提供预构建的 `web/`（表格网页），克隆后**只需 `npm install`**，不需要构建前端。

## AI 表格模式 vs 标准模式直接编辑

测试任务：用一份**真实高校人才培养方案**，按公共基础课（必修 / 限选）和专业课程（专业基础、专业核心、专业拓展、集中实践）统计各类课程的学时与学分占比，并汇总公共基础课、选修课、实践教学占总课时的比例。两种模式跑同一个任务，结果如下：

| | AI 表格模式 | 标准模式直接编辑 |
| --- | --- | --- |
| 操作方式 | 19 个结构化表格工具：按范围读、按单元格写、插删行列、批量/事务提交、xlsx/docx/pdf 表格导入 | 模型自己用 shell / 文件读写去解析和改写表格文件，或整表重写 |
| 每步上下文 | 只注入当前表格、活动工作表、尺寸、工作表数与页面最后同步时间；读取按区域裁剪 | 每一步都可能把整份文件或整张表重新读进上下文，历史越滚越大 |
| 失败与并发 | 单次调用原子、`apply_sheet_changes` 整批回滚、跨调用事务、`expect_rev` 版本校验 | 改到一半失败通常只能重来，容易写坏文件或覆盖别人的修改 |
| 实测（同一任务） | 1 轮 12 步 · 244 tok/s · 累计 371K tok | 1 轮 51 步 · 226 tok/s · 累计 2.5M tok |
| 模型用时 | 42 秒 | 2 分 4 秒 |
| 工具调用用时 | 4.8 秒 | 28.3 秒 |

![AI 表格模式：1 轮 12 步 · 244 tok/s · 371K tok](docs/images/compare-ai-sheet-mode.png)

![标准模式直接编辑：1 轮 51 步 · 226 tok/s · 累计 2.5M tok](docs/images/compare-standard-mode.png)

![AI 表格模式用时：模型 42 秒 · 工具调用 4.8 秒](docs/images/compare-ai-sheet-time.png)

![标准模式直接编辑用时：模型 2 分 4 秒 · 工具调用 28.3 秒](docs/images/compare-standard-time.png)

> 数字来自同一台机器、同一份真实培养方案数据的一次对照，token 为会话累计值；具体步数与用量会随需求复杂度变化。

## 环境

- DeepSeek Harness Desktop（在 0.2.2-rc.5 上开发与验证；更新版本如接口变化可能需要同步预设清单）。
- Node.js 20+（仅用于安装插件依赖）。

## 安装

### 在 DSH 界面安装（推荐）

1. 打开 DSH，左侧栏点 **插件** → **添加插件**；
2. 填入插件名 `dsh-ai-sheet`，确认安装；
3. 安装后刷新 DSH 页面，建议再重启一次 DSH。左侧出现「AI 表格」入口，新会话可选「AI表格模式」。

### 命令行安装（补充）

```bash
dsh plugin add dsh-ai-sheet
```

### 从源码安装

```bash
git clone https://github.com/CSYIX2011/dsh-ai-sheet.git
cd dsh-ai-sheet
npm install
```

然后在 DSH 的 **Plugins → Add plugin** 选择该目录；或使用 `plugin_manager` 的 `install_bundle`，target 指向本目录。

安装后刷新 DSH 页面，左侧会出现「AI 表格」图标。建议重启一次 DSH，确保 Host 路由与预设全部加载。

> **从源码安装必须执行 `npm install`**：DSH 以本地目录方式链接插件，不会自动安装本包依赖；缺少依赖时插件激活会失败。从 npm 安装时依赖由包管理器处理。

## 使用

1. 点左侧「AI 表格」→ 启动页显示实际地址 `http://127.0.0.1:<port>/ai-sheet/`；
2. 点「打开表格」在系统浏览器里打开应用，新建/编辑表格会自动保存；
3. 新建会话时选择 **AI表格模式**，然后正常对话；
4. 上传 `.xlsx` / `.xls` 并说“放进表格”，模型会调用 `import_spreadsheet_file`；`.docx` / `.pdf` 中的表格用 `import_document_tables`。工具结果会给出**新表格 ID 与来源文件路径**；
5. 需要自定义访问地址时，在启动页展开「地址设置」。覆盖只影响打开/复制，不改 DSH 端口，且必须指向 `/ai-sheet/`。

## 工具

`list_sheets`、`list_worksheets`、`get_sheet_data`、`set_cells`、`clear_range`、`create_sheet`、`delete_sheet`、`create_worksheet`、`delete_worksheet`、`insert_rows`、`delete_rows`、`insert_columns`、`delete_columns`、`apply_sheet_changes`、`begin_sheet_transaction`、`commit_sheet_transaction`、`rollback_sheet_transaction`、`import_spreadsheet_file`、`import_document_tables`。

`sheet_id` 省略表示浏览器最近打开的表格；`worksheet` 省略表示活动工作表；单元格使用 A1 记法；以 `=` 开头表示公式。

## 一致性与并发

多步工具调用之间如果存在依赖（例如先建工作表再写入、先插行再写单元格），中途失败后继续执行会写到错误的位置。插件在数据层提供以下保证：

- **单次调用原子**：修改在数据副本上完成并校验，写盘成功才生效；失败时数据与版本号都不变，错误消息带「状态：未变更」和 `code`。
- **批量原子**：`apply_sheet_changes` 在单次调用里顺序执行多个操作，任一失败整批回滚。依赖步骤应合并到这一次调用。它自带短事务，与下面的事务互斥（存在未提交事务时返回 `TXN_OPEN`）。
- **跨调用事务**：`begin_sheet_transaction` 创建快照，之后带 `txn` 的读写都作用在暂存副本上（可读到自己未提交的写入）；`commit_sheet_transaction` 一次性提交。任一步失败后事务作废，后续调用返回 `TXN_ABORTED`、提交被拒绝；`rollback_sheet_transaction` 丢弃全部暂存。空闲 5 分钟自动过期。
- **隔离与并发**：所有写入经单队列串行；每个修改可带 `expect_rev`，事务提交前复核涉及表格的 `rev`，期间被网页或其他写入改过则整体拒绝（`REV_CONFLICT`）。网页保存也带 `baseRev`，冲突时返回 409，由用户在「保存我的修改 / 使用 AI 更新」中选择。
- **持久性**：临时文件 `fsync` 后原子替换，保留上一份 `store.json.bak`；主文件损坏时启动自动回退备份；写盘失败不会留下内存与磁盘不一致的状态。

## 数据与接口

- 数据：`<DSH_HOME>/ai-sheet/store.json`
- 地址设置：`<DSH_HOME>/ai-sheet/settings.json`
- 页面：`/ai-sheet/`（分享：`/ai-sheet/share/<token>`，深链：`/ai-sheet/?sheet=<id>`）
- API：`/api/ai-sheet/state|settings|open|sheets|active|share`

## 目录结构

```
index.js              Host 半：Config、webServer 静态/API 路由、地址解析、打开浏览器
tools.js              AI表格模式：19 个工具 + 系统提示词 section + runtime context
client.js             Client 半：sidebar.panellist 图标 + main 启动页
lib/                  v3 数据模型、JSON 存储、导入解析（xlsx/docx/pdf）
cordis.patch.yml      Host 行 + preset-ai-sheet 预设
locale/               插件卡片显示名与描述（中/英）
docs/DETAIL.md        插件详情页
web/                  预构建的表格网页
test/                 数据层、导入、工具的单测与夹具
```

## 重新构建 web/

`web/` 是表格前端的预构建产物（入口 `AppDsh`），随包发布，安装时无需构建。本仓库只保留构建产物；如需修改界面，可在同一表格前端工程执行 `npm run build:dsh`，再把产物同步到本仓库的 `web/`。

## 已知限制

- 单机使用：表格数据只保存在本机；`/ai-sheet` 与 `/api/ai-sheet` 只绑定 DSH 的 127.0.0.1，**不带 DSH 鉴权**，不要把 DSH 暴露到公网。
- 数据保存在 `<DSH_HOME>/ai-sheet/`，格式为 v3 JSON。
- 导入上限（单文件）：50 MB、20,000 行 × 512 列、最多 300,000 个非空单元格；超出截断并在结果中标注。PDF 表格依赖文本位置聚类，扫描件/复杂排版可能识别不到。
- 工具改表后网页约 2.5 秒轮询刷新；用户正在编辑时可选择「保存我的修改」或「使用 AI 更新」。
- 分享链接可以生成；分享查看页的完整 DSH 支持将在后续版本提供。
- 预设「AI表格模式」的插件清单是 DSH `standard.patch.yml` 的副本；DSH 升级新增标准插件后，需要对照更新 `cordis.patch.yml`。

## 开发与测试

```bash
npm install
node --test "test/*.test.mjs"
```

CI 会在 push / PR 时运行同样的测试。

## License

MIT。第三方依赖与 `web/` 内开源项目的许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
