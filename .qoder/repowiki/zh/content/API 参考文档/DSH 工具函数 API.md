# DSH 工具函数 API

<cite>
**本文引用的文件**   
- [tools.js](../../../../../tools.js)
- [lib/txn.js](../../../../../lib/txn.js)
- [lib/sheet.js](../../../../../lib/sheet.js)
- [lib/errors.js](../../../../../lib/errors.js)
- [lib/cells.js](../../../../../lib/cells.js)
- [lib/store.js](../../../../../lib/store.js)
- [lib/app.js](../../../../../lib/app.js)
- [test/tools.test.mjs](../../../../../test/tools.test.mjs)
</cite>

## 目录

1. [简介](#简介)
2. [项目结构与职责划分](#项目结构与职责划分)
3. [通用数据结构与验证规则](#通用数据结构与验证规则)
4. [全部 19 个工具参考](#全部-19-个工具参考)
5. [事务机制深度说明](#事务机制深度说明)
6. [批量操作 with apply_sheet_changes](#批量操作-with-apply_sheet_changes)
7. [导入工具参考](#导入工具参考)
8. [错误码对照表](#错误码对照表)
9. [Agent 调用示例与最佳实践](#agent-调用示例与最佳实践)
10. [性能与边界限制](#性能与边界限制)
11. [结论](#结论)

## 简介

DSH 提供一组面向大语言模型 Agent 的 **AI 表格工具**。它们通过 zod（Schemastery）对入参进行结构校验，并通过 `output.schema` 定义每个工具的返回值形态。所有修改类工具具有原子语义：要么整次调用成功，要么保持表格原状；多个有依赖的步骤应使用 `apply_sheet_changes` 或显式事务包裹。

这 19 个工具按职责分为：

| 分组 | 工具 | 主要作用 |
|---|---|---|
| 列表工具 | `list_sheets`、`list_worksheets` | 查看当前表格和工作表集合 |
| 读写工具 | `get_sheet_data`、`set_cells`、`clear_range` | 读取单元格、写入或清除单元格 |
| 结构工具 | `create_sheet`、`delete_sheet`、`create_worksheet`、`delete_worksheet` | 创建和删除表格与工作表 |
| 行列工具 | `insert_rows`、`delete_rows`、`insert_columns`、`delete_columns` | 在指定位置插入或删除行/列 |
| 事务工具 | `begin_sheet_transaction`、`commit_sheet_transaction`、`rollback_sheet_transaction` | 跨多次 Agent 调用的可回滚事务 |
| 导入工具 | `import_spreadsheet_file`、`import_document_tables` | 把 Excel、Word 或 PDF 中的表格导入为新的 AI 表格 |

**章节来源**
- [tools.js:1-6](../../../../../tools.js#L1-L6)
- [tools.js:811-820](../../../../../tools.js#L811-L820)

## 项目结构与职责划分

```mermaid
graph TB
    Tools["tools.js<br/>19 个工具定义、参数 schema、渲染器"] --> AppOps["lib/app.js<br/>opListSheets/opSetCells 等操作入口"]
    Tools --> Txn["lib/txn.js<br/>事务、批量执行、乐观并发校验"]
    Tools --> Sheet["lib/sheet.js<br/>v3 数据模型、单元格、工作表、行列操作"]
    Tools --> Errors["lib/errors.js<br/>错误类型、rev 冲突工具"]
    Sheet --> Cells["lib/cells.js<br/>A1 地址与范围解析"]
    Txn --> Store["lib/store.js<br/>持久化队列、快照提交、ID 预留"]
    Test["test/tools.test.mjs<br/>注册校验与端到端测试"] --> Tools
```

**图表来源**
- [tools.js:1-20](../../../../../tools.js#L1-L20)
- [lib/txn.js:1-30](../../../../../lib/txn.js#L1-L30)
- [lib/sheet.js:1-30](../../../../../lib/sheet.js#L1-L30)
- [lib/cells.js:1-10](../../../../../lib/cells.js#L1-L10)
- [lib/store.js:1-20](../../../../../lib/store.js#L1-L20)

关键分工如下：

- `tools.js`：暴露 `apply`，注册 19 个工具名称、zod 参数 schema、输出 schema、渲染函数和执行逻辑，并注入系统提示词。
- `lib/txn.js`：负责事务状态机、批量操作调度、暂存数据副本与 `commitStaged` 提交。
- `lib/sheet.js`：实现 v3 存储模型的标准化、单元格读写、区域清除、行列移位、工作表增删等纯操作。
- `lib/cells.js`：实现 A1 地址与 `A1:C10` 范围的解析，定义最大行列数。
- `lib/errors.js`：统一返回 `code`、`state`、HTTP 状态码的错误对象。
- `lib/store.js`：串行写队列、文件持久化、事务提交时重新校验版本。
- `lib/app.js`：提供 `getStore` 和各 `opXxx` 操作包装入口。
- `test/tools.test.mjs`：断言必须注册 19 个工具、每个 output schema 合法，并对典型流程做集成校验。

**章节来源**
- [tools.js:847-880](../../../../../tools.js#L847-L880)
- [lib/txn.js:1-25](../../../../../lib/txn.js#L1-L25)
- [lib/sheet.js:1-20](../../../../../lib/sheet.js#L1-L20)
- [test/tools.test.mjs:62-93](../../../../../test/tools.test.mjs#L62-L93)

## 通用数据结构与验证规则

### 元字段（sheet_id、sheet_name、updated_at、rev、txn、pending）

除少数明确自定义输出的工具外，多数写工具返回对象都基于 `metaSchema`，包含以下基础元字段：

| 字段 | 类型 | 是否必填 | 含义 |
|---|---:|---:|---|
| `sheet_id` | integer | 是 | 受影响的表格 ID |
| `sheet_name` | string | 是 | 受影响的表格名称 |
| `updated_at` | string | 是 | 最后更新时间（ISO 字符串） |
| `rev` | integer | 是 | 版本号，用于乐观并发控制 |
| `txn` | string | 否 | 只在事务内出现的事务 ID |
| `pending` | boolean | 否 | 仅在事务内为 true，表示改动暂存尚未提交 |

当传入 `txn` 后，返回值会额外带有 `txn` 字段并把 `pending` 标记为 `true`。没有 `txn` 时，普通写工具直接持久化，响应中不含 `txn`，且 `pending` 不出现。

**章节来源**
- [tools.js:37-55](../../../../../tools.js#L37-L55)

### 公共参数族

#### 表格与表格标识

| 字段 | 类型 | 是否必填 | 规则 |
|---|---:|---:|---|
| `sheet_id` | integer | 否 | 省略时表示当前打开的表格；多张表且没有活动表时必须显式提供 |
| `worksheet` | string | 否 | 省略时表示活动工作表；显式匹配名称；不能为空字符串 |

#### 单元格列表

`cells` 是一个 zod array，每项类型为 object，禁止额外属性：

| 字段 | 类型 | 是否必填 | 规则 |
|---|---:|---:|---|
| `addr` | string | 是 | A1 记法地址，例如 `A1`、`B22` |
| `value` | string | 是 | 字符串值；空字符串表示清除该单元格；以 `=` 开头表示公式 |

#### 事务参数

| 字段 | 类型 | 是否必填 | 规则 |
|---|---:|---:|---|
| `txn` | string | 否 | 开始于 `begin_sheet_transaction` 返回的 `txn_id` |
| `expect_rev` | integer | 否 | 期望的当前表格版本号；不匹配则拒绝本次修改 |

#### 行/列参数

| 字段 | 类型 | 是否必填 | 业务规则 |
|---|---:|---:|---|
| `start_row` | integer | 见工具 | 从 1 开始的行号 |
| `count` | integer | 部分工具可选 | 默认 1，最多 50 |
| `start_col` | string | 见工具 | 单列或起始列字母，如 `B`，上限 XFD |

**章节来源**
- [tools.js:62-76](../../../../../tools.js#L62-L76)
- [lib/cells.js:11-59](../../../../../lib/cells.js#L11-L59)

## 全部 19 个工具参考

### 列表工具

#### `list_sheets`

列出系统中所有 AI 表格。适用于新建前查找 id、切换目标表格、向用户展示可用表格。

| 参数 | 类型 | 必填 | 含义与约束 |
|---|---:|---:|---|
| `txn` | string | 否 | 事务内只读时使用，返回结果带 `pending: true` |

**输入 schema**

| 字段 | 类型 | additionalProperties |
|---|---|---:|
| `txn` | string | false |

**返回值结构**

| 字段 | 类型 | 必填 | 含义 |
|---|---|---:|---|
| `sheets` | array | 是 | 表格数组 |
| `active` | object | 是 | 当前活动表格信息 |
| `txn` | string | 否 | 仅事务内存在 |
| `pending` | boolean | 否 | 仅事务内为 true |

`sheets` 项字段：

| 字段 | 类型 | 必填 | 含义 |
|---|---:|---:|---|
| `id` | integer | 是 | 表格 ID |
| `name` | string | 是 | 表格名称 |
| `rows` | integer | 是 | 行数 |
| `cols` | integer | 是 | 列数 |
| `created_at` | string | 否 | 创建时间 |
| `updated_at` | string | 是 | 更新时间 |
| `rev` | integer | 是 | 版本号 |
| `worksheet_count` | integer | 是 | 工作表数量 |
| `is_active` | boolean | 是 | 是否当前活动的表格 |

**处理规则**

- 事务内读取返回当前事务暂存的表格快照。
- 不在事务内时直接查询实时存储。
- 返回文本渲染时会标明是否存在“事务暂存”状态。

```mermaid
sequenceDiagram
    participant Agent as "Agent"
    participant Tool as "list_sheets"
    participant Txn as "事务层"
    participant Store as "Store"

    Agent->>Tool: 调用 list_sheets({ txn? })
    alt 已传入 txn
        Tool->>Txn: txnRead(list_sheets, args)
        Txn-->>Tool: 事务快照
    else 无事务
        Tool->>Store: listSheets()
        Store-->>Tool: 实时表格列表
    end
    Tool-->>Agent: { sheets, active, txn?, pending? }
```

**图表来源**
- [tools.js:212-249](../../../../../tools.js#L212-L249)
- [lib/txn.js:370-387](../../../../../lib/txn.js#L370-L387)

**章节来源**
- [tools.js:212-249](../../../../../tools.js#L212-L249)
- [lib/txn.js:360-390](../../../../../lib/txn.js#L360-L390)

#### `list_worksheets`

列出指定表格中的所有工作表。

| 参数 | 类型 | 必填 | 含义与约束 |
|---|---:|---:|---|
| `sheet_id` | integer | 否 | 省略时使用当前活动表格 |
| `txn` | string | 否 | 事务内只读 |

**输入 schema**

| 字段 | 类型 | additionalProperties |
|---|---:|---:|
| `sheet_id` | integer | false |
| `txn` | string | false |

**返回值结构**

基于 `metaSchema`，新增：

| 字段 | 类型 | 必填 | 含义 |
|---|---|---:|---|
| `worksheets` | array | 是 | 工作表数组 |

`worksheets` 项字段：

| 字段 | 类型 | 必填 | 含义 |
|---|---:|---:|---|
| `id` | string | 否 | 工作表内部 ID |
| `name` | string | 是 | 名称 |
| `rows` | integer | 是 | 行数 |
| `cols` | integer | 是 | 列数 |
| `active` | boolean | 是 | 是否活动工作表 |

**处理规则**

- 返回文本格式化为“某表格的工作表列表”，活动工作表会标注。
- 在事务内返回事务副本上的工作表。

**章节来源**
- [tools.js:255-283](../../../../../tools.js#L255-L283)
- [lib/sheet.js:220-236](../../../../../lib/sheet.js#L220-L236)

### 读写工具

#### `get_sheet_data`

读取非空单元格。省略 `range` 时返回整张工作表的所有非空单元格，但结果受 `max_cells` 限制。

| 参数 | 类型 | 必填 | 含义与约束 |
|---|---|---|---|
| `sheet_id` | integer | 否 | 目标表格 |
| `worksheet` | string | 否 | 目标工作表 |
| `range` | string | 否 | 区域，例如 `A1:C10` |
| `max_cells` | integer | 否 | 最多返回单元格数；默认 800，最大 5000 |
| `txn` | string | 否 | 事务内读取 |

**返回值结构**

| 字段 | 类型 | 必填 | 含义 |
|---|---|---:|---|
| `worksheet` | string | 是 | 工作表名称 |
| `total` | integer | 是 | 符合条件的非空单元格总数 |
| `returned` | integer | 是 | 实际返回数量 |
| `truncated` | boolean | 是 | 超出 `max_cells` 时为 true |
| `cells` | array | 是 | 单元格项数组 |
| `sheet_rows` | integer | 否 | 工作表总行数 |
| `sheet_cols` | integer | 否 | 工作表总列数 |
| `txn` | string | 否 | 事务 ID |
| `pending` | boolean | 否 | 事务内为 true |

`cells` 项字段：

| 字段 | 类型 | 必填 | 含义 |
|---|---|---:|---|
| `addr` | string | 是 | 单元格地址 |
| `value` | string | 是 | 单元格值；公式保留原始形式（例如 `=1+1`） |

**算法复杂度**

- 构建非空单元格列表为 O(n)，n 为工作表 cells 键数。
- 排序为 O(k log k)，k 为范围内非空单元格数量。
- 截取到 `max_cells` 为 O(k)。
- 总体时间复杂度约为 O(n + k log k)。

```mermaid
flowchart TD
    Start["开始：get_sheet_data(args)"] --> Normalize["规范化为 v3 工作表"]
    Normalize --> ResolveWs["解析活动工作表"]
    ResolveWs --> RangeCheck{"有 range 吗？"}
    RangeCheck -->|是| ParseRange["解析 A1:Z99 范围"]
    RangeCheck -->|否| ScanAll["扫描全部 cells"]
    ParseRange --> Filter["过滤落在范围内的单元格"]
    ScanAll --> Filter
    Filter --> Sort["按行再按列排序"]
    Sort --> Limit{"总数超过 max_cells？"}
    Limit -->|是| Slice["取前 800~5000 个"]
    Limit -->|否| KeepAll["全部保留"]
    Slice --> Meta["组装 total/returned/truncated/cells"]
    KeepAll --> Meta
    Meta --> End["返回"]
```

**图表来源**
- [lib/sheet.js:247-286](../../../../../lib/sheet.js#L247-L286)

**章节来源**
- [tools.js:289-329](../../../../../tools.js#L289-L329)
- [lib/sheet.js:247-286](../../../../../lib/sheet.js#L247-L286)

#### `set_cells`

原子写入或修改单元格；空字符串清除单元格；以 `=` 开头的值写为公式。

| 参数 | 类型 | 必填 | 含义与约束 |
|---|---|---|---|
| `sheet_id` | integer | 否 | 目标表格 |
| `worksheet` | string | 否 | 目标工作表 |
| `cells` | array | 是 | 至少一个 `{ addr, value }` |
| `txn` | string | 否 | 暂存到事务 |
| `expect_rev` | integer | 否 | 只对立即写入路径生效；不与 txn 组合用于短期批量场景 |

**输入 schema**

`additionalProperties: false`，必填 `cells`。

**返回值结构**

| 字段 | 类型 | 必填 | 含义 |
|---|---|---:|---|
| `worksheet` | string | 否 | 被写入的工作表名称 |
| `written` | integer | 否 | 写入的单元格数 |
| `cleared` | integer | 否 | 清除的单元格数 |
| 元字段 | — | — | `sheet_id`、`sheet_name`、`updated_at`、`rev`、`txn`、`pending` |

**写入规则**

- `value` 为空、null 或 undefined 等价于清除。
- 不以 `=` 开头的 string 作为普通值保存。
- 以 `=` 开头的 string 作为公式保存。
- 单元格地址无效、越界或不在允许范围内时报错。
- 单次调用不会留下半成品；失败时不写入任何单元格。
- 超出已用区域的尺寸会被 `fitSize` 自动调整，但不超过上限。

**章节来源**
- [tools.js:331-354](../../../../../tools.js#L331-L354)
- [lib/sheet.js:288-339](../../../../../lib/sheet.js#L288-L339)

#### `clear_range`

清空指定矩形区域内所有单元格，包括扁平 cells 中和快照 cellData 中都存在的情况。

| 参数 | 类型 | 必填 | 含义与约束 |
|---|---|---:|---|
| `sheet_id` | integer | 否 | 目标表格 |
| `worksheet` | string | 否 | 目标工作表 |
| `range` | string | 是 | 区域，例如 `B2:B3` |
| `txn` | string | 否 | 暂存到事务 |
| `expect_rev` | integer | 否 | 乐观并发保护 |

**返回值结构**

| 字段 | 类型 | 必填 | 含义 |
|---|---|---:|---|
| `worksheet` | string | 是 | 工作表名称 |
| `range` | string | 是 | 实际清空的区域描述 |
| `cleared` | integer | 是 | 清除单元格数 |
| 元字段 | — | — | sheet_id、sheet_name、updated_at、rev、txn、pending |

**注意事项**

- 即使扁平 cells 中没有某个单元格，若其存在于快照 cellData 中，也会一并清除。
- 如果 region 内不存在任何内容，cleared 可以为 0，但仍视为成功调用。

**章节来源**
- [tools.js:356-374](../../../../../tools.js#L356-L374)
- [lib/sheet.js:341-383](../../../../../lib/sheet.js#L341-L383)

### 结构工具

#### `create_sheet`

新建空白 AI 表格。

| 参数 | 类型 | 必填 | 含义与约束 |
|---|---|---|---|
| `name` | string | 是 | 表格名称 |
| `txn` | string | 否 | 在事务中暂存创建 |

**返回值结构**

标准元字段：`sheet_id`、`sheet_name`、`updated_at`、`rev`、`txn`、`pending`。

**规则要点**

- 名称会被标准化为最多 64 字符。
- 重复名称会自动添加后缀形成唯一名。
- 返回新表格的 rev 为 1。

**章节来源**
- [tools.js:376-390](../../../../../tools.js#L376-L390)
- [lib/txn.js:243-270](../../../../../lib/txn.js#L243-L270)
- [lib/sheet.js:193-208](../../../../../lib/sheet.js#L193-L208)

#### `delete_sheet`

删除整个 AI 表格及其分享链接。此操作不可恢复。

| 参数 | 类型 | 必填 | 含义与约束 |
|---|---|---:|---|
| `sheet_id` | integer | 是 | 要删除的表格 ID |
| `txn` | string | 否 | 暂存删除；提交后真实删除 |

**返回值结构**

| 字段 | 类型 | 必填 | 含义 |
|---|---|---:|---|
| `deleted` | boolean | 是 | 固定为 true（表示本次操作记录为删除） |
| `sheet_id` | integer | 是 | 被删除表格的 ID |
| `sheet_name` | string | 是 | 被删除表格的名称 |
| `txn` | string | 否 | 事务内存在 |
| `pending` | boolean | 否 | 事务内为 true |

**章节来源**
- [tools.js:392-417](../../../../../tools.js#L392-L417)
- [lib/txn.js:272-294](../../../../../lib/txn.js#L272-L294)

#### `create_worksheet`

在指定表格中新建空白工作表。

| 参数 | 类型 | 必填 | 含义与约束 |
|---|---|---|---|
| `sheet_id` | integer | 否 | 目标表格 |
| `name` | string | 是 | 工作表名称 |
| `txn` | string | 否 | 暂存创建 |
| `expect_rev` | integer | 否 | 乐观并发检查 |

**返回值结构**

| 字段 | 类型 | 必填 | 含义 |
|---|---|---:|---|
| `worksheet` | string | 是 | 创建工作表名称 |
| `worksheet_id` | string | 否 | 工作表内部 ID |
| 元字段 | — | — | sheet_id、sheet_name、updated_at、rev、txn、pending |

**约束**

- 名称长度不能超过 64。
- 不能创建同名工作表。
- 新工作表默认大小为 500 行 × 50 列。

**章节来源**
- [tools.js:419-436](../../../../../tools.js#L419-L436)
- [lib/sheet.js:481-510](../../../../../lib/sheet.js#L481-L510)

#### `delete_worksheet`

删除指定工作表；最后一个工作表不可删除。

| 参数 | 类型 | 必填 | 含义与约束 |
|---|---|---|---|
| `sheet_id` | integer | 否 | 目标表格 |
| `worksheet` | string | 是 | 工作表名称 |
| `txn` | string | 否 | 暂存删除 |
| `expect_rev` | integer | 否 | 乐观并发检查 |

**返回值结构**

| 字段 | 类型 | 必填 | 含义 |
|---|---|---:|---|
| `worksheet` | string | 是 | 被删除工作表名称 |
| 元字段 | — | — | sheet_id、sheet_name、updated_at、rev、txn、pending |

**章节来源**
- [tools.js:438-456](../../../../../tools.js#L438-L456)
- [lib/sheet.js:512-543](../../../../../lib/sheet.js#L512-L543)

### 行列工具

#### `insert_rows`

在给定行号前插入空白行。

| 参数 | 类型 | 必填 | 含义与约束 |
|---|---|---|---|
| `sheet_id` | integer | 否 | 目标表格 |
| `worksheet` | string | 否 | 目标工作表 |
| `start_row` | integer | 是 | 从 1 开始的行号 |
| `count` | integer | 否 | 默认 1，最多 50 |
| `txn` | string | 否 | 暂存变更 |
| `expect_rev` | integer | 否 | 乐观并发检查 |

**返回值结构**

| 字段 | 类型 | 必填 | 含义 |
|---|---|---:|---|
| `worksheet` | string | 是 | 目标工作表 |
| `count` | integer | 是 | 插入行数 |
| `start` | integer | 是 | 插入起始位置 |
| 元字段 | — | — | 同上 |

#### `delete_rows`

从指定行号开始删除若干行。

| 参数 | 类型 | 必填 | 含义与约束 |
|---|---|---|---|
| `sheet_id` | integer | 否 | 目标表格 |
| `worksheet` | string | 否 | 目标工作表 |
| `start_row` | integer | 是 | 从 1 开始的起始行号 |
| `count` | integer | 否 | 默认 1，最多 50 |
| `txn` | string | 否 | 暂存变更 |
| `expect_rev` | integer | 否 | 乐观并发检查 |

#### `insert_columns`

在指定列前插入空白列。

| 参数 | 类型 | 必填 | 含义与约束 |
|---|---|---|---|
| `sheet_id` | integer | 否 | 目标表格 |
| `worksheet` | string | 否 | 目标工作表 |
| `start_col` | string | 是 | 列字母，如 `B` |
| `count` | integer | 否 | 默认 1，最多 50 |
| `txn` | string | 否 | 暂存变更 |
| `expect_rev` | integer | 否 | 乐观并发检查 |

**列字母规则**

- 接受 A–XFD 范围。
- 大小写不敏感，内部统一大写解析。
- 非法字母会报错：“列需用字母表示”。

#### `delete_columns`

从指定列开始删除若干列。

| 参数 | 类型 | 必填 | 含义与约束 |
|---|---|---|---|
| `sheet_id` | integer | 否 | 目标表格 |
| `worksheet` | string | 否 | 目标工作表 |
| `start_col` | string | 是 | 起始列字母 |
| `count` | integer | 否 | 默认 1，最多 50 |
| `txn` | string | 否 | 暂存变更 |
| `expect_rev` | integer | 否 | 乐观并发检查 |

**章节来源**
- [tools.js:458-538](../../../../../tools.js#L458-L538)
- [lib/sheet.js:406-479](../../../../../lib/sheet.js#L406-L479)
- [lib/sheet.js:545-557](../../../../../lib/sheet.js#L545-L557)

## 事务机制深度说明

### 两种事务模式

| 模式 | 工具 | 适用场景 | 生命周期 |
|---|---|---|---|
| 短批次事务 | `apply_sheet_changes` | 能一次规划完的依赖步骤 | 单次调用内执行 |
| 跨调用事务 | `begin_sheet_transaction` + `commit_sheet_transaction` / `rollback_sheet_transaction` | 需要 Agent 多轮对话、中间插入读取的复杂流程 | 直到 commit、rollback、超时或被新事务替换 |

两者共享同一套底层实现：

1. 开始时深拷贝 store 快照。
2. 后续所有写操作只影响事务内副本。
3. 提交时对涉及表格的 rev 进行乐观并发校验。
4. 校验通过后一次性提交，失败时整体拒绝，保持原状态。

```mermaid
stateDiagram-v2
    [*] --> Idle : "无事务"
    Idle --> Open : "begin_sheet_transaction"
    Open --> Committing : "commit_sheet_transaction"
    Open --> Aborted : "任一步骤失败"
    Open --> RolledBack : "rollback_sheet_transaction"
    Committing --> Committed : "成功"
    Aborted --> RolledBack : "清理事务状态"
    Committed --> [*]
    RolledBack --> [*]
    Open --> Idle : "超时或 dispose"
```

**图表来源**
- [lib/txn.js:313-446](../../../../../lib/txn.js#L313-L446)

### 事务参数与 `pending`

| 概念 | 行为 |
|---|---|
| `txn` | 传给修改类工具时，进入事务暂存 |
| `expect_rev` | 传给单个写工具或 `apply_sheet_changes`，用于拒绝过期更新 |
| `txn.txn_id` | 事务开始时由服务端生成，格式类似 `txn_<base64url>` |
| `pending` | 只要处于有效事务且已产生改动，响应中为 true |
| `expires_at` | 事务空闲超时时间；默认 300 秒，范围 30–3600 |
| `replaced_previous` | 若同一 agentKey 已有未关闭事务，新事务会替换旧事务 |

#### `pending` 的工作原理

- 调用 `beginTransaction` 后，系统调用 `snapshotData()` 复制完整 store 状态。
- 所有修改类工具经 `txnOp` 写入事务内的 `data.sheets`。
- `meta(txn, sheet)` 始终把 `pending` 设为 `true`，并在返回中附加 `txn.id`。
- 提交成功或回滚后，事务从 open Map 移除；再次访问对应 txnId 将触发 `TXN_NOT_FOUND`。

#### `expect_rev` 的乐观并发

- 单独调用 `set_cells`、`clear_range`、`create_worksheet`、`delete_worksheet`、`insert_rows`、`delete_rows`、`insert_columns`、`delete_columns` 时可携带 `expect_rev`。
- 该字段会在持久化时与服务端当前 rev 比较。
- 不一致时抛出 `REV_CONFLICT`，状态码 409，不改变任何数据。
- 推荐用法：先 `get_sheet_data` 取得 `rev`，写入时传相同值。

#### txn 参数的传递方式

| 阶段 | 调用顺序 | 关键传参与返回值 |
|---|---|---|
| 开启事务 | `begin_sheet_transaction` | 返回 `txn_id`、`expires_at`、`replaced_previous`、可选 `rev` |
| 中间操作 | 每个修改工具传入 `txn` | 返回对象含 `txn`、`pending: true` |
| 提交事务 | `commit_sheet_transaction` | 传入同一个 `txn`；返回 `committed: true` 和受影响表格 |
| 放弃事务 | `rollback_sheet_transaction` | 传入同一个 `txn`；返回 `rolled_back: true` |

如果中间某一环节失败，事务进入 `aborted` 状态；后续继续带该 txn 的调用会返回 `TXN_ABORTED`，必须先回滚后再重新读取。

**章节来源**
- [lib/txn.js:1-29](../../../../../lib/txn.js#L1-L29)
- [lib/txn.js:313-446](../../../../../lib/txn.js#L313-L446)
- [lib/txn.js:517-576](../../../../../lib/txn.js#L517-L576)
- [tools.js:32-76](../../../../../tools.js#L32-L76)

## 批量操作 with `apply_sheet_changes`

`apply_sheet_changes` 适合“已知依赖链”的场景，例如：

1. 先创建新工作表。
2. 再把标题写入新工作表。
3. 然后再插入一行。
4. 再写入数据。

### 参数结构

| 字段 | 类型 | 必填 | 含义 |
|---|---|---:|---|
| `ops` | array | 是 | 按顺序执行的操作列表 |
| `sheet_id` | integer | 否 | ops 中省略 `sheet_id` 时的默认表格 |
| `expect_rev` | integer | 否 | 默认目标表格期望版本 |
| `ops[i].op` | string | 是 | 操作名：`set_cells`、`clear_range`、`create_worksheet`、`delete_worksheet`、`insert_rows`、`delete_rows`、`insert_columns`、`delete_columns`、`create_sheet`、`delete_sheet`、`import_spreadsheet_file`、`import_document_tables` |
| `ops[i].*` | 各操作自有字段 | 依 op 而定 | 与同名字具的入参一致 |

**约束**

- `ops` 至少 1 个。
- `ops` 最多 100 个。
- 不支持与其他 `begin_sheet_transaction` 并发。
- 任一操作失败会设置 `state: ROLLED_BACK`，返回 `rolledBack: true`。

### 返回值结构

| 字段 | 类型 | 必填 | 含义 |
|---|---|---:|---|
| `applied` | integer | 是 | 成功执行的操作数量 |
| `sheets` | array | 是 | 受影响表格的新 rev 摘要 |
| `outcomes` | array | 是 | 每个操作的最终结果摘要 |

`outcomes[i]` 字段：

| 字段 | 类型 | 必填 | 含义 |
|---|---|---:|---|
| `index` | integer | 是 | 从 1 开始的顺序编号 |
| `op` | string | 是 | 操作名 |
| `detail` | string | 是 | 人类可读的描述，如“工作表「成绩」”“写入 3”“清除 2” |

```mermaid
sequenceDiagram
    participant Agent as "Agent"
    participant Tool as "apply_sheet_changes"
    participant Batch as "runBatch"
    participant Txn as "临时事务"
    participant Store as "store.commitStaged"

    Agent->>Tool: { ops:[{op:"create_worksheet"}, {op:"set_cells"}], ... }
    Tool->>Batch: validate(ops.length <= 100)
    Batch->>Txn: newTxn(snapshot)
    loop 每个 op
        Txn->>Txn: execute(op)
    end
    Batch->>Store: 一次性提交并提交 rev 校验
    Store-->>Batch: 成功或冲突
    Batch-->>Tool: applied + outcomes
    Tool-->>Agent: 全部已应用的批量结果
```

**图表来源**
- [lib/txn.js:517-576](../../../../../lib/txn.js#L517-L576)
- [tools.js:542-614](../../../../../tools.js#L542-L614)

**章节来源**
- [tools.js:542-614](../../../../../tools.js#L542-L614)
- [lib/txn.js:517-576](../../../../../lib/txn.js#L517-L576)

## 导入工具参考

### `import_spreadsheet_file`

从 `.xlsx` 或 `.xls` 文件导入数据，每张源工作表成为 AI 表格中的一个工作表。

| 参数 | 类型 | 必填 | 含义与约束 |
|---|---|---|---|
| `path` | string | 是 | 上传文件的绝对路径 |
| `name` | string | 否 | 新表格名称；省略时采用文件名 |
| `txn` | string | 否 | 在事务中暂存导入 |

**返回值结构**

| 字段 | 类型 | 必填 | 含义 |
|---|---|---|---|
| `source_path` | string | 是 | 原文件路径 |
| `source_kind` | string | 是 | 例如 `xlsx` |
| `truncated` | boolean | 是 | 是否有截断 |
| `worksheets` | array | 是 | 导入出的工作表清单 |
| `sheet_id` | integer | 否 | 元字段（新表格 ID） |
| `sheet_name` | string | 否 | 元字段 |
| `updated_at` | string | 否 | 元字段 |
| `rev` | integer | 否 | 元字段 |
| `txn` | string | 否 | 事务 ID |
| `pending` | boolean | 否 | 事务内为 true |

`worksheets[i]` 字段：

| 字段 | 类型 | 必填 | 含义 |
|---|---|---|---|
| `name` | string | 是 | 工作表名称 |
| `rows` | integer | 否 | 新工作表的行数 |
| `cols` | integer | 否 | 新工作表的列数 |
| `source_rows` | integer | 否 | 来源 Excel 的最大行号 |
| `source_cols` | integer | 否 | 来源 Excel 的最大列号 |
| `truncated` | boolean | 否 | 是否被截断 |

### `import_document_tables`

从 `.docx` 或 `.pdf` 中提取表格并导入为新的 AI 表格。

| 参数 | 类型 | 必填 | 含义与约束 |
|---|---|---|---|
| `path` | string | 是 | 上传文档的绝对路径 |
| `name` | string | 否 | 新表格名称 |
| `tables` | integer[] | 否 | 要导入的表格编号，从 1 开始；省略表示全部 |
| `txn` | string | 否 | 在事务中暂存导入 |

**返回值结构**

| 字段 | 类型 | 必填 | 含义 |
|---|---|---|---|
| `detected_tables` | integer | 是 | 文件中检测到的表格总数 |
| `source_path` | string | 是 | 原文件路径 |
| `source_kind` | string | 是 | 例如 `docx` |
| `truncated` | boolean | 是 | 选定表格是否截断 |
| `tables` | array | 是 | 被选中并导入的表格列表 |
| `sheet_id` | integer | 否 | 元字段（新表格 ID） |
| `sheet_name` | string | 否 | 元字段 |
| `updated_at` | string | 否 | 元字段 |
| `rev` | integer | 否 | 元字段 |
| `txn` | string | 否 | 事务 ID |
| `pending` | boolean | 否 | 事务内为 true |

`tables[i]` 字段：

| 字段 | 类型 | 必填 | 含义 |
|---|---|---|---|
| `index` | integer | 是 | 原文档中检测到的序号（从 1 开始） |
| `name` | string | 是 | 生成的工作表名称 |
| `rows` | integer | 否 | 新工作表行数 |
| `cols` | integer | 否 | 新工作表列数 |
| `source_rows` | integer | 否 | 来源最大行号 |
| `source_cols` | integer | 否 | 来源最大列号 |
| `preview` | string | 否 | 预览文本 |
| `truncated` | boolean | 否 | 是否截断 |

**章节来源**
- [tools.js:721-804](../../../../../tools.js#L721-L804)
- [lib/txn.js:296-351](../../../../../lib/txn.js#L296-L351)

## 错误码对照表

工具的错误消息格式统一为：

> “错误消息（状态：...；code=...）”

因此上层可以根据 `code` 判断是否需要重新读取、重试、回滚事务或告知用户。

| code | 来源组件 | HTTP 状态 | 含义 | 建议处理 |
|---|---|---:|---|---|
| `NOT_FOUND` | lib/errors.js | 404 | 资源不存在 | 提示用户不存在或重新选择 |
| `REV_CONFLICT` | lib/errors.js | 409 | 版本冲突 | 不要继续写；先 `get_sheet_data` 重读最新版本 |
| `PERSIST_FAILED` | lib/store.js | 500 | 持久化失败 | 重试有限次数后报告失败；不应丢弃现有数据 |
| `INVALID_ARGS` | lib/txn.js | 400 级 | 入参不符合规则 | 修正入参，不要假设上次写入成功 |
| `TXN_NOT_FOUND` | lib/txn.js | 400 级 | 事务已失效或不存在 | 重新开始 `begin_sheet_transaction` |
| `TXN_OPEN` | lib/txn.js | 400 级 | 已有未提交事务却绕过事务调用 | 为该调用传入相同 `txn`，或先 commit/rollback |
| `TXN_ABORTED` | lib/txn.js | — | 事务中途失败，后续调用命中中止态 | 先 `rollback_sheet_transaction`，重新读取最新状态 |
| `TXN_FAILED` | lib/txn.js | — | 批处理或事务操作中某一步失败 | 检查失败操作的 index 和 detail，不得继续依赖它 |
| `TXN_CONFLICT` | lib/txn.js | — | 事务提交时发现外部版本变化 | 放弃本事务，重读并重新规划操作 |
| `IMPORT_FAILED` | lib/txn.js | — | 文件或表格解析结果为空 | 确认 path、文件格式、权限和表中确实存在表格 |
| `AI_SHEET_ERROR` | tools.js | — | 兜底错误码 | 包装未知异常，日志分析后决定是否重试 |
| `TXN_CONFLICT` | lib/store.js | — | 提交时乐观并发失败 | 通常转为 REV_CONFLICT 风格处理 |

`STATE` 的状态字段也进入错误消息：

| state | 含义 |
|---|---|
| `UNCHANGED` | 本次调用没有写入 |
| `TXN_ABORTED` | 事务中途作废 |
| `ROLLED_BACK` | 整批已回滚 |

```mermaid
flowchart TD
    Call["工具调用"] --> Try["try 执行核心逻辑"]
    Try --> Success{"成功？"}
    Success -->|是| Return["返回结构化值"]
    Success -->|否| Wrap["捕获 Error"]
    Wrap --> Extract["提取 code 与 state"]
    Extract --> Default{"缺少 code？"}
    Default -->|是| Fallback["设为 AI_SHEET_ERROR"]
    Default -->|否| Keep["保留原 code"]
    Fallback --> Message["拼接状态和 code"]
    Keep --> Message
    Message --> Throw["抛出新错误（仍含 code）"]
```

**图表来源**
- [tools.js:105-124](../../../../../tools.js#L105-L124)
- [lib/errors.js:6-29](../../../../../lib/errors.js#L6-L29)

**章节来源**
- [lib/errors.js:1-29](../../../../../lib/errors.js#L1-L29)
- [lib/store.js:139-157](../../../../../lib/store.js#L139-L157)
- [lib/txn.js:389-434](../../../../../lib/txn.js#L389-L434)
- [lib/txn.js:535-576](../../../../../lib/txn.js#L535-L576)
- [tools.js:105-124](../../../../../tools.js#L105-L124)

## Agent 调用示例与最佳实践

以下代码片段可直接放入 Agent 的执行计划或提示工程中。为避免泄露实现细节，这里给出的是调用结构和意图，而不复制后端源代码。

### 场景一：简单读取单个单元格

```text
GET 请求：
get_sheet_data({
  sheet_id: 1,
  worksheet: "销售",
  range: "A1:A1"
})

预期处理：
- 如果省略 range 可能返回大量数据。
- 如果 range 为空或越界，会得到 truncated=false 且 total 较小，或直接提示无结果。
- 如果返回结果较多，应先缩小范围或提高 max_cells。
```

### 场景二：写入表头与数据

```text
SET 请求：
set_cells({
  sheet_id: 1,
  worksheet: "销售",
  cells: [
    { addr: "A1", value: "姓名" },
    { addr: "B1", value: "分数" },
    { addr: "A2", value: "张三" },
    { addr: "B2", value: "=1+1" }
  ]
})
```

业务规则：

- 以 `=` 开头的值是公式。
- 空字符串清除单元格。
- 返回值应显示 `written`、`cleared` 和受影响的工作表。

### 场景三：使用 expect_rev 防止覆盖

```text
第一步：
data = get_sheet_data({ sheet_id: 5, range: "A1:B10" })
latest_rev = data.rev

第二步：
result = set_cells({
  sheet_id: 5,
  worksheet: "成绩",
  cells: [...],
  expect_rev: latest_rev
})
```

如果返回 `REV_CONFLICT`：

1. 不再继续写入。
2. 重新调用 `get_sheet_data` 获取新版本。
3. 决定如何合并外部变更。

### 场景四：从 Excel 导入表格并写入标题

```text
Step 1：
imported = import_spreadsheet_file({
  path: "/tmp/upload/sample.xlsx",
  name: "销售报表"
})

SheetId = imported.sheet_id

Step 2：
if "销售报表" not in imported.worksheets:
    create_worksheet({ sheet_id: SheetId, name: "销售报表" })

Step 3：
set_cells({
  sheet_id: SheetId,
  worksheet: "销售报表",
  cells: [
    { addr: "A1", value: "导入自 sample.xlsx" },
    { addr: "B1", value: imported.source_kind }
  ]
})
```

### 场景五：复杂批量——先建表、创建工作表、插行、写数据

```text
apply_sheet_changes({
  sheet_id: null,
  expect_rev: null,
  ops: [
    { op: "create_sheet", name: "数据仓库" },
    { op: "create_worksheet", sheet_id: "$next_sheet_id", name: "原始" },
    { op: "insert_rows", sheet_id: "$next_sheet_id", start_row: 1, count: 2 },
    { op: "set_cells", sheet_id: "$next_sheet_id", worksheet: "原始", cells: [
        { addr: "A1", value: "列名" },
        { addr: "A2", value: "数据" }
      ]
    }
  ]
})
```

成功后：

- `applied` 应为操作数量。
- `outcomes` 可按 index 定位每个步骤。
- `sheets` 包含受影响表格的新 rev。

### 场景六：跨会话事务——边读边写

```text
第一步：
txn = begin_sheet_transaction({ sheet_id: 10, ttl_seconds: 600 })
txn_id = txn.txn_id

第二步：
snapshot = get_sheet_data({ sheet_id: 10, worksheet: "库存", range: "A1:D100", txn: txn_id })

第三步：
for each row missing fields:
    set_cells({
      sheet_id: 10,
      worksheet: "库存",
      cells: [...],
      txn: txn_id
    })

第四步：
commit_result = commit_sheet_transaction({ txn: txn_id })
```

如果第二步或第三步失败：

```text
rollback_sheet_transaction({ txn: txn_id })
然后重新 get_sheet_data 读取最新状态。
```

### 常见 Agent 错误处理流程

```mermaid
flowchart TD
    Begin(["开始 Agent 任务"]) --> Read["读取或写入"]
    Read --> CheckErr{"是否出错？"}
    CheckErr -->|否| Next(["继续下一个步骤"])
    CheckErr -->|是| Code{"error.code"}
    Code --> RevConflict["REV_CONFLICT"] --> ReRead["重新读取最新版本"] --> RetryPlan["重新生成写入计划"]
    Code --> TxnAborted["TXN_ABORTED"] --> Rollback["rollback_sheet_transaction"] --> ClearAssumptions["放弃旧假设"]
    Code --> TxnOpen["TXN_OPEN"] --> BindTxn["给下一步传入同一个 txn"]
    Code --> PersistError["PERSIST_FAILED"] --> Log["记录错误后重试或不重试"]
    Code --> Other["其他错误"] --> Diagnose["日志排查"]
```

### 最佳实践

1. **优先使用工具，不要用通用文件读取绕过表格。**  
   这是工具层系统提示词的明确要求。

2. **多个依赖操作用 `apply_sheet_changes` 或事务包裹。**  
   避免因中间失败留下半完成数据。

3. **读取后立即写入时应传 `expect_rev`。**  
   防止网页编辑或其他 Agent 修改造成的覆盖。

4. **不要假定失败调用已经写盘。**  
   所有修改工具失败都应保持“未变更”语义。

5. **长事务一定要设合理的 `ttl_seconds`。**  
   默认 300 秒；最大不超过 3600 秒。

6. **不要混用 `apply_sheet_changes` 和跨调用事务。**  
   前者会与未完成事务互斥。

7. **不要把整张表内容粘贴到回复里。**  
   工具输出包含 total、returned、truncated 等元信息，便于 Agent 判断是否需要分页读取。

8. **导入文件时要根据 source_path 和 worksheet_count 反馈给用户。**  
   这是用户体验的一部分，而不仅是机器返回结构。

**章节来源**
- [test/tools.test.mjs:95-199](../../../../../test/tools.test.mjs#L95-L199)
- [tools.js:811-845](../../../../../tools.js#L811-L845)
- [lib/txn.js:517-576](../../../../../lib/txn.js#L517-L576)

## 性能与边界限制

### 最大行列与地址范围

| 项目 | 限制 |
|---|---|
| 最大行数 | 1,048,576（Excel 上限） |
| 最大列数 | 16,384（XFD） |
| 最小起始行数 | 500 |
| 最小起始列数 | 50 |
| 每次增长行数 | 200 |
| 每次增长列数 | 20 |
| 单元格地址解析 | A1–XFD1048576；A0、A1048577、XFE1 等均无效 |

**章节来源**
- [lib/cells.js:4-59](../../../../../lib/cells.js#L4-L59)
- [lib/sheet.js:16-26](../../../../../lib/sheet.js#L16-L26)

### 读取性能

- `get_sheet_data` 默认返回最多 800 个非空单元格。
- 支持把 `max_cells` 提高到 5000。
- 返回 `truncated` 表明仍有更多非空单元格未被取出。
- 对大规模表应优先用 `range` 缩小范围，而不是无脑提高 `max_cells`。

### 写入性能

- `set_cells` 和 `clear_range` 在 `mutableNorm` 上工作，避免直接修改 store。
- 行/列插入删除会移动扁平 cells、快照 cellData 和合并数据。
- 频繁大范围位移会产生较高内存占用，应分批操作。

### 持久化一致性

- 所有磁盘写入走单一队列。
- 写入前先写 tmp 文件，fsync 后再备份旧文件并 rename。
- 主文件损坏时优先尝试 `.bak` 恢复，而不是直接清空数据。
- 事务提交失败时回退到快照前的状态。

**章节来源**
- [lib/store.js:69-157](../../../../../lib/store.js#L69-L157)
- [lib/sheet.js:341-479](../../../../../lib/sheet.js#L341-L479)

## 结论

DSH 的 19 个 AI 表格工具以清晰的 zod schema 和安全返回值为核心，提供从简单单元格 CRUD 到复杂跨对话事务的完整能力。对于 Agent 而言，最重要的约定有三点：

1. **使用结构化参数和返回值：** 所有工具都有明确的 `parameters` 与 `output.schema`，不应盲目猜测字段。
2. **优先批量与事务：** 有依赖关系的修改应合并进 `apply_sheet_changes` 或显式事务。
3. **尊重版本号和错误状态：** 写入时尽量带 `expect_rev`；失败后按 `code` 判断是重试、重新读取还是回滚事务。

这样既保证模型能够可靠推理，又确保表格在多 Agent、多页面、多步操作的协作下保持一致。