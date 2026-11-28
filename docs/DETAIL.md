# AI 表格 · 插件详情

## 它做什么

在 DeepSeek Harness 左侧「全局面板」加入「AI 表格」入口。点开后是启动页：显示表格应用的实际地址、表格数量、数据目录与运行状态，并提供「打开表格」「复制地址」「开启 AI 表格会话」与表格列表。表格应用在系统浏览器中运行，数据保存在本机。

如果同时安装了 `dsh-better-sidebar`，右侧侧边栏还会通过 `ctx.betterSidebar.registerTab` 多一个「AI 表格」页签：打开页签直接显示当前 `/ai-sheet/` 表格页面（内嵌），带「刷新页面」和「在浏览器打开」。没有 Better Sidebar 时这部分自动跳过。

同时新增「AI表格模式」预设：完整继承标准模式的全部插件，并额外提供 17 个表格工具和 2 个导入工具。每个模型步骤都会通过 runtime context 注入当前打开的表格、活动工作表、尺寸与页面最后同步时间。

## 使用方式

1. 安装插件后刷新 DSH 页面；左侧出现「AI 表格」图标。
2. 点开启动页，点「打开表格」在系统浏览器中打开表格应用；新建或编辑表格会自动保存。
3. 装了 Better Sidebar 时，右侧侧边栏的「+」里会出现「AI 表格」页签，打开即可在侧边栏内使用同一张表格页面。
4. 新建会话时选择「AI表格模式」，然后像平常一样对话；模型会优先使用表格工具。
5. 上传 `.xlsx` / `.xls` 并说明要放进表格，模型会调用 `import_spreadsheet_file`；`.docx` / `.pdf` 中的表格用 `import_document_tables`。导入结果包含新表格 ID 与来源文件路径。
6. 需要其他访问地址（例如反向代理）时，在启动页展开「地址设置」填写；留空即自动跟随 DSH 的地址与端口。

## 工具清单

`list_sheets`、`list_worksheets`、`get_sheet_data`、`set_cells`、`clear_range`、`create_sheet`、`delete_sheet`、`create_worksheet`、`delete_worksheet`、`insert_rows`、`delete_rows`、`insert_columns`、`delete_columns`、`apply_sheet_changes`、`begin_sheet_transaction`、`commit_sheet_transaction`、`rollback_sheet_transaction`、`import_spreadsheet_file`、`import_document_tables`。

`sheet_id` 省略表示当前打开的表格；`worksheet` 省略表示活动工作表；单元格使用 A1 记法；以 `=` 开头表示公式。

## 一致性与并发

依赖多个工具调用的连续修改，如果中间一步失败，后续步骤可能基于错误假设继续写入。插件在数据层提供以下保证：

- **单次调用原子**：修改在数据副本上完成并校验，写盘成功才生效；失败时数据与版本号都不变，错误消息带「状态：未变更」和 `code`。
- **原子批量**：`apply_sheet_changes` 在单次调用里顺序执行最多 100 个操作，任一失败整批回滚，错误消息带「状态：整批已回滚」。
- **跨调用事务**：`begin_sheet_transaction` 创建快照，所有读写带 `txn` 操作暂存副本（可读到自己未提交的写入）；`commit_sheet_transaction` 一次性提交。任一步失败后事务作废，后续调用返回 `TXN_ABORTED`，提交被拒绝；`rollback_sheet_transaction` 丢弃全部暂存。空闲 5 分钟自动过期。
- **隔离性**：所有写入经单队列串行；每个修改可带 `expect_rev`，事务提交前复核涉及表格的 `rev`，期间被网页或其他写入改过则整体拒绝（`REV_CONFLICT`）。网页保存也带 `baseRev`，冲突时返回 409，由用户在「保存我的修改 / 使用 AI 更新」中选择。
- **持久性**：临时文件 `fsync` 后原子替换，保留上一份 `store.json.bak`；主文件损坏时启动自动回退备份；写盘失败时内存状态不提前生效。

## 数据位置

- 表格数据：`<DSH_HOME>/ai-sheet/store.json`
- 地址设置：`<DSH_HOME>/ai-sheet/settings.json`
- 页面：`/ai-sheet/`；分享：`/ai-sheet/share/<token>`

## 限制

- 单机使用：表格数据只保存在本机；`/ai-sheet` 与 `/api/ai-sheet` 只在 DSH 绑定的本机地址上提供，不带 DSH 鉴权，请勿把 DSH 暴露到公网。
- 数据保存在 `<DSH_HOME>/ai-sheet/`，格式为 v3 JSON。
- 导入上限（单个文件）：50 MB、20,000 行 × 512 列、最多 300,000 个非空单元格；超出部分截断并在结果里标注。工作表本身仍按表格引擎的 1,048,576 行 × 16,384 列存储。
- PDF 表格依赖文本位置聚类，扫描件或复杂排版可能识别不到表格。
- 工具修改后网页约 2.5 秒轮询一次；用户正在编辑时会让用户选择「保存我的修改」或「使用 AI 更新」，不会静默覆盖。
- 分享链接可以生成；分享查看页的完整 DSH 支持将在后续版本提供。
- 预设清单是标准预设的副本；DSH 升级新增标准插件后需要手动同步 `cordis.patch.yml`。
