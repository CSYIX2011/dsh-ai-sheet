# HTTP REST API

<cite>
**本文引用的文件**   
- [index.js](../../../../../index.js)
- [app.js](../../../../../lib/app.js)
- [store.js](../../../../../lib/store.js)
- [errors.js](../../../../../lib/errors.js)
- [sheet.js](../../../../../lib/sheet.js)
- [client.js](../../../../../client.js)
- [package.json](../../../../../package.json)
</cite>

## 目录
1. [简介](#简介)
2. [项目结构与端点总览](#项目结构与端点总览)
3. [核心接口定义](#核心接口定义)
4. [完整调用流程](#完整调用流程)
5. [静态资源服务器工作机制](#静态资源服务器工作机制)
6. [错误处理模式](#错误处理模式)
7. [内容协商与跨域配置建议](#内容协商与跨域配置建议)
8. [依赖关系分析](#依赖关系分析)
9. [性能与安全注意事项](#性能与安全注意事项)
10. [故障排查指南](#故障排查指南)
11. [结论](#结论)

## 简介
本插件基于 DeepSeek Harness 提供两类服务：

| 前缀 | 用途 | 访问方式 |
|---|---|---|
| `/ai-sheet/*` | Vite 构建产物的表格编辑器前端 | GET、HEAD，由静态资源处理器路由 |
| `/api/ai-sheet/*` | 编辑器 UI 使用的本地数据与状态 API | JSON over HTTP |

插件默认读取 DSH 运行时的 `webServer.getOrigin()` 生成前端自动地址；也可通过 `settings` 接口覆盖 `publicUrl`。数据保存在系统用户目录下 `DSH_HOME/ai-sheet` 中（未设置时回退到当前用户的 `.dsh`）。

API 文档聚焦以下端点：

- `GET /api/ai-sheet/state`
- `POST /api/ai-sheet/settings`
- `POST /api/ai-sheet/open`
- `GET /api/ai-sheet/sheets`
- `POST /api/ai-sheet/sheets`
- `PUT /api/ai-sheet/sheets/:id`
- `DELETE /api/ai-sheet/sheets/:id`
- `GET /api/ai-sheet/sheets/:id/revision`
- `POST /api/ai-sheet/active`
- `POST /api/ai-sheet/sheets/:id/share`
- `DELETE /api/ai-sheet/sheets/:id/share`
- `GET /ai-sheet/share/:token`
- `POST /ai-sheet/share/:token/save-copy`

**章节来源**
- [index.js:13-25](../../../../../index.js#L13-L25)
- [index.js:134-172](../../../../../index.js#L134-L172)
- [app.js:17-34](../../../../../lib/app.js#L17-L34)
- [package.json:4-11](../../../../../package.json#L4-L11)

## 项目结构与端点总览

```mermaid
graph TB
    Client["客户端前端<br/>AI 表格侧边栏与编辑器"]
    AppStatic["静态资源处理器<br/>/ai-sheet/*"]
    ApiRouter["API 路由层<br/>/api/ai-sheet/*"]
    Store["数据存储层<br/>store.json / settings.json"]
    SheetLib["表格模型与工具<br/>sheet.js / cells.js"]

    Client -->|"HTTP"| AppStatic
    Client -->|"HTTP"| ApiRouter
    ApiRouter -->|"创建/查询/分享/活跃表"| Store
    Store -->|"序列化和校验"| SheetLib
```

**图表来源**
- [index.js:236-321](../../../../../index.js#L236-L321)
- [lib/app.js:36-61](../../../../../lib/app.js#L36-L61)
- [lib/store.js:426-517](../../../../../lib/store.js#L426-L517)
- [lib/sheet.js:167-200](../../../../../lib/sheet.js#L167-L200)

### 端点矩阵

| URL 模式 | HTTP 方法 | 说明 | 成功状态码 | 主要错误状态码 |
|---|---|---|---:|---:|
| `/api/ai-sheet/state` | GET | 获取应用状态、自动地址、表格摘要 | 200 | 无专用业务错误 |
| `/api/ai-sheet/settings` | POST | 保存前端覆盖地址等设置 | 200 | 400 |
| `/api/ai-sheet/open` | POST | 在系统浏览器打开表格应用 | 200 | 403、404、413、500 |
| `/api/ai-sheet/sheets` | GET | 列出所有表格及活动信息 | 200 | 无专用业务错误 |
| `/api/ai-sheet/sheets` | POST | 新建表格 | 200 | 413 |
| `/api/ai-sheet/sheets/:id` | GET | 获取单张表格信息 | 200 | 404 |
| `/api/ai-sheet/sheets/:id` | PUT | 更新表格名称、尺寸或保存 data | 200 | 400、404、409 |
| `/api/ai-sheet/sheets/:id` | DELETE | 删除表格 | 200 | 404 |
| `/api/ai-sheet/sheets/:id/revision` | GET | 获取表格版本号 | 200 | 404 |
| `/api/ai-sheet/active` | POST | 设置或清空当前活动表格与工作表 | 200 | 413、404 |
| `/api/ai-sheet/sheets/:id/share` | POST | 为表格生成分享链接 | 200 | 404 |
| `/api/ai-sheet/sheets/:id/share` | DELETE | 取消分享 | 200 | 404 |
| `/ai-sheet/share/:token` | GET | 以只读形式读取已分享的表格 | 200 | 404 |
| `/ai-sheet/share/:token/save-copy` | POST | 将分享内容复制为新表格 | 200 | 404 |

**章节来源**
- [index.js:236-321](../../../../../index.js#L236-L321)

## 核心接口定义

### GET /api/ai-sheet/state
用于启动页与编辑器获取初始状态。响应包括 DSH origin、自动生成的 `/ai-sheet/` 地址、可覆盖的公开地址、数据目录、是否允许自动打开浏览器，以及表格列表、数量、活动和设置摘要。

| 项目 | 说明 |
|---|---|
| HTTP 方法 | GET |
| 路径 | `/api/ai-sheet/state` |
| 请求头 | 无强制自定义头；客户端通常不发送 body |
| 请求体 | 无 |
| 响应字段 | `origin`、`autoUrl`、`url`、`publicUrl`、`dataDir`、`openInBrowser`、`sheets`、`count`、`active`、`settings` |
| `settings.publicUrl` | 可选的 http(s) 地址，必须指向 `/ai-sheet/` |
| `active` | 包含活动工作表名、行列数、工作表清单或损坏提示 |
| 成功状态码 | 200 |
| 错误状态码 | 一般不返回业务错误 |

#### 响应结构
```json
{
  "origin": "",
  "autoUrl": "/ai-sheet/",
  "url": "",
  "publicUrl": "",
  "dataDir": "<数据目录>",
  "openInBrowser": true,
  "sheets": [],
  "count": 0,
  "active": null,
  "settings": {
    "publicUrl": ""
  }
}
```

**章节来源**
- [index.js:107-133](../../../../../index.js#L107-L133)
- [index.js:243-252](../../../../../index.js#L243-L252)
- [lib/store.js:517-530](../../../../../lib/store.js#L517-L530)
- [lib/store.js:214-248](../../../../../lib/store.js#L214-L248)

### POST /api/ai-sheet/settings
用于保存前端覆盖地址。服务端会对地址进行严格校验，只接受 http(s)、最长 2048 字符，且路径必须以 `/ai-sheet` 结尾，会移除多余尾部斜杠和查询字符串。

| 项目 | 说明 |
|---|---|
| HTTP 方法 | POST |
| 路径 | `/api/ai-sheet/settings` |
| 请求头 | `content-type: application/json` |
| 请求体 | `{ publicUrl?: string }` |
| 响应体 | state 对象 |
| 成功状态码 | 200 |
| 错误状态码 | 400（无效 JSON 或地址格式不合法） |

#### 请求体字段
| 字段 | 类型 | 必填 | 说明 |
|---|---|---:|---|
| `publicUrl` | string | 否 | http(s) 绝对地址；为空表示恢复自动地址 |
| 其他字段 | — | 否 | 不会被读取 |

#### curl 示例
```bash
curl -sS -X POST http://localhost:端口/api/ai-sheet/settings \
  -H "Content-Type: application/json" \
  -d '{"publicUrl":"http://127.0.0.1:7000/ai-sheet/"}'
```

#### 响应样例
```json
{
  "origin": "",
  "autoUrl": "/ai-sheet/",
  "url": "http://127.0.0.1:7000/ai-sheet/",
  "publicUrl": "http://127.0.0.1:7000/ai-sheet",
  "dataDir": "<数据目录>",
  "openInBrowser": true,
  "sheets": [],
  "count": 0,
  "active": null,
  "settings": {
    "publicUrl": "http://127.0.0.1:7000/ai-sheet"
  }
}
```

**章节来源**
- [index.js:254-261](../../../../../index.js#L254-L261)
- [lib/store.js:31-41](../../../../../lib/store.js#L31-L41)
- [lib/store.js:234-247](../../../../../lib/store.js#L234-L247)

### POST /api/ai-sheet/open
用于触发系统在默认浏览器中打开 `/ai-sheet/`。若传入有效 `sheet_id`，会自动附加 `?sheet=` 参数。

| 项目 | 说明 |
|---|---|
| HTTP 方法 | POST |
| 路径 | `/api/ai-sheet/open` |
| 请求头 | `content-type: application/json` |
| 请求体 | `{ sheet_id?: number \| string }` |
| 响应体 | `{ opened: boolean, url: string }` |
| 成功状态码 | 200 |
| 错误状态码 | 403、404、413、500 |

#### 行为规则
1. 如果服务端没有可用访问地址，返回 503。
2. 如果配置项 `openInBrowser=false`，返回 403。
3. 如果存在 `sheet_id`，服务端会查找对应表格；找不到则返回 404。
4. 调用成功后返回 200，但无法保证目标系统确实调起了浏览器——失败会返回 500。

#### curl 示例
```bash
curl -sS -X POST http://localhost:端口/api/ai-sheet/open \
  -H "Content-Type: application/json" \
  -d '{"sheet_id":1}'
```

#### 成功响应
```json
{
  "opened": true,
  "url": "http://127.0.0.1:7000/ai-sheet/?sheet=1"
}
```

#### 典型错误响应
```json
{
  "error": "还没有可用的访问地址：DSH webServer 尚未就绪"
}
```

**章节来源**
- [index.js:263-301](../../../../../index.js#L263-L301)
- [index.js:323-413](../../../../../index.js#L323-L413)
- [index.js:85-106](../../../../../index.js#L85-L106)

### GET /api/ai-sheet/sheets
列出全部表格。每个表格包含 id、名称、行列数、创建更新时间、版本号和当前是否活动。

| 项目 | 说明 |
|---|---|
| HTTP 方法 | GET |
| 路径 | `/api/ai-sheet/sheets` |
| 响应体 | `{ sheets: Array }` |
| 成功状态码 | 200 |

```json
{
  "sheets": [
    {
      "id": 1,
      "name": "未命名表格",
      "rows": 500,
      "cols": 50,
      "created_at": "2025-01-01T00:00:00Z",
      "updated_at": "2025-01-01T00:00:00Z",
      "rev": 1,
      "worksheet_count": 1,
      "is_active": false
    }
  ]
}
```

**章节来源**
- [index.js:303-313](../../../../../index.js#L303-L313)
- [lib/store.js:259-282](../../../../../lib/store.js#L259-L282)

### POST /api/ai-sheet/sheets
新建一张空白表格。

| 项目 | 说明 |
|---|---|
| HTTP 方法 | POST |
| 路径 | `/api/ai-sheet/sheets` |
| 请求头 | `content-type: application/json` |
| 请求体 | `{ name?: string }` |
| 响应体 | 表格元信息 |
| 成功状态码 | 200 |
| 错误状态码 | 413（请求体过大）、400（JSON 非法） |

#### curl 示例
```bash
curl -sS -X POST http://localhost:端口/api/ai-sheet/sheets \
  -H "Content-Type: application/json" \
  -d '{"name":"数据分析"}'
```

#### 响应样例
```json
{
  "sheet_id": 1,
  "sheet_name": "数据分析",
  "updated_at": "2025-01-01T00:00:00Z",
  "rev": 1
}
```

**章节来源**
- [index.js:305-313](../../../../../index.js#L305-L313)
- [lib/app.js:137-140](../../../../../lib/app.js#L137-L140)

### GET /api/ai-sheet/sheets/:id
查询单张表格的持久化元信息。

| 项目 | 说明 |
|---|---|
| HTTP 方法 | GET |
| 路径 | `/api/ai-sheet/sheets/:id` |
| `:id` | 数值型表格 ID |
| 成功状态码 | 200 |
| 错误状态码 | 404 |

#### curl 示例
```bash
curl -sS http://localhost:端口/api/ai-sheet/sheets/1
```

**章节来源**
- [index.js:315-321](../../../../../index.js#L315-L321)

### PUT /api/ai-sheet/sheets/:id
用于保存编辑器数据、仅改名称、或仅改尺寸。这是表格编辑器的核心写入接口。

| 项目 | 说明 |
|---|---|
| HTTP 方法 | PUT |
| 路径 | `/api/ai-sheet/sheets/:id` |
| 请求头 | `content-type: application/json` |
| 请求体字段 | `name?`、`data?`、`rows?`、`cols?`、`baseRev?` |
| 成功状态码 | 200 |
| 错误状态码 | 400、404、409 |

#### 字段含义
| 字段 | 类型 | 说明 |
|---|---|---|
| `name` | string | 新表格名称，会被规范化并限制长度 |
| `data` | object | v3 工作簿快照或待转换数据；提交后会升级或转换为稳定格式 |
| `rows` | integer | 最小行数上限 |
| `cols` | integer | 最小列数上限 |
| `baseRev` | integer | 乐观并发控制字段；必须等于当前 rev |

#### curl 示例
```bash
curl -sS -X PUT http://localhost:端口/api/ai-sheet/sheets/1 \
  -H "Content-Type: application/json" \
  -d '{"name":"分析报告","baseRev":3}'
```

#### 冲突错误样例
当外部修改导致 rev 不一致时返回：
```json
{
  "code": "REV_CONFLICT",
  "error": "版本冲突：期望 rev=3，当前 rev=4"
}
```

**章节来源**
- [index.js:317-325](../../../../../index.js#L317-L325)
- [lib/store.js:317-388](../../../../../lib/store.js#L317-L388)
- [lib/store.js:390-424](../../../../../lib/store.js#L390-L424)
- [lib/errors.js:15-23](../../../../../lib/errors.js#L15-L23)

### DELETE /api/ai-sheet/sheets/:id
删除表格并清理相关活跃记录和分享记录。

| 项目 | 说明 |
|---|---|
| HTTP 方法 | DELETE |
| 路径 | `/api/ai-sheet/sheets/:id` |
| 成功状态码 | 200 |
| 错误状态码 | 404 |

#### 成功响应
```json
{
  "ok": true
}
```

**章节来源**
- [index.js:327-331](../../../../../index.js#L327-L331)
- [lib/store.js:390-424](../../../../../lib/store.js#L390-L424)

### GET /api/ai-sheet/sheets/:id/revision
用于客户端检查表格是否被外部更新，配合 `baseRev` 实现安全保存。

| 项目 | 说明 |
|---|---|
| HTTP 方法 | GET |
| 路径 | `/api/ai-sheet/sheets/:id/revision` |
| 响应体 | `{ id, rev, updated_at }` |
| 成功状态码 | 200 |
| 错误状态码 | 404 |

**章节来源**
- [index.js:333-341](../../../../../index.js#L333-L341)
- [lib/store.js:284-292](../../../../../lib/store.js#L284-L292)

### POST /api/ai-sheet/active
设置或清除“活动表格”和“活动工作表”。此状态会影响表格读取操作在未显式指定工作表时的行为。

| 项目 | 说明 |
|---|---|
| HTTP 方法 | POST |
| 路径 | `/api/ai-sheet/active` |
| 请求体字段 | `sheet_id`、`worksheet` |
| 清空逻辑 | 传空值会清出活动表 |
| 成功状态码 | 200 |
| 错误状态码 | 404（不存在）、413（请求体过大）、400（JSON 非法） |

#### curl 示例
```bash
# 设置活动表格和工作表
curl -sS -X POST http://localhost:端口/api/ai-sheet/active \
  -H "Content-Type: application/json" \
  -d '{"sheet_id":1,"worksheet":"Sheet1"}'

# 清空活动表
curl -sS -X POST http://localhost:端口/api/ai-sheet/active \
  -H "Content-Type: application/json" \
  -d '{}'
```

**章节来源**
- [index.js:351-373](../../../../../index.js#L351-L373)
- [lib/store.js:454-515](../../../../../lib/store.js#L454-L515)

### POST /api/ai-sheet/sheets/:id/share
为指定表格生成分享链接。若已有分享则复用 token。

| 项目 | 说明 |
|---|---|
| HTTP 方法 | POST |
| 路径 | `/api/ai-sheet/sheets/:id/share` |
| 成功状态码 | 200 |
| 错误状态码 | 404 |

#### 响应样例
```json
{
  "token": "<随机令牌>",
  "url": "/ai-sheet/share/<令牌>"
}
```

**章节来源**
- [index.js:343-350](../../../../../index.js#L343-L350)
- [lib/store.js:468-484](../../../../../lib/store.js#L468-L484)

### DELETE /api/ai-sheet/sheets/:id/share
取消分享。该表不能再被其分享链接访问。

| 项目 | 说明 |
|---|---|
| HTTP 方法 | DELETE |
| 路径 | `/api/ai-sheet/sheets/:id/share` |
| 成功状态码 | 200 |
| 错误状态码 | 404 |

#### 成功响应
```json
{
  "ok": true
}
```

**章节来源**
- [index.js:352-359](../../../../../index.js#L352-L359)
- [lib/store.js:486-494](../../../../../lib/store.js#L486-L494)

### GET /ai-sheet/share/:token
公开的只读分享读取接口。它不在 `/api/ai-sheet` 下，而是直接作为 `/ai-sheet/share/:token` 暴露。

| 项目 | 说明 |
|---|---|
| HTTP 方法 | GET |
| 路径 | `/ai-sheet/share/:token` |
| 成功状态码 | 200 |
| 错误状态码 | 404 |

#### 响应结构
```json
{
  "updated_at": "2025-01-01T00:00:00Z",
  "sheet": {
    "name": "数据分析",
    "rows": 500,
    "cols": 50,
    "data": {}
  }
}
```

**章节来源**
- [index.js:361-371](../../../../../index.js#L361-L371)
- [lib/store.js:496-505](../../../../../lib/store.js#L496-L505)

### POST /ai-sheet/share/:token/save-copy
将可分享的表格数据保存为新表格。

| 项目 | 说明 |
|---|---|
| HTTP 方法 | POST |
| 路径 | `/ai-sheet/share/:token/save-copy` |
| 请求头 | `content-type: application/json` |
| 请求体 | 无需特定字段 |
| 成功状态码 | 200 |
| 错误状态码 | 404 |

#### 响应样例
```json
{
  "id": 2,
  "name": "数据分析（副本）"
}
```

**章节来源**
- [index.js:373-380](../../../../../index.js#L373-L380)
- [lib/store.js:507-515](../../../../../lib/store.js#L507-L515)

## 完整调用流程

```mermaid
sequenceDiagram
    participant Frontend as "AI 表格前端"
    participant StateApi as "/api/ai-sheet/state"
    participant SettingsApi as "/api/ai-sheet/settings"
    participant SheetsApi as "/api/ai-sheet/sheets"
    participant ActiveApi as "/api/ai-sheet/active"
    participant ShareApi as "share 接口"
    participant Browser as "系统浏览器"

    Frontend->>StateApi: "首次加载"
    StateApi-->>Frontend: "自动地址、表格列表、活跃状态"

    Frontend->>SettingsApi: "可选：设置 publicUrl"
    SettingsApi-->>Frontend: "新的公开地址"

    Frontend->>SheetsApi: "POST 创建表格"
    SheetsApi-->>Frontend: "{ sheet_id, sheet_name, rev }"

    Frontend->>ActiveApi: "POST 设置活动表格"
    ActiveApi-->>Frontend: "活动状态"

    Frontend->>ShareApi: "POST 分享表格"
    ShareApi-->>Frontend: "{ token, url }"

    Frontend->>Browser: "打开 /ai-sheet/"
    Browser-->>Frontend: "加载编辑器页面"

    Frontend->>StateApi: "定期刷新 state"
    StateApi-->>Frontend: "最新表格列表与活跃表"
```

**图表来源**
- [index.js:243-380](../../../../../index.js#L243-L380)
- [client.js:24-40](../../../../../client.js#L24-L40)

### 前端集成建议步骤
1. 从 `/api/ai-sheet/state` 获取当前地址。
2. 若需要代理部署，通过 `/api/ai-sheet/settings` 保存公开地址。
3. 使用 `/api/ai-sheet/sheets` 展示表格列表。
4. 新建表格后调用 `/api/ai-sheet/active` 标记活动表。
5. 编辑完成后通过 `/api/ai-sheet/sheets/:id` 提交 `baseRev`。
6. 使用 `/api/ai-sheet/sheets/:id/share` 创建分享链接。
7. 使用 `/api/ai-sheet/open` 打开系统浏览器中的编辑器。

## 静态资源服务器工作机制

### 路由匹配规则
- 所有非 `/api/ai-sheet` 请求统一交给静态处理器。
- `/ai-sheet` 不带尾部斜杠时返回 302 重定向至 `/ai-sheet/`。
- `/ai-sheet/` 返回 `index.html`。
- `/ai-sheet` 下的深度路径会尝试定位具体文件。
- 若路径不存在但不是已知扩展名，则降级回 `/ai-sheet/index.html`，便于客户端路由。
- 若 `index.html` 缺失，返回 503，提示先执行构建命令。

### 文件安全校验
静态处理器只对解析后的目标路径做前缀检查，不允许跳出 `WEB_DIR`。对越界路径返回 403。

### MIME 类型映射
支持的类型包括 HTML、JavaScript、CSS、JSON、SVG、PNG、JPEG、WEBP、GIF、ICO、WOFF、WOFF2、TTF、Map、WASM、TXT、PDF。未知扩展名降级为 `application/octet-stream`。

### 缓存策略
- `/assets/` 下的资源带有文件名哈希，采用长期不可变缓存头。
- `index.html` 及其他前端资源默认 `no-cache`。
- API 响应的 `Cache-Control` 固定为 `no-store`。

```mermaid
flowchart TD
    Start["进入静态处理器"] --> MethodCheck{"方法是 GET 或 HEAD？"}
    MethodCheck -->|否| AllowHeader["返回 405<br/>Allow: GET, HEAD"]
    MethodCheck -->|是| PathClean["清理 /ai-sheet 路径"]
    PathClean --> RootRedirect{"路径为空？"}
    RootRedirect -->|是| Redirect302["返回 302 到 /ai-sheet/"]
    RootRedirect -->|否| ResolveFile["拼接 WEB_DIR 基础路径"]
    ResolveFile --> SecurityCheck{"是否位于 WEB_DIR 内？"}
    SecurityCheck -->|否| Deny403["返回 403"]
    SecurityCheck -->|是| StatFile["stat 文件"]
    StatFile --> IsFile{"文件存在？"}
    IsFile -->|否| FallbackCheck{"有后缀扩展名？"}
    FallbackCheck -->|是| NotFound404["返回 404"]
    FallbackCheck -->|否| FallbackIndex["回退 index.html"]
    IsFile -->|是| SetHeaders["设置 Content-Type<br/>Cache-Control"]
    FallbackIndex --> FileMissing{"index.html 存在？"}
    FileMissing -->|否| ServiceUnavailable503["返回 503"]
    FileMissing -->|是| StreamFile["流式输出文件"]
    SetHeaders --> HeadCheck{"方法为 HEAD？"}
    HeadCheck -->|是| EndEmpty["结束空响应"]
    HeadCheck -->|否| StreamFile --> EndOk["200 成功"]
```

**图表来源**
- [index.js:134-234](../../../../../index.js#L134-L234)

**章节来源**
- [index.js:134-234](../../../../../index.js#L134-L234)

## 错误处理模式

### 统一错误结构
服务端错误处理器会把异常包装为 JSON：

| 字段 | 类型 | 说明 |
|---|---|---|
| `error` | string | 可读错误消息 |
| `code` | string | 可选，如 `REV_CONFLICT`、`INVALID_ARGS` |
| `currentRev` | number | 可选，服务端当前 rev |
| `expectedRev` | number | 可选，客户端提交的 baseRev |
| `status` | number | 内部错误状态码，决定响应 HTTP 状态码 |

```mermaid
flowchart TD
    Handler["API 路由处理器"] --> TryHandler{"路由处理器执行成功？"}
    TryHandler -->|是| JsonResponse["返回业务响应"]
    TryHandler -->|否| Status{"错误是否有整数 status？"}
    Status -->|是| HttpStatus["使用 status 作为 HTTP 状态码"]
    Status -->|否| DefaultStatus["默认 400"]
    HttpStatus --> ErrorBody["构造 { error, code, currentRev }"]
    DefaultStatus --> ErrorBody
    ErrorBody --> SendJson["sendJson 返回 JSON"]
```

**图表来源**
- [index.js:382-413](../../../../../index.js#L382-L413)

### 常见错误状态码
| 状态码 | 触发场景 |
|---:|---|
| 400 | JSON 无法解析、`baseRev` 非法、请求体不符合预期 |
| 403 | 路径不安全、`openInBrowser=false`、非 GET/HEAD 访问静态资源 |
| 404 | 表格不存在、分享 token 不存在、静态文件不存在且不是 SPA fallback |
| 405 | 静态资源收到除 GET、HEAD 外的方法 |
| 409 | 乐观并发冲突、事务冲突、重复资源冲突 |
| 413 | 请求体超过 40MB 或请求太大 |
| 500 | 通用服务端错误或原生错误 |
| 503 | DSH webServer 尚未就绪；静态首页尚未构建 |

**章节来源**
- [index.js:45-48](../../../../../index.js#L45-L48)
- [index.js:57-76](../../../../../index.js#L57-L76)
- [index.js:136-145](../../../../../index.js#L136-L145)
- [index.js:382-413](../../../../../index.js#L382-L413)
- [lib/errors.js:6-23](../../../../../lib/errors.js#L6-L23)

## 内容协商与跨域配置建议

### 内容协商
- 所有 `/api/ai-sheet/*` 响应固定设置 `content-type: application/json; charset=utf-8`，并通过 `cache-control: no-store` 禁用缓存。
- 静态资源根据扩展名使用 `MIME` 映射。
- API 不使用 Accept 字段协商；前端应始终接收 JSON。

### 跨域建议
本插件自身未实现独立的 CORS 中间件，因此跨域行为取决于承载它的 DSH webServer。推荐方案如下：

1. **同源部署**：反向代理同时转发 `/ai-sheet` 与 `/api/ai-sheet`，保持路径一致。
2. **同源 iframe 加载**：若把编辑器嵌入另一页面，确保外层页面与静态资源同主机头，避免混合内容问题。
3. **CORS 头部**：由上游 webServer 统一设置 Access-Control-Allow-Origin，不要在本插件层面硬编码域名。
4. **HTTPS**：生产环境应通过 HTTPS 反向代理，避免共享数据在跨域或非安全上下文下出现信任问题。
5. **Referer 和 Cookie**：如需鉴权，应优先使用同域 Session 或加密 Cookie，而不是简单 Referer 白名单。

[本节提供通用集成指导，不直接分析代码文件]

## 依赖关系分析

```mermaid
graph LR
    Index["index.js<br/>入口、路由、静态资源"] --> LibApp["lib/app.js<br/>数据目录、Store 工厂、工具封装"]
    Index --> Store["lib/store.js<br/>JSON 存储、活跃表、分享"]
    Store --> Errors["lib/errors.js<br/>统一错误、版本冲突"]
    Store --> Sheet["lib/sheet.js<br/>v3 数据模型、规范化"]
    Client["client.js<br/>D SH 前端面板"] --> Index
    Tools["tools.js<br/>AI 表格模式工具"] --> LibApp
```

**图表来源**
- [index.js:236-413](../../../../../index.js#L236-L413)
- [lib/app.js:1-34](../../../../../lib/app.js#L1-L34)
- [lib/store.js:1-25](../../../../../lib/store.js#L1-L25)
- [client.js:1-40](../../../../../client.js#L1-L40)

### 组件耦合说明
- `index.js` 是 HTTP 入口，负责路由注册、静态资源服务、JSON 读写、全局 500 兜底日志。
- `lib/app.js` 维护 store 单例，提供 `configure`、`getStore` 和业务辅助函数。
- `lib/store.js` 实现事务化写队列、序列化、备份回滚、乐观并发和分享逻辑。
- `lib/errors.js` 集中定义 `codedError`、`revConflict`、`STATE`。
- `lib/sheet.js` 负责表格数据的 v3 模型、行列表格转换、行列尺寸计算。
- `client.js` 是 DSH 控制台内的零构建 React 面板，负责调用上述 API 展示表格列表、打开地址和管理设置。

**章节来源**
- [index.js:13-25](../../../../../index.js#L13-L25)
- [client.js:1-40](../../../../../client.js#L1-L40)
- [lib/app.js:1-34](../../../../../lib/app.js#L1-L34)

## 性能与安全注意事项

### 性能特征
- API 响应使用流式 JSON，并通过 `content-length` 提前设置长度，避免分块开销。
- 静态资源通过 Node 原生的 `fs.createReadStream` 输出，适合大文件。
- 哈希资源采用长期不可变缓存，有助于浏览器缓存。
- `updateSheet` 和 `replaceData` 使用写前副本 + fsync + rename 的策略，减少内存占用和数据损坏风险。

### 安全限制
| 能力 | 限制 |
|---|---|
| 最大请求体 | 40MB |
| 静态路径安全 | 必须位于 `WEB_DIR` 前缀内 |
| 公开地址格式 | http(s)、最长 2048 字符、必须指向 `/ai-sheet` |
| `baseRev` | 用于防止多个客户端覆盖同一表格的改动 |
| 活动工作表 | 与活跃表格绑定，避免误操作别的表 |
| 分享功能 | 按 token 检索，不涉及额外鉴权，适合一次性只读链接 |

**章节来源**
- [index.js:45-48](../../../../../index.js#L45-L48)
- [index.js:147-208](../../../../../index.js#L147-L208)
- [lib/store.js:31-41](../../../../../lib/store.js#L31-L41)
- [lib/store.js:317-388](../../../../../lib/store.js#L317-L388)
- [lib/store.js:390-424](../../../../../lib/store.js#L390-L424)

## 故障排查指南

| 现象 | 可能原因 | 排查步骤 |
|---|---|---|
| `/api/ai-sheet/state` 返回空 `url` | webServer 尚未提供 origin | 检查 DSH 是否已启动并监听 |
| `/api/ai-sheet/open` 返回 403 | `openInBrowser=false` | 检查插件配置；手动打开 `/ai-sheet/` |
| `/api/ai-sheet/open` 返回 404 | `sheet_id` 不存在 | 先用 `/api/ai-sheet/sheets` 确认 id |
| `/api/ai-sheet/settings` 返回 400 | `publicUrl` 不是合法地址 | 检查协议是否为 http(s)，路径是否以 `/ai-sheet` 结尾 |
| PUT 表格返回 409 | 多窗口或 AI 工具并发写入 | 使用 `/api/ai-sheet/sheets/:id/revision` 获取 rev 并重试 |
| 打开 `/ai-sheet/share/:token` 返回 404 | 分享已取消或 token 无效 | 重新创建分享 |
| 页面提示尚未构建 | `web/index.html` 不存在 | 执行 `npm run build:dsh` |
| 静态请求返回 405 | 使用了 POST 等方法访问静态资源 | 改用 GET/HEAD 访问前端资源 |
| 上传或保存时报 413 | 请求体超过 40MB | 精简编辑器 payload 或由上游代理调整限制 |

**章节来源**
- [index.js:57-76](../../../../../index.js#L57-L76)
- [index.js:134-208](../../../../../index.js#L134-L208)
- [index.js:263-301](../../../../../index.js#L263-L301)
- [index.js:382-413](../../../../../index.js#L382-L413)

## 结论
`/api/ai-sheet/*` 提供了从应用状态、设置、表格生命周期管理到活跃表和分享能力的完整 REST 边界。对于前端开发者而言，最关键的是：

1. 使用 `/api/ai-sheet/state` 初始化公共地址。
2. 用 `/api/ai-sheet/sheets/:id` 的 `baseRev` 进行乐观并发保存。
3. 使用 `/api/ai-sheet/open` 打开编辑器，或使用反向代理将 `/ai-sheet/` 暴露给真实浏览器。
4. 通过 share 接口生成临时只读链接，并通过 `/ai-sheet/share/:token/save-copy` 转存为独立表格。
5. 静态资源部署时确保 `/ai-sheet` 和 `/api/ai-sheet` 同时可达，并合理设置缓存与跨域策略。