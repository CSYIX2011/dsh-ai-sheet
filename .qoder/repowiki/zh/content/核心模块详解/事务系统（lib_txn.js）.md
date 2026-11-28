# 事务系统（lib/txn.js）

<cite>
**本文引用的文件**   
- [lib/txn.js](../../../../../lib/txn.js)
- [tools.js](../../../../../tools.js)
- [lib/app.js](../../../../../lib/app.js)
- [test/txn.test.mjs](../../../../../test/txn.test.mjs)
</cite>

## 目录

1. [引言](#引言)
2. [项目结构中的事务位置](#项目结构中的事务位置)
3. [核心设计：双模式事务](#核心设计双模式事务)
4. [全局状态与资源生命周期](#全局状态与资源生命周期)
5. [快照隔离与数据副本](#快照隔离与数据副本)
6. [操作处理器与工作表定位](#操作处理器与工作表定位)
7. [变更追踪与元数据标记](#变更追踪与元数据标记)
8. [长事务状态机](#长事务状态机)
9. [提交流程与乐观并发控制](#提交流程与乐观并发控制)
10. [短事务批量执行流程](#短事务批量执行流程)
11. [ID 预分配池](#id-预分配池)
12. [与工具层和存储层的集成](#与工具层和存储层的集成)
13. [性能特征与可观测性](#性能特征与可观测性)
14. [故障场景与调试建议](#故障场景与调试建议)
15. [使用示例](#使用示例)
16. [结论](#结论)

## 引言

`lib/txn.js` 实现了 AI 表格系统的事务与原子批处理机制。其目标是解决“多个有依赖的工具调用连续发生时，中间一步失败后后续写入留下错误状态”的问题。系统同时支持两种使用方式：

| 模式 | 入口函数 | 生命周期 | 适用场景 |
|---|---|---:|---|
| 短事务 | `runBatch` / `apply_sheet_changes` | 单次工具调用内完成 | 预先知道依赖顺序的批处理；例如先创建工作表再写入单元格 |
| 长事务 | `beginTransaction` / `commitTransaction` / `rollbackTransaction` | 跨多次工具调用 | 模型在对话轮次中逐步读取、修改、校验并提交 |

两种模式共享同一个实现：事务开始时从持久化存储获取数据快照；所有修改写在该快照上；提交时重新检查涉及表格的版本号，全部通过后才一次性写盘。这样既能避免多个步骤产生半成品结果，也能避免事务之间、事务与网页保存之间互相覆盖。

## 项目结构中的事务位置

```mermaid
graph TB
    Client["客户端或 AI Agent"] --> Tools["tools.js 工具注册与执行器"]
    Tools --> Txn["lib/txn.js 事务模块"]
    Txn --> App["lib/app.js Store 与 resolveSheet"]
    App --> Store["Store 持久化对象"]
    Txn --> SheetOps["sheet.js 表格操作库"]
```

**图表来源**
- [tools.js:1-60](../../../../../tools.js#L1-L60)
- [lib/txn.js:1-35](../../../../../lib/txn.js#L1-L35)
- [lib/app.js:1-40](../../../../../lib/app.js#L1-L40)

核心关系是：

- `tools.js` 暴露给 AI Agent 的可调工具。它负责参数描述、输出渲染、统一错误包装，并根据是否携带 `txn` 决定是否进入事务分支。
- `lib/txn.js` 提供事务内核，包括短事务批量执行、长事务开启/读写/提交/回滚、过期清理、操作分派。
- `lib/app.js` 提供单例 Store、直接访问持久数据的工具函数，以及非事务版的 `resolveSheet`。
- `lib/sheet.js` 仅作为纯数据处理库被事务操作处理器调用，不持有事务状态。

**Section sources**
- [lib/txn.js:1-35](../../../../../lib/txn.js#L1-L35)
- [tools.js:1-60](../../../../../tools.js#L1-L60)
- [lib/app.js:1-40](../../../../../lib/app.js#L1-L40)

## 核心设计：双模式事务

### 短事务：一次调用内的批处理

短事务由 `runBatch`（导出别名 `applySheetBatch`）承担。它在一次函数调用中循环执行传入的操作数组，任一操作抛出错误则整批抛出，并最终用 `store.commitStaged` 提交。返回值包含：

- `applied`：计划执行的操作数量；
- `sheets`：提交后落盘的表格摘要；
- `outcomes`：每个操作的序号、操作名和执行描述。

短事务内部同样拥有 `touched`、`created`、`deleted`、`baseRevs`、`reserved` 等字段，因此其提交逻辑与长事务一致。

### 长事务：跨多次工具调用

长事务由一组工具封装：

| 工具 | 作用 |
|---|---|
| `begin_sheet_transaction` | 创建事务、分配 ID 预分配池、返回 `txn_id` 和过期时间 |
| 所有读写工具 | 带 `txn` 时转入 `txnOp` / `txnRead` |
| `commit_sheet_transaction` | 校验版本并一次性提交 |
| `rollback_sheet_transaction` | 立即丢弃暂存状态 |

长事务会记录 `pending: true` 标志，表示改动仍在内存暂存区，没有进入持久存储。只有提交成功后该标志才消失。

**Section sources**
- [lib/txn.js:201-576](../../../../../lib/txn.js#L201-L576)
- [tools.js:560-800](../../../../../tools.js#L560-L800)

## 全局状态与资源生命周期

### open Map

事务系统在模块顶层维护一个全局 `Map`，键为 `agentKey`，值为当前进行中的事务实例。这使同一 agent 的一次长事务可以在多次工具调用之间共享状态。

```mermaid
flowchart TD
    Start["Agent 发起 begin"] --> Create["newTxn 创建事务实例"]
    Create --> Reserve["reserveIds 申请 ID 池"]
    Reserve --> OpenMap["存入 open Map"]
    OpenMap --> Use["后续 txnOp/txnRead 查找"]
    Use --> Commit{"commit?"}
    Commit -->|是| RemoveCommit["open.delete(agentKey)"]
    Use --> Rollback{"rollback?"}
    Rollback -->|是| RemoveRoll["open.delete(agentKey)"]
    Use --> Expired{"TTL 超时？"}
    Expired -->|是| SweepRemove["sweep 删除过时事务"]
```

**图表来源**
- [lib/txn.js:30-40](../../../../../lib/txn.js#L30-L40)
- [lib/txn.js:264-290](../../../../../lib/txn.js#L264-L290)
- [lib/txn.js:297-326](../../../../../lib/txn.js#L297-L326)
- [lib/txn.js:351-358](../../../../../lib/txn.js#L351-L358)

### TTL 与 sweep

事务对象的 `ttlMs` 由 `normalizeTtl` 规范化：不是有限数字时使用默认值 `300` 秒，否则限制在 `30`–`3600` 秒之间。每次访问事务时会先 `sweep()`，扫描整个 `open` Map，删除最后一次使用时间距离当前时间超过 `ttlMs` 的事务。

`requireTxn` 还会检查 `aborted`：已经作废的事务不能再继续操作，也不允许再提交。但为了帮助上层清理，已作废事务允许“允许废弃”的特殊读取路径，并在 `assertNoOpenTransaction` 中把已废弃事务从 `open` 中移除。

### 清理职责

| 清理点 | 触发时机 | 说明 |
|---|---|---|
| `sweep()` | 每次获取当前事务时 | 按时间删除过期事务 |
| `commitTransaction` | 成功提交后 | 正常结束 |
| `rollbackTransaction` | 显式回滚后 | 显式清理 |
| `assertNoOpenTransaction` | 未匹配 txnId 且事务已废弃 | 自动清理失效事务 |
| `disposeTransactions` | 测试或应用卸载时 | 清空所有开放事务 |

**Section sources**
- [lib/txn.js:24-39](../../../../../lib/txn.js#L24-L39)
- [lib/txn.js:297-326](../../../../../lib/txn.js#L297-L326)
- [lib/txn.js:351-358](../../../../../lib/txn.js#L351-L358)
- [lib/txn.js:403-405](../../../../../lib/txn.js#L403-L405)

## 快照隔离与数据副本

事务的核心隔离方式是深拷贝数据存储。`newTxn` 调用 `store.snapshotData()` 得到一份数据副本，并将其赋给 `txn.data`。随后所有操作都基于该副本工作。

这意味着：

- 事务内读到的不是最新持久数据，而是事务开始时的那份快照；
- 事务内的其他操作能看到自己刚写入的内容，因为修改的是同一副本；
- 外部写入不会立刻出现在该事务的读取中；
- 提交时再把变更一次性交给 `store.commitStaged`。

```mermaid
sequenceDiagram
    participant Client as "客户端"
    participant Txn as "lib/txn.js"
    participant Store as "Store"
    participant Memory as "txn.data 快照"

    Client->>Txn: "beginTransaction"
    Txn->>Store: "snapshotData()"
    Store-->>Txn: "返回数据副本"
    Txn->>Memory: "写入/修改"
    Note over Memory: "对外不可见<br/>可被本事务多次读写"
    Client->>Txn: "commitTransaction"
    Txn->>Store: "commitStaged(staged, baseRevs, ...)"
    Store-->>Client: "新 rev 或冲突错误"
```

**图表来源**
- [lib/txn.js:41-78](../../../../../lib/txn.js#L41-L78)
- [lib/txn.js:406-453](../../../../../lib/txn.js#L406-L453)

## 操作处理器与工作表定位

### OPS 处理器表

`OPS` 映射了事务支持的内部操作名与处理函数。短事务和长事务共享这些处理器：

| 操作 | 用途 | 关键副作用 |
|---|---|---|
| `set_cells` | 写入单元格 | `markTouched`、记录 written/cleared |
| `clear_range` | 清空区域 | `markTouched`、记录 cleared |
| `create_worksheet` | 新建工作表 | 更新活动工作表 |
| `delete_worksheet` | 删除工作表 | 更新活动工作表 |
| `insert_rows` | 插入行 | 校验 `start_row` 至少为 1 |
| `delete_rows` | 删除行 | 校验 `start_row` 至少为 1 |
| `insert_columns` | 插入列 | 转换列索引 |
| `delete_columns` | 删除列 | 转换列索引 |
| `create_sheet` | 新建表格 | 分配 ID、加入 `created` |
| `delete_sheet` | 删除表格 | 可能加入 `deleted` |
| `import_spreadsheet_file` | 导入电子表格 | 异步加载、创建 staged 表格 |
| `import_document_tables` | 导入文档表格 | 异步解析、过滤指定表格编号 |

短事务通过 `applyOp` 路由，长事务通过 `txnOp` 调用 `applyOp`。

### sheet 定位策略

事务内部的 `resolveSheet` 模仿 `app.resolveSheet` 的规则，但基于 `txn.data`：

1. 如果提供了明确的 `sheet_id`，在 `txn.data.sheets` 中查找；不存在则报 `SHEET_NOT_FOUND`；
2. 否则取 `txn.data.active.sheet_id`；
3. 若当前打开表格存在，使用它；
4. 否则只有一张表则直接用那张；
5. 否则报 `SHEET_REQUIRED`。

这种设计确保事务不会根据“最近更新时间”这类模糊策略选择目标表格，降低误改风险。

**Section sources**
- [lib/txn.js:201-305](../../../../../lib/txn.js#L201-L305)
- [lib/app.js:18-47](../../../../../lib/app.js#L18-L47)

## 变更追踪与元数据标记

### touched / created / deleted

事务维护三组变更集合：

| 集合 | 含义 | 提交时的作用 |
|---|---|---|
| `touched` | 修改过的已有表格 id | 提交时进行 rev 校验 |
| `created` | 本次事务中新创建的表格 id | 提交时作为新增表格写入 |
| `deleted` | 本次事务中新删除的表格 id | 提交时配合删除逻辑处理分享等资源 |

`markTouched` 确保同一表格不会被重复加入 `touched`，并把它的基线 `rev` 保存到 `baseRevs`。对于删除逻辑，如果删除的是一个已存在的表格而不是事务内刚创建的表格，就会把它放入 `deleted`，并从 `touched` 中移除；如果是事务内新建后又删除，则只从 `created` 中删除即可。

### pending 标志

`meta(txn, sheet, extra)` 会在结果中添加：

- `txn`：事务 ID；
- `pending: true`；
- 表格元信息如 `sheet_id`、`sheet_name`、`updated_at`、`rev`；
- 额外字段如 `written`、`cleared`、`worksheet`、`deleted`、`source_path` 等。

这让工具输出明确告诉 AI Agent：这些数据仍属于某个事务，尚未最终写盘。

```mermaid
stateDiagram-v2
    [*] --> 已创建 : "newTxn"
    已创建 --> 活动中 : "takeId/markTouched"
    活动中 --> 活动中标记变更 : "touched/created/deleted 变化"
    活动中 --> 已作废 : "任一步骤异常"
    活动中标记变更 --> 已提交 : "store.commitStaged 成功"
    已作废 --> 已清理 : "rollback"
    已提交 --> 已清理 : "open.delete"
```

**图表来源**
- [lib/txn.js:89-150](../../../../../lib/txn.js#L89-L150)
- [lib/txn.js:393-404](../../../../../lib/txn.js#L393-L404)

**Section sources**
- [lib/txn.js:89-150](../../../../../lib/txn.js#L89-L150)
- [lib/txn.js:266-294](../../../../../lib/txn.js#L266-L294)

## 长事务状态机

长事务的生命周期从 `beginTransaction` 开始：

1. 运行 `sweep()` 清理过期事务；
2. 如果同一 `agentKey` 已有事务，则先替换掉旧事务；
3. 创建事务实例；
4. 调用 `store.reserveIds(ID_POOL_SIZE)` 预分配若干 ID；
5. 将事务存入 `open`；
6. 可选地返回绑定表格的 `sheet_id`、`sheet_name`、`rev`、`updated_at`；
7. 返回 `expires_at`，用于提示客户端何时过期。

后续每次调用都必须经过 `requireTxn`：

- 再次 `sweep()`；
- 校验当前 agent 是否有同名事务；
- 校验传入的 `txnId`；
- 如果事务已废弃，除允许废弃的路径外一律拒绝；
- 更新 `lastUsedAt`。

```mermaid
flowchart TD
    Begin["beginTransaction"] --> Sweep["sweep"]
    Sweep --> Previous{"已有同 agentKey 事务？"}
    Previous -->|是| Replace["删除旧事务"]
    Previous -->|否| NewTxn["newTxn"]
    Replace --> NewTxn
    NewTxn --> Reserve["reserveIds(16)"]
    Reserve --> PutOpen["open.set(agentKey, txn)"]
    PutOpen --> ReturnBegin["返回 txn_id/expiry"]
    ReturnBegin --> AnyCall["任何 txnOp/txnRead"]
    AnyCall --> Require["requireTxn + sweep"]
    Require --> AbortCheck{"已废弃？"}
    AbortCheck -->|是| Reject["TXN_ABORTED 或具体错误"]
    AbortCheck -->|否| LastUse["更新 lastUsedAt"]
    LastUse --> Execute["执行操作"]
```

**图表来源**
- [lib/txn.js:264-326](../../../../../lib/txn.js#L264-L326)

**Section sources**
- [lib/txn.js:264-326](../../../../../lib/txn.js#L264-L326)

## 提交流程与乐观并发控制

提交发生在两个入口：

1. 短事务：`runBatch` 在执行完全部操作后立即提交；
2. 长事务：`commitTransaction` 显式提交。

两者的提交流程相似：

1. 从 `touched`、`created`、`deleted` 复制到普通数组；
2. 如果没有变更，直接清空事务并返回空 sheets；
3. 调用 `store.commitStaged`；
4. 提交成功后从 `open` 中删除事务；
5. 提交失败时设置 `txn.aborted`，并抛出带 `state` 的错误。

乐观并发控制的关键是 `baseRevs`：每当 `markTouched` 记录一个表格时，都会保存该表格在事务初始快照中的 `rev`。提交时，`store.commitStaged` 会对每个受影响表格的当前 `rev` 与基线比较。若任一冲突，整体拒绝，保证“要么全部变更生效，要么一个都不生效”。

对于短事务，如果调用方显式传入 `expect_rev`，会在开始阶段就检查对应表格的 `rev`，不匹配直接抛出 `REV_CONFLICT`。

```mermaid
flowchart TD
    Start(["提交入口"]) --> CheckEmpty{"touched/created/deleted 是否为空？"}
    CheckEmpty -->|是| Clear["清理 open 并返回"]
    CheckEmpty -->|否| Commit["store.commitStaged"]
    Commit --> Ok{"提交成功？"}
    Ok -->|是| Done["删除事务并返回 sheets"]
    Ok -->|否| Abort["设置 aborted 并抛出 TXN_CONFLICT 类错误"]
```

**图表来源**
- [lib/txn.js:300-360](../../../../../lib/txn.js#L300-L360)
- [lib/txn.js:406-453](../../../../../lib/txn.js#L406-L453)
- [lib/txn.js:464-530](../../../../../lib/txn.js#L464-L530)

**Section sources**
- [lib/txn.js:300-360](../../../../../lib/txn.js#L300-L360)
- [lib/txn.js:464-530](../../../../../lib/txn.js#L464-L530)

## 短事务批量执行流程

`runBatch` 是短事务的主流程。它先做输入验证：

- `ops` 必须是数组；
- 不能为空；
- 最多允许 100 个操作。

随后创建短事务、分配 ID 池，并在需要时对指定表格的 `expect_rev` 进行早期冲突检测。然后依次执行操作，并使用 `applyOp` 包装错误：

- 如果 `op` 不是合法对象，直接报错；
- 未知 `op` 报错；
- 正常执行后递增 `opCount`；
- 捕获异常后记录 `aborted`，包含 `index`、`name`、原始错误信息；
- 最终包装成带 `state` 的错误。

若批量执行过程中抛错，返回值会被构造为带有 `rolledBack: true` 和 `STATE.ROLLED_BACK` 的错误，表示整批撤销。

如果全部执行成功，最后提交并返回 outcomes。`describeOutcome` 会把写入数、清除数、工作表名称、删除表、导入来源、行列增减等信息拼装成人类可读的描述。

```mermaid
flowchart TD
    Enter["runBatch 入口"] --> Validate["验证 ops 数组与长度"]
    Validate --> CreateTxn["newTxn + reserveIds"]
    CreateTxn --> RevCheck{"是否传入 expect_rev？"}
    RevCheck -->|是| EarlyRev["读取快照 rev 并校验"]
    RevCheck -->|否| LoopStart["开始循环"]
    EarlyRev --> LoopStart
    LoopStart --> Apply["applyOp(op)"]
    Apply --> Next{"还有下一个？"}
    Next -->|是| LoopStart
    Next -->|否| BatchCommit["store.commitStaged"]
    BatchCommit --> Success["返回 applied/outcomes/sheets"]
    Apply --> ThrowErr{"出现异常？"}
    ThrowErr --> Rollback["包装 ROLLED_BACK 错误"]
```

**图表来源**
- [lib/txn.js:464-576](../../../../../lib/txn.js#L464-L576)

**Section sources**
- [lib/txn.js:464-576](../../../../../lib/txn.js#L464-L576)

## ID 预分配池

`ID_POOL_SIZE` 固定为 16。每次 `beginTransaction` 都会调用 `store.reserveIds(16)`，并将返回的数组赋值给 `txn.reserved`。当需要创建新表格或新工作表时，使用 `takeId` 从池头取出一个 ID；池耗尽时抛出 `INVALID_ARGS`。

这有两个目的：

1. 避免长事务内重复使用相同 ID；
2. 减少提交阶段因 ID 生成冲突导致的整体失败概率。

虽然代码中也定义了 `uniqueName`，但 ID 不再像名字一样在线去重生成，而是走预分配队列。这样能更好地约束事务内空间有限的 ID 资源。

**Section sources**
- [lib/txn.js:17-21](../../../../../lib/txn.js#L17-L21)
- [lib/txn.js:79-95](../../../../../lib/txn.js#L79-L95)
- [lib/txn.js:264-290](../../../../../lib/txn.js#L264-L290)
- [lib/txn.js:217-235](../../../../../lib/txn.js#L217-L235)

## 与工具层和存储层的集成

### tools.js 的调度职责

`tools.js` 并不直接实现表格逻辑，而是负责：

- 声明每个工具的参数 schema；
- 定义输出 schema；
- 提供用户可见的文字 render 文本；
- 使用 `toolGuard` 统一错误包装；
- 通过 `txnAwareMutation` 和 `txnAwareRead` 将请求路由到事务或直接调用 app 操作。

对修改类工具来说：

1. 如果 args 中包含 `txn`，直接调用 `txnOp(key, txn, toolName, args)`；
2. 否则先执行 `assertNoOpenTransaction(key)`；
3. 最后调用对应的 `opSetCells` / `opClearRange` / `opCreateWorksheet` 等非事务工具。

对读取类工具来说：

1. 如果 args 中包含 `txn`，调用 `txnRead(key, txn, kind, args)`；
2. 否则先确认没有未提交事务；
3. 最后调用 app 层读取逻辑。

### assertNoOpenTransaction

这个函数防止绕过事务直接写入数据。当检测到存在有效且未提交的事务时，会抛出 `TXN_OPEN`，指出目标不明确，并要求使用者为修改类工具传入 `txn`，或先提交、回滚，或用新的 `beginTransaction` 替代旧事务。

对于已废弃事务，它会主动清理 `open`，避免挂死。

```mermaid
sequenceDiagram
    participant Tool as "工具执行器"
    participant Guard as "txnAwareMutation"
    participant Assert as "assertNoOpenTransaction"
    participant TxnApi as "txnOp/txnRead"
    participant App as "app.js op* 函数"

    Tool->>Guard: "set_cells({ txn, sheet_id, cells })"
    alt 携带 txn
        Guard->>TxnApi: "txnOp(key, txn, 'set_cells', args)"
    else 没有 txn
        Guard->>Assert: "assertNoOpenTransaction(key)"
        Assert-->>Guard: "允许直接写入"
        Guard->>App: "opSetCells(args)"
    end
```

**图表来源**
- [tools.js:201-240](../../../../../tools.js#L201-L240)
- [tools.js:241-250](../../../../../tools.js#L241-L250)
- [lib/txn.js:351-368](../../../../../lib/txn.js#L351-L368)

### 对 app.resolveSheet 的重现

`lib/app.js` 中的 `resolveSheet` 服务于普通工具调用；而 `lib/txn.js` 中的 `resolveSheet` 服务于事务内数据。两者实现高度相似，但目标不同：

| 组件 | 作用域 | 数据来源 |
|---|---|---|
| `app.resolveSheet` | 普通工具调用 | 实时 Store |
| `txn.resolveSheet` | 事务内操作 | `txn.data` 快照 |

二者共同点是：优先使用显式 `sheet_id`，其次当前活动表格，最后唯一表兜底；并且都强调不再猜测“最近更新”的表格。

**Section sources**
- [tools.js:201-250](../../../../../tools.js#L201-L250)
- [tools.js:560-800](../../../../../tools.js#L560-L800)
- [lib/app.js:18-47](../../../../../lib/app.js#L18-L47)
- [lib/txn.js:98-123](../../../../../lib/txn.js#L98-L123)

## 性能特征与可观测性

### 计算复杂度

- 列表类操作：遍历 `txn.data.sheets`，时间复杂度约 `O(n)`；
- 查找特定表格：`txn.data.sheets.find`，最坏 `O(n)`；
- 变更集合：`touched`、`created`、`deleted` 是 `Set`，查询和插入近似 `O(1)`；
- ID 池：`reserved.shift()` 最坏接近 `O(k)`，其中 `k=16`，视为常量；
- 批量执行：逐个操作执行，提交前总体是 `O(m)`，其中 `m` 为操作数量；
- 提交时触发表格校验和磁盘写盘，成本取决于 `store.commitStaged`。

### 资源占用

事务的主要内存开销来自：

1. `txn.data` 快照；
2. 三个 `Set`；
3. `reserved` 数组；
4. `open` Map 中的活跃事务；
5. 长事务期间累积的多步待提交变更。

ID 池大小固定为 16，意味着单个长事务最多预留 16 个表格 ID。

### opCount

`applyOp` 在每个实际处理器执行前递增 `txn.opCount`。它是事务内执行的第几个操作计数器，也常用于定位异常位置。提交失败后，事务 `aborted.index` 可能等于 `opCount`，代表提交动作本身失败。

### pending 标志

只要处于事务中，响应通常携带 `pending: true`。这对用户界面和 AI Agent 都是重要信号：结果还未落盘，仍需 commit 才能成为最终状态。

**Section sources**
- [lib/txn.js:300-360](../../../../../lib/txn.js#L300-L360)
- [lib/txn.js:406-453](../../../../../lib/txn.js#L406-L453)
- [tools.js:380-460](../../../../../tools.js#L380-L460)

## 故障场景与调试建议

| 场景 | 行为 | 建议排查方式 |
|---|---|---|
| `ops` 为空或超过 100 | 短事务立即抛出 `INVALID_ARGS` | 检查入参数组长度和是否存在空数组 |
| 操作对象缺少 `op` 或类型非法 | `applyOp` 报错 | 使用 `describeTransaction` 查看当前未完成操作 |
| 未知操作名 | 抛出 `INVALID_ARGS` | 对照内置操作集核对拼写 |
| 表格不存在 | 抛出 `SHEET_NOT_FOUND` | 先用 `list_sheets` 确认 |
| 多表环境下省略 `sheet_id` | 抛出 `SHEET_REQUIRED` | 明确传入 `sheet_id` |
| 提交发生版本冲突 | 抛出带冲突信息的错误 | 重新读取最新版本后重试 |
| 事务超时未提交 | `sweep` 清理后被 `TXN_NOT_FOUND` 保护 | 重新 `begin`，或使用较短 TTL |
| 直接绕过事务写入 | 抛出 `TXN_OPEN` | 在现有事务上下文中写入，或先提交 |
| 已在事务内又使用短批量 | 通常会因为开放事务被保护层拒绝 | 优先在一次 `apply_sheet_changes` 里写完 |
| 导入文件无可用表格 | 抛出导入失败相关错误 | 检查源文件格式和内容 |
| 删除非自身创建的表格 | 加入 `deleted` 而非忽略 | 提交后确保分享资源和活动状态同步清理 |

### 调试接口

- `describeTransaction(agentKey)`：返回当前打开事务的 id、aborted 信息、touched、created、deleted；
- `disposeTransactions()`：清理测试或应用中的开放事务；
- 测试结果会反复调用 `disposeTransactions`，避免测试之间残留事务。

**Section sources**
- [lib/txn.js:406-453](../../../../../lib/txn.js#L406-L453)
- [lib/txn.js:351-368](../../../../../lib/txn.js#L351-L368)
- [lib/txn.js:393-404](../../../../../lib/txn.js#L393-L404)
- [test/txn.test.mjs:17-27](../../../../../test/txn.test.mjs#L17-L27)

## 使用示例

### 示例一：复杂的多步骤表格修改

推荐用短事务完成以下流程：

1. 创建汇总工作表；
2. 在汇总表写入标题或公式；
3. 插入空白行；
4. 写入数据；
5. 如需移动内容，继续在一个 `apply_sheet_changes` 中调整；
6. 提交后检查结果中的 `outcomes` 和 `sheets.rev`。

关键点：

- 所有依赖步骤放在同一 `ops` 数组中；
- 任意一步失败，之前的写入不会留痕；
- 最终版本号只增加一次；
- 尽量避免拆成多次工具调用。

### 示例二：导入后格式化的批处理

典型流程是：

1. `begin_sheet_transaction` 开始长事务；
2. `import_spreadsheet_file` 或 `import_document_tables` 导入源数据；
3. `set_cells` 格式化标题、合并逻辑或追加指标；
4. 多次 `get_sheet_data` 读取中间结果校验；
5. 多次 `insert_rows` / `insert_columns` 调整结构；
6. `commit_sheet_transaction` 统一提交；
7. 任一失败后 `rollback_sheet_transaction`。

这里长事务的优势在于可以交叉读写：每次写入后都能从同一个 `txn` 中读到刚写入的暂存数据。

### 示例三：受保护的独立工具调用

对普通工具（不带 `txn`），系统假设每次调用是独立的原子操作。如果此时有未提交事务，调用会被拒绝，避免“部分人在事务中编辑、另一些人直接覆盖”的混乱。

**Section sources**
- [test/txn.test.mjs:78-124](../../../../../test/txn.test.mjs#L78-L124)
- [test/txn.test.mjs:126-170](../../../../../test/txn.test.mjs#L126-L170)
- [test/txn.test.mjs:172-210](../../../../../test/txn.test.mjs#L172-L210)
- [tools.js:100-150](../../../../../tools.js#L100-L150)
- [tools.js:560-800](../../../../../tools.js#L560-L800)

## 结论

`lib/txn.js` 用一套共享内核同时实现了短事务和长事务。短事务面向“已知依赖链的批处理”，长事务面向“多轮对话、多步决策”的场景。两者都建立在以下能力之上：

- `txn.data = store.snapshotData()` 提供内存级快照隔离；
- `touched` / `created` / `deleted` 精确定义提交范围；
- `baseRevs` 配合 `store.commitStaged` 提供乐观并发控制；
- `open` Map 管理跨调用事务；
- TTL + `sweep` 避免泄露长时间未提交的事务；
- ID 预分配池避免长事务内重复 ID；
- `assertNoOpenTransaction` 保护直写路径不被未提交事务污染。

实践建议如下：

- 若能一次性规划出依赖步骤，优先使用 `apply_sheet_changes`；
- 若需要在多次对话轮次中边读边改，使用 `begin_sheet_transaction`；
- 始终关注返回结果中的 `pending`、`rev` 和 `opIndex`；
- 遇到版本冲突或事务作废时，不要继续凭旧状态写入；
- 在生产环境中关注事务数量和 `opCount`，必要时结合业务指标监控长事务驻留时间。