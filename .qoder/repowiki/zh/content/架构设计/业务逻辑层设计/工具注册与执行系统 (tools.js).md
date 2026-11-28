# 工具注册与执行系统（tools.js）

<cite>
**本文引用的文件**   
- [tools.js](../../../../../../tools.js)
- [index.js](../../../../../../index.js)
- [lib/app.js](../../../../../../lib/app.js)
- [lib/txn.js](../../../../../../lib/txn.js)
- [lib/errors.js](../../../../../../lib/errors.js)
- [test/tools.test.mjs](../../../../../../test/tools.test.mjs)
</cite>

## 目录
1. [引言](#引言)
2. [项目结构与模块边界](#项目结构与模块边界)
3. [核心组件总览](#核心组件总览)
4. [架构总览](#架构总览)
5. [DSH 集成：命名空间、注入与上下文](#dsh-集成命名空间注入与上下文)
6. [参数验证 Schema 设计模式](#参数验证-schema-设计模式)
7. [工具函数分类与组织](#工具函数分类与组织)
8. [渲染器与响应格式化](#渲染器与响应格式化)
9. [关键装饰器深入分析](#关键装饰器深入分析)
10. [toolGuard 统一错误处理](#toolguard-统一错误处理)
11. [工具注册流程图与执行决策树](#工具注册流程图与执行决策树)
12. [依赖关系分析](#依赖关系分析)
13. [扩展指南：添加新工具的实现规范](#扩展指南添加新工具的实现规范)
14. [性能与一致性特征](#性能与一致性特征)
15. [故障排查要点](#故障排查要点)
16. [结论](#结论)

## 引言

本文件系统性地解析 DSH AI 表格插件中的“工具注册与执行子系统”。该子系统的核心职责是：

- 在 DSH 运行时中挂载一组表格读取、修改和导入工具。
- 为每个工具声明结构化参数与输出，使 LLM 能够根据 Schema 生成可校验的工具调用。
- 通过 `txnAwareMutation`、`txnAwareRead`、`toolGuard` 等装饰器，统一事务路由、agent 隔离和错误转换。
- 把底层数据操作抽象成纯函数式 `op*`，并通过事务或原子批量提交机制保证修改一致性。
- 通过统一渲染函数，将业务结果转换为 AI 可读的友好文本响应。

整体而言，这个系统实现了从“LLM 调用工具”到“安全写入表格数据”之间的可靠路径，并让 AI 模型能够理解成功、失败、版本冲突、事务作废等状态。

## 项目结构与模块边界

| 文件 | 角色 | 关键职责 |
|---|---|---|
| `tools.js` | AI 工具定义层 | 导出插件元信息、工具注册入口、Schema、渲染器、事务装饰器、工具表。 |
| `lib/app.js` | 应用服务层 | 提供配置、store 引用、`resolveSheet`、读写操作函数 `opListSheets`、`opSetCells` 等。 |
| `lib/txn.js` | 事务引擎 | 实现跨调用短长事务、快照、暂存、提交校验、回滚、`txnOp`、`txnRead`、`txnError`。 |
| `lib/errors.js` | 错误类型与状态 | 定义 STATE、`codedError`、`revConflict`、`notFound`。 |
| `index.js` | DSH Host 插件入口 | 暴露 web 静态页面和 API，加载插件基础设施，但不直接管理工具 Schema；工具由 `tools.js` 负责注册。 |
| `test/tools.test.mjs` | 工具行为测试 | 断言工具数量、提示词章节、上下文注入、常用增删改查和导入流程、Schema 约束。 |

```mermaid
graph TB
    tools_js["tools.js<br/>工具注册与装饰器"] --> lib_app_js["lib/app.js<br/>应用操作 op*"]
    tools_js --> lib_txn_js["lib/txn.js<br/>事务 txnOp/txnRead"]
    tools_js --> lib_errors_js["lib/errors.js<br/>STATE / codedError"]
    index_js["index.js<br/>DSH Host 插件入口"] --> tools_js
    test_tools_mjs["test/tools.test.mjs<br/>注册与执行测试"] --> tools_js
```

**图表来源**
- [tools.js:1-30](../../../../../../tools.js#L1-L30)
- [index.js:1-40](../../../../../../index.js#L1-L40)
- [lib/app.js:1-20](../../../../../../lib/app.js#L1-L20)
- [lib/txn.js:1-20](../../../../../../lib/txn.js#L1-L20)
- [lib/errors.js:1-10](../../../../../../lib/errors.js#L1-L10)
- [test/tools.test.mjs:1-20](../../../../../../test/tools.test.mjs#L1-L20)

**章节来源**
- [tools.js:1-60](../../../../../../tools.js#L1-L60)
- [index.js:1-60](../../../../../../index.js#L1-L60)
- [lib/app.js:1-60](../../../../../../lib/app.js#L1-L60)
- [lib/txn.js:1-40](../../../../../../lib/txn.js#L1-L40)
- [lib/errors.js:1-29](../../../../../../lib/errors.js#L1-L29)
- [test/tools.test.mjs:1-60](../../../../../../test/tools.test.mjs#L1-L60)

## 核心组件总览

| 组件 | 位置 | 说明 |
|---|---|---|
| `name`、`inject` | `tools.js` 顶部 | 插件名称 `ai-sheet-tools`，声明需要 DSH 注入的 `tools`、`systemPrompt`。 |
| `metaSchema` | `tools.js` | 基于通用元属性构造带 `sheet_id`、`txn`、`pending` 等字段的响应 Schema。 |
| `SHEET_PARAMS`、`TXN_PARAMS`、`CELLS_PARAM` | `tools.js` | 参数模板：表格选择、事务选择、单元格数组结构。 |
| `TOOL_DEFS` | `tools.js` 中后部 | 全部 19 个工具的定义集合，含名称、描述、输入 Schema、输出 Schema、渲染函数、执行函数。 |
| `toolGuard` | `tools.js` | 错误包装器，统一捕获异常并附加 `code`、`state`。 |
| `txnAwareMutation` | `tools.js` | 修改类工具的事务路由器：走 `txnOp` 或立即提交。 |
| `txnAwareRead` | `tools.js` | 读取类工具的事务路由器：读事务副本或真实存储。 |
| `begin_sheet_transaction`、`commit_sheet_transaction`、`rollback_sheet_transaction` | `tools.js` | 三个工具封装 `beginTransaction`、`commitTransaction`、`rollbackTransaction`。 |
| `apply_sheet_changes` | `tools.js` | 单调用内顺序执行多个操作的原子批量工具。 |
| `apply(ctx)` | `tools.js` | DSH 插件入口，完成工具注册、提示词章节注入、活跃上下文注入、清理函数返回。 |

**章节来源**
- [tools.js:1-60](../../../../../../tools.js#L1-L60)
- [tools.js:200-220](../../../../../../tools.js#L200-L220)
- [test/tools.test.mjs:40-85](../../../../../../test/tools.test.mjs#L40-L85)

## 架构总览

下图展示一次典型从 LLM 到表格数据写操作的完整路径：

```mermaid
sequenceDiagram
    participant LLM as "AI 语言模型"
    participant DSH as "DSH 工具执行层"
    participant Tool as "工具定义 execute"
    participant Guard as "toolGuard"
    participant TxnDeco as "txnAwareMutation"
    participant TxnEngine as "lib/txn.js"
    participant AppOps as "lib/app.js op*"
    participant Store as "SheetStore / 持久化"

    LLM->>DSH: 调用 set_cells(cells, txn?)
    DSH->>Tool: 取出已注册工具的 execute
    Tool->>Guard: 进入 error try/catch
    Guard->>TxnDeco: 传入工具名与即时执行函数
    TxnDeco->>TxnDeco: 计算 agentKey(exec.agent.id)
    alt 参数中包含 txn
        TxnDeco->>TxnEngine: txnOp(key, txnId, toolName, args)
        TxnEngine-->>Tool: 返回事务暂存的元数据和结果
    else 没有 txn
        TxnDeco->>TxnDeco: 校验当前 agentKey 没有未提交事务
        TxnDeco->>AppOps: 调用 opSetCells(args)
        AppOps->>Store: 替换数据并激活工作表
        Store-->>Tool: 返回 sheet_meta + written/cleared
        Tool-->>Guard: 正常返回值
    end
    Guard-->>DSH: 成功返回值
    DSH-->>LLM: 渲染后的文本响应
```

**图表来源**
- [tools.js:160-220](../../../../../../tools.js#L160-L220)
- [tools.js:260-320](../../../../../../tools.js#L260-L320)
- [lib/app.js:120-180](../../../../../../lib/app.js#L120-L180)
- [lib/txn.js:1-40](../../../../../../lib/txn.js#L1-L40)

## DSH 集成：命名空间、注入与上下文

### 插件命名空间与注入

`tools.js` 顶层导出插件元信息：

- `name = 'ai-sheet-tools'`
- `inject = ['tools', 'systemPrompt']`

这说明该插件不直接实现 HTTP 服务器或 Web 资源服务，而是作为 DSH 的一个能力插件，在宿主环境被加载时获得：

- `ctx.tools`：用于注册工具。
- `ctx.systemPrompt`：用于注入面向 AI 的规则章节和上下文。

这种解耦方式使得 UI 与 Host 可以在 `index.js` 中管理静态文件和 API，而工具语义由 `tools.js` 统一管理。

**章节来源**
- [tools.js:1-12](../../../../../../tools.js#L1-L12)
- [index.js:1-25](../../../../../../index.js#L1-L25)

### `apply` 注册的工具数量和上下文

测试断言了 `apply(ctx)` 的行为：

- 注册工具数量为 19。
- 注入一个提示词章节，名称为 `tool:ai-sheet`。
- 注入一个名为 `ai-sheet:active` 的上下文，其文本是可调用函数，反映当前表格活动状态。
- 返回 `dispose` 清理函数，便于销毁工具注册。

这构成 DSH 对工具的生命周期契约：注册后可在后续工具调用中被调用，且能通过 system prompt 影响 LLM 的调度策略。

**章节来源**
- [test/tools.test.mjs:40-85](../../../../../../test/tools.test.mjs#L40-L85)

## 参数验证 Schema 设计模式

### 公共元 Schema：`metaSchema`

`metaSchema` 基于 `META_PROPS` 构造对象型 Schema，包含：

- `sheet_id`：整数，表格 ID。
- `sheet_name`：字符串，表格名称。
- `updated_at`：更新时间。
- `rev`：版本号，用于乐观并发控制。
- `txn`：仅在事务内出现的字符串。
- `pending`：布尔值，表示改动仍在事务中未提交。

它支持额外字段合并和必填项追加，广泛用于所有涉及表格数据的输出 Schema。

### 三类核心参数模板

| 模板 | 含义 | 常见用途 |
|---|---|---|
| `SHEET_PARAMS` | 指定目标表格和目标工作表 | `set_cells`、`get_sheet_data`、`create_worksheet` 等。 |
| `TXN_PARAMS` | 事务标识 `txn` 和可选 `expect_rev` | 所有修改类工具和导入类工具都可带上。 |
| `CELLS_PARAM` | 单元格数组，每个元素含 `addr` 和 `value` | `set_cells` 的主要输入。 |

这些模板保持参数命名一致，避免不同工具出现歧义的字段名。

### 不可扩展属性策略

大多数工具使用 `additionalProperties: false`，配合测试中的最小化 JSON Schema 校验器，可以确保：

- LLM 生成的返回值不会携带多余字段而被框架拒绝。
- 输入参数也不会泄漏未声明字段。
- AI 调用的输出稳定、可预测，便于下游逻辑解析。

**章节来源**
- [tools.js:12-70](../../../../../../tools.js#L12-L70)
- [tools.js:260-340](../../../../../../tools.js#L260-L340)
- [test/tools.test.mjs:40-90](../../../../../../test/tools.test.mjs#L40-L90)

## 工具函数分类与组织

### 读取类工具

读取类工具包括：

- `list_sheets`
- `list_worksheets`
- `get_sheet_data`

它们都使用 `txnAwareRead(kind, immediate)` 包裹 `lib/app.js` 中的 `opListSheets`、`opListWorksheets`、`opReadCells`。

共同特点：

- 如果参数中包含 `txn`，则从对应事务的快照副本读取。
- 如果没有 `txn`，则要求当前 agentKey 没有打开的事务，避免在不应该写的时候误判上下文。
- 读取类操作通常不会改变持久化数据，除非在事务内部读到的是事务副本。

### 修改类工具

修改类工具包括：

- `set_cells`
- `clear_range`
- `create_sheet`
- `delete_sheet`
- `create_worksheet`
- `delete_worksheet`
- `insert_rows`
- `delete_rows`
- `insert_columns`
- `delete_columns`

它们都使用 `txnAwareMutation(name, immediate)` 包裹对应 `op*` 函数。

共同特点：

- 如果传入 `txn`，修改进入事务暂存区；提交后才永久生效。
- 如果没有 `txn`，必须确保当前 agentKey 上没有其他待提交事务，然后直接调用 `immediate` 进行原子写入。
- 修改类输出的 `pending` 字段表明是否仍处于事务阶段。

### 导入类工具

- `import_spreadsheet_file`
- `import_document_tables`

这类工具属于外部数据读取并创建新表格的过程，但它们会修改全局 store（新建表格），因此也包装为事务感知的修改路径。

### 批量与事务控制工具

- `apply_sheet_changes`：同一次工具调用中按顺序执行多个操作，任意失败整批回滚。
- `begin_sheet_transaction`：创建跨多次工具调用的事务。
- `commit_sheet_transaction`：提交事务，并在提交时对目标表格 rev 做乐观冲突检测。
- `rollback_sheet_transaction`：放弃事务，恢复起点状态。

**章节来源**
- [tools.js:250-700](../../../../../../tools.js#L250-L700)
- [lib/app.js:100-200](../../../../../../lib/app.js#L100-L200)

## 渲染器与响应格式化

`ok(text)` 是统一的响应格式工厂，它返回一个数组结构 `[{"type": "text", "text"}]`。这种结构适合被 DSH 工具执行层转换为模型可读的消息内容。

渲染函数的主要职责是把业务数据变成人类可读的总结文本，同时标注事务相关状态：

| 渲染函数 | 输入结构 | 输出重点 |
|---|---|---|
| `renderListSheets` | sheets、active、pending | 列出表格、是否当前打开、是否处于事务暂存。 |
| `renderSheetData` | worksheet、range、cells、total、returned、truncated | 单元格摘要和范围截断提示。 |
| `renderImportSpreadsheet` | sheet_meta、worksheets、source_path、truncated | Excel 导入结果及原文件路径。 |
| `renderImportDocument` | detected_tables、tables、source_path、truncated | 文档表格识别与预览信息。 |
| `renderBatch` | applied、outcomes、sheets | 批量操作摘要。 |
| `renderBeginTxn` | txn_id、expires_at、replaced_previous、sheet_meta | 事务开启提示，提醒下一步 commit。 |
| `renderCommitTxn` | txn_id、committed/sheets | 提交成功后列出变更的表格及其新版本。 |

所有渲染函数遵循同一规则：优先说明数据主体，再补充 `pending`、`truncated` 等辅助标记，以便模型判断是否需要调整后续调用。

**章节来源**
- [tools.js:70-160](../../../../../../tools.js#L70-L160)

## 关键装饰器深入分析

### `toolGuard`：错误统一处理器

`toolGuard` 是一个高阶函数，包装任一 async 工具函数：

```mermaid
flowchart TD
    Start(["进入 toolGuard"]) --> Try["try 调用原始函数"]
    Try --> Success{"调用成功？"}
    Success -->|是| ReturnValue["返回函数返回值"]
    Success -->|否| Catch["catch 异常"]
    Catch --> ExtractCode["提取 error.code 或默认 AI_SHEET_ERROR"]
    ExtractCode --> ExtractState["提取 error.state 或 STATE.UNCHANGED"]
    ExtractState --> BuildMessage["拼接 base message + state + code"]
    BuildMessage --> ReThrow["重新抛出附加 code 的新 Error"]
    ReturnValue --> End(["退出"])
    ReThrow --> End
```

**图表来源**
- [tools.js:140-160](../../../../../../tools.js#L140-L160)
- [lib/errors.js:1-20](../../../../../../lib/errors.js#L1-L20)

关键语义：

- 正常返回值原样透传，不做拦截。
- 异常会被重写为带 `code` 的消息对象，`state` 默认来自 `STATE.UNCHANGED`。
- 这保证了下游 AI 框架能够通过 `code` 和消息内容判断本次调用是否影响了数据状态。

### `txnAwareMutation`：修改类事务路由

`txnAwareMutation(toolName, immediate)` 的决策流程如下：

```mermaid
flowchart TD
    Entry(["modify 工具执行入口"]) --> Key["agentKeyOf(exec)"]
    Key --> HasTxn{"args.txn 是否存在？"}
    HasTxn -->|是| TxnOp["调用 txnOp(key, args.txn, toolName, args)"]
    TxnOp --> WaitTxn["返回事务暂存结果 pending=true"]
    HasTxn -->|否| CheckOpen["assertNoOpenTransaction(key)"]
    CheckOpen --> Immediate["调用 immediate(args) 立即提交"]
    Immediate --> Persist["lib/app.js op* 写入持久化"]
    Persist --> Done(["返回 sheet_meta + 修改统计"])
    WaitTxn --> Done
```

**图表来源**
- [tools.js:150-190](../../../../../../tools.js#L150-L190)
- [lib/txn.js:1-60](../../../../../../lib/txn.js#L1-L60)

重要特性：

- 通过 `exec.agent.id` 派生 `agentKey`，默认为 `'global'`。
- 同一个 agentKey 下只允许一个“打开的事务”。
- 已有事务存在时，不允许直接提交非事务写入，防止混用短期原子提交和长期事务。

### `txnAwareRead`：读取类事务分支

`txnAwareRead(kind, immediate)` 的决策流程如下：

```mermaid
flowchart TD
    REntry(["read 工具执行入口"]) --> RKey["agentKeyOf(exec)"]
    RKey --> RHasTxn{"args.txn 是否存在？"}
    RHasTxn -->|是| ReadTxn["调用 txnRead(key, args.txn, kind, args)"]
    ReadTxn --> FromSnapshot["从事务快照读取副本"]
    FromSnapshot --> RDone(["返回包含 txn/pending 的结果"])
    RHasTxn -->|否| RAbsent["assertNoOpenTransaction(key)"]
    RAbsent --> ReadLive["调用 immediate(args) 读取真实数据"]
    ReadLive --> RDone
```

**图表来源**
- [tools.js:201-210](../../../../../../tools.js#L201-L210)
- [lib/txn.js:80-140](../../../../../../lib/txn.js#L80-L140)

关键点：

- 读取类工具也可以看到自己刚写入的暂存数据，这是事务会话可见性的体现。
- 当没有事务时，读取类工具同样要求当前 agentKey 没有未提交事务，保持 agent 级别的一致性。

### agentKey 与 agent 隔离

`agentKeyOf` 从执行上下文提取 `exec.agent.id`：

- 如果 agent 缺失或无法解析，则回退到 `'global'`。
- 否则把 agent id 转为字符串。
- 事务表和事务访问都以 agentKey 为键，从而隔离不同 AI Agent 的工作流。

这非常重要，因为同一进程中可能有多个 AI 调用源共享同一个 Node.js 进程内存，事务不能相互覆盖或误读。

**章节来源**
- [tools.js:140-210](../../../../../../tools.js#L140-L210)
- [lib/txn.js:1-30](../../../../../../lib/txn.js#L1-L30)

## toolGuard 的统一错误处理模式

错误体系由 `lib/errors.js` 统一提供：

| 错误工具 | 作用 |
|---|---|
| `codedError(code, message, extra)` | 创建一个带 `code` 的 Error，并把 extra 合并进去。 |
| `revConflict(expected, current, sheetId)` | 产生乐观并发冲突错误，附带 status、expectedRev、currentRev、sheetId。 |
| `notFound(what, extra)` | 产生 NOT_FOUND 错误。 |
| `STATE` | 枚举不变态、事务作废、批量回滚等语义状态。 |

`toolGuard` 的典型处理路径：

1. 捕获 `tool` 抛出的任何异常。
2. 提取 `error.code`，默认值为 `'AI_SHEET_ERROR'`。
3. 提取 `error.state`，默认值为 `STATE.UNCHANGED`。
4. 拼接基础消息，例如：“原始错误信息（状态：xxx；code=xxx）”。
5. 重新抛出一个包含 `code` 的新 Error，方便上层框架统一展示或重试逻辑。

对于 LLM 用户来说，这种模式的优势是：

- 模型不需要猜测失败原因。
- 模型可以从 `state` 判断是否应重新读取数据。
- `REV_CONFLICT` 可以让模型知道某个表格已被外部更新。
- `TXN_ABORTED` 让模型知道事务链断裂，需要重新开始。

**章节来源**
- [tools.js:140-170](../../../../../../tools.js#L140-L170)
- [lib/errors.js:1-29](../../../../../../lib/errors.js#L1-L29)

## 工具注册流程图与执行决策树

### 注册流程

```mermaid
flowchart TD
    A["DSH 加载插件"] --> B["index.js 引入并运行 apply(ctx)"]
    B --> C["遍历 TOOL_DEFS 每个工具"]
    C --> D["ctx.tools.register({ name, description, parameters, output, execute })"]
    C --> E["ctx.systemPrompt.section('tool:ai-sheet') 注入规则"]
    C --> F["ctx.systemPrompt.context('ai-sheet:active') 注入活跃表格上下文"]
    F --> G["context.text() 为闭包，动态读取当前活动表格状态"]
```

**图表来源**
- [index.js:240-310](../../../../../../index.js#L240-L310)
- [tools.js:1-20](../../../../../../tools.js#L1-L20)
- [tools.js:250-270](../../../../../../tools.js#L250-L270)
- [test/tools.test.mjs:60-95](../../../../../../test/tools.test.mjs#L60-L95)

**章节来源**
- [tools.js:240-280](../../../../../../tools.js#L240-L280)
- [index.js:240-320](../../../../../../index.js#L240-L320)
- [test/tools.test.mjs:60-100](../../../../../../test/tools.test.mjs#L60-L100)

### 执行决策树

```mermaid
flowchart TD
    Start(["LLM 调用工具"]) --> CheckTxn{"参数中是否包含 txn？"}
    CheckTxn -->|是| IsModify{"该工具是否为修改类？"}
    IsModify -->|是| TxnOpNode["txnOp(agentKey, txn, toolName, args)"]
    TxnOpNode --> Staged["写入事务暂存，返回 pending=true"]
    IsModify -->|否| TxnReadNode["txnRead(agentKey, txn, kind, args)"]
    TxnReadNode --> ReadStaged["从事务快照读取数据"]
    CheckTxn -->|否| AgentTxnCheck{"当前 agent 是否有未提交事务？"}
    AgentTxnCheck -->|有| ConflictErr["返回 TXN_OPEN 或相关错误"]
    AgentTxnCheck -->|无| Classify{"读取类还是修改类？"}
    Classify -->|读取类| DirectRead["直接调用 op* 读取真实数据"]
    Classify -->|修改类| DirectWrite["调用 op* 原子写入"]
```

**图表来源**
- [tools.js:150-210](../../../../../../tools.js#L150-L210)
- [lib/txn.js:1-80](../../../../../../lib/txn.js#L1-L80)

## 依赖关系分析

`tools.js` 对外暴露两个核心接口：

- `name`：DSH 插件名称。
- `inject`：依赖注入列表。
- `apply`：注册工具、注入提示词和上下文。

其对内部模块的依赖：

| 依赖模块 | 被用于 |
|---|---|
| `./lib/app.js` | `opListSheets`、`opSetCells`、`opClearRange`、`opCreateWorksheet`、`opDeleteWorksheet`、`opInsertRows`、`opDeleteRows`、`opInsertColumns`、`opDeleteColumns`、`opCreateSheet`、`opDeleteSheet`、`opImportSpreadsheet`、`opImportDocumentTables`、`getStore`。 |
| `./lib/txn.js` | `applySheetBatch`、`beginTransaction`、`commitTransaction`、`rollbackTransaction`、`txnOp`、`txnRead`、`assertNoOpenTransaction`、`disposeTransactions`。 |
| `./lib/errors.js` | `STATE` 常量。 |

此外，工具定义中的 `execute` 始终通过 `toolGuard` 包装，形成一致的异常边界。

```mermaid
graph LR
    tools["tools.js"] --> app["lib/app.js"]
    tools --> txn["lib/txn.js"]
    tools --> errors["lib/errors.js"]
```

**图表来源**
- [tools.js:1-30](../../../../../../tools.js#L1-L30)
- [tools.js:200-220](../../../../../../tools.js#L200-L220)
- [tools.js:250-780](../../../../../../tools.js#L250-L780)

**章节来源**
- [tools.js:1-30](../../../../../../tools.js#L1-L30)
- [tools.js:200-220](../../../../../../tools.js#L200-L220)
- [tools.js:700-880](../../../../../../tools.js#L700-L880)

## 扩展指南：添加新工具的实现规范

### 步骤一：在 `lib/app.js` 中实现 `op*` 函数

新增的工具应遵循以下原则：

- 如果是纯读取，命名为 `opXxx(...)`，返回 sheet meta 与业务数据。
- 如果是修改，返回 sheet meta 和业务统计，最终通过 `commit(sheet, result, extra, expect_rev)` 写入 store。
- 参数解析尽量保持简洁，sheet 解析交给 `resolveSheet`，工作表解析交给 `effectiveWorksheet`。
- 对非法参数使用 `codedError('INVALID_ARGS', message)`。
- 如果可能触发乐观并发冲突，使用 `revConflict(expected, current, sheetId)`。

参考现有修改类的写法：

- `opSetCells`
- `opClearRange`
- `opInsertRows`
- `opDeleteColumns`

参考现有读取类的写法：

- `opListSheets`
- `opReadCells`

**章节来源**
- [lib/app.js:90-200](../../../../../../lib/app.js#L90-L200)

### 步骤二：在 `tools.js` 中添加工具定义

将新工具加入 `TOOL_DEFS`，至少包含：

| 字段 | 要求 |
|---|---|
| `name` | 唯一英文工具名。 |
| `description` | 面向 AI 的可执行说明。 |
| `parameters` | 基于 `SHEET_PARAMS`、`TXN_PARAMS`、`CELLS_PARAM` 组合的 JSON Schema。 |
| `output.schema` | 稳定的数据结构，建议使用 `metaSchema` 复用 `sheet_id`、`txn`、`pending` 等元字段。 |
| `output.render` | 返回 `ok(text)`。 |
| `execute` | 使用 `toolGuard` 包裹，并用 `txnAwareRead` 或 `txnAwareMutation` 包裹底层 `op*`。 |

新增的 read 工具示例结构：

- `execute: toolGuard(txnAwareRead('kind_name', (args) => opXxx(args)))`

新增的 write 工具示例结构：

- `execute: toolGuard(txnAwareMutation('op_xxx', (args) => opXxx(args)))`

### 步骤三：保持 Schema 与 render 一致

- 如果输出中有新字段，必须在 schema 和 render 函数中保持一致表达。
- 如果字段可能不存在，render 要提供默认空值。
- 所有返回对象必须满足 `additionalProperties: false`，避免 AI 生成多余字段。

### 步骤四：添加测试断言

测试应覆盖：

- 工具能被注册。
- 工具的执行结果符合 `output.schema`。
- 在有无 `txn` 的情况下行为一致。
- 错误路径能够产生带 `code` 的异常。

**章节来源**
- [tools.js:250-780](../../../../../../tools.js#L250-L780)
- [test/tools.test.mjs:60-150](../../../../../../test/tools.test.mjs#L60-L150)

## 性能与一致性特征

| 维度 | 设计选择 | 影响 |
|---|---|---|
| 事务隔离 | 使用 `agentKey` 隔离不同 agent 的事务 | 多 AI 请求互不干扰。 |
| 短事务 | `apply_sheet_changes` 在一次工具调用里顺序执行多个操作 | 减少多次网络往返，降低忘记 commit 的风险。 |
| 长事务 | `begin/commit/rollback` | 支持跨多次工具调用的复杂工作流。 |
| 乐观并发 | `expect_rev` 和 store 中 `baseRev` | 防止网页或其他进程覆盖未察知的更新。 |
| 原子提交 | 提交时重新校验 rev 后一次性写盘 | 避免半写状态。 |
| 超时清理 | 事务 idle 超时后被 sweep | 防止长时间未使用的代理占用内存。 |
| 单次写入原子性 | 每个 `op*` 都通过 `commit` 一次替换 sheet 数据 | 避免中间状态被观察。 |

**章节来源**
- [lib/txn.js:1-60](../../../../../../lib/txn.js#L1-L60)
- [lib/app.js:40-100](../../../../../../lib/app.js#L40-L100)
- [tools.js:520-700](../../../../../../tools.js#L520-L700)

## 故障排查要点

### 常见问题

| 现象 | 可能原因 | 处理方式 |
|---|---|---|
| 修改类工具提示存在未提交事务 | agent 已经开启 `begin_sheet_transaction`，但直接调用了不带 `txn` 的修改工具 | 继续在该事务中使用 `txn` 参数，或使用 `rollback_sheet_transaction` 清理后重来。 |
| 工具报错 `TXN_OPEN` | 在同一 agentKey 下既有长事务又试图立即提交 | 优先使用带有 `txn` 的路径。 |
| 提交失败并出现版本冲突 | 提交前目标表格的 rev 变化 | 读取最新版本后再重新规划修改。 |
| LLM 报告乱码或异常信息 | 底层的 `error.message` 没有被规范化 | 检查是否使用 `codedError` 抛出结构化异常。 |
| 读取不到刚写入的数据 | 没有在同一个事务中读取 | 使用相同的 `txn` 参数读取。 |
| 渲染结果中出现多余字段 | 自定义返回对象超出 schema 定义 | 移除未声明字段。 |
| 测试报 `additionalProperties is not allowed` | `ok()` 返回的对象包含了未在 `output.schema` 中声明的属性 | 收缩输出结构。 |

### 推荐调试方法

1. 确认工具是否正常注册：检查 `definitions.length` 或调用 `apply` 后是否能找到对应 name 的工具。
2. 使用 `list_sheets` 和 `get_sheet_data` 观察当前 store 状态。
3. 对复杂修改先使用 `apply_sheet_changes` 分组提交，减少中间状态出错概率。
4. 对复杂多步流程使用 `begin_sheet_transaction`，并在最后明确 commit 或 rollback。
5. 检查所有错误是否包含 `code`，并优先使用 `lib/errors.js` 的错误构造函数。

**章节来源**
- [test/tools.test.mjs:60-150](../../../../../../test/tools.test.mjs#L60-L150)
- [lib/errors.js:1-29](../../../../../../lib/errors.js#L1-L29)
- [tools.js:140-220](../../../../../../tools.js#L140-L220)

## 结论

`tools.js` 构建了一个以“Schema + 装饰器 + 渲染”为核心的工具执行骨架：

- 参数和输出均通过 JSON Schema 定义，既约束 AI 的输入，也保证返回值的稳定性。
- 读取类和修改类工具分别由 `txnAwareRead`、`txnAwareMutation` 决定走向事务快照还是真实数据。
- 所有工具统一经过 `toolGuard`，将异常转化为包含 `code` 和 `state` 的结构化响应，让 AI 模型具备推理错误的能力。
- 事务子系统与数据操作完全分离，使短事务批量提交和长事务跨调用协同成为可能。
- 通过 `metaSchema` 和 `ok` 渲染函数，扩展新工具时可以直接复用一致的模式。

这套设计的关键价值是：**把 AI 的工具调用从“容易出错的黑盒”变成“可解释、可重试、可原子化的白盒工作流”**。对于需要稳定操作电子表格的 AI Agent 来说，这是一个兼具安全性、可读性和可扩展性的核心基础。