# 应用协调器 (lib/app.js)

<cite>
**本文引用的文件**   
- [lib/app.js](../../../../../../lib/app.js)
- [lib/store.js](../../../../../../lib/store.js)
- [lib/sheet.js](../../../../../../lib/sheet.js)
- [lib/txn.js](../../../../../../lib/txn.js)
- [lib/cells.js](../../../../../../lib/cells.js)
- [lib/errors.js](../../../../../../lib/errors.js)
- [tools.js](../../../../../../tools.js)
- [index.js](../../../../../../index.js)
- [package.json](../../../../../../package.json)
- [test/tools.test.mjs](../../../../../../test/tools.test.mjs)
- [test/txn.test.mjs](../../../../../../test/txn.test.mjs)
</cite>

## 目录
1. [引言](#引言)
2. [项目结构](#项目结构)
3. [核心组件](#核心组件)
4. [架构总览](#架构总览)
5. [详细组件分析](#详细组件分析)
6. [依赖关系分析](#依赖关系分析)
7. [性能与并发特性](#性能与并发特性)
8. [排错指南](#排错指南)
9. [结论](#结论)
10. [附录：常见业务模式示例](#附录常见业务模式示例)

## 引言
`lib/app.js` 是 AI 表格插件的应用协调层。它的职责不是直接操作工作表单元格，而是把 Host 端路由、外部工具调用与底层 Store、Sheet 纯函数连接起来，实现以下目标：

- **单例生命周期管理**：提供 `configure` 与 `getStore`，保证进程内只有一个数据目录和 Store。
- **目标表格解析策略**：统一使用显式 `sheet_id` → 活动表格 → 唯一表格的三级回退，避免静默写错目标。
- **工作表选择优先级**：通过 `effectiveWorksheet` 优先采用浏览器活动工作表，再回退到存储中的活动表或当前操作的活动表。
- **统一的 `op_*` 封装模式**：所有导出函数都遵循“参数 → resolve → pure sheet 操作 → commit”的统一流程。
- **事务原子性**：写入最终全部汇聚到 Store 的 `replaceData`，支持乐观版本校验；配合 `lib/txn.js` 完成批量与跨调用事务。
- **对外 API 桥接**：`tools.js` 把 `op_*` 暴露为 AI 可执行工具，`index.js` 提供 Web 页面与本地 API。

## 项目结构
该项目的 Node 端入口为 `index.js`，它启动 HTTP 服务并引入 `lib/app.js`；AI 预设工具入口为 `tools.js`，它也直接依赖 `lib/app.js` 导出的 `op_*` 函数。核心分层如下：

```mermaid
graph TB
    Client["浏览器或 DSH 客户端"] --> Index["index.js<br/>Host 路由/静态页面"]
    Agent["AI 工具调用方"] --> Tools["tools.js<br/>AI 工具定义与输出渲染"]
    Index --> App["lib/app.js<br/>应用协调器"]
    Tools --> App
    App --> Store["lib/store.js<br/>持久化、队列、乐观并发"]
    App --> Sheet["lib/sheet.js<br/>v3 模型与纯函数"]
    App --> Cells["lib/cells.js<br/>A1 地址工具"]
    App --> Errors["lib/errors.js<br/>统一错误与状态码"]
    Txn["lib/txn.js<br/>事务与批量提交"] --> App
    Txn --> Store
```

**图表来源**
- [index.js:1-120](../../../../../../index.js#L1-L120)
- [tools.js:1-60](../../../../../../tools.js#L1-L60)
- [lib/app.js:1-30](../../../../../../lib/app.js#L1-L30)
- [lib/store.js:1-60](../../../../../../lib/store.js#L1-L60)
- [lib/sheet.js:1-40](../../../../../../lib/sheet.js#L1-L40)
- [lib/cells.js:1-30](../../../../../../lib/cells.js#L1-L30)
- [lib/errors.js:1-29](../../../../../../lib/errors.js#L1-L29)
- [lib/txn.js:1-30](../../../../../../lib/txn.js#L1-L30)

**小节来源**
- [index.js:1-100](../../../../../../index.js#L1-L100)
- [tools.js:1-80](../../../../../../tools.js#L1-L80)
- [lib/app.js:1-40](../../../../../../lib/app.js#L1-L40)
- [package.json:1-20](../../../../../../package.json#L1-L20)

## 核心组件
### 1. Store 单例生命周期
`lib/app.js` 维护模块级变量 `store`，并通过两个导出函数控制其创建与获取：

| 方法 | 行为 | 返回值 |
|---|---|---|
| `defaultDataDir()` | 从 `DSH_HOME` 或系统用户目录计算默认数据目录 | 字符串路径 |
| `configure(options)` | 如果已有相同数据目录的 Store 则复用；否则新建并初始化 Store | `SheetStore` |
| `getStore()` | 懒加载：未配置时自动调用 `configure()` | `SheetStore` 或 `undefined`（首次前） |

设计要点：

- **相同目录复用**：避免同一进程开启多个 Store 指向不同目录却共享内存，确保数据目录与 Store 绑定。
- **惰性初始化**：`getStore()` 允许在没有任何显式配置时先返回空值，再由上层决定是否需要触发初始化。
- **数据目录不可变引用**：通过比较 `store.dataDir === dir` 判断是否复用，从而保证 `options.dataDir` 变化时不会误用旧实例。

**小节来源**
- [lib/app.js:1-35](../../../../../../lib/app.js#L1-L35)
- [lib/store.js:60-120](../../../../../../lib/store.js#L60-L120)

### 2. 表格解析策略：三级回退
`resolveSheet(sheetId)` 是所有读写类工具的共同入口：

```mermaid
flowchart TD
    Start(["开始"]) --> CheckExplicit["检查是否传入有效 sheet_id"]
    CheckExplicit -->|否| GetActive["读取 Store 中活动表格"]
    CheckExplicit -->|是| LookupById["根据 id 查找表格"]
    LookupById --> Found{"找到？"}
    Found -->|否| NotFound["抛出 SHEET_NOT_FOUND"]
    Found -->|是| ReturnById["返回对应表格"]
    GetActive --> ActiveFound{"活动表存在且能找到？"}
    ActiveFound -->|是| ReturnActive["返回活动表"]
    ActiveFound -->|否| ListSheets["获取已存在表格列表"]
    ListSheets --> Empty{"无表格？"}
    Empty -->|是| RequiredError["抛出 SHEET_REQUIRED"]
    Empty -->|否| Single{"只有一张？"}
    Single -->|是| ReturnSingle["返回列表唯一表格"]
    Single -->|否| MultiError["抛出多表歧义错误"]
```

| 分支 | 条件 | 结果 |
|---|---|---|
| 第一级 | `sheet_id` 非空且非空白字符串 | 查找并返回；不存在则抛 `SHEET_NOT_FOUND` |
| 第二级 | 没有显式 `sheet_id` | 取 `getStore().getActive().sheet_id` |
| 第三级 | 仍然没确定目标 | 列表为空抛 `SHEET_REQUIRED`；唯一表直接返回；多表抛歧义错误 |
| 历史回退 | “最近更新的表格” | 已明确移除，防止失败或省略参数时静默写入别的表 |

**图表来源**
- [lib/app.js:36-65](../../../../../../lib/app.js#L36-L65)

**小节来源**
- [lib/app.js:36-65](../../../../../../lib/app.js#L36-L65)
- [lib/store.js:220-250](../../../../../../lib/store.js#L220-L250)

### 3. `effectiveWorksheet`：活动工作表的优先级
`effectiveWorksheet(sheet, worksheet)` 解决同一个 Sheet 内部的工作表选择问题：

| 输入状态 | 优先级规则 | 结果 |
|---|---|---|
| 传入了非空 `worksheet` | 不解释活动状态 | 直接使用传入名称 |
| 没有传入 `worksheet` | 查 Store 的 `getActive()`，要求 `sheet_id` 匹配且报告了 `worksheet` | 返回浏览器活动工作表 |
| 仍为 `undefined` | 交给 `lib/sheet.js` 使用 Store 中的活动工作表 ID | 返回 `undefined`，由下游解析 |

这意味着：浏览器报告的“当前打开工作表”优先于磁盘上记录的活动工作表。对于读操作，这能减少界面与实际状态不一致时的误读。

**小节来源**
- [lib/app.js:67-83](../../../../../../lib/app.js#L67-L83)

### 4. 元数据包装器 `sheetMeta`
所有成功写操作都会返回统一的元数据对象：

- `sheet_id`
- `sheet_name`
- `updated_at`
- `rev`
- `worksheet`
- 各操作的额外字段，如 `written`、`cleared`、`count`、`start`、`range`、导入相关字段等

这种模式让上层工具和 UI 不必关心数据存储结构，只消费统一视图。

**小节来源**
- [lib/app.js:60-65](../../../../../../lib/app.js#L60-L65)

## 架构总览
`lib/app.js` 是 Host 路由、AI 工具与底层持久化之间的关键中间层。下图展示一次典型的写操作从外部到持久化的完整链路：

```mermaid
sequenceDiagram
    participant Client as "客户端 / AI"
    participant Tool as "tools.js 工具包装"
    participant App as "lib/app.js op_*"
    participant SheetOps as "lib/sheet.js 纯函数"
    participant Commit as "app.commit"
    participant Store as "lib/store.js replaceData"

    Client->>Tool: 调用 set_cells / clear_range / insert_rows ...
    Tool->>App: 转发标准化参数
    App->>App: resolveSheet(sheet_id)
    App->>App: effectiveWorksheet(sheet, worksheet)
    App->>SheetOps: 调用 setCells / clearRange / insertRowsBefore ...
    SheetOps-->>App: 返回 { data, rows, cols, active_worksheet, ... }
    App->>Commit: commit(sheet, result, extra, expect_rev)
    Commit->>Store: replaceData(id, built, { activateWorksheet }, { baseRev })
    Store-->>Commit: 返回更新后的快照
    Commit-->>App: 返回 sheetMeta 包装结果
    App-->>Tool: 返回统一元数据
    Tool-->>Client: 渲染后的结果文本
```

**图表来源**
- [tools.js:180-360](../../../../../../tools.js#L180-L360)
- [lib/app.js:90-160](../../../../../../lib/app.js#L90-L160)
- [lib/sheet.js:320-390](../../../../../../lib/sheet.js#L320-L390)
- [lib/store.js:300-360](../../../../../../lib/store.js#L300-L360)

## 详细组件分析

### A. `commit` 函数：统一写入路径
`commit` 是 `lib/app.js` 中最重要的收敛点。所有写入类 `op_*` 都调用它，而不是直接访问 Store：

- 取 Store 实例。
- 从结果中确定要激活的工作表名。
- 调用 `store.replaceData(id, { data, rows, cols }, { activateWorksheet }, { baseRev })`。
- 返回 `sheetMeta(updated, ...extra)`。

这意味着：

1. **单次工具调用的原子写入**：数据、行列尺寸、工作表激活状态在同一份持久化副本中生成。
2. **可选乐观并发保护**：如果传入 `expect_rev`，`commit` 会以 `baseRev` 传递给 `replaceData`，版本不一致时整个提交被拒绝。
3. **活动工作表同步更新**：当结果或额外信息包含工作表名时，同一事务写入会同步更新 Store 中的活动工作表记录。

```mermaid
flowchart TD
    Entry(["进入 commit"]) --> ResolveSt["获取 Store"]
    ResolveSt --> PickWs["取出 worksheet 或 active_worksheet"]
    PickWs --> Replace["调用 store.replaceData(...)"]
    Replace --> Updated{"替换成功？"}
    Updated -->|是| Meta["包装 sheet_meta + extra"]
    Meta --> Exit(["返回元数据"])
    Updated -->|否| Throw["抛出 PERSIST_FAILED 或 REV_CONFLICT"]
```

**图表来源**
- [lib/app.js:85-100](../../../../../../lib/app.js#L85-L100)
- [lib/store.js:320-360](../../../../../../lib/store.js#L320-L360)

**小节来源**
- [lib/app.js:85-100](../../../../../../lib/app.js#L85-L100)
- [lib/store.js:320-360](../../../../../../lib/store.js#L320-L360)

### B. 读取类 `op_*`
读取类操作只负责：

1. 解析目标表格。
2. 解析活动工作表。
3. 调用 `lib/sheet.js` 中对应的只读函数。
4. 包装元数据。

典型例子：

| 函数 | 主要职责 | 返回字段 |
|---|---|---|
| `opListSheets()` | 列出所有表格及当前活动信息 | `sheets`、`active` |
| `opListWorksheets(sheetId)` | 列出指定表格内的工作表 | `worklists` + 表头元数据 |
| `opReadCells({ sheet_id, worksheet, range, max_cells })` | 按范围读取非空单元格 | `worksheet`、`range`、`total`、`returned`、`truncated`、`cells`、`sheet_rows`、`sheet_cols` |

`opReadCells` 特别值得注意：它使用 `effectiveWorksheet`，因此当浏览器报告活动工作表时，即使持久化的 `active` 字段不同，也能尽量读取当前界面所在工作表。

**小节来源**
- [lib/app.js:105-120](../../../../../../lib/app.js#L105-L120)

### C. 写入类 `op_*`
写入类函数遵循高度统一的封装模式：

```text
解包参数
→ resolveSheet(sheet_id)
→ effectiveWorksheet(sheet, worksheet)
→ ops.* 纯函数计算新数据
→ commit(sheet, result, extra, expect_rev)
```

#### C1. `opSetCells`
- 将 `{ addr, value }[]` 写入指定工作表。
- `value` 为空表示清除。
- 以 `=` 开头的内容会被 `lib/sheet.js` 转换为公式。
- 返回 `written` 与 `cleared` 计数。

#### C2. `opClearRange`
- 基于 Excel 风格范围进行区域清空。
- 返回 `cleared` 数量与规范化后的 `range`。

#### C3. 行列操作
- `opInsertRows`、`opDeleteRows`：行号为从 1 开始的整数，会转换为 0 基索引传给底层。
- `opInsertColumns`、`opDeleteColumns`：列名先经 `ops.columnIndex` 转换，非法列名会被捕获并包装为 `INVALID_ARGS`。

#### C4. 工作表和表格操作
- `opCreateWorksheet`：在工作表维度增删改，返回工作表名称。
- `opDeleteWorksheet`：删除工作表。
- `opCreateSheet`：直接在 Store 创建表格，不走普通 commit 路径。
- `opDeleteSheet`：直接走 Store 删除接口。

```mermaid
classDiagram
    class ApplicationCoordinator {
        +configure(options) SheetStore
        +getStore() SheetStore
        +resolveSheet(sheetId) Sheet
        +effectiveWorksheet(sheet, worksheet) string|undefined
        +commit(sheet, result, extra, expectRev) object
        +opListSheets() object
        +opListWorksheets(sheetId) object
        +opReadCells(params) object
        +opSetCells(params) object
        +opClearRange(params) object
        +opCreateWorksheet(params) object
        +opDeleteWorksheet(params) object
        +opInsertRows(params) object
        +opDeleteRows(params) object
        +opInsertColumns(params) object
        +opDeleteColumns(params) object
        +opCreateSheet(params) object
        +opDeleteSheet(params) object
        +opImportSpreadsheet(params) object
        +opImportDocumentTables(params) object
    }

    class SheetLayer {
        +setCells(sheet, params) object
        +clearRange(sheet, params) object
        +insertRowsBefore(sheet, ws, start, count) object
        +deleteRows(sheet, ws, start, count) object
        +insertColumnsBefore(sheet, ws, start, count) object
        +deleteColumns(sheet, ws, start, count) object
        +createWorksheet(sheet, name) object
        +deleteWorksheet(sheet, worksheet) object
    }

    class PersistentStore {
        +replaceData(id, built, extra, opts) Sheet
        +listSheets() SheetSummary[]
        +getActive() object
        +createSheet(name, worksheets) Sheet
        +deleteSheet(id) object
    }

    ApplicationCoordinator --> SheetLayer : "调用纯函数"
    ApplicationCoordinator --> PersistentStore : "写入或读取"
```

**图表来源**
- [lib/app.js:90-200](../../../../../../lib/app.js#L90-L200)
- [lib/sheet.js:200-580](../../../../../../lib/sheet.js#L200-L580)
- [lib/store.js:250-400](../../../../../../lib/store.js#L250-L400)

**小节来源**
- [lib/app.js:90-200](../../../../../../lib/app.js#L90-L200)
- [lib/sheet.js:200-580](../../../../../../lib/sheet.js#L200-L580)

### D. 导入能力
`lib/app.js` 提供两个异步导入函数：

| 函数 | 输入 | 处理逻辑 | 返回摘要 |
|---|---|---|---|
| `opImportSpreadsheet` | xlsx 文件路径、可选名称 | 动态导入解析器和构建器，创建工作表数组，再建 `createUniqueSheet` | 表格元数据、来源文件、各工作表源尺寸、是否截断 |
| `opImportDocumentTables` | docx 或其他文档路径、可选表编号过滤 | 解析文档中的表格，可按编号筛选后转为工作表数组 | 检测到的表格数、选中表格摘要、来源文件、是否截断 |

这些导入操作不走普通的 `commit`，而是直接调用 `getStore().createUniqueSheet`。这是因为它们创建的是整张新表格，而不是修改已有表格的数据。

**小节来源**
- [lib/app.js:145-234](../../../../../../lib/app.js#L145-L234)

### E. 事务与批量的复用路径
虽然 `lib/app.js` 本身不提供 `begin_sheet_transaction` 或 `apply_sheet_changes`，但它提供关键的复用路径：

1. 所有普通写操作最终进入 `commit`。
2. `commit` 始终调用 `store.replaceData(...)`，并把期望版本放入 `baseRev`。
3. `lib/txn.js` 中的批量/事务提交也最终调用 `store.commitStaged(...)`，后者内部会验证每个受影响表格的基准版本并一次性写入。
4. 因此，“单次工具调用”和“批量事务提交”虽然是两条入口，但都在 Store 层接受同样的乐观并发语义。

```mermaid
flowchart TD
    OpAPI["lib/app.js op_*"] --> CommitPath["commit(sheet, result, expect_rev)"]
    Batch["lib/txn.js 批量/事务"] --> StagedPath["store.commitStaged(staged, baseRevs, ...)"]
    CommitPath --> Replace["store.replaceData(...)"]
    StagedPath --> Verify["校验 touched / created / deleted 版本"]
    Verify --> Persist["一次提交受影响的表格"]
    Replace --> Persisted["持久化 store.json"]
    Persist --> Persisted
```

**图表来源**
- [lib/app.js:85-100](../../../../../../lib/app.js#L85-L100)
- [lib/store.js:380-440](../../../../../../lib/store.js#L380-L440)
- [lib/txn.js:380-576](../../../../../../lib/txn.js#L380-L576)

**小节来源**
- [lib/app.js:85-100](../../../../../../lib/app.js#L85-L100)
- [lib/txn.js:300-576](../../../../../../lib/txn.js#L300-L576)

## 依赖关系分析
`lib/app.js` 的依赖非常清晰，属于协调层而非算法层：

| 依赖 | 方向 | 说明 |
|---|---|---|
| `path`、`os` | 被导入 | 计算默认数据目录 |
| `./store.js` | 被导入 | 获取、操作 `SheetStore` |
| `./sheet.js` | 被导入并重命名为 `ops` | 调用纯函数做具体表格操作 |
| `./errors.js` | 被导入 | 构造编码错误 |
| `./import/xlsx.js` | 动态导入 | 按需加载 xlsx 解析逻辑 |
| `./import/document.js` | 动态导入 | 按需加载文档表格解析逻辑 |
| `./import/shared.js` | 动态导入 | 把解析出的表格集合转成工作表数组 |
| `./lib/txn.js` | 不被直接导入 | 由 `tools.js` 单独引入并共享 Store 与 `getStore` |
| `./lib/cells.js` | 不被直接导入 | 供 `lib/sheet.js` 使用，协调层间接受益于其边界检查 |

耦合特点：

- 协调层对 Sheet 纯函数的依赖是单向且稳定的：`lib/app.js` 只消费 `sheet.js` 导出的函数名。
- 协调层对 Store 的依赖集中在几个高层方法，如 `listSheets`、`getActive`、`createSheet`、`replaceData`、`deleteSheet`。
- 动态导入降低了一开始加载 xlsx/docx 解析器的成本。

```mermaid
graph LR
    App["lib/app.js"] --> Store["lib/store.js"]
    App --> Sheet["lib/sheet.js"]
    App --> Errors["lib/errors.js"]
    App --> XLSX["lib/import/xlsx.js"]
    App --> Doc["lib/import/document.js"]
    App --> Shared["lib/import/shared.js"]
    Sheet --> Cells["lib/cells.js"]
```

**图表来源**
- [lib/app.js:1-40](../../../../../../lib/app.js#L1-L40)
- [lib/app.js:150-234](../../../../../../lib/app.js#L150-L234)
- [lib/sheet.js:1-40](../../../../../../lib/sheet.js#L1-L40)

**小节来源**
- [lib/app.js:1-40](../../../../../../lib/app.js#L1-L40)
- [lib/app.js:150-234](../../../../../../lib/app.js#L150-L234)

## 性能与并发特性
### 1. 串行写入队列
Store 的 `mutate` 通过 `this.queue = Promise.resolve()` 串行化所有写操作。即使多个工具同时写入，也不会出现内存状态竞争。

### 2. 优化锁与事务快照
- Store 的 `snapshotData` 提供深拷贝快照，适合事务期间临时修改。
- Transaction 预分配 id：通过 `reserveIds` 提前提升 `nextId`，避免提交时重新申请冲突。
- `replaceData` 和 `updateSheet` 支持 `baseRev`，失败时不修改目标表，保持“整次写入原子生效或完全不生效”。

### 3. 解析开销控制
- 导入逻辑使用动态 `await import(...)`，避免一开始就加载重型解析库。
- 单元格读取有 `max_cells` 上限，默认 800，最大 5000，避免超大表格一次性返回。

### 4. I/O 安全性
Store 写入流程为：临时文件 → `fsync` → 备份旧文件 → `rename`；恢复阶段可从 `.bak` 回退主文件，降低写盘中途崩溃造成的数据损坏风险。

**小节来源**
- [lib/store.js:80-110](../../../../../../lib/store.js#L80-L110)
- [lib/store.js:120-200](../../../../../../lib/store.js#L120-L200)
- [lib/store.js:320-360](../../../../../../lib/store.js#L320-L360)
- [lib/txn.js:20-40](../../../../../../lib/txn.js#L20-L40)

## 排错指南
### 常见错误类型与原因
| 错误 | 触发场景 | 建议修复 |
|---|---|---|
| `SHEET_NOT_FOUND` | `resolveSheet` 找不到指定 `sheet_id` | 先用 `list_sheets` 确认 ID，或检查是否有笔误 |
| `SHEET_REQUIRED` | 没有表格；或没有活动表格且存在多张表格 | 新建表格，或在浏览器打开目标表格，或显式传入 `sheet_id` |
| `INVALID_ARGS` | 行号不为正整数；列名非法；请求体格式不合法 | 检查 1-based 行号、Excel 列名、参数结构 |
| `REV_CONFLICT` | `expect_rev` 与当前版本不一致 | 读取最新 `rev` 后再重试写入，或使用事务包裹依赖操作 |
| `PERSIST_FAILED` | 磁盘保存失败，通常是文件系统权限或磁盘异常 | 检查数据目录权限与磁盘空间 |
| `TXN_ABORTED` | 事务内某个操作失败 | 回滚事务并重新开始；不要继续使用已作废事务 |

### 如何定位调用链
当 AI 工具返回错误时，错误消息会携带 `state`、`code` 以及部分额外信息。推荐排查顺序：

1. 先看 `code`，例如 `SHEET_NOT_FOUND`、`INVALID_ARGS`、`REV_CONFLICT`。
2. 再看外层 `state`：`UNCHANGED` 表示通常没有写入；`TXN_ABORTED` 表示事务内某步失败；`ROLLED_BACK` 表示批量回滚。
3. 检查是否传入了 `txn`，若有事务则先在事务上下文中读最新状态。
4. 如果是写入失败且涉及多步依赖，改用 `apply_sheet_changes` 或 `begin_sheet_transaction` + `commit_sheet_transaction`。

**小节来源**
- [lib/errors.js:1-29](../../../../../../lib/errors.js#L1-L29)
- [lib/app.js:36-65](../../../../../../lib/app.js#L36-L65)
- [test/tools.test.mjs:120-214](../../../../../../test/tools.test.mjs#L120-L214)
- [test/txn.test.mjs:1-200](../../../../../../test/txn.test.mjs#L1-L200)

## 结论
`lib/app.js` 的定位非常明确：它不实现复杂的表格算子，而是把“参数校验、表格与工作表解析、纯函数调度、元数据封装、写入事务化”整合成一个稳定、一致、易测试的应用编排层。它的价值在于：

- 所有写入最终进入 `commit`，便于统一追踪和限制。
- 所有目标表格解析保持一致，避免静默写入错误表。
- 所有工具对外暴露对称的 `read_*` 与 `write_*` 语义。
- 与 `lib/txn.js`、`lib/store.js` 共同构成“纯函数计算 → 事务暂存 → 乐观并发提交”的一致性保障。

对外而言，这个层屏蔽了底层 v3 数据模型、持久化和浏览器活动状态差异；对内而言，它维持了低耦合、高内聚的工具 API 规范。

## 附录：常见业务模式示例

以下示例仅给出思路和操作序列，实际实现请参考对应源码位置。

### A. 安全写入单个单元格（带版本冲突处理）
目标：设置 A1，若其他客户端或网页已修改表格，则提示重新读取。

1. 调用 `list_sheets` 获取最新 `rev`。
2. 调用 `get_sheet_data` 或 `list_worksheets` 确认目标工作表。
3. 调用 `set_cells` 并传入 `expect_rev`。
4. 若返回 `REV_CONFLICT`：
   - 重新读取最新数据。
   - 合并业务意图。
   - 再次调用写入。
5. 成功后保留新的 `rev`。

参考路径：
- [lib/app.js:95-110](../../../../../../lib/app.js#L95-L110)
- [lib/store.js:320-360](../../../../../../lib/store.js#L320-L360)
- [tools.js:220-280](../../../../../../tools.js#L220-L280)

### B. 并发控制的简单做法
如果业务需要控制并发写，可以在调用侧使用互斥锁，而不是让多个工具并行覆盖同一表：

1. 维护“表格写锁”。
2. 同一 `sheet_id` 的写入排队执行。
3. 失败时回退状态并重试有限次数。
4. 成功或达到重试上限后释放锁。

注意：`lib/app.js` 并不内置全局并发控制器；并发应由调用者管理，因为 Store 只在本地持久化层面保证串行写。

参考路径：
- [lib/store.js:120-170](../../../../../../lib/store.js#L120-L170)

### C. 批量更新工作表结构并写入标题
典型模式是使用 `apply_sheet_changes`：

1. 调用 `apply_sheet_changes`，传入 `sheet_id`、初始 `expect_rev` 和一组操作：
   - `create_worksheet`
   - `set_cells`（写入标题或表头）
   - 插入空行
2. 任一步失败，整个批次不回写任何变更。
3. 成功提交后，新版本增加一次。

参考路径：
- [lib/txn.js:300-576](../../../../../../lib/txn.js#L300-L576)
- [test/txn.test.mjs:90-170](../../../../../../test/txn.test.mjs#L90-L170)

### D. 跨对话的事务工作流
适合需要多次 AI 交互的场景：

1. 调用 `begin_sheet_transaction`，获得 `txn_id`。
2. 在后续每次写操作中传入 `txn`。
3. 在每次读操作中传入 `txn`，可读到同事务内未提交的写入。
4. 调用 `commit_sheet_transaction` 使改动一次生效。
5. 任一中间步骤失败后，使用 `rollback_transaction` 并重新开始。

参考路径：
- [lib/txn.js:400-576](../../../../../../lib/txn.js#L400-L576)
- [test/txn.test.mjs:170-260](../../../../../../test/txn.test.mjs#L170-L260)

### E. 活动工作表优先写入
若希望写入“用户正在查看的工作表”而非磁盘记录的 `active`：

1. 先调用 `list_worksheets` 或依赖工具输出的当前活动状态。
2. 再通过 Store 设置活跃工作表，或由界面传递 `worksheet`。
3. 调用 `set_cells` 时省略 `worksheet`，让 `effectiveWorksheet` 优先读取 Store 中 `getActive()` 的报告。
4. 成功返回的 `worksheet` 字段用于确认本次写入目标。

参考路径：
- [lib/app.js:67-83](../../../../../../lib/app.js#L67-L83)
- [test/tools.test.mjs:160-190](../../../../../../test/tools.test.mjs#L160-L190)

### F. 导入并选择特定表格
适合从文档中提取多个表格，只选其中一部分：

1. 调用 `import_document_tables`，获取 `detected_tables` 和各表格预览。
2. 如果需要，传入 `tables` 编号列表筛选。
3. 根据返回结果继续写入、重命名或复制到现有表格。

参考路径：
- [lib/app.js:201-234](../../../../../../lib/app.js#L201-L234)
- [test/tools.test.mjs:170-214](../../../../../../test/tools.test.mjs#L170-L214)

### G. 异常安全的业务封装
推荐封装一个通用业务函数：

1. 读取最新版本。
2. 建立轻量并发控制。
3. 执行可能失败的逻辑。
4. 捕获 `REV_CONFLICT` 并决定重试。
5. 捕获 `PERSIST_FAILED` 并上报日志。
6. 捕获所有其他错误，转换为工具可读的错误消息。
7. 保证无论成功还是失败都不会留下半写状态。

参考路径：
- [lib/errors.js:1-29](../../../../../../lib/errors.js#L1-L29)
- [tools.js:160-200](../../../../../../tools.js#L160-L200)
- [lib/store.js:140-200](../../../../../../lib/store.js#L140-L200)