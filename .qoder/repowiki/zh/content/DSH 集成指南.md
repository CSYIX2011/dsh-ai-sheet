# DSH 集成指南

<cite>
**本文引用的文件**   
- [package.json](../../../../package.json)
- [cordis.patch.yml](../../../../cordis.patch.yml)
- [index.js](../../../../index.js)
- [client.js](../../../../client.js)
- [tools.js](../../../../tools.js)
- [lib/app.js](../../../../lib/app.js)
- [lib/sheet.js](../../../../lib/sheet.js)
- [lib/store.js](../../../../lib/store.js)
- [locale/zh.json](../../../../locale/zh.json)
- [locale/en.json](../../../../locale/en.json)
- [docs/DETAIL.md](../../../../docs/DETAIL.md)
</cite>

## 目录

1. [引言](#引言)
2. [项目结构与职责划分](#项目结构与职责划分)
3. [Cordis 与 DSH 插件生命周期](#cordis-与-dsh-插件生命周期)
4. [cordis.patch.yml 配置详解](#cordispatchyml-配置详解)
5. [package.json 中 dsh 字段与捆绑配置](#packagedjson-中-dsh-字段与捆绑配置)
6. [主机端：web 页面与本地接口](#主机端web-页面与本地接口)
7. [客户端：面板入口与表格启动页](#客户端面板入口与表格启动页)
8. [工具层与 runtime context 动态注入](#工具层与-runtime-context-动态注入)
9. [数据模型、持久化与并发一致性](#数据模型持久化与并发一致性)
10. [国际化支持](#国际化支持)
11. [AI 表格模式与普通模式差异](#ai-表格模式与普通模式差异)
12. [自定义预设开发指南](#自定义预设开发指南)
13. [兼容性矩阵与升级注意事项](#兼容性矩阵与升级注意事项)
14. [故障排查](#故障排查)
15. [结论](#结论)

## 引言

DSH AI 表格是一个 DeepSeek Harness 插件，目标是在 DSH 生态内同时提供两类能力：

1. **主机端服务**：在 DSH 的 webServer 上暴露 `/ai-sheet` 静态页面与 `/api/ai-sheet/*` 本地 API，并在 `<DSH_HOME>/ai-sheet` 下保存表格数据。
2. **AI 工具与预设**：为“AI表格模式”暴露 19 个表格工具（含批量操作和事务），并通过 systemPrompt / runtime context 把当前表格状态注入到每个大模型调用中。

该插件采用 Cordis 插件加载机制，并通过 `package.json` 中的 `dsh` 字段声明 bundle patch、客户端平台与加载策略。它没有重写 DSH 的核心会话流程，而是作为新增插件挂载在现有 Agent 能力之上。

## 项目结构与职责划分

```mermaid
graph TB
  subgraph "插件入口"
    Pkg["package.json<br/>插件元信息、依赖、dsh 配置"]
    Cfg["cordis.patch.yml<br/>Host + preset-ai-sheet 描述"]
  end

  subgraph "主机端（Node.js）"
    App["index.js<br/>apply(ctx, config)<br/>注册 /ai-sheet 与 /api/ai-sheet"]
    LibApp["lib/app.js<br/>统一导出 opListSheets / opReadCells 等"]
    Store["lib/store.js<br/>SheetStore：<br/>store.json、settings.json、乐观并发"]
    Sheet["lib/sheet.js<br/>v3 快照、工作表、行列计算"]
  end

  subgraph "客户端（浏览器）"
    Client["client.js<br/>PanelPage、SheetTab、betterSidebar 标签"]
  end

  subgraph "工具层（Agent 侧）"
    Tools["tools.js<br/>list_sheets、set_cells、import_spreadsheet_file 等"]
  end

  subgraph "国际化"
    Zh["locale/zh.json"]
    En["locale/en.json"]
  end

  Pkg --> Cfg
  Cfg --> App
  App --> LibApp
  LibApp --> Store
  Store --> Sheet
  Client --> App
  Tools --> LibApp
  Tools --> Store
  Client --> Zh
  Client --> En
```

**图表来源**

- [package.json:14-48](../../../../package.json#L14-L48)
- [cordis.patch.yml:1-149](../../../../cordis.patch.yml#L1-L149)
- [index.js:1-12](../../../../index.js#L1-L12)
- [client.js:1-8](../../../../client.js#L1-L8)
- [tools.js:6-18](../../../../tools.js#L6-L18)
- [lib/app.js:1-10](../../../../lib/app.js#L1-L10)
- [lib/store.js:1-18](../../../../lib/store.js#L1-L18)
- [lib/sheet.js:1-14](../../../../lib/sheet.js#L1-L14)

关键组织原则是**按运行时角色分层**：

- `package.json` 声明插件身份、导出入口以及 DSH 打包所需字段。
- `cordis.patch.yml` 说明如何向 DSH 注册 Host 插件和 `preset-ai-sheet` 预设。
- `index.js` 实现 Host 半：处理 webServer 路由、静态资源与表格管理 API。
- `client.js` 实现客户端半：在 DSH UI 中注册面板、图标和可选的 betterSidebar 页签。
- `tools.js` 实现预设半：面向 Agent 的工具定义、事务包装与 runtime context。
- `lib/*` 共享逻辑：应用初始化、表格操作、JSON 存储和数据模型。
- `locale/*` 仅提供插件元信息，不直接参与 client.js 的界面翻译。

**节内来源**

- [package.json:1-67](../../../../package.json#L1-L67)
- [docs/DETAIL.md:1-15](../../../../docs/DETAIL.md#L1-L15)

## Cordis 与 DSH 插件生命周期

DSH 插件的生命周期可以划分为五个阶段：**解析 → 注册 → 注入 → 连接 → 销毁**。

```mermaid
sequenceDiagram
  participant DSH as "DSH 运行期"
  participant Cordis as "Cordis 框架"
  participant Host as "Host 插件 index.js"
  participant Client as "客户端模块 client.js"
  participant Tools as "工具模块 tools.js"
  participant Store as "SheetStore"
  participant Web as "webServer"

  DSH->>Cordis: "加载 dsh-ai-sheet"
  Cordis->>DSH: "读取 cordis.patch.yml"
  Cordis->>Host: "构造 ai-sheet Host"
  Host->>Web: "register('/ai-sheet', 静态)"
  Host->>Web: "register('/api/ai-sheet', 路由)"
  Cordis->>Client: "以 platform: web, immediately: true 加载"
  Cordis->>Tools: "注入到 preset-ai-sheet 的 tools/systemPrompt"
  Tools->>Store: "通过 getStore 获取表格存储"
  Note over Client,Store: "面板轮询 /api/ai-sheet/state；<br/>网页保存时带 baseRev 做乐观并发"
```

**图表来源**

- [index.js:180-413](../../../../index.js#L180-L413)
- [client.js:426-523](../../../../client.js#L426-L523)
- [tools.js:18-21](../../../../tools.js#L18-L21)
- [package.json:24-48](../../../../package.json#L24-L48)
- [lib/store.js:505-520](../../../../lib/store.js#L505-L520)

### 第一阶段：解析 bundle patch

DSCS 扫描 `package.json` 后找到 `dsh.bundle.patch`，即 `./cordis.patch.yml`。该文件包含一个 `insert` 节点，表示把两个插件插入到现有 DSH 实例中：

- `id: ai-sheet`：Host 插件，实际名称为 `dsh-ai-sheet`，配置 `openInBrowser`。
- `id: preset-ai-sheet`：Agent 预设，基于 `@deepseek-ai/dsh-agent-preset`，扩展标准能力。

### 第二阶段：Host 插件初始化

`index.js` 导出以下属性：

| 属性 | 值或含义 |
|------|----------|
| `name` | `'ai-sheet'`，插件标识 |
| `inject` | `[]`，初始无依赖 |
| `apply(ctx, rawConfig)` | 插件主入口 |
| `Config` | Zod 对象，定义 `dataDir`、`openInBrowser` |

`apply` 负责创建共享 store、构建内部路由器、注册静态资源和 API 路由，并最终返回销毁函数。

### 第三阶段：延迟注入 webServer

Host 插件的 `inject` 初始为空数组，这意味着它在第一个需要时再请求宿主的能力。随后通过 `ctx.inject(['webServer'], ...)` 获取 webServer，并注册两个 prefix：

| 前缀 | 职责 |
|------|------|
| `/ai-sheet` | Vite 构建产物的静态页面，默认回退到 `web/index.html` |
| `/api/ai-sheet` | 表格、活动表、设置、分享等 JSON 接口 |

当 webServer 可用但尚未 `getOrigin()` 成功时，插件会捕获异常并继续加载，避免启动失败。

### 第四阶段：客户端立即加载

`client.js` 是一个零构建客户端脚本，通过 `window.__ModuleLoader__.load` 注册 `dsh-ai-sheet`。由于 `package.json` 声明：

```json
"dsh": {
  "client": {
    "platform": "web",
    "immediately": true
  }
}
```

DSH 会在可用时尽快加载该模块，注册 `main` 面板、`sidebar.panellist` 图标，以及更好侧栏页签。

### 第五阶段：工具挂载与 runtime context

`tools.js` 只由 `preset-ai-sheet` 引用，其 `inject` 字段声明：

- `tools`：将 19 个表格工具注册给 Agent。
- `systemPrompt`：把当前表格上下文注入到系统提示词。

因此，普通会话不会看到 AI 表格工具，只有选择“AI表格模式”才会启用这些能力。

**节内来源**

- [index.js:13-16](../../../../index.js#L13-L16)
- [index.js:20-23](../../../../index.js#L20-L23)
- [index.js:180-413](../../../../index.js#L180-L413)
- [client.js:426-523](../../../../client.js#L426-L523)
- [tools.js:16-21](../../../../tools.js#L16-L21)
- [package.json:24-48](../../../../package.json#L24-L48)

## cordis.patch.yml 配置详解

`cordis.patch.yml` 是 DSH 插件生态中的**部署蓝图**。它不直接承载业务逻辑，而是告诉 DSH：“在安装本包时，请插入这两个插件及其配置”。

### 顶层结构：`insert`

文件使用 Cordis 的 `insert` 指令列出两个要注册的插件：

1. **ai-sheet Host 插件**
   - `id`：`ai-sheet`
   - `name`：`dsh-ai-sheet`，对应 `package.json.name`
   - `config.openInBrowser`：控制是否在点击“打开表格”时调用系统浏览器命令

2. **preset-ai-sheet 预设**
   - `id`：`preset-ai-sheet`
   - `name`：`@deepseek-ai/dsh-agent-preset`
   - `config.id`：`ai-sheet`，用于指定该 Agent 模式的标识
   - `config.name`：`AI表格模式`
   - `config.description`：对 DSH 或用户界面的模式描述
   - `config.order`：`10`，用于排序
   - `config.plugins`：完整继承并扩展标准预设的插件集合

### Host 行定义：`id`、`name`、`config`

Host 行的核心语义是“在主进程中运行”。该插件的职责包括：

- 创建 `<DSH_HOME>/ai-sheet` 数据目录。
- 解析配置 `dataDir` 和 `openInBrowser`。
- 挂载 `/ai-sheet/*` 静态资源。
- 挂载 `/api/ai-sheet/*` 本地 API。
- 提供列表、读写、活动表、更新、删除、分享、活跃工作表同步等能力。

```mermaid
flowchart TD
  A["cordis.patch.yml insert.ai-sheet"] --> B["index.js apply(ctx, config)"]
  B --> C["configure(dataDir)"]
  C --> D["SheetStore.init()"]
  B --> E["webServer.register('/ai-sheet')"]
  B --> F["webServer.register('/api/ai-sheet')"]
  F --> G["router.match(method, pathname)"]
```

**图表来源**

- [cordis.patch.yml:1-9](../../../../cordis.patch.yml#L1-L9)
- [index.js:180-284](../../../../index.js#L180-L284)
- [lib/store.js:77-86](../../../../lib/store.js#L77-L86)

### preset-ai-sheet：AI 表格模式预设

`preset-ai-sheet` 不是从空白重新创建一个 Agent，而是在标准预设基础上叠加表格能力。其插件清单可以分为如下类别：

| 类别 | 插件或分组 | 作用 |
|------|------------|------|
| 人物设定 | `persona` | 添加面向表格的英文角色提示，可结合 `{{model}}` |
| 指令与约束 | `agent-instructions` | 限制 prompt 大小，稳定 Agent 行为 |
| 时间上下文 | `time-context` | 提供会话相关时间信息 |
| Shell 工具 | `tool-bash`、`tool-pwsh` | 根据平台启用 bash 或 PowerShell |
| 文件系统 | `tool-fs`、`tool-fs-search` | 允许 Agent 读写本机文件，但禁用自动补丁 |
| 作业与调度 | `tool-jobs`、`tool-schedule` | 与 DSH 的作业和定时任务集成 |
| 技能 | `skill-filesystem`、`tool-skill` | 使用文件系统技能；通过 `process.env.DSH_INSTALL_DIR` 定位 skills |
| 规划与工作流 | `planning`、`compaction`、`delegation` | 计划模式、压缩、子代理和工作流 |
| 其他工具 | `ask-user`、`todo`、`web`、`present`、`office` | 补充通用交互与办公能力 |
| 插件市场 | `tool-plugin-manager`、`tool-plugin-market` | 受条件或显式禁用 |
| AI 表格工具 | `ai-sheet-tools` | 本插件提供的表格读写和导入工具 |

需要注意几个关键选项：

- `tool-bash` 在非 Windows 平台启用，`tool-pwsh` 在 Windows 启用，二者互斥。
- `tool-fs` 明确禁用 `applyPatch`，以避免修改 DSH 安装目录下的文件。
- `skill-filesystem.customSkillDirs` 通过 Node.js 内置模块 `node:path` 拼接 `DSH_INSTALL_DIR/../dsh-agent-preset/skills`，解决插件不在 DSH 安装根目录时技能路径解析问题。
- `tool-plugin-manager` 在未提供 profile 上下文时被禁用；`tool-plugin-market` 直接禁用。

```mermaid
flowchart TD
  Preset["preset-ai-sheet"] --> Persona["persona"]
  Preset --> Instructions["agent-instructions"]
  Preset --> TimeCtx["time-context"]
  Preset --> Bash["tool-bash"]
  Preset --> Pwsh["tool-pwsh"]
  Preset --> Fs["tool-fs / tool-fs-search"]
  Preset --> Skills["skill-filesystem / tool-skill"]
  Preset --> Planning["planning group"]
  Preset --> Compaction["compaction group"]
  Preset --> Delegation["delegation group"]
  Preset --> Common["web / office / todo / present 等"]
  Preset --> AiTools["ai-sheet-tools"]
```

**图表来源**

- [cordis.patch.yml:10-149](../../../../cordis.patch.yml#L10-L149)

### 工具挂载声明

在预设中，最后一行：

```yaml
- id: ai-sheet-tools
  name: 'dsh-ai-sheet/tools'
```

这一声明把 `tools.js` 导出为 Agent 侧的一个插件。`tools.js` 自身导出的 `name`、`inject` 和导出函数会由 DSH 工具子系统识别。这里没有声明新的 webServer 或路由，因为所有表格数据访问都经由 `lib/app.js` 中的纯函数操作。

**节内来源**

- [cordis.patch.yml:1-149](../../../../cordis.patch.yml#L1-L149)
- [tools.js:16-21](../../../../tools.js#L16-L21)

## package.json 中 dsh 字段与捆绑配置

`package.json` 是整个插件与 DSH 之间的契约文件。其中最重要的部分是 `dsh` 字段。

| 字段路径 | 值 | 含义 |
|----------|----|-------|
| `dsh.bundle.patch` | `./cordis.patch.yml` | 声明 bundle 级插件追加配置文件 |
| `dsh.client.platform` | `web` | 客户端模块在浏览器环境中运行 |
| `dsh.client.immediately` | `true` | 客户端模块应尽可能早地加载 |

此外，`exports` 还声明了几个重要导出项：

| 导出键 | 文件 | 用途 |
|--------|------|------|
| `.` | `index.js` | Host 插件主入口 |
| `./tools` | `tools.js` | Agent 表格工具模块，供 preset 引入 |
| `./client` | `client.js` | 客户端模块 |
| `./locale/*.json` | `locale/*.json` | 国际化元数据，供 DSH 显示插件信息 |
| `./icon` | `icon.svg` | 插件图标 |
| `./package.json` | `package.json` | 元信息暴露 |

`files` 字段声明发布时需要包含的文件集，保证 bundle 生成时可以正确包含 `cordis.patch.yml`、`web/**`、`locale/*.json` 和主要 JS 模块。

`peerDependencies` 依赖 `@deepseek-ai/schemastery ^3.19.0`，说明该版本应与预期版本的 DSH/Agent 生态兼容。此依赖由宿主 DSH 提供，而不是由本插件直接安装到最终运行环境。

```mermaid
flowchart TD
  Pkg["package.json"] --> Name["name: dsh-ai-sheet"]
  Pkg --> Main["main: index.js"]
  Pkg --> Exports["exports: . / ./tools / ./client / locale/*.json"]
  Pkg --> DshBundle["dsh.bundle.patch: cordis.patch.yml"]
  Pkg --> DshClient["dsh.client.platform=web"]
  Pkg --> DshImmediate["dsh.client.immediately=true"]
  Pkg --> Peer["@deepseek-ai/schemastery ^3.19.0"]
```

**图表来源**

- [package.json:1-67](../../../../package.json#L1-L67)

### bundle.patch 的作用

`bundle.patch` 是 Cordis 层面最关键的集成点。它告诉 DSH 在安装这个插件包时，不要只执行 Node 入口，还要把这些新插件插入到宿主配置树中。

没有 `cordis.patch.yml` 时，DSH 不会自动发现 `index.js`、`tools.js` 或 `client.js`。没有这个文件，即使包能被 npm/yarn 安装，也不会进入 DSH 的运行期。

### client 配置的作用

`platform: web` 表示客户端模块不应按服务端模块加载；它假设运行时有 `window`、`react`、DOM 插槽系统，以及 DSH 的内部模块加载器。

`immediately: true` 表示一旦 DOM 可运行且 DSH 准备就绪，就加载 `client.js`。这对 AI 表格很重要，因为用户通常需要尽早看到“AI 表格”入口和本地地址。

**节内来源**

- [package.json:14-48](../../../../package.json#L14-L48)
- [package.json:1-11](../../../../package.json#L1-L11)
- [cordis.patch.yml:1-9](../../../../cordis.patch.yml#L1-L9)

## 主机端：web 页面与本地接口

### 路由设计

`index.js` 提供一个轻量路由器，支持方法与路径匹配，参数使用 `:param` 形式。核心路由如下：

| 方法 | 路径 | 功能 | 主要返回值 |
|------|------|------|------------|
| GET | `/state` | 返回客户端面板需要的运行态 | 地址、公共 URL、数据目录、表格列表、活动表、设置 |
| POST | `/settings` | 更新 publicUrl | 新的 state |
| POST | `/open` | 使用系统浏览器打开表格 | opened、url 或错误 |
| GET | `/sheets` | 获取表格摘要列表 | sheets |
| POST | `/sheets` | 新建表格 | 新表格元信息 |
| GET | `/sheets/:id` | 获取单个表格 | sheet |
| PUT | `/sheets/:id` | 更新表格数据 | sheet；baseRev 冲突返回 409 |
| DELETE | `/sheets/:id` | 删除表格 | ok |
| GET | `/sheets/:id/revision` | 读取 rev 和更新时间 | revision |
| POST | `/sheets/:id/share` | 生成分享链接 | token、url |
| DELETE | `/sheets/:id/share` | 取消分享 | ok |
| GET | `/share/:token` | 公开查看分享内容 | sheet 快照 |
| POST | `/share/:token/save-copy` | 把分享内容保存为新表格 | id、name |
| POST | `/active` | 设置或清除活动工作表 | active 摘要 |

### 静态资源与安全

`/ai-sheet/*` 走静态资源处理器：

- 首先重定向 `/ai-sheet` 到 `/ai-sheet/`。
- 如果不是已知 HTML 文件且扩展名存在，未找到时返回 404。
- 深链例如 `/ai-sheet/share/...` 回退到 `index.html`，便于 SPA。
- `web/assets/*` 缓存开启不可变缓存；页面资源则禁止缓存。
- 非 GET/HEAD 请求返回 405。
- 所有请求通过 `path.resolve` 与白名单后缀防止路径穿越。

如果 `web/index.html` 未构建，请求返回 503，并提示先执行构建脚本。

### 启动浏览器

当 `openInBrowser` 为真且地址有效时，`/open` 会调用系统命令：

- Windows：`cmd.exe /c start '' url`
- macOS：`open url`
- Linux：`xdg-open url`

可通过传入 `sheet_id` 附加查询参数，使浏览器打开特定表格。若插件配置关闭了自动打开，返回 403。

### API 错误处理

API 路由会把异常统一封装为 JSON：

| 场景 | 状态码 | 响应字段 |
|------|--------|----------|
| 未匹配路由 | 404 | error |
| 请求体过大 | 413 | error |
| 非法 JSON | 400 | error |
| 缺少地址 | 503 | error、已说明未就绪 |
| 禁止打开 | 403 | error、url |
| 表格不存在 | 404 | error |
| 乐观并发冲突 | 409 | error、currentRev |
| 写盘失败 | 500 | error、code |

部分错误携带 `code` 字段，例如 `SHEET_NOT_FOUND`、`PERSIST_FAILED`、`INVALID_ARGS`，让客户端或 Agent 能区分“用户输入错误”和“系统错误”。

```mermaid
sequenceDiagram
  participant Client as "client.js PanelPage"
  participant API as "/api/ai-sheet"
  participant Router as "内部 router"
  participant Store as "SheetStore"

  Client->>API: "GET /state"
  API->>Router: "match(GET, '/state')"
  Router-->>Client: "{ url, publicUrl, dataDir, sheets, active }"

  Client->>API: "PUT /sheets/{id}"
  Client->>API: "body.baseRev = current_rev"
  Router->>Store: "updateSheet(id, patch, { baseRev })"
  alt 版本不一致
    Store-->>API: "REV_CONFLICT 409"
    API-->>Client: "error + code + currentRev"
  else 写入成功
    Store-->>API: "updated sheet"
    API-->>Client: "200 sheet"
  end
```

**图表来源**

- [index.js:207-413](../../../../index.js#L207-L413)
- [lib/store.js:289-345](../../../../lib/store.js#L289-L345)

**节内来源**

- [index.js:180-413](../../../../index.js#L180-L413)
- [docs/DETAIL.md:35-50](../../../../docs/DETAIL.md#L35-L50)

## 客户端：面板入口与表格启动页

`client.js` 是一个自包含的 React 模块，不依赖外部构建产物，但需要从 DSH 宿主处获取 React 和插槽系统。

### 插槽注册

插件通过 `ctx.locale`、`ctx.slots`、`ctx.get('uiWorkspace')` 三个能力完成 UI 集成：

| 插槽名称 | 作用 |
|----------|------|
| `main` | 注册 `ai-sheet` 面板，显示地址、打开按钮、复制、启动会话、表格列表、高级地址设置 |
| `sidebar.panellist` | 注册左侧“全局面板”中的 AI 表格图标 |
| `betterSidebar`（可选） | 如果安装 dsh-better-sidebar，注册右侧页签，内嵌 iframe 直接显示 `/ai-sheet/` |

### 语言字典

`client.js` 内部定义了 `zh` 和 `en` 两套文案，包括“打开表格”“复制地址”“开启 AI 表格会话”“表格”“活动工作表”等界面文本。这些翻译键与 `locale/zh.json`、`locale/en.json` 是不同的用途：

| 位置 | 用途 |
|------|------|
| `client.js` 中的 `zh`、`en` | 用户界面面板与页签的运行时文案 |
| `locale/zh.json`、`locale/en.json` | DSH 插件元信息，如 title、description、detail 链接 |
| `docs/DETAIL.md` | 插件详细说明文档，被 `locale.*.json.meta.detail` 引用 |

这种分离意味着开发者需要分别维护界面文案和插件元信息，不能简单把一个 JSON 文件复制到另一个地方。

### 地址管理与轮询

客户端每 8 秒轮询一次 `/api/ai-sheet/state`。用户可以填写自定义 `publicUrl`，但该覆盖只影响“打开表格”和“复制地址”，不会改变 DSH 的端口绑定。反向代理必须同时转发 `/ai-sheet` 与 `/api/ai-sheet`。

“开启 AI 表格会话”通过 `workspace.startSession(undefined, { agentPreset: 'ai-sheet' })` 触发。这要求宿主 DSH 支持通过 workspace 启动带预设的会话。如果不支持，会给出“无法直接新建会话”的错误提示。

```mermaid
sequenceDiagram
  participant User as "用户"
  participant Panel as "PanelPage"
  participant Api as "/api/ai-sheet"
  participant Workspace as "uiWorkspace"
  participant Browser as "系统浏览器"

  User->>Panel: "打开表格"
  Panel->>Api: "POST /open { sheet_id? }"
  Api-->>Panel: "opened, url"
  Panel->>Browser: "open(url)"

  User->>Panel: "复制地址"
  Panel->>Panel: "navigator.clipboard.writeText(state.url)"

  User->>Panel: "开启 AI 表格会话"
  Panel->>Workspace: "startSession(null, { agentPreset: 'ai-sheet' })"
  Workspace-->>Panel: "成功或失败"
```

**图表来源**

- [client.js:281-385](../../../../client.js#L281-L385)
- [client.js:426-523](../../../../client.js#L426-L523)
- [index.js:234-273](../../../../index.js#L234-L273)

**节内来源**

- [client.js:8-17](../../../../client.js#L8-L17)
- [client.js:426-523](../../../../client.js#L426-L523)
- [locale/zh.json:1-7](../../../../locale/zh.json#L1-L7)
- [locale/en.json:1-7](../../../../locale/en.json#L1-L7)

## 工具层与 runtime context 动态注入

### 工具总览

`tools.js` 注册 19 个工具，分为几类：

| 类别 | 工具名 | 作用 |
|------|--------|------|
| 浏览 | `list_sheets`、`list_worksheets` | 列出表格与工作表 |
| 读取 | `get_sheet_data` | 按区域或整表读取单元格 |
| 写入 | `set_cells` | 写入单元格 |
| 清空 | `clear_range` | 清空区域 |
| 结构 | `create_sheet`、`delete_sheet` | 管理整张表格 |
| 工作表 | `create_worksheet`、`delete_worksheet` | 管理工作表 |
| 行列 | `insert_rows`、`delete_rows`、`insert_columns`、`delete_columns` | 插入删除行/列 |
| 批处理 | `apply_sheet_changes` | 原子顺序执行最多 100 个操作 |
| 事务 | `begin_sheet_transaction`、`commit_sheet_transaction`、`rollback_sheet_transaction` | 跨调用事务 |
| 导入 | `import_spreadsheet_file`、`import_document_tables` | 导入 xlsx/docx/pdf |

### 工具元数据

每个工具定义包含四要素：

1. `name`：Agent 可调用的工具名。
2. `description`：帮助模型理解工具用途。
3. `parameters`：结构化参数 schema，由 schemastery 校验。
4. `execute`：实际执行函数。
5. `output.render`：把结构化返回值转成人类可读文本，方便 model 报告结果。

所有工具都有统一元数据模式，包含：

| 字段 | 含义 |
|------|------|
| `sheet_id` | 目标表格 ID |
| `sheet_name` | 表格名称 |
| `updated_at` | 最后更新时间 |
| `rev` | 版本号 |
| `txn` | 事务 ID（仅事务期间出现） |
| `pending` | 是否处于事务暂存状态 |

### 事务与批处理

工具层提供了三种一致性保障：

1. **单工具原子性**：每个修改类工具先在工作副本上计算，成功写入后再提交。
2. **批处理**：`apply_sheet_changes` 在单次调用中顺序执行多个操作，任一失败则整体回滚。
3. **事务**：`begin_sheet_transaction` 创建快照，后续工具带 `txn` 写入暂存区；`commit_sheet_transaction` 一次性合并。事务空闲 5 分钟过期。

```mermaid
flowchart TD
  Start(["开始工具调用"]) --> CheckTxn{"是否带 txn?"}
  CheckTxn -->|是| TxnWrite["写入事务暂存"]
  CheckTxn -->|否| CheckOpen{"是否存在未完成事务?"}
  CheckOpen -->|是| Reject["返回 TXN_OPEN"]
  CheckOpen -->|否| Mutate["在工作副本上执行修改"]
  Mutate --> Persist{"磁盘写入成功?"}
  Persist -->|否| Error["PERSIST_FAILED"]
  Persist -->|是| RevCommit["rev+1，提交"]
  TxnWrite --> Result(["返回 pending 结果"])
  Error --> Result
  RevCommit --> Result
```

**图表来源**

- [tools.js:200-240](../../../../tools.js#L200-L240)
- [tools.js:240-268](../../../../tools.js#L240-L268)
- [lib/store.js:417-475](../../../../lib/store.js#L417-L475)

### runtime context 与 systemPrompt 的动态更新

这是 AI 表格模式区别于普通模式的关键。`tools.js` 除了向 `tools` 插槽注册，还向 `systemPrompt` 插槽注册回调。每当 Agent 发起一次工具调用时，插件会：

1. 从 `getStore()` 读取当前活跃表格与活动工作表。
2. 构造一份包含 `sheet_id`、`sheet_name`、`worksheet`、行数、列数、最新版本号等信息的上下文。
3. 将该上下文注入到每个模型的系统提示中。

这意味着模型不需要反复询问“你现在在看哪张表、哪个工作表”，也能根据实时数据调整行为。表格数据发生变动后，下一次工具调用就会带上新的 runtime context。

注意：这里的“动态更新”发生在工具执行的宿主进程内，而不是靠 HTTP 长连接推送给前端。前端通过轮询 `/state` 展示更新；Agent 通过 systemPrompt 每次调用前读取最新表格状态。

```mermaid
sequenceDiagram
  participant Model as "Agent 模型步骤"
  participant Tool as "tools.js 工具"
  participant Store as "SheetStore"
  participant Prompt as "systemPrompt"

  Model->>Tool: "调用 get_sheet_data / set_cells"
  Tool->>Store: "读取 active 与 tables"
  Store-->>Tool: "当前表格、工作表、尺寸、rev"
  Tool->>Prompt: "把表格上下文注入 systemPrompt"
  Tool->>Model: "返回结构化结果 + render 文本"
```

**图表来源**

- [tools.js:18-21](../../../../tools.js#L18-L21)
- [tools.js:200-268](../../../../tools.js#L200-L268)
- [lib/app.js:28-52](../../../../lib/app.js#L28-L52)

**节内来源**

- [tools.js:18-21](../../../../tools.js#L18-L21)
- [tools.js:240-583](../../../../tools.js#L240-L583)
- [tools.js:584-880](../../../../tools.js#L584-L880)

## 数据模型、持久化与并发一致性

### 数据格式

DSH 版表格数据存储于 `<DSH_HOME>/ai-sheet/store.json`，格式为固定 v3 结构：

```text
{
  "v": 3,
  "active": "工作表 id",
  "snapshot": Univer 风格工作簿快照,
  "worksheets": [扁平镜像]
}
```

- `snapshot` 是渲染和样式的事实来源。
- `worksheets` 是为工具读写优化的扁平副本。
- 客户端保存时可能携带 v2，插件会自动转换到 v3。
- DSH 服务器端不再主动接受旧 v1 格式。

### 数据结构关系

```mermaid
erDiagram
  SHEET {
    integer id PK
    string name
    json data
    integer rows
    integer cols
    timestamp created_at
    timestamp updated_at
    integer rev
  }

  WORKSHEET {
    string id PK
    string name
    map cells
    integer rows
    integer cols
    map widths
  }

  SHEET ||--o{ WORKSHEET : contains
  ACTIVE_TABLE {
    integer sheet_id FK
    string worksheet
    timestamp updated_at
  }

  SHEAR_SHARE {
    string token UK
    integer sheet_id FK
    timestamp created_at
  }

  SHEET ||--o{ SHEAR_SHARE : has_share
```

**图表来源**

- [lib/store.js:106-121](../../../../lib/store.js#L106-L121)
- [lib/store.js:313-343](../../../../lib/store.js#L313-L343)
- [lib/store.js:476-504](../../../../lib/store.js#L476-L504)

### SheetStore 的一致性保证

`SheetStore` 使用队列串行所有写入，并提供 ACID 语义的简化实现：

| 性质 | 实现方式 |
|------|----------|
| 原子性 | 在内存副本上修改，写盘成功后才替换 `this.data` |
| 持久性 | 临时文件 fsync 后 atomic rename，保留 `.bak` |
| 隔离性 | 所有写操作串行执行 |
| 一致性 | 可带 `baseRev`/`expect_rev` 做乐观并发校验 |

#### 乐观并发

| 组件 | 使用方式 | 冲突结果 |
|------|----------|----------|
| 网页保存 | `PUT /sheets/{id}` 的 `baseRev` | HTTP 409 |
| 工具写入 | `opSetCells` 等的 `expect_rev` | `REV_CONFLICT` 代码 |
| 事务提交 | 提交前检查涉及表格的 rev | `TXN_CONFLICT` 或 `REV_CONFLICT` |

#### 文件恢复

启动时若主文件损坏，尝试读取 `store.json.bak`。备份恢复后，会尝试重建主文件；即使恢复失败，内存也保持可用状态，等待下次写入重试。

```mermaid
flowchart TD
  Read["读取 store.json"] --> Ok{"读取成功?"}
  Ok -->|是| Adopt["adopt + 修复 nextId 等字段"]
  Ok -->|否| TryBak["尝试读 store.json.bak"]
  TryBak --> BakOk{"备份可用?"}
  BakOk -->|是| Recover["用备份恢复数据并重写主文件"]
  BakOk -->|否| Default["使用默认空数据"]
  Recover --> Done["初始化完成"]
  Default --> Done
```

**图表来源**

- [lib/store.js:91-103](../../../../lib/store.js#L91-L103)

**节内来源**

- [lib/sheet.js:1-14](../../../../lib/sheet.js#L1-L14)
- [lib/store.js:1-18](../../../../lib/store.js#L1-L18)
- [lib/store.js:289-475](../../../../lib/store.js#L289-L475)
- [lib/app.js:78-87](../../../../lib/app.js#L78-L87)

## 国际化支持

本项目存在两层国际化：

1. **插件元信息国际化**：位于 `locale/zh.json` 和 `locale/en.json`。
2. **UI 界面国际化**：硬编码在 `client.js` 中，随 DSH locale 切换。

### locale/json 文件结构

`locale/zh.json` 与 `locale/en.json` 结构一致：

| 键 | 类型 | 用途 |
|----|------|------|
| `meta.title` | string | 插件标题 |
| `meta.description` | string | 插件简介 |
| `meta.detail` | string | 详情文档相对路径，指向 `docs/DETAIL.md` |

这两个文件通过 `package.json.exports['./locale/*.json']` 暴露出来，以便 DSH 根据不同语言加载对应的插件元信息。

### 为什么界面文案不放在这里

`locale/*.json` 不是通用的 UI dictionary，而是 DSH 用来显示插件名称和描述的元数据。真正的界面文案由 `client.js` 内的 `zh`、`en` 常量提供，并使用 `ctx.locale.register(NS, {...})` 注册命名空间。

如果需要为 UI 增加新文案，应修改 `client.js`，并同时维护中英文两组键值，而不能只修改 `locale/zh.json`。

### 翻译键值对照示例

| 中文键 | 英文键 | 中文值示例 | 英文值示例 |
|--------|--------|------------|------------|
| `panel` | `panel` | `AI 表格` | `AI Sheet` |
| `title` | `title` | `AI 表格（网页版）` | `AI Sheet (web app)` |
| `startSession` | `startSession` | `开启 AI 表格会话` | `Start AI Sheet session` |
| `address` | `address` | `地址` | `Address` |
| `copyFailed` | `copyFailed` | `复制失败，请手动选择地址` | `Copy failed; select the address manually` |

**节内来源**

- [locale/zh.json:1-7](../../../../locale/zh.json#L1-L7)
- [locale/en.json:1-7](../../../../locale/en.json#L1-L7)
- [client.js:57-110](../../../../client.js#L57-L110)
- [package.json:18-23](../../../../package.json#L18-L23)

## AI 表格模式与普通模式差异

普通 DSH 会话不具备本插件暴露的 19 个表格工具，也没有表格相关的 runtime context。`cordis.patch.yml` 中的 `preset-ai-sheet` 是唯一接入点。

| 维度 | 普通模式 | AI 表格模式 |
|------|----------|-------------|
| 表格工具 | 不暴露 | `list_sheets`、`get_sheet_data`、`set_cells` 等全部工具 |
| runtime context | 一般不包含表格状态 | 每次工具调用注入当前表格、工作表、尺寸、rev |
| systemPrompt section | 由标准预设决定 | 额外注入 persona 与表格规则 |
| shell 工具 | 取决于标准预设 | Windows 启用 pwsh，Unix 启用 bash |
| 文件系统能力 | 取决于标准预设 | `tool-fs`、`tool-fs-search` 可用，但不自动 patch |
| 导入能力 | 无表格导入工具 | `import_spreadsheet_file`、`import_document_tables` |
| 事务与批量 | 无专用表格事务 | `begin_sheet_transaction`、`commit_sheet_transaction`、`apply_sheet_changes` |
| 规划模式 | 由标准预设支持 | 保留 planning 与 compaction 分组 |
| 委托与工作流 | 由标准预设支持 | 保留 delegation 子代理和工作流 |

### systemPrompt 的注入方式

标准预设提供基础 persona 和指令。AI 表格模式在其基础上追加一段英文 prompt，让模型知道自己是一个“由 {{model}} 驱动的 AI 表格助手”，并可调用表格工具与标准工具集。

工具侧的 `inject=['tools', 'systemPrompt']` 还会在每个步骤中加入当前活跃的表格状态，从而保证对话中能持续感知“哪张表正在编辑”。

### 何时适合使用 AI 表格模式

- 需要对现有表格进行分析、填充、清洗。
- 希望 Agent 上传 Excel、Word 或 PDF 到表格。
- 需要多步修改，并要求最终一致地生效。
- 需要在普通 DSH Agent 能力和本地表格之间桥接。

**节内来源**

- [cordis.patch.yml:10-149](../../../../cordis.patch.yml#L10-L149)
- [tools.js:18-21](../../../../tools.js#L18-L21)
- [docs/DETAIL.md:11-17](../../../../docs/DETAIL.md#L11-L17)

## 自定义预设开发指南

如果你希望扩展现有功能或添加新的 AI 工作流程，可以从以下角度入手。

### 扩展思路一：基于现有 preset-ai-sheet 分支出新模式

推荐做法是复制 `cordis.patch.yml` 中的 `preset-ai-sheet` 片段，将其作为一个新条目插入同一个 `insert` 列表中，例如命名为 `preset-data-workspace`。你可以：

- 更改 `id`、`name`、`description`。
- 调整 `plugins` 中某些工具启用或禁用状态。
- 移除不需要的工具，如 `tool-web`、`tool-fs` 等。
- 复用 `dsh-ai-sheet/tools`，也可替换为你自己的工具包。
- 新增你自己的 persona prompt。

这种做法保留了 AI 表格的数据访问能力，但改变 Agent 行为。

### 扩展思路二：替换 person 与 systemPrompt

你可以在新预设中修改 `persona` 的 `prefix`，使其适配不同领域。例如将“表格助手”改写为“数据分析助手”“财务建模助手”或“实验日志助手”。

如果你需要更强的上下文注入，可编写一个新的工具模块，实现 `inject=['tools', 'systemPrompt']`：

1. 从 `getStore()` 读取当前状态。
2. 在 systemPrompt 回调中追加结构化段落。
3. 在 tools 下注册新的操作函数。
4. 在新 `cordis.patch.yml` 中引用你的模块。

### 扩展思路三：添加新的 AI 工作流程

如果你想引入新的工作流，建议利用 preset 中已有的 `planning`、`compaction`、`delegation` 分组：

| 需求 | 推荐复用分组 | 说明 |
|------|--------------|------|
| 先生成计划再执行 | `planning` | 已有 planMode 与 exit_plan_mode 规则 |
| 压缩历史消息 | `compaction` | 减少上下文成本 |
| 子任务并行 | `delegation` | 使用子代理和工作流 |
| 交互式确认 | `tool-ask-user` | 让用户确认敏感变更 |
| 文件导入分析 | 表格工具 + filesystem skill | 结合 `skill-filesystem` 和导入工具 |

### 扩展思路四：新增纯表格工具

如果要写新的表格工具，应在类似 `lib/app.js` 的位置提供纯函数，然后在工具定义文件中把它包装为 Agent 可调函数。这样可以把业务逻辑、持久化和 UI 解耦。

### 最佳实践

- 不要在工具层直接操作 `store.json` 文件；始终通过 `lib/app.js` 导出操作。
- 所有易错修改都应包裹在事务或批量操作中。
- 所有对外 API 都要携带明确的 `code` 和可消费的错误状态。
- 所有字符串要提前考虑多语言输出，尤其是 render 函数的用户可见消息。
- 对于 DSH 安装路径相关的功能，优先使用环境变量，而不是写死绝对路径。

**节内来源**

- [cordis.patch.yml:10-149](../../../../cordis.patch.yml#L10-L149)
- [tools.js:18-21](../../../../tools.js#L18-L21)
- [lib/app.js:10-18](../../../../lib/app.js#L10-L18)

## 兼容性矩阵与升级注意事项

### 版本与依赖

| 项目 | 当前值 | 说明 |
|------|--------|------|
| 插件版本 | `1.2.1` | `package.json.version` |
| DSH Agent 预设生态 | 期望 `@deepseek-ai/dsh-agent-preset` 存在于宿主环境 | 由 preset 配置引入 |
| schemastery | `^3.19.0` | peerDependency，说明宿主 DSH 应使用兼容版本 |
| 表格数据格式 | v3 | 客户端 v2 可自动升级 |
| Node 环境 | 服务端运行 Node | 客户端为浏览器 React |

### 支持的 DSH 范围

代码中没有对 DSH 版本做硬性数字检测，而是依赖 Cordis 插件约定、`webServer` 注入能力、slots 插槽系统和 UI workspace API。因此，“支持范围”更准确地说应是：

- 支持使用 Cordis 的 DSH 版本。
- 支持 `webServer.register({ kind: 'prefix', path, handler })`。
- 支持 slots：`main`、`sidebar.panellist`。
- 支持 uiWorkspace 的 `startSession` 与 preset 选择。
- 支持 `dsh-better-sidebar` 作为可选增强。

### 升级注意事项

| 变更场景 | 风险 | 建议 |
|----------|------|------|
| DSH 标准预设增加新工具 | AI 表格模式不会自动继承 | 需要手动同步 `cordis.patch.yml` |
| DSH 升级导致 webServer API 变化 | Host 插件无法注册路由 | 检查 `kind`、`path`、`handler` 契约 |
| DSH 升级导致 slots API 变化 | 客户端面板可能不显示 | 检查 `slots.register` 与注入回调 |
| 数据目录迁移到新机器 | v2 仍可自动升级 | 不建议直接编辑 store.json |
| 反向代理配置变更 | 表格页面无法打开 | 需转发 `/ai-sheet` 和 `/api/ai-sheet` |
| 浏览器打开失败 | 受操作系统命令限制 | 检查 `cmd.exe`、`open`、`xdg-open` 可用性 |

### 性能特征

| 方面 | 表现 |
|------|------|
| 写入 | 单队列入队，避免并发竞争 |
| 读性能 | 直接读取内存快照，无网络数据库开销 |
| 界面刷新 | 客户端每 8 秒轮询，工具变更后约 2.5 秒检测到变化 |
| 大表格 | 导入上限为 50 MB、20000×512、不超过 30 万非空单元格 |
| 工具结果 | render 函数会将结构化数据转为自然语言，增大 LLM 输入长度 |
| 事务 | 事务快照深拷贝表格数据，不适合极大规模数据 |

[本节属于通用指导，不直接分析具体文件片段]

## 故障排查

### “地址尚未就绪”

**现象**：客户端显示“等待 DSH 地址”。

**原因**：webServer 尚未提供 `getOrigin()`，或插件还未完成路由注册。

**处理**：

- 刷新 DSH 页面。
- 确认 DSH 的 webServer 已经监听。
- 检查自定义 `publicUrl` 是否正确指向 `/ai-sheet/`。

**源码定位**

- [client.js:236-253](../../../../client.js#L236-L253)
- [client.js:361-385](../../../../client.js#L361-L385)
- [lib/store.js:41-56](../../../../lib/store.js#L41-L56)

### “找不到 /ai-sheet 页面”

**现象**：打开 `/ai-sheet/` 返回 503 或提示尚未构建。

**原因**：`web/index.html` 不存在。

**处理**：运行 DSH 插件所需的构建命令后重新加载页面。

**源码定位**

- [index.js:158-179](../../../../index.js#L158-L179)
- [index.js:207-246](../../../../index.js#L207-L246)

### “表格被覆盖”或 “409 冲突”

**现象**：网页和 AI 同时修改表格后保存失败。

**原因**：本地 `baseRev` 与服务端 `rev` 不一致。

**处理**：

- 网页端会提示选择“保存我的修改”或“使用 AI 更新”。
- Agent 工具返回 `REV_CONFLICT` 时，应重新读取表格后再次提交。
- 复杂修改推荐使用 `apply_sheet_changes` 或事务。

**源码定位**

- [lib/store.js:326-343](../../../../lib/store.js#L326-L343)
- [lib/store.js:345-373](../../../../lib/store.js#L345-L373)

### “无法打开浏览器”

**现象**：点击“打开表格”后没有弹出系统浏览器。

**原因**：

- `openInBrowser=false`
- 当前地址为空
- 操作系统命令不可用
- 浏览器拦截弹窗

**处理**：

- 检查插件配置。
- 直接复制地址手动打开。
- 如果使用反向代理，确保 `/ai-sheet` 和 `/api/ai-sheet` 均可达。

**源码定位**

- [index.js:52-58](../../../../index.js#L52-L58)
- [index.js:234-273](../../../../index.js#L234-L273)

### “工具报错但看不到明显堆栈”

**现象**：模型收到错误消息，但没有详细错误堆栈。

**原因**：工具层统一使用 `toolGuard` 包装异常，只暴露 message、code、state，避免泄露实现细节。

**处理**：

- 查看错误消息中的 `code`。
- 查看 `status` 或 `currentRev`。
- 服务端日志会通过 logger 记录原始错误。

**源码定位**

- [tools.js:231-250](../../../../tools.js#L231-L250)
- [index.js:329-413](../../../../index.js#L329-L413)

**节内来源**

- [client.js:236-253](../../../../client.js#L236-L253)
- [client.js:361-385](../../../../client.js#L361-L385)
- [index.js:52-58](../../../../index.js#L52-L58)
- [index.js:234-273](../../../../index.js#L234-L273)
- [index.js:329-413](../../../../index.js#L329-L413)
- [tools.js:231-250](../../../../tools.js#L231-L250)
- [lib/store.js:326-343](../../../../lib/store.js#L326-L343)

## 结论

DSH AI 表格插件通过四个层次完成与 DeepSeek Harness 的集成：

1. **配置层**：`cordis.patch.yml` 声明 Host 与 AI 表格模式预设。
2. **主机层**：`index.js` 提供静态页面与本地 API，维护 `store.json`。
3. **客户端层**：`client.js` 在 DSH UI 中提供表格入口、地址管理和 betterSidebar 页签。
4. **工具层**：`tools.js` 提供表格工具、事务、批量操作和 runtime context。

该插件没有侵入 DSH 内核，而是遵循 Cordis 插件约定，以最小代价扩展现有 Agent 生态系统。对于使用者来说，最简单的方式是选择“AI表格模式”；对于扩展者来说，最值得关注的扩展点是 `cordis.patch.yml`、tools 定义和 systemPrompt 注入逻辑。

如需进一步诊断，可从三个视角切入：

- **界面层**：查看 `client.js` 的面板逻辑、地址轮询与 workspace 调用。
- **协议层**：查看 `index.js` 的 API 路由与错误响应。
- **数据层**：查看 `lib/store.js` 的事务、乐观并发与文件落盘逻辑。