# AI 表格 · 插件详情

## 它做什么

在 DeepSeek Harness 左侧「全局面板」加入「AI 表格」入口。点开后是启动页：显示表格应用的实际地址、表格数量、数据目录与运行状态，并提供「打开表格」「复制地址」「开启 AI 表格会话」与表格列表。表格应用在系统浏览器中运行，不再包含网页内的 AI 服务。

同时新增「AI表格模式」预设：完整继承标准模式的全部插件，并额外提供 13 个表格工具和 2 个导入工具。每个模型步骤都会通过 runtime context 注入当前打开的表格、活动工作表、尺寸与页面最后同步时间。

## 使用方式

1. 安装插件后刷新 DSH 页面；左侧出现「AI 表格」图标。
2. 点开启动页，点「打开表格」在系统浏览器中打开表格应用；新建或编辑表格会自动保存。
3. 新建会话时选择「AI表格模式」，然后像平常一样对话；模型会优先使用表格工具。
4. 上传 `.xlsx` / `.xls` 并说明要放进表格，模型会调用 `import_spreadsheet_file`；`.docx` / `.pdf` 中的表格用 `import_document_tables`。导入结果包含新表格 ID 与来源文件路径。
5. 需要其他访问地址（例如反向代理）时，在启动页展开「地址设置」填写；留空即自动跟随 DSH 的地址与端口。

## 工具清单

`list_sheets`、`list_worksheets`、`get_sheet_data`、`set_cells`、`clear_range`、`create_sheet`、`delete_sheet`、`create_worksheet`、`delete_worksheet`、`insert_rows`、`delete_rows`、`insert_columns`、`delete_columns`、`import_spreadsheet_file`、`import_document_tables`。

`sheet_id` 省略表示当前打开的表格；`worksheet` 省略表示活动工作表；单元格使用 A1 记法；以 `=` 开头表示公式。

## 数据位置

- 表格数据：`<DSH_HOME>/ai-sheet/store.json`
- 地址设置：`<DSH_HOME>/ai-sheet/settings.json`
- 页面：`/ai-sheet/`；分享：`/ai-sheet/share/<token>`

## 限制

- 本地单用户：没有登录、注册、邮箱验证或管理面板；`/ai-sheet` 与 `/api/ai-sheet` 只在 DSH 绑定的本机地址上提供，不带 DSH 鉴权，请勿把 DSH 暴露到公网。
- 只支持 v3 数据格式；不读取旧版应用的 SQLite 数据库。
- 导入上限（单个文件）：50 MB、20,000 行 × 512 列、最多 300,000 个非空单元格；超出部分截断并在结果里标注。工作表本身仍按表格引擎的 1,048,576 行 × 16,384 列存储。
- PDF 表格依赖文本位置聚类，扫描件或复杂排版可能识别不到表格。
- 工具修改后网页约 2.5 秒轮询一次；用户正在编辑时会让用户选择「保存我的修改」或「使用 AI 更新」，不会静默覆盖。
- **分享页尚未适配**：分享链接可以生成，但分享查看页仍按原独立服务的 `/api/share` 路径请求，DSH 版下后续另行处理；本次不改动该页代码。
- 预设清单是标准预设的副本；DSH 升级新增标准插件后需要手动同步 `cordis.patch.yml`。
