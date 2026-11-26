# AI 表格 · DeepSeek Harness 插件

把 [AI Sheet](https://gitee.com/csyix/ai-sheet)（在线电子表格）做成 DeepSeek Harness（DSH）插件：

- 左侧「AI 表格」入口 → 启动页 → 用系统浏览器打开本地表格应用；
- 网页版**去掉了登录与全部 AI 服务**，只保留表格编辑、导入、撤销；
- 表格读写、行列/工作表操作、xlsx/xls、docx/pdf 表格导入全部注册为 DSH 工具；
- 新增「AI表格模式」预设：标准模式全部能力 + 表格工具；
- 每个模型步骤自动注入「浏览器最近打开的表格 / 活动工作表 / 尺寸」上下文。

> 本仓库随包提供预构建的 `web/`（无 AI 的表格网页），克隆后**只需 `npm install`**，不需要构建前端。

## 环境

- DeepSeek Harness Desktop（在 0.2.2-rc.5 上开发与验证；更新版本如接口变化可能需要同步预设清单）。
- Node.js 20+（仅用于安装插件依赖）。

## 安装

```bash
git clone https://github.com/CSYIX2011/dsh-ai-sheet.git
cd dsh-ai-sheet
npm install
```

然后在 DSH 的 **Plugins → Add plugin** 选择该目录；或使用 `plugin_manager` 的 `install_bundle`，target 指向本目录。

安装后刷新 DSH 页面，左侧会出现「AI 表格」图标。建议重启一次 DSH，确保 Host 路由与预设全部加载。

> **必须执行 `npm install`**：DSH 以本地目录方式链接插件，不会自动安装本包依赖；缺少依赖时插件激活会失败。

## 使用

1. 点左侧「AI 表格」→ 启动页显示实际地址 `http://127.0.0.1:<port>/ai-sheet/`；
2. 点「打开表格」在系统浏览器里打开应用，新建/编辑表格会自动保存；
3. 新建会话时选择 **AI表格模式**，然后正常对话；
4. 上传 `.xlsx` / `.xls` 并说“放进表格”，模型会调用 `import_spreadsheet_file`；`.docx` / `.pdf` 中的表格用 `import_document_tables`。工具结果会给出**新表格 ID 与来源文件路径**；
5. 需要自定义访问地址时，在启动页展开「地址设置」。覆盖只影响打开/复制，不改 DSH 端口，且必须指向 `/ai-sheet/`。

## 工具

`list_sheets`、`list_worksheets`、`get_sheet_data`、`set_cells`、`clear_range`、`create_sheet`、`delete_sheet`、`create_worksheet`、`delete_worksheet`、`insert_rows`、`delete_rows`、`insert_columns`、`delete_columns`、`import_spreadsheet_file`、`import_document_tables`。

`sheet_id` 省略表示浏览器最近打开的表格；`worksheet` 省略表示活动工作表；单元格使用 A1 记法；以 `=` 开头表示公式。

## 数据与接口

- 数据：`<DSH_HOME>/ai-sheet/store.json`
- 地址设置：`<DSH_HOME>/ai-sheet/settings.json`
- 页面：`/ai-sheet/`（分享：`/ai-sheet/share/<token>`，深链：`/ai-sheet/?sheet=<id>`）
- API：`/api/ai-sheet/state|settings|open|sheets|active|share`

## 目录结构

```
index.js              Host 半：Config、webServer 静态/API 路由、地址解析、打开浏览器
tools.js              AI表格模式：15 个工具 + 系统提示词 section + runtime context
client.js             Client 半：sidebar.panellist 图标 + main 启动页
lib/                  v3 数据模型、JSON 存储、导入解析（xlsx/docx/pdf）
cordis.patch.yml      Host 行 + preset-ai-sheet 预设
locale/               插件卡片显示名与描述（中/英）
docs/DETAIL.md        插件详情页
web/                  预构建的表格网页（无 AI）
test/                 数据层、导入、工具的单测与夹具
```

## 重新构建 web/

`web/` 是 AI Sheet 项目 `client/` 的 DSH 构建产物（入口 `client/src/AppDsh.jsx`）。本仓库**不含前端源码**；修改界面请回到 AI Sheet 项目执行 `npm run build:dsh`，再把产物同步到本仓库的 `web/`。

## 已知限制

- 本地单用户；`/ai-sheet` 与 `/api/ai-sheet` 只绑定 DSH 的 127.0.0.1，**不带 DSH 鉴权**，不要把 DSH 暴露到公网。
- 数据格式为 v3；不读取旧版 AI Sheet 的 SQLite 数据。
- 导入上限（单文件）：50 MB、20,000 行 × 512 列、最多 300,000 个非空单元格；超出截断并在结果中标注。PDF 表格依赖文本位置聚类，扫描件/复杂排版可能识别不到。
- 工具改表后网页约 2.5 秒轮询刷新；用户正在编辑时可选择「保存我的修改」或「使用 AI 更新」。
- **分享查看页尚未适配 DSH**：分享链接可以生成，但分享页仍按原独立服务的 `/api/share` 路径请求，后续单独处理。
- 预设「AI表格模式」的插件清单是 DSH `standard.patch.yml` 的副本；DSH 升级新增标准插件后，需要对照更新 `cordis.patch.yml`。

## 开发与测试

```bash
npm install
node --test "test/*.test.mjs"
```

CI 会在 push / PR 时运行同样的测试。

## License

MIT。第三方依赖与 `web/` 内开源项目的许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
