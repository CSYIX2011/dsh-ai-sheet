# Host 模块架构

<cite>
**本文引用的文件**   
- [index.js](../../../../../index.js)
- [client.js](../../../../../client.js)
- [lib/app.js](../../../../../lib/app.js)
- [tools.js](../../../../../tools.js)
- [web/index.html](../../../../../web/index.html)
- [package.json](../../../../../package.json)
</cite>

## 目录
1. [简介](#简介)
2. [项目结构](#项目结构)
3. [核心组件](#核心组件)
4. [架构总览](#架构总览)
5. [详细组件分析](#详细组件分析)
6. [依赖关系分析](#依赖关系分析)
7. [性能与容量特性](#性能与容量特性)
8. [故障排查指南](#故障排查指南)
9. [结论](#结论)
10. [附录：Host 生命周期图](#附录host-生命周期图)

## 简介
本文件围绕 dsh-ai-sheet 插件的 Host 模块展开，目标是回答以下问题：
- `index.js` 作为宿主入口如何初始化 Express 或 DSH webServer、注册 `/api/ai-sheet/*` 接口、提供 `/ai-sheet/*` 静态资源。
- 系统浏览器自动启动逻辑如何工作。
- `client.js` 的侧边栏 UI 组件如何组织并调用 Host API。
- Host 层如何将 HTTP 请求映射到内部表格业务逻辑，错误如何处理，以及是否存在显式安全认证。
- 客户端与服务端的通信协议（HTTP + JSON），当前是否使用 WebSocket，以及事件订阅模型。
- Host 加载、路由注册与 UI 初始化之间的时序关系。

本项目不是传统 Express 应用；它通过 DSH 插件机制暴露路由、注入 webServer、并在前端以零构建方式注册面板。因此，“Express 应用初始化”实际等价于“插件 apply 与 DSH webServer 前缀路由注册”。

## 项目结构
从 Host 视角看，重要文件和职责如下：

| 文件 | 职责 |
|---|---|
| `index.js` | Host 插件主逻辑：配置解析、简单路由器、状态与设置 API、打开浏览器、静态资源服务、API 与 Web 路由注册、错误统一处理。 |
| `lib/app.js` | 插件内部共享单例：数据目录、`SheetStore` 初始化、表格读写与导入等业务操作封装。 |
| `tools.js` | AI 工具集与事务机制，与 `lib/app.js` 一起构成 Agent 可使用的表格能力。 |
| `client.js` | 侧边栏 UI 和嵌入页面标签页，面向 DSH 前端容器暴露 React 控件。 |
| `web/index.html` | Vite 构建产物中的入口 HTML，由 Host 静态服务返回。 |
| `package.json` | 插件名称、exports、DSH 前端配置等元信息。 |

```mermaid
graph TB
    ClientUI["客户端 UI<br/>client.js"] --> REST["REST API<br/>/api/ai-sheet/*"]
    ClientUI --> WebApp["网页应用<br/>/ai-sheet/*"]
    REST --> Router["内置轻量路由器"]
    Router --> Store["表格存储层<br/>lib/app.js + SheetStore"]
    WebApp --> Static["静态文件服务<br/>index.js"]
    Static --> WebDir["web 目录"]
    DSH["DSH webServer"] --> PluginIndex["索引插件 index.js"]
    Plugins["其他插件"] --> DSH
    PluginIndex --> DSH
```

**图表来源**
- [index.js:1-200](../../../../../index.js#L1-L200)
- [index.js:201-413](../../../../../index.js#L201-L413)
- [lib/app.js:1-200](../../../../../lib/app.js#L1-L200)
- [web/index.html:1-13](../../../../../web/index.html#L1-L13)
- [package.json:1-67](../../../../../package.json#L1-L67)

**章节来源**
- [index.js:1-120](../../../../../index.js#L1-L120)
- [lib/app.js:1-20](../../../../../lib/app.js#L1-L20)
- [package.json:1-67](../../../../../package.json#L1-L67)

## 核心组件
### 索引插件 Host：`index.js`
- **配置对象**  
  通过 schemastery 定义 `dataDir` 与 `openInBrowser` 两个可选配置项。`dataDir` 决定表格数据根目录；`openInBrowser` 控制是否允许调用 Open API 直接调起系统浏览器。
- **MIME 表**  
  提供对 HTML、JS、CSS、图片、字体、WASM、PDF、Map 等常见资源的类型映射。
- **JSON 响应帮助函数**  
  `sendJson` 统一设置 `application/json; charset=utf-8`、`cache-control: no-store`、长度头与额外头部。
- **请求体读取器**  
  `readJsonBody` 流式累计字节，默认最大 40 MiB，超出抛出带 `status: 413` 的错误；非合法 JSON 抛出 `status: 400`。
- **浏览器启动**  
  在 Windows 上调用 `cmd.exe /c start "" <url>`；macOS 使用 `open`；Linux 使用 `xdg-open`。子进程分离后 `unref()` 脱离 Node 进程管理。
- **轻量路由器**  
  维护 `{method, regex, names, handler}` 列表，支持 `:param` 路径参数并解码为查询参数对象。未匹配时返回 null。
- **状态构造**  
  `buildState` 从 DSH webServer 动态获取 origin，结合 settings 中的 `publicUrl` 计算最终 URL，并聚合 dataDir、count、sheets、active 等公开状态。
- **静态资源服务**  
  仅响应 GET/HEAD；`/ai-sheet` 重定向到 `/ai-sheet/`；深层链接不存在扩展名时回退到 `index.html`；带 hash 的资源走不可变缓存，其余不缓存；拒绝越界路径并返回 403；未构建时返回 503。
- **WebServer 注入与前缀路由**  
  通过 `ctx.inject(['webServer'])` 获取 DSH 的 webServer，并注册两个 prefix 路由：
  - `/ai-sheet`：静态资源。
  - `/api/ai-sheet`：内部 API。
- **错误桥接**  
  API 路由将内部抛出的错误转换为带 `error`、可选 `code`、`currentRev` 的 JSON；400+ 类正常日志警告，500+ 类记录 warning，未发送响应头时使用 destroy 保护连接。

**章节来源**
- [index.js:12-120](../../../../../index.js#L12-L120)
- [index.js:121-200](../../../../../index.js#L121-L200)
- [index.js:201-358](../../../../../index.js#L201-L358)
- [index.js:359-413](../../../../../index.js#L359-L413)

### 表格业务层：`lib/app.js`
- **数据目录**  
  优先 `process.env.DSH_HOME`，否则退回到用户目录下 `.dsh/ai-sheet`。
- **单例 store**  
  `configure` 创建 `SheetStore`，相同目录复用；`getStore` 懒初始化。
- **表格解析策略**  
  优先级：显式 sheetId > 活动表格 > 唯一表格；若多个且无活动则抛出业务错误。
- **写入事务化**  
  `commit` 通过 `replaceData` 原子写入数据和行列尺寸，并可设置 `baseRev` 实现乐观并发校验。
- **读取与写入操作**  
  提供 `opListSheets`、`opReadCells`、`opSetCells`、`opClearRange`、`opCreateWorksheet`、`opDeleteWorksheet`、行与列增删、`opCreateSheet`、`opDeleteSheet`、xlsx 导入、文档表格导入等操作。
- **导出**  
  被 `tools.js` 导入形成 AI 工具集；同时向 `index.js` 暴露 `configure`、`getStore` 等辅助方法。

```mermaid
flowchart TD
    Request["HTTP 请求"] --> Resolve["resolveSheet<br/>根据 id/活动表/唯一表解析目标"]
    Resolve --> Operation["执行具体单元格/工作表/表格操作"]
    Operation --> Commit{"是否需要持久化？"}
    Commit -->|否| Response["返回结果元信息"]
    Commit -->|是| Txn["SheetStore.replaceData<br/>可能含 baseRev 检查"]
    Txn --> ResultMeta["返回表格元数据与变更摘要"]
```

**图表来源**
- [lib/app.js:24-90](../../../../../lib/app.js#L24-L90)
- [lib/app.js:91-200](../../../../../lib/app.js#L91-L200)

**章节来源**
- [lib/app.js:1-20](../../../../../lib/app.js#L1-L20)
- [lib/app.js:24-90](../../../../../lib/app.js#L24-L90)
- [lib/app.js:91-200](../../../../../lib/app.js#L91-L200)
- [lib/app.js:201-234](../../../../../lib/app.js#L201-L234)

### 侧边栏 UI：`client.js`
- **模块包装**  
  通过全局 `window.__ModuleLoader__.load` 暴露一个 React 模块，ID 为 `dsh-ai-sheet`，由 DSH 前端容器按需加载。
- **常量**  
  定义面板 ID、应用路径 `/ai-sheet/` 以及三个后端路径：`/api/ai-sheet/state`、`/api/ai-sheet/settings`、`/api/ai-sheet/open`。
- **国际化字典**  
  分别维护中文和英文文本模板，供各控件渲染。
- **通用 API 调用封装**  
  基于 `fetch`，统一设置 JSON Content-Type，失败时抛出包含服务端错误或 HTTP 状态的异常。
- **面板图标**  
  用 3x3 矩形 SVG 模拟表格图标，颜色跟随激活态。
- **启动页 PanelPage**  
  - 周期轮询 `/state`（每 8 秒）。
  - 显示表格数量、地址、状态、数据目录、自动或自定义地址。
  - 提供“打开表格”“复制地址”“开启 AI 表格会话”“刷新”等交互。
  - 保存/重置 `publicUrl`，更新 Settings。
  - 渲染表格列表，标注活动表格及行列尺寸。
- **Better Sidebar 页签**
  - 当宿主暴露 `betterSidebar` 时，注册一个名为 `ai-sheet:app` 的单开页签。
  - 页签内嵌 iframe 加载 `/ai-sheet/`，并提供刷新和外链按钮。
- **插槽注册**
  - 将面板注册到 `main` 插槽，key 为 `ai-sheet`。
  - 注册侧边栏面板列表 `sidebar.panellist`。
  - 通过 `slots.register`、`locale.register`、`inject(['betterSidebar'])` 完成前端集成。

```mermaid
sequenceDiagram
    participant User as "用户"
    participant Panel as "PanelPage"
    participant StateAPI as "GET /api/ai-sheet/state"
    participant OpenAPI as "POST /api/ai-sheet/open"
    participant Browser as "系统浏览器"

    User->>Panel: 点击“打开表格”
    Panel->>StateAPI: 获取 state.url
    StateAPI-->>Panel: {url,...}
    Panel->>OpenAPI: POST open
    OpenAPI->>Browser: spawn 系统命令打开 url
    OpenAPI-->>Panel: {opened:true,url}
    Panel->>Panel: 清除错误提示
```

**图表来源**
- [client.js:10-30](../../../../../client.js#L10-L30)
- [client.js:150-220](../../../../../client.js#L150-L220)
- [client.js:201-240](../../../../../client.js#L201-L240)
- [index.js:220-280](../../../../../index.js#L220-L280)

**章节来源**
- [client.js:1-200](../../../../../client.js#L1-L200)
- [client.js:201-523](../../../../../client.js#L201-L523)

### 网页应用入口：`web/index.html`
这是一个简单的 HTML 壳，载入 Vite 构建产物脚本与样式，并将 DOM 根节点挂载到 `#root`。真正的 SPA 逻辑在 `web/assets` 下，由 Host 静态服务返回。

**章节来源**
- [web/index.html:1-13](../../../../../web/index.html#L1-L13)

## 架构总览
下图展示从外部浏览器和 DSH 前端到 Host 内部的核心交互：

```mermaid
graph TB
    ExternalBrowser["外部浏览器"] --> AppPrefix["/ai-sheet/*<br/>静态资源"]
    DSHFront["DSH 前端容器"] --> SidePanel["client.js 侧边栏面板"]
    SidePanel --> StateEndpoint["GET /api/ai-sheet/state"]
    SidePanel --> SettingsEndpoint["POST /api/ai-sheet/settings"]
    SidePanel --> OpenEndpoint["POST /api/ai-sheet/open"]
    SidePanel --> SheetsEndpoints["/api/ai-sheet/sheets*"]
    AppPrefix --> StaticHandler["index.js serveStatic"]
    StateEndpoint --> Router["index.js 简易路由器"]
    SettingsEndpoint --> Router
    OpenEndpoint --> Router
    SheetsEndpoints --> Router
    Router --> StoreLayer["lib/app.js Store 封装"]
```

**图表来源**
- [index.js:201-358](../../../../../index.js#L201-L358)
- [client.js:10-30](../../../../../client.js#L10-L30)
- [client.js:201-350](../../../../../client.js#L201-L350)
- [web/index.html:1-13](../../../../../web/index.html#L1-L13)

## 详细组件分析

### 宿主入口：`index.js`
#### Express/WS 初始化说明
- 项目中没有 `require('express')` 或类似服务器代码。
- 插件通过 `apply(ctx, rawConfig)` 输出，并由 DSH Cordis 框架加载。
- Host 并不自行创建 Express，而是通过 `ctx.inject(['webServer'])` 取得 DSH 提供的 server 实例，并使用 `register({ kind: 'prefix', path, handler })` 注册前缀路由。
- 因此 “Express 应用初始化” 应理解成：插件通过 Cordis 注册到 DSH，并通过 `webServer.register` 挂载 `/ai-sheet` 与 `/api/ai-sheet` 两个路径。

#### 路由定义与请求流程
| 前缀 | 方法与路径 | 主要行为 |
|---|---|---|
| `/ai-sheet` | GET/HEAD | 服务 Vite 构建产物，深链回退 index.html。 |
| `/api/ai-sheet/state` | GET | 返回 Origin、自动地址、公共地址、dataDir、openInBrowser 及公开表格状态。 |
| `/api/ai-sheet/settings` | POST | 保存 `publicUrl` 并返回最新 state。 |
| `/api/ai-sheet/open` | POST | 校验地址可用性和配置开关，可选拼接指定表格查询参数，然后调用系统命令打开浏览器。 |
| `/api/ai-sheet/sheets` | GET/POST | 列出全部表格或新建表格。 |
| `/api/ai-sheet/sheets/:id` | GET/PUT/DELETE | 查询、更新、删除单个表格；更新支持 `baseRev` 乐观并发。 |
| `/api/ai-sheet/sheets/:id/revision` | GET | 返回某表格最新版本号。 |
| `/api/ai-sheet/sheets/:id/share` | POST | 生成分享数据。 |
| `/api/ai-sheet/sheets/:id/share` | DELETE | 取消分享。 |
| `/api/ai-sheet/share/:token` | GET | 只读分享数据。 |
| `/api/ai-sheet/share/:token/save-copy` | POST | 把分享内容另存为新表格。 |
| `/api/ai-sheet/active` | POST | 清空或设置活动表格与工作表。 |

请求处理流程如下：

```mermaid
flowchart TD
    Req["HTTP 请求"] --> Parse["解析 URL 与方法"]
    Parse --> Match["匹配 method + 路径"]
    Match --> Found{"找到处理器？"}
    Found -->|否| NotFound["返回 404 + error"]
    Found -->|是| Body["POST 请求：读取并校验 JSON 请求体"]
    Body --> Handler["调用具体 handler"]
    Handler --> Success["发送 JSON 成功响应"]
    Handler --> Error["捕获错误"]
    Error --> Status{"错误状态码？"}
    Status -->|有整数状态| SendErr1["发送该状态与 error"]
    Status -->|无状态| SendErr2["发送 400 与 error"]
```

**图表来源**
- [index.js:60-120](../../../../../index.js#L60-L120)
- [index.js:300-413](../../../../../index.js#L300-L413)

**章节来源**
- [index.js:12-120](../../../../../index.js#L12-L120)
- [index.js:201-358](../../../../../index.js#L201-L358)
- [index.js:359-413](../../../../../index.js#L359-L413)

#### 错误处理策略
1. **静态资源路径攻击防护**  
   解析候选文件路径后确保其落在 `WEB_DIR` 之下；否则返回 403。
2. **请求体大小限制**  
   超过 40 MiB 返回 413。
3. **JSON 格式校验**  
   非 JSON 返回 400。
4. **未实现 API**  
   路由器未匹配时返回 404，响应体中携带方法和路径。
5. **内部异常转换**  
   API 路由统一 catch，根据错误的 `status` 字段选择响应码；没有 status 时默认 400。
6. **日志级别**  
   状态 >= 500 的错误通过 `ctx.logger.warn` 记录；其他错误正常传递。
7. **响应头保护**  
   如果 `headersSent` 为假则写错误响应；否则销毁流避免状态不一致。

**章节来源**
- [index.js:80-120](../../../../../index.js#L80-L120)
- [index.js:150-200](../../../../../index.js#L150-L200)
- [index.js:300-413](../../../../../index.js#L300-L413)

#### 安全验证机制
- **身份验证**：未发现 JWT、Cookie、Token 或其他登录态检查。
- **授权控制**：未发现基于用户、租户或角色的鉴权。
- **访问面**：这些接口属于 DSH 插件运行环境，通常假定由本地 DSH 后端进程托管。生产部署时应在反向代理层面限定来源、IP 白名单或额外鉴权。
- **输入校验**：通过 body size、JSON 解析、路径边界检查进行基础防御。
- **幂等性**：`/state`、`/sheets`、`/share/:token` 是只读；`PUT /sheets/:id`、`POST /share/:token/save-copy` 等写入接口依赖 Store 层的乐观并发版本号来避免覆盖。

```mermaid
classDiagram
    class IndexHost {
        +name
        +inject
        +Config
        +apply(ctx, config)
        -createRouter()
        -buildState(webServer, store, config)
        -serveStatic(req, res, pathname)
        -sendJson(res, status, payload, headers)
        -readJsonBody(req, limit)
        -openInBrowser(url)
    }

    class LibApp {
        +defaultDataDir()
        +configure(options)
        +getStore()
        +resolveSheet(sheetId)
        +opListSheets()
        +opReadCells(args)
        +opSetCells(args)
        +opImportSpreadsheet(args)
    }

    class ClientUI {
        +apply(ctx)
        +PanelPage()
        +SheetTab()
    }

    IndexHost --> LibApp : "初始化 store"
    ClientUI --> IndexHost : "调用 REST API"
```

**图表来源**
- [index.js:12-120](../../../../../index.js#L12-L120)
- [index.js:201-413](../../../../../index.js#L201-L413)
- [lib/app.js:1-20](../../../../../lib/app.js#L1-L20)
- [client.js:1-30](../../../../../client.js#L1-L30)

### 客户端侧边栏 UI：`client.js`
#### 组件结构
- **图标组件**：`PanelIcon`，SVG 表格图标，根据 active 改变描边与填充色。
- **启动页组件**：`PanelPage`，负责状态轮询、URL 覆盖、打开表格、复制地址、表格列表和操作按钮。
- **嵌入页签组件**：`SheetTab`，内嵌 `<iframe src="/ai-sheet/">`，通过 key 变化触发刷新，并提供外链按钮。
- **宿主集成方法**：`apply(ctx)`，用于注册语言、插槽、可选 betterSidebar 标签页。

#### 与主应用的通信机制
- 通过原生 `fetch` 直接访问 `/api/ai-sheet/*`。
- 不依赖服务端推送或 WebSocket。
- 轮询间隔固定 8 秒，适合桌面端插件的低频后台同步场景。
- 所有错误集中在 UI 组件的 `error` 状态中显示，部分提示短暂显示两秒。

#### UI 初始化时序
1. 模块被 DSH 前端加载。
2. `factory` 返回 module.exports，暴露 `apply` 与 `inject`。
3. DSH 容器调用 `apply(ctx)`。
4. 注册中文/英文字典。
5. 注册 `main` 插槽中的 AI 表格面板。
6. 注册侧边栏面板列表图标。
7. 可选注入 `betterSidebar`，注册应用页签。

```mermaid
sequenceDiagram
    participant Loader as "D SH 前端模块加载器"
    participant Module as "client.js factory"
    participant Container as "DSH 前端容器"
    participant Slots as "插槽系统"
    participant Locale as "国际化系统"

    Loader->>Module: 加载 dsh-ai-sheet 模块
    Module-->>Container: exports.apply
    Container->>Module: apply(ctx)
    Module->>Locale: register(NS, zh/en)
    Module->>Slots: inject main -> register PanelPage
    Module->>Slots: inject sidebar.panellist -> register icon
    Module->>Container: inject betterSidebar
    Container-->>Module: betterSidebar 可用
    Module->>Slots: register tab ai-sheet:app
```

**图表来源**
- [client.js:1-30](../../../../../client.js#L1-L30)
- [client.js:400-523](../../../../../client.js#L400-L523)

**章节来源**
- [client.js:1-200](../../../../../client.js#L1-L200)
- [client.js:201-523](../../../../../client.js#L201-L523)

### Host 层桥接策略
Host 层在“HTTP 入口 → 内部业务”之间扮演三层角色：

| 层次 | 职责 | 对应代码位置 |
|---|---|---|
| 路由层 | 匹配方法、路径、参数，分发到 handler。 | `index.js` 轻量 router。 |
| 接口层 | 解析 body、构造状态、处理错误、统一 JSON。 | `index.js` `readJsonBody`、`sendJson`、API route wrapper。 |
| 业务层 | 表格 CRUD、工作表管理、导入、事务化提交。 | `lib/app.js` 操作函数。 |

该设计将网络细节与表格数据操作解耦，使 `tools.js` 和 web 前端都可以复用同样的业务封装。

**章节来源**
- [index.js:300-413](../../../../../index.js#L300-L413)
- [lib/app.js:24-200](../../../../../lib/app.js#L24-L200)

### 客户端与服务端交互协议
- **协议形态**：纯 HTTP + JSON。
- **状态读取**  
  `GET /api/ai-sheet/state` 返回 `origin`、`autoUrl`、`url`、`publicUrl`、`dataDir`、`openInBrowser` 以及 `lib/app.js` 公开的表格状态。
- **地址设置**  
  `POST /api/ai-sheet/settings`，body 为 `{ publicUrl }`。
- **打开浏览器**  
  `POST /api/ai-sheet/open`，body 可选 `{ sheet_id }`；成功时返回 `{ opened: true, url }`。
- **表格清单与元信息**  
  `/api/ai-sheet/sheets`、`/api/ai-sheet/sheets/:id`、`/api/ai-sheet/sheets/:id/revision`。
- **活动表格**  
  `/api/ai-sheet/active` 支持清空或设置当前活动表格和工作表。
- **分享接口**  
  `/api/ai-sheet/sheets/:id/share`、`/api/ai-sheet/share/:token`、`/api/ai-sheet/share/:token/save-copy`。

#### 是否使用 WebSocket？
当前源码中没有建立 WebSocket 或服务端事件推送的逻辑：
- 未见 `ws`、`wss`、`WebSocket`、`socket.io` 相关导入。
- 未见事件订阅、频道、消息广播或心跳逻辑。
- UI 使用定时轮询代替长连接。

因此，当前协议的订阅模式是**客户端主动轮询**，不是服务端发布订阅或 WebSocket 事件模式。未来如需实时协作，可在 `/api/ai-sheet/*` 之上增加 WebSocket 路径，例如：
- `ws:/.../active` 推送活动表格变化。
- `ws:/.../changes` 推送单元格增量或全量快照。
- 消息体包含 `sheet_id`、`worksheet`、`rev`、`payload`。

但上述仅为概念建议，当前代码并未实现。

**章节来源**
- [client.js:150-240](../../../../../client.js#L150-L240)
- [index.js:220-358](../../../../../index.js#L220-L358)
- [package.json:40-67](../../../../../package.json#L40-L67)

## 依赖关系分析
- `index.js` 依赖：
  - Node `fs`、`fs/promises`、`path`、`child_process.spawn`、`url.fileURLToPath`。
  - `@deepseek-ai/schemastery` 用于配置结构校验。
  - `./lib/app.js` 的 `configure`。
- `lib/app.js` 依赖：
  - `node:path`、`os`。
  - 内部 `store.js`、`sheet.js`、`errors.js`。
  - 在导入操作中延迟动态引入 `./import/xlsx.js`、`./import/document.js`、`./import/shared.js`。
- `tools.js` 依赖：
  - `lib/app.js` 中的所有 `op*` 与 `getStore`。
  - `lib/txn.js` 实现事务。
  - 不参与 Host HTTP 路由，而是作为 DSH Agent 的工具集暴露。
- `client.js` 依赖：
  - React。
  - DSH 前端上下文：`ctx.slots`、`ctx.locale`、`ctx.get('uiWorkspace')`、可选 `ctx.betterSidebar`。
- `web/index.html` 依赖：
  - Vite 构建产物的 JS/CSS，相对路径为 `/ai-sheet/assets/...`。

```mermaid
graph LR
    IndexJS["index.js"] --> AppJS["lib/app.js"]
    AppJS --> Store["store.js"]
    AppJS --> Sheet["sheet.js"]
    AppJS --> Errors["errors.js"]
    AppJS --> ImportXLSX["import/xlsx.js"]
    AppJS --> ImportDoc["import/document.js"]
    ToolsJS["tools.js"] --> AppJS
    ClientJS["client.js"] --> Package["package.json"]
    WebHTML["web/index.html"] --> Assets["web/assets/*"]
```

**图表来源**
- [index.js:12-18](../../../../../index.js#L12-L18)
- [lib/app.js:1-20](../../../../../lib/app.js#L1-L20)
- [tools.js:10-30](../../../../../tools.js#L10-L30)
- [web/index.html:1-13](../../../../../web/index.html#L1-L13)
- [package.json:1-67](../../../../../package.json#L1-L67)

**章节来源**
- [index.js:12-18](../../../../../index.js#L12-L18)
- [lib/app.js:1-20](../../../../../lib/app.js#L1-L20)
- [tools.js:1-30](../../../../../tools.js#L1-L30)

## 性能与容量特性
- **请求体上限**：默认 40 MiB，防止大附件或恶意请求耗尽内存。
- **静态资源缓存**：`/assets/*` 等资源返回不可变强缓存，普通 HTML 等禁用缓存，便于开发调试和生产优化平衡。
- **流式文件输出**：静态资源通过 `fs.createReadStream().pipe(res)` 输出，避免一次性加载完整文件。
- **状态轮询开销**：UI 每 8 秒轮询一次 `/state`；在大量面板情况下应考虑合并、节流或改用事件通知。
- **Store 单例**：每个目录仅一个 `SheetStore`，减少重复初始化成本。
- **动态导入导入器**：xlsx/pdf/html-table 等导入逻辑仅在需要时 import，降低初始包体与运行时代价。
- **可扩展点**：
  - 为 `/state` 提供 ETag 或 Last-Modified 以减少无效传输。
  - 为高频 UI 轮询接入分页、增量变更事件或 WebSocket。
  - 为 `static resource` 加入 gzip/deflate 中间层或让反向代理处理。

[本节为通用指导，不直接分析特定代码片段]

## 故障排查指南
| 现象 | 可能原因 | 定位位置与建议 |
|---|---|---|
| 打开 `/ai-sheet/` 返回 503 | `web` 未构建，或构建产物缺失。 | [index.js:150-200](../../../../../index.js#L150-L200)，按提示运行构建命令。 |
| 打开表格返回“还未可用访问地址” | DSH `webServer.getOrigin()` 未就绪或返回空。 | [index.js:240-270](../../../../../index.js#L240-L270)。检查 DSH 端口与前置代理。 |
| 打开表格返回 403 | 配置中 `openInBrowser=false`。 | [index.js:240-270](../../../../../index.js#L240-L270)，调整插件配置。 |
| 打开某个表格返回 404 | 请求 `sheet_id` 对应的表格不存在。 | [index.js:240-270](../../../../../index.js#L240-L270)。确认先创建或传入正确 id。 |
| 复制地址失败 | 浏览器不允许剪贴板写入，或页面不在可信环境。 | [client.js:201-240](../../../../../client.js#L201-L240)。手动复制地址。 |
| 设置自定义地址保存失败 | `/api/ai-sheet/settings` 请求异常。 | [client.js:201-350](../../../../../client.js#L201-L350) 与 [index.js:201-240](../../../../../index.js#L201-L240)。检查 network 日志。 |
| 接口报 404 | 路径或方法未被路由匹配。 | [index.js:330-413](../../../../../index.js#L330-L413)。确认请求前缀、路径与 HTTP 方法。 |
| 修改表格返回版本冲突 | 更新时 `baseRev` 与其他客户端不同。 | [index.js:280-320](../../../../../index.js#L280-L320)，重新加载 state 后再写入。 |
| 编辑器刷新后数据丢失 | 编辑过程中存在并发写未重试乐观并发。 | [index.js:280-320](../../../../../index.js#L280-L320)，结合 `currentRev` 重试或重建状态。 |
| 系统无法打开浏览器 | 平台命令不可用，或安全软件拦截。 | [index.js:40-60](../../../../../index.js#L40-L60)；Windows/macOS/Linux 命令不同。 |

**章节来源**
- [index.js:40-60](../../../../../index.js#L40-L60)
- [index.js:150-200](../../../../../index.js#L150-L200)
- [index.js:240-320](../../../../../index.js#L240-L320)
- [index.js:330-413](../../../../../index.js#L330-L413)
- [client.js:201-350](../../../../../client.js#L201-L350)

## 结论
Host 模块是一个典型的“宿主适配层”：
- 它不直接持有复杂表格实现，而是暴露简洁的 HTTP 接口，把路径、方法、参数与 `lib/app.js` 的操作函数对接。
- 它对外的表现既包括 `/ai-sheet/*` 的前端应用入口，也包括 `/api/ai-sheet/*` 的管理与状态接口。
- 它不对客户端做显式身份验证，而是依赖 DSH 插件运行环境与部署层面的安全防护。
- 它采用静态轮询而非 WebSocket 作为当前 UI 与 Host 的通信方案。
- 它在错误处理、输入限制、路径校验和资源缓存方面提供了合理的工程基线。

若需要扩展，优先方向是：
- 增强安全：在反向代理或 Cordis 网关层增加认证与鉴权。
- 增强实时性：引入 WebSocket 或 Server-Sent Events，替代长轮询。
- 增强缓存：为 `/state` 引入条件请求或增量更新。
- 增强可观测性：集中记录关键 API 耗时与错误类别，而不只是 warn。

## 附录：Host 生命周期图

下图展示插件加载、store 初始化、路由注册、浏览器启动配置以及 UI 初始化的整体时序：

```mermaid
sequenceDiagram
    participant DSH as "DSH Cordis 框架"
    participant Index as "index.js apply"
    participant Store as "lib/app.js configure"
    participant WebSrv as "DSH webServer"
    participant Router as "内置路由器"
    participant Frontend as "client.js"

    DSH->>Index: 加载并调用 apply(ctx, config)
    Index->>Store: configure({dataDir})
    Store-->>Index: store 单例
    Index->>Router: 创建简单路由器
    Index->>Router: 注册 /state、/settings、/open、/sheets*、/active 等路由
    DSH->>Index: ctx.inject(["webServer"])
    Index->>WebSrv: register(prefix:"/ai-sheet")
    Index->>WebSrv: register(prefix:"/api/ai-sheet")
    WebSrv-->>Index: 可访问 origin
    Note over Index: buildState 可计算自动 URL

    Frontend->>WebSrv: GET /api/ai-sheet/state
    WebSrv-->>Frontend: {url,count,sheets,...}
    Frontend->>WebSrv: POST /api/ai-sheet/open
    WebSrv->>Index: spawn 系统浏览器命令
    WebSrv-->>Frontend: {opened:true,url}
```

**图表来源**
- [index.js:201-280](../../../../../index.js#L201-L280)
- [index.js:281-413](../../../../../index.js#L281-L413)
- [lib/app.js:8-20](../../../../../lib/app.js#L8-L20)
- [client.js:201-260](../../../../../client.js#L201-L260)