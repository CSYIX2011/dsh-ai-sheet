# 应用协调层（lib/app.js）

<cite>
**本文引用文件列表**
- [lib/app.js](../../../../../lib/app.js)
- [lib/store.js](../../../../../lib/store.js)
- [lib/sheet.js](../../../../../lib/sheet.js)
- [lib/errors.js](../../../../../lib/errors.js)
- [lib/txn.js](../../../../../lib/txn.js)
- [lib/cells.js](../../../../../lib/cells.js)
- [tools.js](../../../../../tools.js)
</cite>

## 目录
1. [简介](#简介)
2. [项目结构](#项目结构)
3. [核心组件](#核心组件)
4. [架构总览](#架构总览)
5. [详细组件分析](#详细组件分析)
6. [依赖关系分析](#依赖关系分析)
7. [性能与批量写入](#性能与批量写入)
8. [错误处理与故障排查](#错误处理与故障排查)
9. [常见调用场景示例](#常见调用场景示例)
10. [结论](#结论)

## 简介
本文件面向应用协调层 `lib/app.js`，说明它如何同时承担以下职责：
- Host 路由与内置工具的单一入口。
- Store 单例生命周期和数据目录管理。
- 目标工作表解析、活动工作表推断、事务提交封装。
- 统一的操作函数族 `op_*`。
- 导入模块的动态加载和结构化返回体。

该层向上为 AI 工具暴露一致的调用契约，向下委托 Sheet 层纯函数执行数据计算，并通过 Store 层保证磁盘持久化与乐观并发控制。

**Section sources**
- [lib/app.js:1-40](../../../../../lib/app.js#L1-L40)
- [tools.js:1-30](../../../../../tools.js#L1-L30)

## 项目结构
`lib/app.js` 本身比较精简，主要组织如下层次：
- **Store 配置与访问层**：`defaultDataDir`、`configure`、`getStore`。
- **表格与工作表选择层**：`resolveSheet`、`effectiveWorksheet`。
- **提交封装层**：`sheetMeta`、`commit`。
- **操作函数族**：读取类、写入类、工作表管理类、表格创建删除、导入。
- **外部集成点**：由 `tools.js` 注册为 AI 工具；动态导入通过 `import('./import/...')` 完成。

```mermaid
graph TB
    Tools["AI 预设工具<br/>tools.js"] --> App["应用协调层<br/>lib/app.js"]
    App --> Store["存储单例<br/>lib/store.js"]
    App --> SheetOps["表格纯函数<br/>lib/sheet.js"]
    App --> Errors["统一错误<br/>lib/errors.js"]
    Store --> Files["store.json / settings.json"]
    App --> ImportXlsx["Excel 导入器<br/>./import/xlsx.js"]
    App --> ImportShared["导入共享逻辑<br/>./import/shared.js"]
```

**图示来源**
- [tools.js:1-30](../../../../../tools.js#L1-L30)
- [lib/app.js:1-60](../../../../../lib/app.js#L1-L60)
- [lib/store.js:1-25](../../../../../lib/store.js#L1-L25)

**Section sources**
- [lib/app.js:1-60](../../../../../lib/app.js#L1-L60)
- [tools.js:1-30](../../../../../tools.js#L1-L30)

## 核心组件
| 组件 | 职责 | 关键行为 |
|---|---|---|
| Store 单例 | 提供全局 `SheetStore` 实例 | 按 `dataDir` 判断是否复用，否则重新构造并初始化。 |
| 默认数据目录 | 决定文件存放位置 | 优先使用环境变量 `DSH_HOME`，回退到用户主目录下的 `.dsh/ai-sheet`。 |
| 目标表格解析 | 定位一次写读的目标 `sheet` | 显式 `sheet_id` > 页面活动表格 > 唯一表格；多表无活动则报错。 |
| 有效工作表 | 确定一次操作的 `worksheet` | 参数优先 > 页面活动工作表 > 不传名称。 |
| 提交封装 | 把 Sheet 层结果落盘 | 串行事务、乐观版本校验、活动工作表激活。 |
| 操作函数族 | 对外暴露的 `op_*` API | 统一解参、校验、委托 Sheet 纯函数、返回 `sheetMeta`。 |
| 导入入口 | 动态加载 Excel 与共享导入器 | 将解析后的工作表构建为新表格并返回元数据。 |

**Section sources**
- [lib/app.js:1-80](../../../../../lib/app.js#L1-L80)

## 架构总览
从一次典型单元格写入看，调用链如下：

```mermaid
sequenceDiagram
    participant Client as "调用方"
    participant Tools as "预设工具<br/>tools.js"
    participant App as "app.opSetCells"
    participant Resolve as "app.resolveSheet"
    participant Sheet as "sheet.setCells"
    participant Store as "store.replaceData"
    participant Disk as "JSON 磁盘文件"

    Client->>Tools: "调用 op_set_cells"
    Tools->>App: "传入 {sheet_id, worksheet, cells, expect_rev}"
    App->>Resolve: "解析 sheet"
    Resolve-->>App: "返回 sheet"
    App->>Sheet: "计算变更结果"
    Sheet-->>App: "data / rows / cols / worksheet"
    App->>Store: "replaceData(...) 带 baseRev"
    Store->>Disk: "原子写入 + fsync + rename"
    Disk-->>Store: "成功或失败"
    Store-->>App: "更新后的 sheet 对象"
    App-->>Tools: "{sheet_id, worksheet, written ...}"
```

**图示来源**
- [lib/app.js:80-140](../../../../../lib/app.js#L80-L140)
- [lib/store.js:120-175](../../../../../lib/store.js#L120-L175)

**Section sources**
- [lib/app.js:80-140](../../../../../lib/app.js#L80-L140)
- [lib/store.js:100-175](../../../../../lib/store.js#L100-L175)

## 详细组件分析

### Store 单例与数据目录
- `defaultDataDir()` 根据环境变量 `DSH_HOME` 拼接 `/ai-sheet`。如果环境变量未设置或为空，则回退到操作系统用户目录下的 `.dsh/ai-sheet`。
- `configure(options)`：
  - 支持显式 `options.dataDir`。
  - 若已有 `store` 且目录相同则直接返回；否则创建新 `SheetStore(dir).init()`。
  - `init()` 会创建数据目录、加载 `store.json`，并在损坏时尝试 `store.json.bak`。
- `getStore()` 提供懒初始化的单例。

这保证了同一进程内对同一数据目录只有一个活跃 Store，避免并发读写不同内存副本。

```mermaid
flowchart TD
    Start(["获取 Store"]) --> Check["是否已有 store"]
    Check -->|"是"| ReturnStore["返回已存在 store"]
    Check -->|"否"| Config["configure()"]
    Config --> DataDir["计算 dataDir"]
    DataDir --> Init["new SheetStore(dir).init()"]
    Init --> FileLoad["读取 store.json / backup"]
    FileLoad --> ReturnNew["返回新 store"]
```

**图示来源**
- [lib/app.js:10-20](../../../../../lib/app.js#L10-L20)
- [lib/store.js:60-95](../../../../../lib/store.js#L60-L95)

**Section sources**
- [lib/app.js:5-20](../../../../../lib/app.js#L5-L20)
- [lib/store.js:1-40](../../../../../lib/store.js#L1-L40)
- [lib/store.js:60-95](../../../../../lib/store.js#L60-L95)

### 目标表格解析策略：`resolveSheet`
策略顺序非常严格，目的是防止隐式写入落到错误的表格：
1. 若显式提供了非空的 `sheet_id`，则查找对应表格；不存在则抛出 `SHEET_NOT_FOUND`。
2. 若浏览器上下文提供了活动工作表信息且关联 `sheet_id` 找到表格，则返回该表格。
3. 若没有任何表格，抛出 `SHEET_REQUIRED`。
4. 若只有唯一表格，返回该表格。
5. 多个表格又无活动表，抛出 `SHEET_REQUIRED`，并要求显式传 `sheet_id`。

```mermaid
flowchart TD
    S0["进入 resolveSheet(sheetId)"] --> P1{"是否显式 sheetId？"}
    P1 -->|"是"| FindById["查找 sheetById"]
    FindById --> Found1{"找到？"}
    Found1 -->|"否"| ThrowNotFound["抛出 SHEET_NOT_FOUND"]
    Found1 -->|"是"| ReturnFound1["返回 sheet"]
    P1 -->|"否"| Active["getActive() 取活动表格"]
    Active --> HasActive{"有活动 sheet？"}
    HasActive -->|"是"| ReturnActive["返回活动 sheet"]
    HasActive -->|"否"| ListSheets["listSheets()"]
    ListSheets --> Empty{"无表格？"}
    Empty -->|"是"| ThrowRequired["抛出 SHEET_REQUIRED"]
    Empty -->|"否"| OneTable{"仅一张表？"}
    OneTable -->|"是"| ReturnOnly["返回唯一 sheet"]
    OneTable -->|"否"| ThrowMulti["抛出 SHEET_REQUIRED"]
```

**图示来源**
- [lib/app.js:23-49](../../../../../lib/app.js#L23-L49)

**Section sources**
- [lib/app.js:23-49](../../../../../lib/app.js#L23-L49)

### 有效工作表判定：`effectiveWorksheet`
它与 `resolveSheet` 不同：目标是确定某个操作的“工作表名称”，而不要求一定在磁盘中找到它。
1. 如果 `worksheet` 参数显式非空，直接使用该值。
2. 否则检查当前活动工作表是否为同一个表格，且包含 `worksheet`。
3. 否则返回 `undefined`，交由 Sheet 层根据存储中的活动工作表决定。

这个设计允许读取/写入优先使用浏览器报告的最新活动页，比持久化的 `active` 更贴近用户当前视图。

**Section sources**
- [lib/app.js:53-64](../../../../../lib/app.js#L53-L64)
- [lib/txn.js:59-69](../../../../../lib/txn.js#L59-L69)

### 事务提交机制：`commit`
`commit` 把所有 Sheet 层修改包装成一次 Store 写事务：
- 合并最终工作表名：优先 `result.worksheet`，其次 `result.active_worksheet`，最后回退为空。
- 调用 `store.replaceData(..., { activateWorksheet: ws }, { baseRev: expectRev })`：
  - 同步写入数据、行高、列宽。
  - 可选激活指定工作表。
  - 传入 `baseRev` 实现乐观并发检查。
- 返回 `sheetMeta(updated, {...})`，附带 `worksheet` 等扩展字段。

```mermaid
sequenceDiagram
    participant App as "app.commit"
    participant Store as "store.replaceData"
    participant Err as "errors.revConflict"

    App->>Store: "replaceData(sheetId, data, {activateWorksheet}, {baseRev})"
    alt "版本匹配"
        Store-->>App: "返回更新后的 sheet"
        App-->>App: "构造 sheetMeta"
    else "版本冲突"
        Store->>Err: "revConflict(expected, current)"
        Err-->>App: "抛出 REV_CONFLICT"
    end
```

**图示来源**
- [lib/app.js:68-82](../../../../../lib/app.js#L68-L82)
- [lib/store.js:120-175](../../../../../lib/store.js#L120-L175)
- [lib/errors.js:13-20](../../../../../lib/errors.js#L13-L20)

**Section sources**
- [lib/app.js:60-82](../../../../../lib/app.js#L60-L82)
- [lib/errors.js:1-20](../../../../../lib/errors.js#L1-L20)

### `sheetMeta` 返回值结构
每次写操作成功后都会返回类似 `sheetMeta` 的结构，用于上层渲染、模型决策和后续并发控制：
- `sheet_id`：整数型表格 ID。
- `sheet_name`：表格名称。
- `updated_at`：ISO 时间戳。
- `rev`：版本号码，用于乐观并发。
- `worksheet`：本次写入生效的工作表名称。
- 扩展字段由具体操作添加，例如 `written`、`cleared`、`range`、`workbook_info`、导入类的 `source_path`、`truncated` 等。

**Section sources**
- [lib/app.js:51-57](../../../../../lib/app.js#L51-L57)
- [tools.js:32-56](../../../../../tools.js#L32-L56)

### `op_*` 操作函数统一模式
所有 `op_*` 函数都遵循一致流程：
1. 解构参数对象，提供合理默认值。
2. 通过 `resolveSheet` 确定 `sheet`。
3. 通过 `effectiveWorksheet` 推断实际工作表。
4. 调用 `sheet.js` 中的对应纯函数执行计算。
5. 用 `commit` 包裹写入并返回增强后的 `sheetMeta`。
6. 参数非法时直接抛出 `codedError('INVALID_ARGS', ...)`。

| 操作 | 关键参数 | Sheet 层函数 | 返回扩展字段 |
|---|---|---|---|
| `opListSheets` | 无 | `st.listSheets` | `{ sheets, active }` |
| `opListWorksheets` | `sheet_id` | `ops.worksheetInfo` | `worksheets` |
| `opReadCells` | `sheet_id, worksheet, range, max_cells` | `ops.readCells` | `cells, total, return_rows, return_cols, returned, range` |
| `opSetCells` | `sheet_id, worksheet, cells, expect_rev` | `ops.setCells` | `written, cleared` |
| `opClearRange` | `sheet_id, worksheet, range, expect_rev` | `ops.clearRange` | `cleared, range` |
| `opCreateWorksheet` | `sheet_id, name, expect_rev` | `ops.createWorksheet` | `worksheet, worksheet_id` |
| `opDeleteWorksheet` | `sheet_id, worksheet, expect_rev` | `ops.deleteWorksheet` | `worksheet` |
| `opInsertRows` | `sheet_id, worksheet, start_row, count, expect_rev` | `ops.insertRowsBefore` | `count, start` |
| `opDeleteRows` | `sheet_id, worksheet, start_row, count, expect_rev` | `ops.deleteRows` | `count, start` |
| `opInsertColumns` | `sheet_id, worksheet, start_col, count, expect_rev` | `ops.insertColumnsBefore` | `count, start` |
| `opDeleteColumns` | `sheet_id, worksheet, start_col, count, expect_rev` | `ops.deleteColumns` | `count, start` |
| `opCreateSheet` | `name` | `store.createSheet` | `sheet_id, sheet_name, updated_at, rev` |
| `opDeleteSheet` | `sheet_id` | `store.deleteSheet` | `deleted, sheet_id, sheet_name` |
| `opImportSpreadsheet` | `path, name` | 动态 Excel 导入器 | `sheets, worksheets, source_path, source_kind, truncated` |

**Section sources**
- [lib/app.js:84-200](../../../../../lib/app.js#L84-L200)

### 导入操作：动态模块加载与响应结构
`opImportSpreadsheet` 使用动态 `import` 延迟加载：
- 加载 `./import/xlsx.js` 的 `readSpreadsheet`。
- 加载 `./import/shared.js` 的 `buildImportWorksheets`。
- 若文件没有可导入工作表，直接抛错。
- 通过 Store 创建唯一名称的新表格。
- 返回包含源路径、源类型、每个工作表的行列信息和截断标志的结果。

这种策略让导入功能在不使用时不会阻塞主线程或增加冷启动体积，也便于测试和按需扩展更多格式。

**Section sources**
- [lib/app.js:202-234](../../../../../lib/app.js#L202-L234)

## 依赖关系分析
`lib/app.js` 并不直接操作 JSON 文件和单元格地址细节，而是把复杂实现下沉：

```mermaid
graph LR
    A["lib/app.js"] --> B["lib/store.js<br/>SheetStore 单例"]
    A --> C["lib/sheet.js<br/>纯函数 setCells/readCells/..."]
    A --> D["lib/errors.js<br/>codedError / revConflict"]
    C --> E["lib/cells.js<br/>addr / parseAddr / parseRange"]
    F["tools.js"] --> A
```

- `app.js` 依赖 `store.js` 做持久化和并发控制。
- `app.js` 依赖 `sheet.js` 做不可变的表格变换。
- `sheet.js` 依赖 `cells.js` 做坐标转换和边界校验。
- `tools.js` 是更高一层的 AI 工具绑定与格式化层，不负责具体业务状态。

**图示来源**
- [lib/app.js:1-15](../../../../../lib/app.js#L1-L15)
- [lib/sheet.js:1-10](../../../../../lib/sheet.js#L1-L10)
- [lib/cells.js:1-10](../../../../../lib/cells.js#L1-L10)
- [tools.js:1-20](../../../../../tools.js#L1-L20)

**Section sources**
- [lib/app.js:1-20](../../../../../lib/app.js#L1-L20)
- [lib/sheet.js:1-20](../../../../../lib/sheet.js#L1-L20)
- [lib/cells.js:1-20](../../../../../lib/cells.js#L1-L20)
- [tools.js:1-20](../../../../../tools.js#L1-L20)

## 性能与批量写入
- **Store 缓存策略**：`getStore()` 维护进程级单例；`configure` 在目录相同时复用现有实例。这意味着多次调用共享同一份内存快照，不需要重复读取 JSON。
- **串行写队列**：Store 的写操作通过 `queue` 依次排队，避免多个异步修改交错覆盖。
- **优化建议**：
  - 大量连续写入应合并为较少的 `opSetCells`，因为每次调用至少触发一次 Sheet 层归一化和一次 Store 提交。
  - 需要跨多次调用的相关修改建议使用事务 API；事务内部使用 Snapshot，只在提交时进行乐观并发校验。
  - 读取大表时应限制 `range` 或提高 `max_cells`，避免返回超大结果集。
  - 对频繁写入的表格，应关注 `rev` 变化：高并发下期望版本号容易过期，需要重试或先刷新。

```mermaid
flowchart TD
    Start(["高频写入场景"]) --> Batch{"是否可由单次 ops 表达？"}
    Batch -->|"是"| Single["使用单次 opSetCells / opClearRange"]
    Batch -->|"否"| Txn["使用 begin/commit 或 apply_sheet_changes 事务"]
    Single --> Persist["store.mutate + fsync"]
    Txn --> Persist
    Persist --> Optim["注意期望版本 conflict"]
```

[此图为概念流程图，不直接映射特定源码结构]

**Section sources**
- [lib/app.js:5-20](../../../../../lib/app.js#L5-L20)
- [lib/store.js:110-175](../../../../../lib/store.js#L110-L175)
- [lib/txn.js:1-30](../../../../../lib/txn.js#L1-L30)

## 错误处理与故障排查
`lib/app.js` 主要使用 `codedError` 构造结构化错误，常见错误代码与触发场景如下：

| 错误代码 | 含义 | 触发位置 |
|---|---|---|
| `SHEET_NOT_FOUND` | 提供的 `sheet_id` 不存在 | `resolveSheet` |
| `SHEET_REQUIRED` | 找不到可写的表格；可能是没有表格，或多个表格但没有活动表 | `resolveSheet` |
| `INVALID_ARGS` | 参数非法；如行号不是正整数、列标识无效 | 各 `op_*` 的参数校验 |
| `REV_CONFLICT` | 乐观并发冲突，期望 `rev` 不匹配当前版本 | `store.replaceData` 内部触发 |
| `PERSIST_FAILED` | 磁盘保存失败 | `store.mutate` |
| `NOT_FOUND` | 通用资源不存在错误 | `errors.notFound` |
| `AI_SHEET_ERROR` | 未分类异常兜底 | `tools.js` 的 `toolGuard` |

故障排查建议：
- 看到 `SHEET_NOT_FOUND`：检查传入的 `sheet_id` 是否与 `list_sheets` 一致。
- 看到 `SHEET_REQUIRED` 且有多个表格：强制传入 `sheet_id`。
- 看到 `REV_CONFLICT`：使用最新 `rev` 重试；或在批操作中使用事务。
- 看到 `INVALID_ARGS`：确认行号从 1 开始、列标识符合预期，并且 `worksheet` 名称正确。
- 看到 `PERSIST_FAILED`：检查磁盘权限、可用空间和 `DSH_HOME` 指向的数据目录。

**Section sources**
- [lib/app.js:23-49](../../../../../lib/app.js#L23-L49)
- [lib/app.js:120-180](../../../../../lib/app.js#L120-L180)
- [lib/errors.js:1-29](../../../../../lib/errors.js#L1-L29)
- [tools.js:200-260](../../../../../tools.js#L200-L260)

## 常见调用场景示例
以下内容仅描述调用结构和返回语义，不提供源码内容。可结合源码位置理解实现。

### 读取单元格
- 调用方式：通过 `op_read_cells`。
- 常用输入：
  - `sheet_id`：必填或可省略（此时走 `resolveSheet`）。
  - `worksheet`：可选，省略时使用活动工作表。
  - `range`：可选，例如 A1:C10。
  - `max_cells`：可选，限制返回单元格数量。
- 返回字段包括 `sheet_id`、`sheet_name`、`worksheet`、`cells`、`total`、`return_rows`、`return_cols`、`returned`、`range`。
- 代码参考：
  - [opReadCells 实现](../../../../../lib/app.js#L92-L100)
  - [effectiveWorksheet](../../../../../lib/app.js#L53-L64)
  - [resolveSheet](../../../../../lib/app.js#L23-L49)

### 设置单元格范围
- 调用方式：`op_set_cells`。
- 常用输入：
  - `sheet_id`：目标表格。
  - `worksheet`：目标工作表名称。
  - `cells`：数组，每个元素含 `addr` 和 `value`。
  - `expect_rev`：可选，防止覆盖他人更新。
- 返回字段包括 `sheet_id`、`sheet_name`、`updated_at`、`rev`、`worksheet`、`written`、`cleared`。
- 代码参考：
  - [opSetCells 实现](../../../../../lib/app.js#L102-L110)
  - [commit 提交](../../../../../lib/app.js#L68-L82)

### 清空区域
- 调用方式：`op_clear_range`。
- 常用输入：
  - `sheet_id`、`worksheet`。
  - `range`：例如 A1:D10。
  - `expect_rev`：可选。
- 返回字段包括 `cleared`、`range` 以及标准 `sheetMeta`。
- 代码参考：
  - [opClearRange 实现](../../../../../lib/app.js#L112-L118)

### 创建工作表
- 调用方式：`op_create_worksheet`。
- 常用输入：
  - `sheet_id`：已有表格。
  - `name`：工作表名称。
  - `expect_rev`：可选。
- 返回字段包括 `worksheet`、`worksheet_id` 以及 `sheetMeta`。
- 代码参考：
  - [opCreateWorksheet 实现](../../../../../lib/app.js#L120-L126)

### 删除工作表
- 调用方式：`op_delete_worksheet`。
- 常用输入：
  - `sheet_id`。
  - `worksheet`：要删除的工作表名称。
  - `expect_rev`：可选。
- 返回字段包含 `worksheet` 及 `sheetMeta`。
- 代码参考：
  - [opDeleteWorksheet 实现](../../../../../lib/app.js#L128-L134)

### 插入行
- 调用方式：`op_insert_rows`。
- 常用输入：
  - `start_row`：从 1 开始的行号。
  - `count`：插入行数。
  - `worksheet`、`expect_rev`。
- 返回字段包含 `count`、`start`。
- 代码参考：
  - [opInsertRows 实现](../../../../../lib/app.js#L136-L146)

### 删除行
- 调用方式：`op_delete_rows`。
- 常用输入：`start_row`、`count`、`worksheet`、`expect_rev`。
- 返回字段包含 `count`、`start`。
- 代码参考：
  - [opDeleteRows 实现](../../../../../lib/app.js#L148-L158)

### 插入列
- 调用方式：`op_insert_columns`。
- 常用输入：`start_col`（如 A、B）、`count`、`worksheet`、`expect_rev`。
- 列标识非法时抛出 `INVALID_ARGS`。
- 代码参考：
  - [opInsertColumns 实现](../../../../../lib/app.js#L160-L172)

### 删除列
- 调用方式：`op_delete_columns`。
- 常用输入：`start_col`、`count`、`worksheet`、`expect_rev`。
- 列标识非法时抛出 `INVALID_ARGS`。
- 代码参考：
  - [opDeleteColumns 实现](../../../../../lib/app.js#L174-L186)

### 创建表格
- 调用方式：`op_create_sheet`。
- 特点：不需要传入 `sheet_id`；返回新表格的 `sheet_id`、`name`、`rev`。
- 代码参考：
  - [opCreateSheet 实现](../../../../../lib/app.js#L188-L192)

### 导入电子表格
- 调用方式：`op_import_spreadsheet`。
- 特点：
  - 使用动态 `import('./import/xlsx.js')`。
  - 使用 `buildImportWorksheets` 将解析结果转换为工作表。
  - 通过 `createUniqueSheet` 生成唯一名称表格。
  - 返回 `source_path`、`source_kind`、`workshops` 明细、整体截断标志。
- 代码参考：
  - [opImportSpreadsheet 实现](../../../../../lib/app.js#L196-L234)

**Section sources**
- [lib/app.js:84-234](../../../../../lib/app.js#L84-L234)

## 结论
`lib/app.js` 是整个 AI 表格能力的枢纽。它把三类重要逻辑清晰分层：
- **入口与协议层**：`resolveSheet`、`effectiveWorksheet`、`commit`、`sheetMeta`、`op_*`。
- **纯计算层**：`sheet.js` 负责不可变数据结构变换。
- **持久化与并发层**：`store.js` 负责文件系统安全、串行队列和乐观并发。

对于使用者而言，最实用的规则是：
- 写入前尽量明确 `sheet_id`；有多个表格或希望强一致性时使用 `expect_rev`。
- 大批量写入优先考虑单个 `opSetCells` 或事务 API。
- 遇到 `SHEET_NOT_FOUND`、`SHEET_REQUIRED`、`INVALID_ARGS`、`REV_CONFLICT` 时按错误语义修正输入或重试。

**Section sources**
- [lib/app.js:1-234](../../../../../lib/app.js#L1-L234)
- [lib/store.js:1-175](../../../../../lib/store.js#L1-L175)
- [lib/sheet.js:1-120](../../../../../lib/sheet.js#L1-L120)
- [lib/errors.js:1-29](../../../../../lib/errors.js#L1-L29)
- [tools.js:1-60](../../../../../tools.js#L1-L60)