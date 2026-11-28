# API 参考文档

<cite>
**本文引用的文件**  
- [index.js](../../../../../index.js)
- [tools.js](../../../../../tools.js)
- [client.js](../../../../../client.js)
- [lib/app.js](../../../../../lib/app.js)
- [lib/store.js](../../../../../lib/store.js)
- [lib/txn.js](../../../../../lib/txn.js)
- [lib/errors.js](../../../../../lib/errors.js)
</cite>

## 目录
1. [简介](#简介)
2. [项目结构](#项目结构)
3. [架构总览](#架构总览)
4. [HTTP REST API 参考](#http-rest-api-参考)
5. [DSH 工具函数参考](#dsh-工具函数参考)
6. [事务与批量操作](#事务与批量操作)
7. [错误码与状态表](#错误码与状态表)
8. [性能与一致性特征](#性能与一致性特征)
9. [常见问题排查指南](#常见问题排查指南)
10. [结论](#结论)

## 简介
本文档面向在 DSH（DeepSeek Shell）环境中集成和调用 AI 表格功能的开发者，提供完整的 API 参考。内容包含：
- HTTP REST API：`/api/ai-sheet/state`、`settings`、`open`、`sheets`、`active`、`share` 等端点。
- DSH 工具函数：包括 `list_sheets`、`get_sheet_data`、`set_cells`、`apply_sheet_changes`、`begin_sheet_transaction`、`commit_sheet_transaction`、`rollback_sheet_transaction` 等。
- 参数验证规则、数据类型约束、业务逻辑约束。
- 调用流程、并发控制和错误模型。
- 可操作的使用示例路径、故障排除表和最佳实践。

本项目的数据默认位于 DSH Home 下的 `ai-sheet` 目录，前端应用由 Vite 构建产物静态托管，运行时通过 DSH 的 `webServer` 暴露路由。HTTP API 统一返回 JSON；工具函数的调用包装会统一把异常转换为带 `code` 和 `state` 的错误消息。

**章节来源**
- [index.js:1-120](../../../../../index.js#L1-L120)
- [lib/app.js:1-30](../../../../../lib/app.js#L1-L30)

## 项目结构
本项目分为 Host 半部（Node 端路由、存储、工具注册）、预设半部（DSH 工具定义），以及浏览器侧控制面板。核心模块职责如下：

| 模块 | 职责 | 关键路径 |
|---|---|---|
| HTTP 插件入口 | 注册 `/api/ai-sheet/*` 路由、静态页面、请求体解析、错误统一返回 | [index.js](../../../../../index.js) |
| 应用共享层 | 数据目录初始化、`resolveSheet`、底层读写操作对象、导入封装 | [lib/app.js](../../../../../lib/app.js) |
| 存储层 | JSON 文件持久化、串行写队列、乐观并发、事务提交、分享副本 | [lib/store.js](../../../../../lib/store.js) |
| 事务系统 | 多步原子批处理、跨调用事务、快照副本、版本校验 | [lib/txn.js](../../../../../lib/txn.js) |
| 错误约定 | 标准错误结构、状态枚举、冲突与未找到构造器 | [lib/errors.js](../../../../../lib/errors.js) |
| DSH 工具定义 | 声明 19+ 个工具的参数、返回值、渲染文案和执行流程 | [tools.js](../../../../../tools.js) |
| 面板客户端 | 读取 state/settings/open/sheets/active 并展示列表 | [client.js](../../../../../client.js) |

```mermaid
graph TB
    Browser["浏览器或 DSH 面板<br/>读取状态和打开网页"] --> ApiPrefix["API 前缀<br/>/api/ai-sheet"]
    ApiPrefix --> Router["路由分发"]
    Router --> State["状态端点"]
    Router --> Settings["设置端点"]
    Router --> Open["打开浏览器端点"]
    Router --> Sheets["表格集合端点"]
    Router --> Active["活动表格端点"]
    Router --> Share["分享端点"]
    Tools["DSH 工具执行层"] --> AppLayer["应用共享层"]
    AppLayer --> Store["本地 JSON 存储"]
    Txn["事务与批量系统"] --> Store
```

**图表来源**
- [index.js:201-413](../../../../../index.js#L201-L413)
- [lib/app.js:1-120](../../../../../lib/app.js#L1-L120)
- [lib/store.js:1-120](../../../../../lib/store.js#L1-L120)
- [lib/txn.js:1-120](../../../../../lib/txn.js#L1-L120)

**章节来源**
- [index.js:1-200](../../../../../index.js#L1-L200)
- [tools.js:1-80](../../../../../tools.js#L1-L80)

## 架构总览
整体架构采用“Host 路由 + 预设工具 + 本地存储”的组合模式：

- **Host 侧**：使用简单路由表匹配 HTTP 方法加路径模式，集中处理静态资源代理、JSON 请求体读取、业务结果序列化与错误返回。
- **Store 层**：以 JSON 文件为主存储，所有修改经串行队列写入，保证原子性和持久性；对更新接口支持 `baseRev` 乐观并发冲突检测。
- **Txn 层**：为工具层提供两次原子语义：单调用内批量 (`apply_sheet_changes`) 与跨调用事务 (`begin_commit_rollback`)。
- **App 层**：负责选择目标表格、当前工作表、统一的元数据包装、底层行列与单元格纯逻辑操作封装。
- **Tool 层**：每个工具描述 `name`、`parameters`、`output schema`、`render`、`execute`；读取类工具可在事务中读到暂存数据，修改类工具会自动进入事务或直接原子提交。

```mermaid
sequenceDiagram
    participant Client as "客户端"
    participant Api as "/api/ai-sheet"
    participant Store as "SheetStore"
    participant Ops as "sheet 操作"
    participant Tool as "DSH 工具"
    
    Client->>Api: POST /sheets
    Api->>Store: createSheet(name)
    Store-->>Api: sheet object
    Api-->>Client: JSON
    
    Tool->>Api: list_sheets / get_sheet_data
    Tool->>Ops: readCells
    Ops-->>Tool: cells / meta
    
    Tool->>Store: replaceData with baseRev
    Store-->>Tool: updated meta or conflict
```

**图表来源**
- [index.js:201-413](../../../../../index.js#L201-L413)
- [lib/app.js:80-200](../../../../../lib/app.js#L80-L200)
- [lib/store.js:350-536](../../../../../lib/store.js#L350-L536)

## HTTP REST API 参考
以下端点均以 `/api/ai-sheet` 为公共前缀。除非特别说明，所有 JSON 响应均带有 `content-type: application/json; charset=utf-8`，且服务端会把异常转为 `{ error, code?, currentRev? }` 的 JSON。

### GET /api/ai-sheet/state
获取服务状态、可用地址、数据目录、表格摘要、活动工作表信息和设置。

| 项目 | 说明 |
|---|---|
| 方法 | `GET` |
| URL | `/api/ai-sheet/state` |
| 认证 | 无 |
| 请求体 | 无 |
| 成功响应 | 200 + 状态对象 |
| 失败响应 | 404（接口不存在）或其他未捕获异常 |

**状态对象字段：**

| 字段 | 类型 | 含义 |
|---|---|---|
| `origin` | string | webServer origin，可能为空 |
| `autoUrl` | string | 自动生成的 `/ai-sheet/` 应用地址 |
| `url` | string | 实际用于打开的地址，优先使用 `publicUrl` |
| `publicUrl` | string | 用户覆盖的公开地址或空字符串 |
| `dataDir` | string | 数据目录绝对路径 |
| `openInBrowser` | boolean | 是否允许调用 `/open` 自动打开浏览器 |
| `sheets` | array | 已持久化的表格列表 |
| `count` | number | 表格数量 |
| `active` | object|null | 当前活动工作表摘要 |
| `settings` | object | 服务端配置，如 `publicUrl` |

**使用场景：**
- 加载启动页时显示实际地址。
- 判断是否已经存在表格。
- 查看活动工作表的名称、尺寸和工作表个数。

**注意：**
- 当 DSH webServer 尚未就绪时，`url` 可能为空。
- 客户端会在失败时抛出错误并显示加载失败提示。

**章节来源**
- [index.js:120-180](../../../../../index.js#L120-L180)
- [index.js:201-224](../../../../../index.js#L201-L224)
- [lib/store.js:520-536](../../../../../lib/store.js#L520-L536)

---

### POST /api/ai-sheet/settings
保存公开地址覆盖值。该设置只影响“打开表格”和复制地址行为，不会改变 DSH 的端口。

| 项目 | 说明 |
|---|---|
| 方法 | `POST` |
| URL | `/api/ai-settings` |
| 请求头 | `Content-Type: application/json` |
| 请求体 | `{ publicUrl?: string }` |
| 成功响应 | 200 + 最新状态对象 |
| 常见失败码 | 400（格式错误）、413（请求体过大）、500（保存失败） |

**参数定义：**

| 参数 | 类型 | 必填 | 默认值 | 约束 |
|---|---|---:|---:|---|
| `publicUrl` | string | 否 | `""` | 必须是完整 `http://` 或 `https://` URL； pathname 必须以 `/ai-sheet` 结尾；长度最大 2048；查询串和片段会被清理 |

**成功响应：**
返回与服务端状态相同的对象，其中 `settings.publicUrl` 反映最新设置。

**示例：**
- 把前端访问地址设置为 `http://127.0.0.1:7000/ai-sheet`。
- 清空设置后恢复自动地址生成。

**错误说明：**
- 非 http/https 协议会被拒绝。
- pathname 不指向 `/ai-sheet` 会被拒绝。
- 过长或不合法 URL 会在设置阶段被忽略或报错，最终返回的状态仍可用。

**章节来源**
- [index.js:226-234](../../../../../index.js#L226-L234)
- [lib/store.js:100-140](../../../../../lib/store.js#L100-L140)
- [lib/store.js:232-245](../../../../../lib/store.js#L232-L245)

---

### POST /api/ai-sheet/open
尝试在当前系统的默认浏览器中打开 AI 表格网页。可附加 `sheet_id`，使链接携带指定表格作为查询参数。

| 项目 | 说明 |
|---|---|
| 方法 | `POST` |
| URL | `/api/ai-sheet/open` |
| 请求头 | `Content-Type: application/json` |
| 请求体 | `{ sheet_id?: integer | string }` |
| 成功响应 | 200 + `{ opened: true, url }` |
| 403 | 配置关闭了浏览器打开 |
| 404 | 指定表格不存在 |
| 503 | 还没有可用访问地址 |
| 500 | 启动默认浏览器程序失败 |

**参数定义：**

| 参数 | 类型 | 必填 | 默认值 | 含义 |
|---|---|---:|---:|---|
| `sheet_id` | integer 或 string | 否 | 无 | 可选，URL 会追加 `?sheet=ID` |

**调用流程：**

```mermaid
flowchart TD
    Start(["收到 /open"]) --> BuildUrl["构建基础 URL"]
    BuildUrl --> HasUrl{"url 是否为空？"}
    HasUrl -- "是" --> NoUrl["返回 503：没有可用地址"]
    HasUrl -- "否" --> CheckOpen["检查 openInBrowser 是否启用"]
    CheckOpen -- "禁用" --> Forbidden["返回 403"]
    CheckOpen -- "启用" --> SheetParam{"有 sheet_id？"}
    SheetParam -- "否" --> Launch["直接启动浏览器"]
    SheetParam -- "是" --> FindSheet["查找表格"]
    FindSheet -- "不存在" --> NotFound["返回 404"]
    FindSheet -- "存在" --> AppendSheet["拼接 ?sheet=ID"] --> Launch
    Launch --> Success["返回 {opened:true,url}"]
```

**图表来源**
- [index.js:236-270](../../../../../index.js#L236-L270)

**示例：**
- 打开主应用页面。
- 打开并跳转到 id 为 3 的表格。

**章节来源**
- [index.js:236-270](../../../../../index.js#L236-L270)

---

### GET /api/ai-sheet/sheets
列出已创建的表格列表。

| 项目 | 说明 |
|---|---|
| 方法 | `GET` |
| URL | `/api/ai-sheet/sheets` |
| 成功响应 | 200 + `{ sheets: [...] }` |

**表格项字段：**

| 字段 | 类型 | 含义 |
|---|---|---|
| `id` | integer | 表格 ID |
| `name` | string | 表格名称 |
| `rows` | integer | 行数 |
| `cols` | integer | 列数 |
| `created_at` | string | ISO 时间戳 |
| `updated_at` | string | ISO 时间戳 |
| `rev` | integer | 乐观版本号 |
| `worksheet_count` | integer | 工作表数量 |
| `is_active` | boolean | 是否为活动表格 |

**章节来源**
- [index.js:272-280](../../../../../index.js#L272-L280)
- [lib/store.js:270-300](../../../../../lib/store.js#L270-L300)

---

### POST /api/ai-sheet/sheets
新建空白表格。

| 项目 | 说明 |
|---|---|
| 方法 | `POST` |
| URL | `/api/ai-sheet/sheets` |
| 请求头 | `Content-Type: application/json` |
| 请求体 | `{ name: string }` |
| 成功响应 | 200 + 新表格对象 |

**参数定义：**

| 参数 | 类型 | 必填 | 约束 |
|---|---|---:|---|
| `name` | string | 是 | trim 后最多保留 64 字符；空名转为“未命名表格” |

**章节来源**
- [index.js:282-290](../../../../../index.js#L282-L290)
- [lib/store.js:305-335](../../../../../lib/store.js#L305-L335)

---

### GET /api/ai-sheet/sheets/:id
获取单个表格信息。

| 项目 | 说明 |
|---|---|
| 方法 | `GET` |
| URL | `/api/ai-sheet/sheets/{id}` |
| 成功响应 | 200 + 表格对象 |
| 404 | 表格不存在 |

**章节来源**
- [index.js:292-300](../../../../../index.js#L292-L300)

---

### PUT /api/ai-sheet/sheets/:id
更新表格名称、数据或行列表维度。推荐使用前端保存逻辑，因为该接口涉及 `data` 转换与 `baseRev` 乐观并发。

| 项目 | 说明 |
|---|---|
| 方法 | `PUT` |
| URL | `/api/ai-sheet/sheets/{id}` |
| 请求头 | `Content-Type: application/json` |
| 请求体 | 可选字段：`name`、`data`、`rows`、`cols`、`baseRev` |
| 成功响应 | 200 + 表格对象 |
| 404 | 表格不存在 |
| 400 | 数据格式或 `baseRev` 非法 |
| 409 | 版本冲突 |

**参数定义：**

| 参数 | 类型 | 必填 | 约束 |
|---|---|---:|---|
| `name` | string | 否 | 与创建表格同名的规范化规则 |
| `data` | object | 否 | 会被转换为内部存储结构；非法类型返回 400 |
| `rows` | integer | 否 | ≥1，最大 1048576 |
| `cols` | integer | 否 | ≥1，最大 16384 |
| `baseRev` | integer | 否 | 必须是非负整数；不匹配返回 409 |

**并发说明：**
- 若客户端同时编辑同一张表，后提交的请求若 `baseRev` 过旧将得到 409，避免覆盖另一方变更。
- 建议先取得最新版本，再携带对应 `baseRev` 提交。

**章节来源**
- [index.js:302-320](../../../../../index.js#L302-L320)
- [lib/store.js:337-390](../../../../../lib/store.js#L337-L390)
- [lib/errors.js:20-29](../../../../../lib/errors.js#L20-L29)

---

### DELETE /api/ai-sheet/sheets/:id
删除表格及其分享信息。

| 项目 | 说明 |
|---|---|
| 方法 | `DELETE` |
| URL | `/api/ai-sheet/sheets/{id}` |
| 成功响应 | 200 + `{ ok: true }` |

**注意：**
- 该操作不可恢复。
- 如果当前活动表格被删除，活动记录会被清空。

**章节来源**
- [index.js:322-330](../../../../../index.js#L322-L330)
- [lib/store.js:405-425](../../../../../lib/store.js#L405-L425)

---

### GET /api/ai-sheet/sheets/:id/revision
获取表格最新修订信息。常用于客户端轮询或刷新判断。

| 项目 | 说明 |
|---|---|
| 方法 | `GET` |
| URL | `/api/ai-sheet/sheets/{id}/revision` |
| 成功响应 | 200 + `{ id, rev, updated_at }` |
| 404 | 表格不存在 |

**章节来源**
- [index.js:332-340](../../../../../index.js#L332-L340)

---

### POST /api/ai-sheet/sheets/:id/share
为指定表格启用分享链接。

| 项目 | 说明 |
|---|---|
| 方法 | `POST` |
| URL | `/api/ai-sheet/sheets/{id}/share` |
| 成功响应 | 200 + `{ token, url }` |
| 404 | 表格不存在 |

**字段：**

| 字段 | 类型 | 含义 |
|---|---|---|
| `token` | string | 随机分享令牌 |
| `url` | string | 分享 URL 后缀，形如 `/ai-sheet/share/{token}` |

**章节来源**
- [index.js:342-350](../../../../../index.js#L342-L350)
- [lib/store.js:460-480](../../../../../lib/store.js#L460-L480)

---

### DELETE /api/ai-sheet/sheets/:id/share
取消分享。

| 项目 | 说明 |
|---|---|
| 方法 | `DELETE` |
| URL | `/api/ai-sheet/sheets/{id}/share` |
| 成功响应 | 200 + `{ ok: true }` |

**章节来源**
- [index.js:352-360](../../../../../index.js#L352-L360)
- [lib/store.js:482-490](../../../../../lib/store.js#L482-L490)

---

### GET /api/ai-sheet/share/:token
按 token 读取已分享表格的可读内容。

| 项目 | 说明 |
|---|---|
| 方法 | `GET` |
| URL | `/api/ai-sheet/share/{token}` |
| 成功响应 | 200 + 分享数据 |
| 404 | 分享不存在或已取消 |

**成功响应结构：**

| 字段 | 类型 | 含义 |
|---|---|---|
| `updated_at` | string | 分享源表格更新时间 |
| `sheet.name` | string | 表格名称 |
| `sheet.rows` | integer | 行数 |
| `sheet.cols` | integer | 列数 |
| `sheet.data` | object | 表格内部数据 |

**安全性说明：**
- 这是只读公开接口。
- 不适合存放敏感数据，除非使用者自行控制来源文件和数据内容。

**章节来源**
- [index.js:362-380](../../../../../index.js#L362-L380)
- [lib/store.js:492-505](../../../../../lib/store.js#L492-L505)

---

### POST /api/ai-sheet/share/:token/save-copy
把分享到的表格保存到当前 DSH 实例，作为新表格。

| 项目 | 说明 |
|---|---|
| 方法 | `POST` |
| URL | `/api/ai-sheet/share/{token}/save-copy` |
| 成功响应 | 200 + `{ id, name }` |
| 404 | 分享不存在或已取消 |

**命名行为：**
- 新名称会尝试以原名称加“（副本）”生成。
- 重名时会添加 `(2)`、`(3)` 等同名去重序列。

**章节来源**
- [index.js:382-390](../../../../../index.js#L382-L390)
- [lib/store.js:492-520](../../../../../lib/store.js#L492-L520)

---

### POST /api/ai-sheet/active
设置或清除当前活动表格与工作表。

| 项目 | 说明 |
|---|---|
| 方法 | `POST` |
| URL | `/api/ai-sheet/active` |
| 请求头 | `Content-Type: application/json` |
| 成功响应 | 200 + `{ active }` |

**请求体：**

| 参数 | 类型 | 必填 | 含义 |
|---|---|---:|---|
| `sheet_id` | integer \| string | 否 | 清除时传空值；设置活动时传目标表格 ID |
| `worksheet` | string | 否 | 活动工作表名称；省略时回落到当前活动工作表或首个工作表 |

**清除行为：**
- 若 `sheet_id` 为空则清空活动表格，返回 `{ active: null }`。

**设置行为：**
- 表格不存在返回 404。
- 工作表名称为空时，会根据表格快照尝试计算当前活动工作表。

**章节来源**
- [index.js:392-404](../../../../../index.js#L392-L404)
- [lib/store.js:435-458](../../../../../lib/store.js#L435-L458)

## DSH 工具函数参考
DSH 工具定义集中在工具模块中。这些工具不仅向模型暴露结构化输出 schema，还会使用 `render` 函数生成人类可读文本，并通过 `toolGuard` 统一封装异常，将错误消息带上 `state` 与 `code`，便于下游判断数据是否变更。

| 分类 | 工具 | 原子性 | 典型用途 |
|---|---|---|---|
| 列表与发现 | `list_sheets` | 无副作用 | 获取表格清单 |
| 列表与发现 | `list_worksheets` | 无副作用 | 获取某个表格的工作表 |
| 读取 | `get_sheet_data` | 无副作用 | 读取单元格范围或非空单元格 |
| 写入 | `set_cells` | 单次原子 | 写入或清除单元格 |
| 写入 | `clear_range` | 单次原子 | 清空区域 |
| 生命周期 | `create_sheet` | 单次原子 | 新建表格 |
| 生命周期 | `delete_sheet` | 单次原子 | 删除表格 |
| 工作表 | `create_worksheet` | 单次原子 | 创建工作表 |
| 工作表 | `delete_worksheet` | 单次原子 | 删除工作表 |
| 行操作 | `insert_rows` | 单次原子 | 插入行 |
| 行操作 | `delete_rows` | 单次原子 | 删除行 |
| 列操作 | `insert_columns` | 单次原子 | 插入列 |
| 列操作 | `delete_columns` | 单次原子 | 删除列 |
| 批量 | `apply_sheet_changes` | 整批原子 | 多步骤依赖式写入 |
| 导入 | `import_spreadsheet_file` | 单次原子 | 从电子表格文件导入 |
| 导入 | `import_document_tables` | 单次原子 | 从文档识别表格 |
| 事务 | `begin_sheet_transaction` | 开事务 | 开启跨调用事务 |
| 事务 | `commit_sheet_transaction` | 提交事务 | 提交并持久化 |
| 事务 | `rollback_sheet_transaction` | 放弃事务 | 回滚暂存改动 |

通用元信息：
- `sheet_id` 省略时使用“当前打开表格”，再退化到唯一表格；多表格且无活动表格时需显式传入。
- `worksheet` 省略时使用浏览器报告的活动工作表，或使用存储中的活动工作表。
- 修改类工具支持 `txn`；有 `txn` 则进入事务暂存，否则要求无未提交事务。
- 修改类工具普遍支持 `expect_rev`：若当前版本不匹配，整次调用拒绝并保持原状态。

**章节来源**
- [tools.js:1-200](../../../../../tools.js#L1-L200)
- [lib/app.js:140-234](../../../../../lib/app.js#L140-L234)

---

### list_sheets
列出全部表格及活动表格。

**函数签名：**
```text
list_sheets(args) → value
```

**参数：**

| 参数 | 类型 | 必填 | 默认值 | 约束 |
|---|---|---:|---:|---|
| `txn` | string | 否 | 无 | 可选事务 ID；在事务内列出的是暂存快照 |

**返回值：**

| 字段 | 类型 | 含义 |
|---|---|---|
| `sheets` | array | 表格列表 |
| `active` | object | 活动表格信息 |
| `txn` | string | 仅在事务中出现 |
| `pending` | boolean | 仅事务中出现 |

**返回值中的表格字段：**

| 字段 | 类型 | 必填 |
|---|---|---:|
| `id` | integer | 是 |
| `name` | string | 是 |
| `rows` | integer | 是 |
| `cols` | integer | 是 |
| `updated_at` | string | 是 |
| `rev` | integer | 是 |
| `worksheet_count` | integer | 是 |
| `is_active` | boolean | 是 |

**使用示例：**
- 首次调用获取所有表格 ID。
- 在事务中使用 `txn` 读取刚创建但未提交的表格列表。

**异常处理：**
- 正常读取不会抛出业务异常；底层不一致问题会通过 `toolGuard` 包装为带 `code` 的消息。

**章节来源**
- [tools.js:201-320](../../../../../tools.js#L201-L320)
- [lib/app.js:160-175](../../../../../lib/app.js#L160-L175)

---

### list_worksheets
列出某张表格内的所有工作表。

**函数签名：**
```text
list_worksheets(args) → meta + worksheets
```

**参数：**

| 参数 | 类型 | 必填 | 默认值 | 约束 |
|---|---|---:|---:|---|
| `sheet_id` | integer | 否 | 活动表格或唯一表格 | 省略时可隐式定位 |
| `txn` | string | 否 | 无 | 事务内读取暂存快照 |

**返回值：**
继承公共 `meta` 字段，并追加 `worksheets` 数组：
- `name`
- `rows`
- `cols`
- `active`

**使用示例：**
- 创建表格后读取工作表，确认活动工作表是哪个。
- 在工作表切换后确认名称是否与预期一致。

**章节来源**
- [tools.js:320-390](../../../../../tools.js#L320-L390)
- [lib/app.js:175-190](../../../../../lib/app.js#L175-L190)

---

### get_sheet_data
读取单元格内容，返回非空单元格列表。

**函数签名：**
```text
get_sheet_data(args) → meta + cells
```

**参数：**

| 参数 | 类型 | 必填 | 默认值 | 约束 |
|---|---|---:|---:|---|
| `sheet_id` | integer | 否 | 活动表格或唯一表格 | 建议显式传递 |
| `worksheet` | string | 否 | 活动工作表 | 建议使用名称 |
| `range` | string | 否 | 整表 | 例如 `A1:C10` |
| `max_cells` | integer | 否 | 约 800 | 上限为 5000 |
| `txn` | string | 否 | 无 | 事务内读取暂存数据 |

**返回值：**

| 字段 | 类型 | 含义 |
|---|---|---|
| `worksheet` | string | 实际读取工作表名 |
| `range` | string | 返回的区域字符串 |
| `total` | integer | 范围内非空单元格总数估计 |
| `returned` | integer | 实际返回数量 |
| `truncated` | boolean | 是否因上限截断 |
| `sheet_rows` | integer | 表格行维度 |
| `sheet_cols` | integer | 表格列维度 |
| `cells` | array | `{ addr, value }` |

**使用示例：**
- 读取 A1:C10。
- 读取整表时设置较小的 `max_cells`，防止返回过多单元格。

**性能建议：**
- 大范围读取应优先使用 `range` 限制区域。
- 超大数据集建议分块读取或导入后再按业务区域查询。

**章节来源**
- [tools.js:390-470](../../../../../tools.js#L390-L470)
- [lib/app.js:190-210](../../../../../lib/app.js#L190-L210)

---

### set_cells
写入多个单元格。value 为空字符串表示清除单元格；以 `=` 开头的内容作为公式。

**函数签名：**
```text
set_cells(args) → meta + written + cleared
```

**参数：**

| 参数 | 类型 | 必填 | 默认值 | 约束 |
|---|---|---:|---:|---|
| `sheet_id` | integer | 否 | 活动表格或唯一表格 | 推荐显式传入 |
| `worksheet` | string | 否 | 活动工作表 | |
| `cells` | array | 是 | 无 | 每项含 `addr` 与 `value` |
| `txn` | string | 否 | 无 | 事务暂存 |
| `expect_rev` | integer | 否 | 无 | 版本冲突拒绝整次写入 |

**单元格项定义：**

| 字段 | 类型 | 必填 | 含义 |
|---|---|---:|---|
| `addr` | string | 是 | 地址，如 `A1` |
| `value` | string | 是 | 文本内容或 `=` 开头的公式；空字符串表示清除 |

**返回值：**

| 字段 | 类型 | 含义 |
|---|---|---|
| `written` | integer | 写入或更新的单元格数 |
| `cleared` | integer | 被清除的单元格数 |

**使用示例：**
- 设置 A1 为 `姓名`。
- 用空字符串清除某一区域。
- 写入 `=SUM(B2:B10)`。

**异常行为：**
- 任何错误都会保持本次调用的写入不变；调用方需根据 `code` 与 `currentRev` 重新读取。

**章节来源**
- [tools.js:470-520](../../../../../tools.js#L470-L520)
- [lib/app.js:210-225](../../../../../lib/app.js#L210-L225)

---

### clear_range
清空指定区域。

**函数签名：**
```text
clear_range(args) → meta + cleared + range
```

**参数：**

| 参数 | 类型 | 必填 | 默认值 | 约束 |
|---|---|---:|---:|---|
| `sheet_id` | integer | 否 | 活动表格或唯一表格 | |
| `worksheet` | string | 否 | 活动工作表 | |
| `range` | string | 是 | 无 | 例如 `A1:C10` |
| `txn` | string | 否 | 无 | |
| `expect_rev` | integer | 否 | 无 | |

**返回值：**

| 字段 | 类型 | 含义 |
|---|---|---|
| `cleared` | integer | 被清空的单元格数量 |
| `range` | string | 清空区域 |

**使用示例：**
- 批量清空标题下方历史数据区。
- 清理模板占位区域。

**章节来源**
- [tools.js:520-560](../../../../../tools.js#L520-L560)
- [lib/app.js:215-220](../../../../../lib/app.js#L215-L220)

---

### create_sheet
新建一个空白表格。

**函数签名：**
```text
create_sheet(args) → meta
```

**参数：**

| 参数 | 类型 | 必填 | 默认值 | 约束 |
|---|---|---:|---:|---|
| `name` | string | 是 | 无 | trim 后最多 64 字符；空名变成“未命名表格” |
| `txn` | string | 否 | 无 | 事务内创建 |

**返回值：**
公共元信息：`sheet_id`、`sheet_name`、`updated_at`、`rev`、可选 `txn`、`pending`。

**使用示例：**
- 为新任务生成独立表格。
- 导入前创建一个临时表格。

**章节来源**
- [tools.js:560-605](../../../../../tools.js#L560-L605)
- [lib/app.js:230-240](../../../../../lib/app.js#L230-L240)

---

### delete_sheet
删除表格；该操作不可恢复。

**函数签名：**
```text
delete_sheet(args) → deleted object
```

**参数：**

| 参数 | 类型 | 必填 | 默认值 | 约束 |
|---|---|---:|---:|---|
| `sheet_id` | integer | 是 | 无 | |
| `txn` | string | 否 | 无 | |

**返回值：**

| 字段 | 类型 | 含义 |
|---|---|---|
| `deleted` | boolean | 固定为真 |
| `sheet_id` | integer | 被删除表格 ID |
| `sheet_name` | string | 被删除表格名称 |

**业务影响：**
- 同时删除与该表格关联的分享信息。
- 如果被删除表格是当前活动表格，活动表会被清空。

**章节来源**
- [tools.js:605-655](../../../../../tools.js#L605-L655)
- [lib/app.js:240-250](../../../../../lib/app.js#L240-L250)

---

### create_worksheet
在已有表格中新建工作表。

**函数签名：**
```text
create_worksheet(args) → meta + worksheet + worksheet_id
```

**参数：**

| 参数 | 类型 | 必填 | 默认值 | 约束 |
|---|---|---:|---:|---|
| `sheet_id` | integer | 否 | 活动表格或唯一表格 | |
| `name` | string | 是 | 无 | |
| `txn` | string | 否 | 无 | |

**返回值：**

| 字段 | 类型 | 含义 |
|---|---|---|
| `worksheet` | string | 新工作表名称 |
| `worksheet_id` | string | 内部工作表标识 |

**章节来源**
- [tools.js:655-710](../../../../../tools.js#L655-L710)
- [lib/app.js:220-230](../../../../../lib/app.js#L220-L230)

---

### delete_worksheet
删除指定工作表，不能删除最后一个工作表。

**函数签名：**
```text
delete_worksheet(args) → meta + worksheet
```

**参数：**

| 参数 | 类型 | 必填 | 默认值 | 约束 |
|---|---|---:|---:|---|
| `sheet_id` | integer | 否 | 活动表格或唯一表格 | |
| `worksheet` | string | 是 | 无 | 要删除的工作表名称 |
| `txn` | string | 否 | 无 | |

**章节来源**
- [tools.js:710-760](../../../../../tools.js#L710-L760)
- [lib/app.js:225-230](../../../../../lib/app.js#L225-L230)

---

### insert_rows
在某一行前插入空白行。

**函数签名：**
```text
insert_rows(args) → meta + count + start
```

**参数：**

| 参数 | 类型 | 必填 | 默认值 | 约束 |
|---|---|---:|---:|---|
| `sheet_id` | integer | 否 | 活动表格或唯一表格 | |
| `worksheet` | string | 否 | 活动工作表 | |
| `start_row` | integer | 是 | 无 | ≥1，从 1 开始 |
| `count` | integer | 否 | 1 | 一般限制最多 50 |
| `txn` | string | 否 | 无 | |
| `expect_rev` | integer | 否 | 无 | |

**返回值：**

| 字段 | 类型 | 含义 |
|---|---|---|
| `count` | integer | 插入的行数 |
| `start` | integer | 插入起始行号 |

**章节来源**
- [tools.js:760-810](../../../../../tools.js#L760-L810)
- [lib/app.js:230-245](../../../../../lib/app.js#L230-L245)

---

### delete_rows
从指定行号开始删除若干行。

**函数签名：**
```text
delete_rows(args) → meta + count + start
```

**参数：**

| 参数 | 类型 | 必填 | 默认值 | 约束 |
|---|---|---:|---:|---|
| `sheet_id` | integer | 否 | 活动表格或唯一表格 | |
| `worksheet` | string | 否 | 活动工作表 | |
| `start_row` | integer | 是 | 无 | ≥1 |
| `count` | integer | 否 | 1 | 一般最多 50 |
| `txn` | string | 否 | 无 | |
| `expect_rev` | integer | 否 | 无 | |

**返回值：**

| 字段 | 类型 | 含义 |
|---|---|---|
| `count` | integer | 删除的行数 |
| `start` | integer | 删除起始行号 |

**章节来源**
- [tools.js:810-860](../../../../../tools.js#L810-L860)
- [lib/app.js:240-245](../../../../../lib/app.js#L240-L245)

---

### insert_columns
在某列前插入空白列。

**函数签名：**
```text
insert_columns(args) → meta + count + start
```

**参数：**

| 参数 | 类型 | 必填 | 默认值 | 约束 |
|---|---|---:|---:|---|
| `sheet_id` | integer | 否 | 活动表格或唯一表格 | |
| `worksheet` | string | 否 | 活动工作表 | |
| `start_col` | string | 是 | 无 | 列字母，如 `B` |
| `count` | integer | 否 | 1 | 一般最多 50 |
| `txn` | string | 否 | 无 | |
| `expect_rev` | integer | 否 | 无 | |

**返回值：**

| 字段 | 类型 | 含义 |
|---|---|---|
| `count` | integer | 插入的列数 |
| `start` | integer | 以数字形式表示的起始列索引 |

**章节来源**
- [tools.js:860-920](../../../../../tools.js#L860-L920)
- [lib/app.js:245-255](../../../../../lib/app.js#L245-L255)

---

### delete_columns
从某列开始删除若干列。

**函数签名：**
```text
delete_columns(args) → meta + count + start
```

**参数：**

| 参数 | 类型 | 必填 | 默认值 | 约束 |
|---|---|---:|---:|---|
| `sheet_id` | integer | 否 | 活动表格或唯一表格 | |
| `worksheet` | string | 否 | 活动工作表 | |
| `start_col` | string | 是 | 无 | 列字母 |
| `count` | integer | 否 | 1 | 一般最多 50 |
| `txn` | string | 否 | 无 | |
| `expect_rev` | integer | 否 | 无 | |

**返回值：**

| 字段 | 类型 | 含义 |
|---|---|---|
| `count` | integer | 删除的列数 |
| `start` | integer | 起始列编号 |

**章节来源**
- [tools.js:920-980](../../../../../tools.js#L920-L980)
- [lib/app.js:255-260](../../../../../lib/app.js#L255-L260)

---

### apply_sheet_changes
一次性批量执行多个操作。任一操作失败则整批回滚，表格保持调用前状态。它内部自带一次短事务，且与跨调用事务互斥。

**函数签名：**
```text
apply_sheet_changes(args) → applied + outcomes + sheets
```

**参数：**

| 参数 | 类型 | 必填 | 默认值 | 约束 |
|---|---|---:|---:|---|
| `sheet_id` | integer | 否 | 无 | ops 中省略 `sheet_id` 时使用此默认值 |
| `expect_rev` | integer | 否 | 无 | 整批版本校验不匹配时拒绝 |
| `ops` | array | 是 | 无 | 至少 1 个，最多 100 个 |

**单个 op 的结构：**

| 字段 | 类型 | 必填 | 含义 |
|---|---|---:|---|
| `op` | string | 是 | 操作名，例如 `set_cells`、`clear_range`、`create_worksheet`、`delete_worksheet`、`insert_rows`、`delete_rows`、`insert_columns`、`delete_columns`、`create_sheet`、`delete_sheet`、`import_spreadsheet_file`、`import_document_tables` |
| `sheet_id` | integer | 否 | 操作目标表格，受顶层 `sheet_id` 覆盖 |
| `worksheet` | string | 否 | 操作工作表 |
| `cells` | array | 条件必填 | 写单元格时使用 |
| `range` | string | 条件必填 | 清除区域或使用区域的操作用 |
| `start_row` | integer | 条件必填 | 行操作时使用 |
| `start_col` | string | 条件必填 | 列操作时使用 |
| `count` | integer | 条件必填 | 插入或删除行列时使用 |
| `name` | string | 条件必填 | 创建表格或工作表时使用 |
| `path` | string | 条件必填 | 导入类操作时使用 |
| `tables` | array<number> | 否 | 文档导入中选择表格编号时使用 |

**返回值：**

| 字段 | 类型 | 含义 |
|---|---|---|
| `applied` | integer | 成功入队的操作数量 |
| `outcomes` | array | 每个操作的序号、名称、简述 |
| `sheets` | array | 受影响的表格元信息，含 `sheet_id`、`sheet_name`、`rev` |

**使用示例：**
- 先创建工作表，再写入该工作表的单元格。
- 先插入行，再填充新行数据。
- 导入电子表格并写入标题汇总行。

**复杂度：**
- 时间复杂度近似 O(N × M)，N 为操作数，M 为每次操作涉及的单元格或行列变更规模。
- 空间复杂度与事务快照和结果描述有关，通常小于输入数据的完整副本。

**章节来源**
- [tools.js:980-1085](../../../../../tools.js#L980-L1085)
- [lib/txn.js:520-576](../../../../../lib/txn.js#L520-L576)

---

### import_spreadsheet_file
从电子表格文件导入数据，生成新的表格。

**函数签名：**
```text
import_spreadsheet_file(args) → meta + source_path + worksheets
```

**参数：**

| 参数 | 类型 | 必填 | 默认值 | 约束 |
|---|---|---:|---:|---|
| `path` | string | 是 | 无 | 电子表格文件路径 |
| `name` | string | 否 | 文件导出名或解析名 | 自动生成同名去重 |
| `sheet_id` | integer | 否 | 适用批量默认值 | 不是导入时的主要目标 |
| `txn` | string | 否 | 无 | 可在事务中暂存导入结果 |

**返回值：**

| 字段 | 类型 | 含义 |
|---|---|---|
| `source_path` | string | 原始文件路径 |
| `source_kind` | string | 导入类型，如 xlsx |
| `worksheets` | array | 每个工作表的名称、行数、列数和截断标记 |
| `truncated` | boolean | 是否有部分数据被截断 |

**章节来源**
- [tools.js:1080-1140](../../../../../tools.js#L1080-L1140)
- [lib/app.js:250-270](../../../../../lib/app.js#L250-L270)

---

### import_document_tables
从文档中识别表格并导入。

**函数签名：**
```text
import_document_tables(args) → meta + detected_tables + tables
```

**参数：**

| 参数 | 类型 | 必填 | 默认值 | 约束 |
|---|---|---:|---:|---|
| `path` | string | 是 | 无 | 文档文件路径 |
| `name` | string | 否 | 解析出的文档名称 | |
| `tables` | array<integer> | 否 | 全部 | 选择的表格编号；超出范围的编号会导致错误 |
| `txn` | string | 否 | 无 | |

**返回值：**

| 字段 | 类型 | 含义 |
|---|---|---|
| `detected_tables` | integer | 检测到的表格数量 |
| `tables` | array | 每个表格的编号、名称、预览、来源行列、截断标志 |
| `truncated` | boolean | 所选表格是否有截断 |

**章节来源**
- [tools.js:1135-1200](../../../../../tools.js#L1135-L1200)

---

### begin_sheet_transaction
开启跨调用事务。

**函数签名：**
```text
begin_sheet_transaction(args) → txn_id + expires_at + replaced_previous + optional sheet info
```

**参数：**

| 参数 | 类型 | 必填 | 默认值 | 约束 |
|---|---|---:|---:|---|
| `sheet_id` | integer | 否 | 无 | 可绑定到一个初始目标表格 |
| `ttl_seconds` | integer | 否 | 300 | 最小 30 秒，最大 3600 秒 |

**返回值：**

| 字段 | 类型 | 含义 |
|---|---|---|
| `txn_id` | string | 事务 ID，后续工具调用携带 |
| `expires_at` | string | 事务过期时间 |
| `replaced_previous` | boolean | 是否替换之前的未完成事务 |
| `sheet_id` | integer | 若显式绑定表格则返回 |
| `sheet_name` | string | 若显式绑定表格则返回 |
| `rev` | integer | 若显式绑定表格则返回 |
| `updated_at` | string | 若显式绑定表格则返回 |

**行为：**
- 会清理之前未提交的事务。
- 预分配表格 ID 池，避免连续创建导致重复。

**章节来源**
- [lib/txn.js:290-350](../../../../../lib/txn.js#L290-L350)

---

### commit_sheet_transaction
提交事务并一次性持久化所有改动。

**函数签名：**
```text
commit_sheet_transaction(agentKey, txnId) → txn_id + committed + sheets
```

**返回值：**

| 字段 | 类型 | 含义 |
|---|---|---|
| `txn_id` | string | 事务 ID |
| `committed` | boolean | 固定为真 |
| `sheets` | array | 受影响表格的新版本元信息 |

**异常：**
- 发生外部并发或提交失败时，事务会被标记作废，并抛出带代码的错误；调用方应先 rollback。

**章节来源**
- [lib/txn.js:470-520](../../../../../lib/txn.js#L470-L520)

---

### rollback_sheet_transaction
回滚事务并释放其资源。

**函数签名：**
```text
rollback_sheet_transaction(agentKey, txnId) → txn_id + rolled_back
```

**返回值：**

| 字段 | 类型 | 含义 |
|---|---|---|
| `txn_id` | string | 事务 ID |
| `rolled_back` | boolean | 已回滚 |

**行为：**
- 即使没有变动也会正常返回。
- 不存在的事务会抛出不存在错误。

**章节来源**
- [lib/txn.js:520-545](../../../../../lib/txn.js#L520-L545)

## 事务与批量操作
事务系统提供两种原子语义：

1. **短事务**：`apply_sheet_changes` 内部使用一次事务完成多个操作，任何失败都整批回滚。
2. **长事务**：`begin_sheet_transaction` → 多次工具调用 → `commit_sheet_transaction` 或 `rollback_sheet_transaction`。

共同约束：
- 两者共享内存事务表；存在未提交跨调用事务时，`apply_sheet_changes` 也会被拒绝。
- 事务内读写的是深拷贝快照；提交前不会污染真实存储。
- 提交时会对所有受影响表格做乐观版本校验；任意一张被外部修改则整体拒绝。

```mermaid
stateDiagram-v2
    [*] --> 未开始
    未开始 --> 进行中 : "begin_sheet_transaction"
    进行中 --> 已提交 : "commit_sheet_transaction"
    进行中 --> 已回滚 : "rollback_sheet_transaction"
    进行中 --> 已作废 : "任意操作失败"
    已作废 --> 未开始 : "下一次 begin_sheet_transaction"
    已提交 --> 未开始 : "结束"
    已回滚 --> 未开始 : "结束"
```

**图表来源**
- [lib/txn.js:300-380](../../../../../lib/txn.js#L300-L380)
- [lib/txn.js:430-576](../../../../../lib/txn.js#L430-L576)

### 推荐用法

#### 简单单元格读取
1. 使用 `list_sheets` 找到 `sheet_id`。
2. 使用 `get_sheet_data` 读取特定区域。

#### 简单单元格写入
1. 使用 `set_cells` 写入多个单元格。
2. 如需并发安全，传入 `expect_rev`。

#### 依赖式多步写入
1. 首选 `apply_sheet_changes`，把所有依赖步骤放在 `ops` 中。
2. 仅在复杂交互或多轮对话中才使用 `begin_sheet_transaction`。

#### 复杂对话级事务
```mermaid
sequenceDiagram
    participant LLM as "AI 调用方"
    participant Begin as "begin_sheet_transaction"
    participant Step1 as "create_worksheet"
    participant Step2 as "set_cells"
    participant Commit as "commit_sheet_transaction"

    LLM->>Begin: 开启事务
    Begin-->>LLM: 返回 txn_id
    LLM->>Step1: 带 txn_id 创建工作表
    Step1-->>LLM: 返回 pending 元信息
    LLM->>Step2: 带 txn_id 写入单元格
    Step2-->>LLM: 返回 pending 元信息
    LLM->>Commit: 提交事务
    Commit-->>LLM: 返回真实 rev
```

**图表来源**
- [lib/txn.js:350-520](../../../../../lib/txn.js#L350-L520)
- [tools.js:200-350](../../../../../tools.js#L200-L350)

## 错误码与状态表
服务端 HTTP 层会将异常转化为 JSON 错误，工具层进一步把异常标准化成带 `code` 和 `state` 的消息。

### HTTP 状态码

| 状态码 | 含义 | 常见触发端点或行为 |
|---:|---|---|
| 200 | 成功 | 大多数成功请求 |
| 400 | 请求参数或请求体无效 | JSON 解析失败、`baseRev` 非法 |
| 403 | 功能被禁止 | `openInBrowser=false` |
| 404 | 资源不存在 | 表格不存在、分享 token 不存在 |
| 409 | 乐观并发冲突 | 版本冲突、提交冲突 |
| 413 | 请求体过大 | 超过 4MB 限制 |
| 500 | 服务器内部错误或浏览器启动失败 | 持久化失败、异常事件 |
| 503 | 服务暂时不可用 | 缺少访问地址 |

### 工具错误代码

| code | state | 含义 | 处理建议 |
|---|---|---|---|
| `SHEET_NOT_FOUND` | UNCHANGED | 表格不存在 | 先调用 `list_sheets` 或用正确 `sheet_id` |
| `SHEET_REQUIRED` | UNCHANGED | 需要显式指定 `sheet_id` | 显式传入 ID |
| `INVALID_ARGS` | UNCHANGED | 参数格式或取值错误 | 检查数据类型、范围、列字母、必填项 |
| `IMPORT_FAILED` | UNCHANGED | 文件无可导入工作表 | 检查文件格式和内容 |
| `TXN_OPEN` | UNCHANGED | 有未提交事务 | 传入 `txn` 或先提交/回滚 |
| `TXN_NOT_FOUND` | TXN_ABORTED | 事务不存在或已结束 | 重新开启事务 |
| `TXN_CONFLICT` | TXN_ABORTED 或 UNCHANGED | 事务提交或批量提交冲突 | 重新读取并重试 |
| `TXN_FAILED` | TXN_ABORTED | 事务中某一步失败 | 回滚或重新开始事务 |
| `REV_CONFLICT` | UNCHANGED | 期望版本与当前版本不一致 | 取新版本后重试 |
| `PERSIST_FAILED` | 未知 | 磁盘写入失败 | 检查磁盘权限和剩余空间，重试或重启服务 |

### 错误消息中的辅助字段

| 字段 | 含义 | 使用建议 |
|---|---|---|
| `code` | 统一错误码 | 供客户端决策重试或提示 |
| `status` | HTTP 状态映射 | 用于 Web API 层展示 |
| `currentRev` | 当前真实版本 | 重试时替换旧的 `expect_rev` 或 `baseRev` |
| `expectedRev` | 期望版本 | 用于诊断冲突原因 |
| `txnId` | 事务 ID | 调试跨调用事务 |
| `opIndex` | 批量中失败的操作序号 | 调试 `apply_sheet_changes` |
| `sheetId` | 受影响表格 ID | 定位冲突范围 |

**章节来源**
- [index.js:390-413](../../../../../index.js#L390-L413)
- [lib/errors.js:1-29](../../../../../lib/errors.js#L1-L29)
- [lib/store.js:337-405](../../../../../lib/store.js#L337-L405)
- [lib/txn.js:350-576](../../../../../lib/txn.js#L350-L576)
- [tools.js:200-300](../../../../../tools.js#L200-L300)

## 性能与一致性特征
- **原子性**：所有写操作要么完全生效，要么保持不变；批量和事务都满足这一原则。
- **持久性**：通过临时文件写入、`fsync`、备份和 `rename` 提高崩溃恢复能力；主文件损坏时可回退 `.bak`。
- **隔离性**：所有写操作走串行队列，避免竞争；事务在深拷贝快照上运行。
- **一致性**：提交前校验每张受影响表格的 `baseRev` 或 `rev`，不匹配时整体拒绝。

优化建议：
- 尽量合并多次单元格写入，减少调用次数。
- 大范围查询使用 `range` 和合适的 `max_cells`。
- 依赖关系强的步骤使用 `apply_sheet_changes`。
- 避免在同一表格上频繁并行更新；合理设置 `baseRev` 或 `expect_rev`。

**章节来源**
- [lib/store.js:1-120](../../../../../lib/store.js#L1-L120)
- [lib/store.js:405-536](../../../../../lib/store.js#L405-L536)
- [lib/txn.js:1-120](../../../../../lib/txn.js#L1-L120)

## 常见问题排查指南

### 无法打开浏览器
- 若返回 403：检查插件配置中 `openInBrowser` 是否为 `true`。
- 若返回 503：等待 DSH webServer 就绪，确认地址可由状态端点生成。
- 若返回 500：操作系统无法调用默认浏览器程序；改为手动复制 `url` 打开。

### 找不到表格
- HTTP 端点返回 404。
- 工具调用返回 `SHEET_NOT_FOUND` 或 `SHEET_REQUIRED`。
- 解决方式：调用 `list_sheets`，获取最新 `sheet_id`。

### 保存失败或覆盖冲突
- 返回 409 或 `REV_CONFLICT`。
- 解决方式：重新读取表格或 revision，拿到新的 `rev`，再次提交并设置 `baseRev` 或 `expect_rev`。

### 事务相关报错
- `TXN_OPEN`：存在未提交事务。应在同一工具链传入 `txn`，或提交/回滚旧事务。
- `TXN_NOT_FOUND`：事务已过期或被替代。重新调用 `begin_sheet_transaction`。
- `TXN_ABORTED`：事务中出错。执行 rollback，重新获取状态后重试。

### 导入失败
- `IMPORT_FAILED`：文件里没有可导入表格。
- 解决方式：检查文件格式、文件完整性以及是否包含有效表格。

### 地址覆盖不生效
- 客户端覆盖的 `publicUrl` 仅用于界面“打开表格”和复制地址。
- 端口仍需通过 DSH 的 `webServer` 配置修改。
- 反向代理需同时转发 `/ai-sheet` 和 `/api/ai-sheet`。

### 前端页面 404
- 静态页面未构建时会返回明确错误：提示运行构建命令。
- 需要按照部署说明执行构建脚本后再访问。

**章节来源**
- [index.js:236-270](../../../../../index.js#L236-L270)
- [index.js:342-413](../../../../../index.js#L342-L413)
- [client.js:1-120](../../../../../client.js#L1-L120)
- [lib/store.js:337-536](../../../../../lib/store.js#L337-L536)
- [lib/txn.js:300-576](../../../../../lib/txn.js#L300-L576)

## 结论
AI 表格子系统通过统一的 HTTP API 和 DSH 工具函数，为 AI 表格读取、写入、事务、导入和分享提供了完整支撑。其设计重点在于：

- 明确的 REST 端点契约，方便 DSH 面板和其他客户端协作。
- 强大的工具函数 schema，既适合模型消费，也适合自动化管线。
- 严格的原子性与乐观并发模型，避免多人、多标签页和多工具调用互相覆盖。
- 完善的事务机制，使跨步骤依赖成为可靠工程能力。

在实际开发中，请始终：
- 显式传递 `sheet_id`。
- 在多步写入中使用 `apply_sheet_changes` 或事务。
- 针对并发更新使用 `baseRev` / `expect_rev`。
- 根据返回 `code` 区分可重试错误与永久性参数错误。