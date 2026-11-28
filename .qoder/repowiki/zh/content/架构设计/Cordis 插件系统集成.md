# Cordis 插件系统集成

<cite>
**本文引用的文件 **
- [package.json](../../../../../package.json)
- [cordis.patch.yml](../../../../../cordis.patch.yml)
- [index.js](../../../../../index.js)
- [client.js](../../../../../client.js)
- [tools.js](../../../../../tools.js)
- [lib/app.js](../../../../../lib/app.js)
</cite>

## 目录
1. [引言](#引言)
2. [项目结构](#项目结构)
3. [核心组件](#核心组件)
4. [架构总览](#架构总览)
5. [详细组件分析](#详细组件分析)
6. [依赖关系分析](#依赖关系分析)
7. [性能考量](#性能考量)
8. [故障排查指南](#故障排查指南)
9. [结论](#结论)
10. [附录](#附录)

## 引言
本文件系统梳理 dsh-ai-sheet 在 DSH（DeepSeek Harness）中的 Cordis 插件集成方式。重点说明：
- `cordis.patch.yml` 如何定义 AI 表格 Host 半与 `preset-ai-sheet` 预设，以及如何把标准模式能力、AI 工具集和 AI 表格读写工具组合起来。
- Cordis 运行时如何加载 bundle、合并预设、处理隔离分组。
- DSH 的 Host 模块（`index.js`）如何注册路由、注入 `webServer`、提供静态页面与本地 API。
- Client 侧如何通过 DSH Panel/Tab 访问 `/ai-sheet` 与 `/api/ai-sheet`。
- 插件间的通信模型在本仓库中的体现：事件总线、系统提示注入、事务与共享 Store。
- 版本兼容性、向后兼容策略以及迁移注意事项。

## 项目结构
dsh-ai-sheet 采用“Host 半 + 预设半 + 工具入口 + 客户端面板”的分层组织方式：

| 路径 | 职责 | 关键行为 |
|---|---|---|
| `index.js` | Host 半主模块 | 暴露插件名、配置校验、`apply(ctx, config)`、依赖注入、Web 前缀路由与状态管理 |
| `client.js` | Client 半 | 向 DSH 前端注册侧边栏图标、主页和可选的浏览器标签页，通过 REST 同步地址与表格信息 |
| `tools.js` | 预设半工具集合 | 注册表格读取、写入、导入、事务等工具；向系统提示注入表格上下文 |
| `lib/app.js` | 共享 Store 与操作入口 | 解析数据目录、创建单例 Store、导出统一业务操作方法 |
| `cordis.patch.yml` | Cordis Bundle Patch | 插入 ai-sheet Host、引入 preset-ai-sheet 预设并启用 ai-sheet-tools |
| `package.json` | 包元数据 | 声明 `dsh.bundle.patch`、`dsh.client`、可导出条目与打包资源 |
| `lib/` | 数据持久化、单元格、错误、事务、导入 | 具体数据表格式与导入实现不在本文重点 |

```mermaid
graph TB
  cordis["Cordis 运行时<br/>加载 bundle 补丁"] --> patch["cordis.patch.yml"]
  patch --> host["Host 模块<br/>index.js"]
  patch --> preset["预设 preset-ai-sheet<br/>包含标准插件组"]
  preset --> tools_preset["ai-sheet-tools 工具入口<br/>tools.js"]
  host --> web_static["/ai-sheet/*<br/>静态网页"]
  host --> api_routes["/api/ai-sheet/*<br/>表格 API"]
  client["Client 面板<br/>client.js"] --> api_routes
  client --> web_static
  api_routes --> app_lib["lib/app.js<br/>Store/操作"]
  tools_preset --> app_lib
```

**图示来源**
- [cordis.patch.yml:1-149](../../../../../cordis.patch.yml#L1-L149)
- [index.js:177-413](../../../../../index.js#L177-L413)
- [tools.js:1-40](../../../../../tools.js#L1-L40)
- [lib/app.js:1-24](../../../../../lib/app.js#L1-L24)
- [package.json:1-67](../../../../../package.json#L1-L67)

**章节来源**
- [package.json:1-67](../../../../../package.json#L1-L67)
- [cordis.patch.yml:1-149](../../../../../cordis.patch.yml#L1-L149)

## 核心组件
- **插件出口定义**  
  package.json 指定 main 为 `index.js`，tools 入口为 `./tools.js`，同时暴露 `./client` 和 locale/icon/package.json 等资源。这意味着 Cordis 和 DSH 宿主都能分别装载 Host 逻辑、工具与客户端片段。

- **Bundle Patch 入口**  
  package.json 中 `dsh.bundle.patch` 指向 `./cordis.patch.yml`，表明该插件不是简单被 require，而是以 Cordis bundle patch 形式参与 DSH 应用打包与启动。

- **客户端注册方式**  
  `dsh.client.platform=web` 且 `immediately=true`，表示客户端模块会在 Web 环境中尽早加载，并通过全局模块加载器动态注入面板。

- **依赖边界**  
  runtime 依赖用于 xlsx/pdf/docx 表格导入；peerDependencies 要求 `@deepseek-ai/schemastery`，因为 Host 模块用其做配置校验。

**章节来源**
- [package.json:1-67](../../../../../package.json#L1-L67)
- [index.js:1-40](../../../../../index.js#L1-L40)

## 架构总览
从 Cordis 启动到 DSH 可用 AI 表格能力的流程如下：

```mermaid
sequenceDiagram
    participant User as "用户"
    participant Cordis as "Cordis 运行时"
    participant Patch as "cordis.patch.yml"
    participant Preset as "preset-ai-sheet"
    participant Host as "Host 模块 index.js"
    participant Tools as "ai-sheet-tools tools.js"
    participant Client as "client.js"
    participant Store as "lib/app.js 与 lib/store.js"

    User->>Cordis: "启动 DSH 应用"
    Cordis->>Patch: "读取 bundle patch"
    Patch-->>Cordis: "插入 ai-sheet Host"
    Patch-->>Cordis: "注册 preset-ai-sheet"
    Cordis->>Preset: "展开预设中的插件与分组"
    Cordis->>Tools: "按需挂载工具"
    Cordis->>Host: "调用 apply(ctx, config)"
    Host->>Store: "初始化 SheetStore"
    Host->>Cordis: "inject(['webServer']) 注册 /ai-sheet 与 /api/ai-sheet"
    Client->>Client: "加载面板并显示入口"
    Client->>Host: "请求 /api/ai-sheet/state"
    Host->>Store: "获取表格状态"
    Tools->>Store: "读写表格数据"
```

**图示来源**
- [package.json:41-63](../../../../../package.json#L41-L63)
- [cordis.patch.yml:1-149](../../../../../cordis.patch.yml#L1-L149)
- [index.js:177-413](../../../../../index.js#L177-L413)
- [tools.js:1-40](../../../../../tools.js#L1-L40)
- [lib/app.js:1-24](../../../../../lib/app.js#L1-L24)

### Host 模块的职责边界
- 对外暴露 `name`、`inject=[]`、`Config` 和默认导出 `apply(ctx, rawConfig)`。
- 通过 `configure(dataDir)` 创建或复用 Store 单例。
- 注入 DSH 的 `webServer`，并注册两个 prefix 路由：
  - `/ai-sheet/*`：托管静态 HTML、JS、CSS 和导入文件。
  - `/api/ai-sheet/*`：返回状态、维护设置、打开浏览器、列出表格、读写表格、分享与活跃工作表。
- 使用 `ctx.effect` 注册生命周期钩子，在卸载时释放依赖注入。

### 客户端面板的职责边界
- 使用 `window.__ModuleLoader__.load` 注册模块 ID `dsh-ai-sheet`。
- 注册全局面板入口，展示当前可用地址、复制地址、覆盖 `publicUrl`、列出本地表格并支持开启 AI 表格会话。
- 当安装 `dsh-better-sidebar` 时再注册一个内嵌 iframe 的浏览器标签页。

### 工具的契约边界
- 导出 `name='ai-sheet-tools'` 和依赖数组 `['tools', 'systemPrompt']`。
- 提供列表、读、写、删除、导入、原子批量变更及事务类工具。
- 所有错误会包装为标准错误结构，供上层判断是否需要重新读取表格。

**章节来源**
- [index.js:160-413](../../../../../index.js#L160-L413)
- [client.js:1-60](../../../../../client.js#L1-L60)
- [tools.js:1-100](../../../../../tools.js#L1-L100)
- [lib/app.js:1-60](../../../../../lib/app.js#L1-L60)

## 详细组件分析

### `cordis.patch.yml`：Bundle Patch 结构与预设组合
`cordis.patch.yml` 定义了 Cordis 如何修改 DSH 的内置 Bundle。关键字段包括：

| 字段 | 含义 | 在本项目中的作用 |
|---|---|---|
| `insert` | 在 Cordis Bundle 中插入新节点 | 插入 ai-sheet Host 与 preset-ai-sheet |
| ai-sheet Host | 名称、配置 | 启用 `openInBrowser: true`，作为 Host 半接入 DSH |
| preset-ai-sheet | 引用外部预设包并给出 id/name/description/order/plugins | 将标准能力与 AI 表格工具组合成“AI 表格模式” |
| plugins | 预设中包含的具体插件 | persona、agent-instructions、time-context、bash/pwsh/fs/jobs/schedule、filesystem skill、goal、plan-mode、compaction、subagent/workflow、tool-ask-user/todo/web/present/office/plugin-manager/market 等 |
| cordis:group | Cordis 内部分组标记 | 对 planning、compaction、delegation 三类插件进行功能分组与隔离 |
| isolate | 对分组启用运行期隔离能力 | planMode、compaction、workflowEngine、toolResultPruner |
| disabled | 条件禁用插件 | win32 下禁用 bash，非 win32 禁用 pwsh；根据 profileContext 禁用 plugin-manager |
| !!js | YAML 中直接求值的 JavaScript | 条件表达式、计算技能目录路径、拼接 DSH_INSTALL_DIR |

#### ai-sheet 与 ai-sheet-tools 两个 preset 的关系
- 项目自身并不直接导出名为 `preset-ai-sheet` 的 Node 模块；而是在 bundle patch 中以字符串 `'@deepseek-ai/dsh-agent-preset'` 引用标准 Agent 预设包。
- 项目中真正由这个仓库导出的预设是 `ai-sheet-tools`，它在 cordis.patch.yml 中作为 preset 内的最后一个插件出现，并把表格工具挂载进 AI 表格模式。
- 因此存在两个层次：
  1. Cordis 层：**preset-ai-sheet** 是外部 Agent 预设，描述标准模式插件集合。
  2. 项目层：**ai-sheet-tools** 是本仓库提供的工具集合，被 preset 装配进入 AI 表格模式。

```mermaid
flowchart TD
  A["cordis.patch.yml insert"] --> B["Host 节点<br/>id=ai-sheet"]
  A --> C["预设节点<br/>id=preset-ai-sheet"]
  C --> D["@deepseek-ai/dsh-agent-preset"]
  D --> E["标准模式插件集合"]
  E --> F["ai-sheet-tools 工具"]
  E --> G["计划阶段规划插件"]
  E --> H["压缩与结果裁剪插件"]
  E --> I["子代理与工作流插件"]
  F -.-> J["AI 表格数据读写与导入"]
```

**图示来源**
- [cordis.patch.yml:1-149](../../../../../cordis.patch.yml#L1-L149)

#### 依赖注入配置
cordis.patch.yml 本身不直接声明 inject；真正的依赖注入发生在具体模块：
- Host 模块 `index.js` 导出 `inject = []`，并在运行期通过 `ctx.inject(['webServer'], ...)` 拿到 DSH 的 webServer 实例。
- 工具模块 `tools.js` 导出 `inject = ['tools', 'systemPrompt']`，通过 DSH 运行时注入工具集与系统提示注入点。
- bundle patch 中对一些插件使用 `disabled: !!js ...` 控制是否在特定平台或上下文中启用，这构成隐式的环境相关依赖。

**章节来源**
- [cordis.patch.yml:1-149](../../../../../cordis.patch.yml#L1-L149)
- [index.js:1-40](../../../../../index.js#L1-L40)
- [index.js:177-220](../../../../../index.js#L177-L220)
- [tools.js:1-30](../../../../../tools.js#L1-L30)

#### 生命周期钩子注册
- `index.js` 的 `apply(ctx, config)` 是最早的生命周期入口，负责创建 Store、构建路由、注册静态文件和服务接口。
- 通过 `ctx.inject(['webServer'], handler)` 拿到 webServer，并返回一个销毁函数。
- 通过 `webCtx.effect(...)` 注册静态路由和 API 路由，这两个 effect 会在宿主需要时清理。
- `apply` 最终返回的函数在依赖注入失效时被调用，用于执行 `disposeInject()`。

```mermaid
flowchart TD
  Start["apply(ctx, config)"] --> InitStore["初始化 Store 与日志"]
  InitStore --> Router["创建内部路由器"]
  Router --> Inject["ctx.inject(['webServer'])"]
  Inject --> RegisterStatic["webCtx.effect 注册 /ai/static"]
  Inject --> RegisterApi["webCtx.effect 注册 /api routes"]
  RegisterStatic --> Ready["插件就绪"]
  RegisterApi --> Ready
  Ready --> Dispose["返回销毁函数"]
  Dispose --> Cleanup["调用 disposeInject()"]
```

**图示来源**
- [index.js:177-220](../../../../../index.js#L177-L220)
- [index.js:220-413](../../../../../index.js#L220-L413)

**章节来源**
- [index.js:160-220](../../../../../index.js#L160-L220)
- [index.js:300-413](../../../../../index.js#L300-L413)

### 插件加载机制：Cordis Bundle 打包过程
Cordis 加载 dsh-ai-sheet 的关键步骤如下：

1. DSH 启动过程中发现 package.json 的 `dsh.bundle.patch` 指向 `./cordis.patch.yml`。
2. Cordis 读取 bundle patch，并将 `insert` 列表插入到现有 Cordis Bundle 结构中。
3. Host 插件 ai-sheet 被注册，Cordis 调用其 default export `apply(ctx, config)`。
4. preset-ai-sheet 被展开，按顺序装配 persona、agent-instructions、time-context、shell 工具、文件系统、skill、命令、计划、压缩、工作流等插件。
5. ai-sheet-tools 作为最后一步的工具集合被挂载。
6. 当 webServer 就绪后，Host 模块动态注册 `/ai-sheet` 和 `/api/ai-sheet`。
7. Client 模块在 Web 环境中加载，并通过 DSH 前端系统注册面板、主页和内嵌浏览器标签。

#### 预设合并策略
cordis.patch.yml 没有显式声明“合并规则”，实际策略来源于 DSH 的 Cordis Bundle 机制和本文件的结构设计：
- `insert` 追加新的顶层节点，而不是覆盖已有 Cordis Bundle 内容。
- preset-ai-sheet 只是把大量子插件组织到一个模式里，并不会覆盖其他已存在模式，除非 DSH 的运行模式选择只加载某个 preset。
- group 节点用于组织逻辑相近的插件集合，例如规划、压缩和工作流，而不一定是“替换”。

#### 冲突解决规则
本项目没有定义插件 id 冲突的直接解决代码，主要依靠：
- bundle patch 使用 id 而非命名空间覆盖：如果 Cordis 已有同名 id，通常应以 Cordis 层合并/冲突策略为准。
- disabled 条件避免冲突场景，例如在 Windows 上禁用 `tool-bash`，在非 Windows 上禁用 `tool-pwsh`。
- 条件禁用插件管理器与市场工具，使其仅在具备上下文或显式启用的场景中生效。

```mermaid
flowchart TD
  Load["加载 cordis.patch.yml"] --> InsertTop["插入 ai-sheet 与 preset-ai-sheet"]
  InsertTop --> ExpandPreset["展开 preset-ai-sheet 的 plugins"]
  ExpandPreset --> GroupNodes["识别 cordis:group"]
  GroupNodes --> ApplyIsolate["应用 isolate 策略"]
  ApplyIsolate --> ResolveDisabled["评估 disabled 条件"]
  ResolveDisabled --> MountTools["挂载 ai-sheet-tools 工具"]
  MountTools --> Ready["等待 Host inject webServer"]
```

**图示来源**
- [cordis.patch.yml:1-149](../../../../../cordis.patch.yml#L1-L149)

**章节来源**
- [package.json:41-63](../../../../../package.json#L41-L63)
- [cordis.patch.yml:1-149](../../../../../cordis.patch.yml#L1-L149)

### Host 模块：DSH 框架中的注册与运行
Host 模块承担以下核心职责：

- **环境常量与路径**  
  确定 `WEB_DIR`、`API_PREFIX=/api/ai-sheet`、`APP_PREFIX=/ai-sheet`，并以 `maxBytes` 限制请求体大小。
  
- **配置验证**  
  通过 schema 校验 dataDir 和 openInBrowser，默认值确保在未配置时仍能自动打开浏览器服务。
  
- **数据目录**  
  默认使用 `DSH_HOME/ai-sheet`；如果没有设置 `DSH_HOME`，则回退到用户目录下的 `.dsh/ai-sheet`。
  
- **路由设计**  
  - `/state`：返回页面 URL、公开地址、数据目录、是否允许自动打开浏览器与 Store 的公开状态。
  - `/settings`：保存 publicUrl，并重算返回状态。
  - `/open`：根据当前 URL 或直接打开浏览器，可附加 sheet 查询参数。
  - `/sheets`：列表、新建、更新、删除表格。
  - `/sheets/:id/revison`、`/sheets/:id/share`、`/share/:token`、`/share/:token/save-copy`：分享与版本相关能力。
  - `/active`：同步前端活动工作表。
  
- **静态页面保护**  
  通过路径白名单与目录根检查防止路径穿越；未知后缀返回 404，无扩展名的路径尝试返回 index.html，若未构建则返回 503。
  
- **错误传播**  
  统一给错误附加 HTTP status、code、currentRev，使 DSH 上层可以区分非法参数、冲突更新、服务端异常。

```mermaid
classDiagram
    class IndexModule {
        +string name
        +Array inject
        +Config schema
        +apply(ctx, rawConfig) Function
        -createRouter() Object
        -buildState(webServer, store, config) Object
        -serveStatic(req, res, pathname) Promise
    }

    class Router {
        +routes Array
        +add(method, pattern, handler) void
        +match(method, pathname) Object
    }

    class Store {
        +dataDir string
        +listSheets() Array
        +sheetById(id) Sheet
        +createSheet(name) Sheet
        +updateSheet(id, data, opts) Sheet
        +deleteSheet(id) Sheet
        +setActive(sheet_id, worksheet) Object
        +getActive() Object
        +share(token) Share
        +unshare(token) boolean
        +saveCopy(token) Sheet
    }

    IndexModule --> Router : "管理 API 路由"
    IndexModule --> Store : "读写表格状态"
```

**图示来源**
- [index.js:1-80](../../../../../index.js#L1-L80)
- [index.js:80-176](../../../../../index.js#L80-L176)
- [index.js:177-413](../../../../../index.js#L177-L413)
- [lib/app.js:1-40](../../../../../lib/app.js#L1-L40)

**章节来源**
- [index.js:1-176](../../../../../index.js#L1-L176)
- [index.js:177-413](../../../../../index.js#L177-L413)

### 客户端与 Host 的交互流程
client.js 在 DSH 前端加载，主要行为如下：
1. 通过 `window.__ModuleLoader__.load` 挂载模块 `dsh-ai-sheet`。
2. 注册侧边栏面板图标与主页面板，面板 ID 固定为 `ai-sheet`。
3. 通过 REST 请求 `/api/ai-sheet/state` 拉取可用 URL。
4. 用户输入自定义地址时调用 `/api/ai-sheet/settings` 保存。
5. “在浏览器中打开”调用 `/api/ai-sheet/open`。
6. 列出本地表格并支持打开指定 sheet。
7. 当安装 better-sidebar 时额外渲染 iframe 页签。

```mermaid
sequenceDiagram
    participant DSHUI as "DSH 前端界面"
    participant Loader as "ModuleLoader"
    participant Panel as "ai-sheet 面板"
    participant Api as "/api/ai-sheet"
    participant Server as "index.js Host"

    DSHUI->>Loader: "加载 dsh-ai-sheet 客户端"
    Loader-->>Panel: "注册面板与主页"
    Panel->>Api: "GET /api/ai-sheet/state"
    Server-->>Panel: "{url, publicUrl, sheets, ...}"
    Panel->>Api: "POST /api/ai-sheet/open"
    Server->>Server: "spawn 系统浏览器进程"
    Server-->>Panel: "{opened:true, url}"
    Panel->>Api: "POST /api/ai-sheet/sheets"
    Server->>Server: "store.createSheet()"
    Server-->>Panel: "{id,name,...}"
```

**图示来源**
- [client.js:1-120](../../../../../client.js#L1-L120)
- [index.js:220-300](../../../../../index.js#L220-L300)

**章节来源**
- [client.js:1-120](../../../../../client.js#L1-L120)
- [index.js:220-300](../../../../../index.js#L220-L300)

### 插件间通信机制
当前代码库没有实现独立的事件总线或自定义 IPC 通道；插件协作通过以下机制完成：

| 机制 | 表现 | 适用场景 |
|---|---|---|
| 工具接口 | `tools.js` 向 DSH 注册表格工具，Agent 插件可通过这些工具调用表格能力 | AI 表格读写、导入、事务 |
| 系统提示注入 | tools.js 声明依赖 `systemPrompt`，可在对话开始时注入表格上下文与规则 | 让模型理解当前表格结构和使用约束 |
| 共享 Store | lib/app.js 导出单例 Store，Host 路由与工具共享同一数据状态 | 浏览器页面、Agent 工具、分享能力保持一致 |
| 乐观并发与事务 | 工具层支持 expect_rev、begin/commit/rollback 事务，避免覆盖更新 | 多端或多次调用场景的一致性 |
| DSH 运行时上下文 | Host 使用 `ctx.inject(['webServer'])`，tools 使用 `ctx.inject(['tools','systemPrompt'])` | 与 DSH 内核扩展点协作 |
| Cordis 分组与隔离 | cordis.patch.yml 中使用 `isolate` 控制 planMode、compaction、workflowEngine | 复杂任务在不同执行模式下互不干扰 |

#### 事务型数据流
```mermaid
flowchart TD
  Begin["begin_sheet_transaction(txn)"] --> Pending["写入类工具写入事务副本"]
  Read["读取类工具"] --> MaybeTxn{"有 txn 吗?"}
  MaybeTxn -->|是| TxnRead["从事务暂存读"]
  MaybeTxn -->|否| NormalRead["从已提交存储读"]
  Pending --> Commit["commit_sheet_transaction(txn)"]
  Commit --> ApplyBatch["原子应用批操作"]
  ApplyBatch --> Committed["Store 更新 rev"]
  Rollback["rollback_sheet_transaction(txn)"] --> Invalidated["事务作废"]
```

**图示来源**
- [tools.js:1-100](../../../../../tools.js#L1-L100)

**章节来源**
- [tools.js:1-100](../../../../../tools.js#L1-L100)
- [lib/app.js:40-120](../../../../../lib/app.js#L40-L120)

### 版本兼容性策略
本仓库通过以下方式体现版本兼容策略：

- **配置结构校验**  
  Host 模块使用 `z.object({...})` 定义 Config，仅允许 dataDir 与 openInBrowser。新增字段不会破坏旧配置，但超出 schema 的配置会被拒绝，这是显式的向后兼容边界。
- **Node 模块导出稳定性**  
  exports 保持 `.`、`./tools`、`./client`、locale 和 icon 的稳定入口，便于 Cordis 和 DSH 上层长期引用。
- **Bundle Patch 非侵入性**  
  通过 cordis.patch.yml 的 `insert` 注入，而不是改写已有 Cordis Bundle，降低对 DSH 内部结构的破坏风险。
- **协议错误携带 code 与 currentRev**  
  工具层与路由层统一输出 code，配合 currentRev，让上层能识别冲突并提示重试。

#### 迁移指南建议
- 如果要升级数据结构，优先在 Store 层做兼容转换，并保持 lib/app.js 的操作方法语义稳定。
- 如果要修改 Host 配置字段，需在 `Config` schema 中新字段并给出默认值，同时逐步废弃旧字段。
- 如果要变更 tools.js 暴露的工具签名，应先保留旧版参数映射，并增加版本号或别名，避免 Agent 工具链突然失效。
- 对于 bundle patch 新增插件，建议使用明确的 id 与 group，避免与上游 DSH 或用户自定义 preset 产生 id 冲突。

**章节来源**
- [index.js:21-33](../../../../../index.js#L21-L33)
- [package.json:10-24](../../../../../package.json#L10-L24)
- [package.json:41-63](../../../../../package.json#L41-L63)
- [tools.js:1-40](../../../../../tools.js#L1-L40)

### 自定义插件开发指南
若要在 dsh-ai-sheet 中扩展能力，建议遵循以下方案：

#### 扩展 Host 半
- 在 index.js 的基础上新增路由，注意不要破坏现有 `/api/ai-sheet/*` 语义。
- 新增配置字段时务必加入 zod schema，并提供默认值。
- 如果需要访问 DSH 其他模块，继续使用 `ctx.inject([...])`，不要在 apply 中硬依赖 Cordis 内部对象。
- 静态资源路径始终基于 WEB_DIR，避免越界。

#### 扩展预设半工具
- 在 tools.js 中新增工具函数，并纳入统一的 toolGuard 与事务包装。
- 若新增工具依赖其他 DSH 能力，在 module 顶部声明对应 inject。
- 所有失败路径应抛出带 code 的错误，必要时附带 currentRev。
- 如果工具可跨 agent 并行调用，需要考虑 agentKey 与事务隔离键。

#### 发布与打包
- 更新 package.json 的 version 与 description。
- 如需新增入口模块，更新 exports 与 dsh.bundle.patch。
- 如需新增 bundle patch，请在 cordis.patch.yml 中使用稳定 id 并结合 disabled 条件控制平台差异。

#### 最佳实践
- 对批量修改使用事务或批处理工具，避免多个工具调用造成中间态。
- 对可能失败的网络或磁盘操作先校验参数与环境。
- 日志使用 `ctx.logger.info/warn`，不要把敏感数据打印到控制台。
- 静态文件服务要防御路径穿越，永远校验候选路径是否位于 WEB_DIR。
- 面向 Agent 的工具描述应保持明确参数语义，尤其是 sheet_id 与 expect_rev。

**章节来源**
- [index.js:21-33](../../../../../index.js#L21-L33)
- [index.js:300-413](../../../../../index.js#L300-L413)
- [tools.js:100-200](../../../../../tools.js#L100-L200)
- [package.json:41-63](../../../../../package.json#L41-L63)

## 依赖关系分析
dsh-ai-sheet 的核心依赖关系如下：

| 依赖方向 | 说明 |
|---|---|
| package.json → cordis.patch.yml | 声明 bundle patch 位置 |
| cordis.patch.yml → index.js | 通过 id 或 external preset 把 ai-sheet 或标准模式接入 Cordis |
| cordis.patch.yml → tools.js | preset 装配 ai-sheet-tools |
| index.js → lib/app.js | 使用 configure/getStore 访问共享 Store |
| tools.js → lib/app.js | 使用导出操作完成表格读写与导入 |
| client.js → /api/ai-sheet* | 通过 REST 与 Host 协调 |
| index.js → node:* | 读取文件、子进程打开浏览器、URL、路径、fs 流 |

```mermaid
graph LR
  pkg["package.json"] --> yml["cordis.patch.yml"]
  yml --> idx["index.js"]
  yml --> tjs["tools.js"]
  idx --> lapp["lib/app.js"]
  tjs --> lapp
  cli["client.js"] --> idx
```

**图示来源**
- [package.json:1-67](../../../../../package.json#L1-L67)
- [cordis.patch.yml:1-149](../../../../../cordis.patch.yml#L1-L149)
- [index.js:1-40](../../../../../index.js#L1-L40)
- [tools.js:1-40](../../../../../tools.js#L1-L40)
- [lib/app.js:1-24](../../../../../lib/app.js#L1-L24)

**章节来源**
- [package.json:1-67](../../../../../package.json#L1-L67)
- [cordis.patch.yml:1-149](../../../../../cordis.patch.yml#L1-L149)
- [index.js:1-40](../../../../../index.js#L1-L40)
- [tools.js:1-40](../../../../../tools.js#L1-L40)
- [lib/app.js:1-24](../../../../../lib/app.js#L1-L24)

## 性能考量
- **静态资源缓存**：assets 目录下的文件使用长缓存不可变策略，减少重复请求。
- **请求体限制**：HTTP 层限制 40MB 请求体，避免大表上传拖垮服务器。
- **分页与截断**：读取单元格支持 max_cells；导入时超过上限的部分会被记录 truncated。
- **流式响应**：静态文件使用流式传输，避免整文件加载到内存。
- **Store 单例**：lib/app.js 使用模块级 store，避免每次请求重建数据目录连接。
- **浏览器子进程**：openInBrowser 使用 detached 子进程并 unref，避免阻止 Node 退出。

[本节为通用性能建议，无需具体文件来源]

## 故障排查指南
| 现象 | 可能原因 | 处理方法 |
|---|---|---|
| 访问 `/ai-sheet` 返回 503 | web/index.html 未构建或路径不存在 | 执行 npm run build:dsh，确保 web 文件夹存在 |
| 访问 `/ai-sheet` 返回 404 | 请求路径带有已知扩展名但不存在 | 检查资源文件名是否正确，避免重定向误判 |
| 点击“打开表格”无效 | webServer.getOrigin 不可用 | 确认 DSH webServer 已就绪且端口可达 |
| 打开浏览器被拒绝 | openInBrowser=false | 修改 ai-sheet 插件配置，或在 Settings 中关闭限制 |
| 写入表格报 409 | optimistic concurrency failed | 使用最新 baseRev/rev 重试，避免覆盖其它会话改动 |
| 工具返回 code=AI_SHEET_ERROR | 工具通用错误封装 | 查看 message 中 state 与 code，判断是否需要刷新或重新读取 |
| cordis 启动后未挂载 ai-sheet-tools | preset-ai-sheet 未启用或目标 DSH 预设不包含 | 确认 bundle patch 有效且 DSH 加载了 AI 表格模式 |

**章节来源**
- [index.js:130-176](../../../../../index.js#L130-L176)
- [index.js:220-300](../../../../../index.js#L220-L300)
- [tools.js:1-40](../../../../../tools.js#L1-L40)
- [lib/app.js:120-234](../../../../../lib/app.js#L120-L234)

## 结论
dsh-ai-sheet 是一个围绕 Cordis bundle patch 构建的 DSH 插件。它通过 cordis.patch.yml 将 ai-sheet Host 与标准 Agent 预设组装成“AI 表格模式”，并由 index.js 暴露表格页面、REST API 与 Store 管理能力，tools.js 暴露 Agent 可调用的表格工具，client.js 提供 DSH 前端面板与浏览器集成。

其关键优势是：
- 通过 bundle patch 与外部 preset 解耦，不必重写整个 DSH Agent 行为。
- 通过共享 Store、乐观并发与事务保证多端一致性。
- 通过 Cordis 分组与隔离能力，让计划阶段、压缩阶段与工作流引擎彼此独立。
- 通过清晰的 Host/API/Client/Tools 分层，便于继续扩展和维护。

未来扩展时应优先保持配置 schema、工具签名和 bundle patch 的兼容性，并通过事务和错误码提升 Agent 工具的可恢复性。

[本节为总结性内容，无需具体文件来源]

## 附录

### Host API 参考摘要
| 方法 | 路径 | 用途 | 重要行为 |
|---|---|---|---|
| GET | `/api/ai-sheet/state` | 获取页面地址、公开地址、数据目录与表格状态 | 自动推导 origin，受 settings.publicUrl 影响 |
| POST | `/api/ai-sheet/settings` | 保存 publicUrl | 保存后返回新 state |
| POST | `/api/ai-sheet/open` | 用系统浏览器打开表格页面 | 可加 sheet 查询参数，支持 openInBrowser 控制 |
| GET | `/api/ai-sheet/sheets` | 列举表格 | 返回列表 |
| POST | `/api/ai-sheet/sheets` | 新建表格 | 返回新表格元信息 |
| PUT | `/api/ai-sheet/sheets/:id` | 更新表格数据 | 支持 baseRev 乐观并发校验 |
| DELETE | `/api/ai-sheet/sheets/:id` | 删除表格 | 删除后返回成功 |
| GET | `/api/ai-sheet/sheets/:id/revision` | 读取表格 revision | 不存在返回 404 |
| POST | `/api/ai-sheet/sheets/:id/share` | 生成分享链接 | 返回 share token |
| DELETE | `/api/ai-sheet/sheets/:id/share` | 取消分享 | 返回成功 |
| GET | `/api/ai-sheet/share/:token` | 读取可分享表格快照 | 返回表格基本信息 |
| POST | `/api/ai-sheet/share/:token/save-copy` | 将分享内容另存为新表格 | 返回新表格 id |
| POST | `/api/ai-sheet/active` | 设置活动表格与工作表 | 可为空以清除活动状态 |

**章节来源**
- [index.js:220-380](../../../../../index.js#L220-L380)

### 预设装配清单
cordis.patch.yml 中 preset-ai-sheet 装配的典型能力包括：
- 人格与指令：persona、agent-instructions。
- 时间与上下文：time-context。
- Shell 工具：bash 或 pwsh 根据操作系统二选一。
- 文件系统：tool-fs、tool-fs-search、skill-filesystem。
- 作业与调度：tool-jobs、tool-schedule。
- 目标与命令：command-goal、tool-goal。
- 计划阶段：planning、plan-mode。
- 压缩：compaction-basic、command-compact、tool-result-pruner。
- 子代理与工作流：tool-subagent-control、tool-subagent、tool-subagent-fork、workflow-ptc、tool-workflow。
- 用户交互：tool-ask-user、tool-todo、tool-web、present、tool-office。
- 插件生态：tool-plugin-manager、tool-plugin-market（可能被条件禁用）。
- 表格能力：ai-sheet-tools。

**章节来源**
- [cordis.patch.yml:1-149](../../../../../cordis.patch.yml#L1-L149)