# 结构化错误码 + HTTP 状态映射的错误处理体系

## 1. 采用的系统/模式

- **单一错误构造器**：`lib/errors.js` 导出 `codedError(code, message, extra)`，所有业务异常都通过它创建。错误对象是原生 `Error`，额外挂载 `code` 字符串（如 `REV_CONFLICT`、`NOT_FOUND`、`INVALID_ARGS`）以及任意扩展字段。
- **HTTP 层透传**：根路由 `/api/ai-sheet/*` 的统一 catch（见 `index.js` 的 API handler）把带 `.status` 的数字属性直接转为 HTTP 响应码；同时根据是否存在 `.code` / `.currentRev` 自动附加到 JSON payload，使下游 AI 工具能判断调用是否变更了数据。
- **乐观并发控制**：基于 `store.revision()` 返回的 `rev` 版本号，写入路径统一接受 `expect_rev` / `baseRev` 参数，版本不匹配时抛出 `revConflict` 得到 `409 Conflict`。
- **事务级不变量**：`lib/txn.js` 包裹每次写操作，失败时在 catch 中通过 `STATE.UNCHANGED` / `TXN_ABORTED` / `ROLLED_BACK` 三个哨兵值包装 `codedError`，保证“任何修改类操作失败时状态未变”的承诺（该约定在 `errors.js` 顶部注释中明确声明）。
- **i18n 语义化消息**：`errors.js` 中的 `STATE` 常量使用中文文案，供模型输出可读的状态说明。

## 2. 关键文件与包

| 文件 | 职责 |
|---|---|
| `lib/errors.js` | 定义 `codedError`、`revConflict(expected, current, sheetId)`、`notFound(what)` 三种工厂，以及 `STATE.{UNCHANGED,TXN_ABORTED,ROLLED_BACK}` 三个不可变字符串哨兵 |
| `lib/app.js` | 高层工具函数（`opSetCells`、`opClearRange`、`opInsertRows` 等）统一使用 `resolveSheet` 校验 sheet，并用 `commit(sheet, result, extra, expect_rev)` 提交，内部对 column index 等参数做 `try/catch` → `codedError('INVALID_ARGS', ...)` 转换 |
| `lib/store.js` | 持久层：`replaceData` / `updateSheet` 等方法中对缺失 sheet 抛 `SHEET_NOT_FOUND`、并发写抛 `revConflict(baseRev, ...)`, 数据格式抛 `INVALID_ARGS` |
| `lib/txn.js` | 事务封装：外层 try/catch 捕获领域异常后统一 `throw codedError(code, message, { status, state, txnId })`，并显式重抛已知 code (`TXN_FAILED`/`TXN_CONFLICT`) |
| `index.js` | 两个 catch 点——静态资源路由和 API 路由——负责把 error.status 转成 HTTP 码，并把 `.code` / `.currentRev` 注入 JSON；纯 `new Error` 则默认走 `400 Bad Request`（5xx 分支才记 warn 日志） |
| `lib/sheet.js`、`lib/import/*.js` | 底层库用裸 `new Error(...)` 表达参数校验失败与文件格式问题，由上层 `app.js` 或 `store.js` 再次包装为 `codedError('INVALID_ARGS', ...)` |

## 3. 架构与约定

- **错误来源分层**：
  - 核心领域逻辑（`sheet.js`、`import/*.js`）抛原始 `Error`，描述“发生了什么”。
  - 对外边界（`app.js` 的工具调用入口、`store.js` 的持久 API）统一把领域 `Error` 包装为 `codedError`，补充 HTTP 语义和分类 code。
  - HTTP 网关（`index.js`）只依赖 `error.status`，不做业务判断，实现解耦。
- **写入操作的统一提交流程**：所有写类 op（`setCells`、`clearRange`、`createWorksheet`、`insertRows`、`deleteColumns` …）遵循固定三步：`ops.*` 计算结果 → `commit(sheet, result, meta, expect_rev)` → store 以 `baseRev` 原子替换数据。`commit` 本身不会抛业务异常，而是把 store 返回值转为 `{sheet_id, rev, worksheet}` 等元数据。
- **冲突区分**：代码中区分三类冲突码——`REV_CONFLICT`（版本号不匹配，用于单表写）、`TXN_CONFLICT`（多表提交时发现已删除或 id 重复）、`PERSIST_FAILED`（落盘 I/O 失败），对应 `409`、`409`、`500`，以便调用方采取不同重试策略。
- **状态标志**：失败响应中的 `state` 字段取值为三选一字符串常量，配合 `message` 让模型能回答「这次调用到底改没改数据」。

## 4. 观察到的约束与规则

- 所有业务异常都应通过 `codedError` 构造并带上可识别的 `code` 字符串；HTTP 网关依赖该字段来向 AI 客户端传播（见 `index.js` 里 `payload.code = error.code`）。
- 携带 HTTP 语义的错误必须把数字状态挂到 `error.status`（如 `revConflict` 返回 `status: 409`、`notFound` 返回 `status: 404`、`index.js` 中请求体解析失败挂 `status: 413` 和 `400`）。未挂 `status` 的异常将降级为 `400`。
- 任何修改类操作失败时必须保持状态不变；`errors.js` 顶部的注释将此作为强制契约声明，并由 `txn.js` 中 `state: STATE.UNCHANGED` 的断言式写法落实。
- 写操作支持可选的 `expect_rev` / `baseRev` 乐观锁：传入后，store 比较当前 `sheet.rev` 再决定覆盖，否则抛 `revConflict`，避免覆盖 AI 与浏览器标签页之间的并发写。
- 公开 API 的参数校验（行号 `< 1`、列名非字母、cells 为空、workbook 无工作表等）统一以 `codedError('INVALID_ARGS', message)` 形式抛出，而非裸 `Error`，以便客户端区分“参数非法”与“领域冲突”。
- 仅用于内部调试的内部路径（`index.js` 中 `opDeleteSheet` 缺少 sheet_id、`app.js` 中 `opImportSpreadsheet` 导入空结果）仍抛裸 `new Error`；这些不会被 AI 工具层触发，属于辅助 API 的防御性写法。