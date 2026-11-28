# 持久化存储层（lib/store.js）

<cite>
**本文引用的文件**
- [lib/store.js](../../../../../lib/store.js)
- [lib/errors.js](../../../../../lib/errors.js)
- [index.js](../../../../../index.js)
- [package.json](../../../../../package.json)
</cite>

## 目录
1. [引言](#引言)
2. [项目结构](#项目结构)
3. [核心组件](#核心组件)
4. [架构总览](#架构总览)
5. [关键组件分析](#关键组件分析)
6. [依赖关系分析](#依赖关系分析)
7. [性能与一致性特征](#性能与一致性特征)
8. [故障排除指南](#故障排除指南)
9. [结论](#结论)

## 引言
本文件是对本地持久化存储实现 `lib/store.js` 的深入技术文档，聚焦于 ACID 语义在单一机器文件系统上的实现方式。该系统使用两个 JSON 文件作为主要状态：`store.json` 保存工作簿与共享配置，`settings.json` 保存公开访问地址等设置。其 ACID 保障包括：原子性副本写入、持久性的临时文件加 fsync + rename 流程与 `.bak` 备份恢复、通过 Promise 队列串行化实现隔离性，以及基于表格 `rev` 版本的乐观并发一致性检查；同时，Store 初始化时对损坏的主数据文件提供 `.bak` 回退机制，并对 `publicUrl` 做严格的 URL 规范化校验。

## 项目结构
从仓库角度看，持久化逻辑集中在服务器侧库文件中，HTTP API 和静态页面资源位于同级或子目录中：

```mermaid
graph TB
    App["入口应用<br/>index.js"] --> Store["本地存储类<br/>lib/store.js"]
    App --> Errors["统一错误工具<br/>lib/errors.js"]
    Store --> SheetMod["电子表格构建/转换工具<br/>lib/sheet.js"]
    Store --> Errors
    Store --> Fs["Node.js 文件系统"]
```

上述图中：
- `index.js` 负责加载服务插件、读取 `webServer.getOrigin()` 计算默认公开路径，并从 `store` 暴露初始状态给 Web 前端。
- `lib/store.js` 是唯一直接与 `fs` 打交道的持久化模块。
- `lib/errors.js` 提供统一的带 code 的错误对象及版本冲突工厂方法。
- `lib/sheet.js` 被用于将内存表单数据转换为存储格式，并参与工作簿元数据构造。

**图示来源**
- [index.js:10-30](../../../../../index.js#L10-L30)
- [lib/store.js:1-12](../../../../../lib/store.js#L1-L12)

**章节来源**
- [index.js:1-60](../../../../../index.js#L1-L60)
- [lib/store.js:1-12](../../../../../lib/store.js#L1-L12)

## 核心组件
`SheetStore` 是持久化层的唯一对外类，它维护以下主要状态与方法族：

| 类别 | 成员 | 职责 |
|---|---|---|
| 文件路径 | `dataDir`、`file`、`settingsFile` | 管理数据目录、主数据文件、设置文件的实际路径 |
| 内存状态 | `data`、`settings`、`queue` | 当前数据草稿、设置字典、串行写任务链 |
| 初始化 | `init()` | 创建目录、加载 `store.json` / `settings.json`，并在主文件损坏时尝试 `.bak` 回退 |
| 通用写入 | `#writeJson()` | 临时文件、fsync、可选 `.bak` 备份、rename 三步提交 |
| 原子写入 | `mutate()` | 深拷贝内存草稿、调用修改函数、成功持久化后替换 `this.data` |
| 设置保存 | `saveSettings()` | 校验并保存 `publicUrl` |
| 工作表 CRUD | `createSheet()`、`updateSheet()`、`replaceData()`、`deleteSheet()` | 基础增删改 |
| 事务提交 | `commitStaged()` | 批量提交预构建的工作簿，集中校验 baseRev 并整体拒绝 |
| 活动工作表 | `setActive()`、`clearActive()` | 记录当前打开的工作簿与工作表 |
| 分享 | `share()`、`unshare()`、`getShared()`、`saveCopy()` | 生成 token、删除分享、复制分享为工作簿 |
| 只读视图 | `sheetById()`、`listSheets()`、`activeSummary()`、`revision()`、`publicState()` | 安全导出数据供接口使用 |

**章节来源**
- [lib/store.js:34-118](../../../../../lib/store.js#L34-L118)
- [lib/store.js:149-245](../../../../../lib/store.js#L149-L245)
- [lib/store.js:265-445](../../../../../lib/store.js#L265-L445)
- [lib/store.js:447-536](../../../../../lib/store.js#L447-L536)

## 架构总览
下图把 `lib/store.js`、`lib/errors.js`、`index.js` 与 Node.js 文件系统之间的关系抽象出来：

```mermaid
classDiagram
    class SheetStore {
        +string dataDir
        +string file
        +string settingsFile
        +object data
        +object settings
        +Promise queue
        +init()
        +mutate(fn)
        +saveSettings(patch)
        +createSheet(name, worksheets)
        +updateSheet(id, patch, opts)
        +replaceData(id, built, extra, opts)
        +deleteSheet(id)
        +commitStaged(args)
        +setActive(sheetId, worksheet)
        +share(id)
        +unshare(id)
        +getShared(token)
        +saveCopy(token)
        +publicState() object
    }

    class Errors {
        +codedError(code, message, extra) Error
        +revConflict(expected, current, sheetId) Error
        +notFound(what, extra) Error
    }

    class FileSystem {
        +readFileSync(file)
        +writeFileSync(fd, text)
        +fsyncSync(fd)
        +copyFileSync(src, dst)
        +renameSync(tmp, target)
        +mkdirSync(dir)
    }

    SheetStore --> Errors : "构造 REV_CONFLICT 等错误"
    SheetStore --> FileSystem : "读写 store.json/settings.json"
```

**图示来源**
- [lib/store.js:34-536](../../../../../lib/store.js#L34-L536)
- [lib/errors.js:1-29](../../../../../lib/errors.js#L1-L29)

## 关键组件分析

### 一、文件布局与作用域

| 文件 | 作用域 | 内容概要 | 迁移策略 |
|---|---|---|---|
| `store.json` | 每个数据目录 | `version`、`nextId`、`sheets[]`、`shares[]`、`active` | 启动时由 `init()` 和 `#adopt()` 兜底；字段缺失会重建默认值 |
| `store.json.bak` | 每个数据目录 | 上一次成功写入前的 `store.json` 快照 | 当主文件损坏或解析失败时用作回退 |
| `settings.json` | 每个数据目录 | 至少包含 `publicUrl` | 启动时合并默认值；无效值会在初始化过程中清空 |

`store.json` 是“可丢失但应尽量保留”的状态源；`settings.json` 相对简单且容错更宽松。两者都位于同一个数据目录中。迁移方面，代码没有引入显式 schema 升级器，而是通过运行时校验与默认值填充来保证旧格式可用：例如如果缺少 `sheets` 或 `shares`，则补齐为空数组；如果 `nextId` 非法，则会扫描现有工作簿推算最小值。

**章节来源**
- [lib/store.js:16-23](../../../../../lib/store.js#L16-L23)
- [lib/store.js:34-97](../../../../../lib/store.js#L34-L97)
- [lib/store.js:100-118](../../../../../lib/store.js#L100-L118)

### 二、ACID 语义与对应实现

#### 1. 原子性：`mutate` 的副本写入模式

原子性在该实现中表现为：**所有修改先发生在内存副本上；只有序列化、同步落盘成功后，才用新草稿替换 `this.data`**。若任何中间步骤抛出异常，`this.data` 不会变更，而 `mutate` 返回一个失败的 Promise。

关键点如下：
- `cloneJson` 使用 `JSON.parse(JSON.stringify(...))` 做深拷贝。
- 修改回调 `fn(draft)` 操作的是草稿，不直接修改 `this.data`。
- `#writeJson(this.file, draft)` 写入完成后才执行 `this.data = draft`。
- 如果磁盘写入抛错，会通过 `codedError('PERSIST_FAILED', ...)` 包装为带有 HTTP 语义的错误，调用方可以据此判断“状态未变更”。
- `mutate` 还通过 `queue` 串联每次写入，避免两个异步 mutate 交错修改同一份草稿。

```mermaid
flowchart TD
    Start(["进入 mutate"]) --> Copy["创建 this.data 的深拷贝"]
    Copy --> InvokeFn["调用修改回调 fn(draft)"]
    InvokeFn --> Write{"#writeJson 是否成功？"}
    Write -->|否| Fail["抛出 PERSIST_FAILED 错误"]
    Write -->|是| Replace["用草稿替换 this.data"]
    Replace --> Result(["返回修改结果"])
```

**图示来源**
- [lib/store.js:118-148](../../../../../lib/store.js#L118-L148)
- [lib/errors.js:10-16](../../../../../lib/errors.js#L10-L16)

**章节来源**
- [lib/store.js:25-33](../../../../../lib/store.js#L25-L33)
- [lib/store.js:118-148](../../../../../lib/store.js#L118-L148)

#### 2. 持久性：`#writeJson` 三步写与 `.bak` 崩溃恢复

`#writeJson` 采用 Linux/macOS 上常见的“写临时文件 → fsync → 备份 → rename”模式：

1. 以进程号和毫秒时间戳生成 `<file>.tmp-<pid>-<timestamp>` 临时文件。
2. 确保目标目录存在。
3. 序列化为字符串并使用 `fs.openSync` + `fs.writeFileSync` + `fs.fsyncSync` 强制落盘。
4. 可选：如果目标已存在，复制为 `<file>.bak`。
5. 使用 `fs.renameSync` 将临时文件原子替换为目标文件。

这意味着只要最后一次 `rename` 成功，旧文件始终保留有效主文件；若系统在执行 fsync 或 rename 前崩溃，主文件仍指向上次完整提交的版本。

此外，`init()` 在读取 `store.json` 失败时，会尝试读取 `store.json.bak` 作为回退，并把该备份重新写回主文件；即便这次重写失败，内存中的已恢复数据仍可使用，下次写入会再次尝试生成正常的主文件。

```mermaid
sequenceDiagram
    participant Caller as "调用方"
    participant Store as "SheetStore.mutate"
    participant FS as "fs 文件系统"
    participant Recovery as "初始化 .bak 恢复"

    Note over Store,FS: 正常原子持久化
    Caller->>Store: "写入数据"
    Store->>FS: "写入 <file>.tmp-* 并 fsync"
    Store->>FS: "必要时复制旧文件为 *.bak"
    Store->>FS: "rename tmp -> store.json"
    Store-->>Caller: "成功"

    Note over Store,Recovery: 启动时主文件损坏
    Recovery->>FS: "读取 store.json"
    FS-->>Recovery: "解析失败"
    Recovery->>FS: "读取 store.json.bak"
    FS-->>Recovery: "成功或失败"
    Recovery->>FS: "尝试用 bak 重建主文件"
```

**图示来源**
- [lib/store.js:100-118](../../../../../lib/store.js#L100-L118)

需要注意：Windows 上 `fs.renameSync` 能否保证跨目录原子替换受限于操作系统和文件系统；当前实现并未检测平台差异。这在单机 DSH 场景中通常可接受，但部署在高不可用要求环境时值得评估。

**章节来源**
- [lib/store.js:100-118](../../../../../lib/store.js#L100-L118)

#### 3. 隔离性：Promise 队列串行化写操作

隔离性不是通过数据库事务日志实现的，而是靠单链表式的 Promise 队列串行化：

- 构造器中初始化 `this.queue = Promise.resolve()`。
- `mutate` 把新的写任务链接到队列尾部：`const run = this.queue.then(...)`, 然后再更新 `this.queue = run.then(...)`。
- 无论成功还是失败，链尾都会 catch 一次空处理，使后续任务继续排队而非中断整个队列。
- 这确保任意时刻最多只有一个 `fn(draft)` 在被执行，也不会出现两个并发写交叉覆盖的问题。

```mermaid
stateDiagram-v2
    [*] --> 空闲
    空闲 --> 运行中 : "下一个 mutate 入队"
    运行中 --> 空闲 : "写入成功"
    运行中 --> 空闲 : "写入失败"
```

这里的状态是指 `this.queue` 的当前“最后一个 thenable”的执行状态；虽然 JS 引擎仍可能并发调度微任务，但对这个具体锁来说，关键点是顺序连接，从而避免对 `this.data` 的无串行化写入。

**图示来源**
- [lib/store.js:34-41](../../../../../lib/store.js#L34-L41)
- [lib/store.js:118-148](../../../../../lib/store.js#L118-L148)

**章节来源**
- [lib/store.js:34-41](../../../../../lib/store.js#L34-L41)
- [lib/store.js:118-148](../../../../../lib/store.js#L118-L148)

#### 4. 一致性验证：`baseRev` 乐观并发控制

一致性主要通过两类版本检查实现：

| 场景 | 检查点 | 行为 |
|---|---|---|
| `updateSheet` | 根据传入 `opts.baseRev` 比较 `sheet.rev` | 不匹配则抛 `REV_CONFLICT` |
| `replaceData` | 同样使用 `opts.baseRev` | 不匹配则抛 `REV_CONFLICT` |
| `commitStaged` | 对所有 touched/created/deleted 表集中检查 baseRev 与存在性 | 任一冲突则整批拒绝 |
| 活动工作表更新 | 与数据更新共用同一次 `mutate`，避免分步提交导致不一致 | 一次写入中完成数据和 activity 切换 |

其中 `normalizeBaseRev` 将 undefined/null/空字符串归一为 null，表示不做并发保护；其他非负整数会被接受，非法值会抛出 INVALID_ARGS。

版本冲突消息通过 `lib/errors.js` 的 `revConflict` 工厂方法生成，附带 status=409、expectedRev、currentRev 与 sheetId。这样上层接口可以把客户端的重复保存请求区分开。

```mermaid
flowchart TD
    Enter(["接收更新或替换请求"]) --> CheckRev["解析 baseRev"]
    CheckRev --> RevEmpty{"是否需要基线版本检查？"}
    RevEmpty -->|否| LoadSheet["查找目标工作表"]
    RevEmpty -->|是| MatchRev{"sheet.rev 是否等于 baseRev？"}
    MatchRev -->|否| Conflict["抛出 REV_CONFLICT"]
    MatchRev -->|是| LoadSheet
    LoadSheet --> Mutate["执行草稿修改"]
    Mutate --> Persist["写入持久化"]
    Persist --> Success["返回新版本"]
```

**图示来源**
- [lib/store.js:215-304](../../../../../lib/store.js#L215-L304)
- [lib/errors.js:18-23](../../../../../lib/errors.js#L18-L23)
- [lib/store.js:500-507](../../../../../lib/store.js#L500-L507)

**章节来源**
- [lib/store.js:215-304](../../../../../lib/store.js#L215-L304)
- [lib/store.js:329-445](../../../../../lib/store.js#L329-L445)
- [lib/errors.js:10-23](../../../../../lib/errors.js#L10-L23)
- [lib/store.js:500-507](../../../../../lib/store.js#L500-L507)

#### 5. Store 初始化的健壮性与 `.bak` 回退

初始化流程如下：

1. `fs.mkdirSync(dataDir, { recursive: true })` 保证数据目录存在。
2. 尝试解析 `store.json`。
3. 若解析成功：使用 `#adopt()` 规范化结构并赋给 `this.data`。
4. 若解析失败：尝试读取 `store.json.bak`；若也失败：退回默认空数据结构。
5. 成功回退后，立即尝试用 `.bak` 重写 `store.json`；若仍失败，忽略异常，让下一次写入重试。
6. 加载 `settings.json`，并与 `{ publicUrl: '' }` 合并。
7. 调用 `normalizePublicUrl()` 严格校验 `publicUrl`；出错时重置为空字符串，避免错误 URL 污染内存设置。

```mermaid
flowchart TD
    Start(["init 入口"]) --> Mkdir["创建数据目录"]
    Mkdir --> ReadMain["读取 store.json"]
    ReadMain --> MainOk{"可读可解析？"}
    MainOk -->|是| Adopt["使用 #adopt 规范化"]
    MainOk -->|否| ReadBak["读取 store.json.bak"]
    ReadBak --> BakOk{"可读可解析？"}
    BakOk -->|是| FallbackWrite["尝试用 .bak 重建 store.json"]
    FallbackWrite --> InitSettings["读取 settings.json 并初始化 publicUrl"]
    BakOk -->|否| Default["使用默认空结构"]
    Default --> InitSettings
    InitSettings --> ValidateUrl["normalizePublicUrl 校验 URL"]
    ValidateUrl --> End(["初始化完成"])
```

**图示来源**
- [lib/store.js:41-97](../../../../../lib/store.js#L41-L97)

需要特别指出：`#readJson(settingsFile, {})` 允许 settings.json 不存在或损坏时返回默认值 `{}`；而 `store.json` 在解析失败时会走 `.bak` 分支，体现出主数据更保守的可用性设计。

**章节来源**
- [lib/store.js:41-97](../../../../../lib/store.js#L41-L97)
- [lib/store.js:99-118](../../../../../lib/store.js#L99-L118)

#### 6. `settings.json` 管理与 `publicUrl` URL 规范化

`saveSettings` 仅在处理了 `patch.publicUrl` 时才真正写文件；其他属性不会被隐式保存到磁盘。写入时直接覆盖 `this.settings`，并且关闭可选 `.bak`（即不再生成 `settings.json.bak`）。

`normalizePublicUrl` 支持三种输入：

| 输入类型 | 行为 |
|---|---|
| undefined / null / 空字符串 | 返回空字符串，代表自动使用默认路径 |
| 纯白空格 | 返回空字符串 |
| 合法 http(s) URL | 去除末尾斜杠、清除查询串和哈希片段 |
| pathname 为空 | 强制设为 `/ai-sheet` |
| pathname 不以 `/ai-sheet` 结尾 | 抛出错误 |
| 协议非 http 或 https | 抛出错误 |
| 长度超过 2048 字符 | 抛出错误 |

这与 `index.js` 中根据 `webServer.getOrigin()` 推导默认 `autoUrl` 的设计形成互补：用户显式设置的 `publicUrl` 优先级更高，否则服务会拼接 `origin + '/ai-sheet/'`。

```mermaid
flowchart TD
    Input(["publicUrl 原始值"]) --> Trimmed["去两端空白"]
    Trimmed --> Empty{"是否为空？"}
    Empty -->|是| ReturnEmpty["返回空字符串"]
    Empty -->|否| LongCheck{"是否过长（>2048）？"}
    LongCheck -->|是| ErrorLong["抛出错误：过长"]
    LongCheck -->|否| ParseURL["解析为 URL 对象"]
    ParseURL --> Protocol{"协议是否为 http 或 https？"}
    Protocol -->|否| ErrorProto["抛出错误：仅支持 http/https"]
    Protocol -->|是| Pathname["去掉末尾多余斜杠"]
    Pathname --> PathEmpty{"pathname 是否为空？"}
    PathEmpty -->|是| DefaultPath["设置为 /ai-sheet"]
    PathEmpty -->|否| PathCheck{"是否以 /ai-sheet 结尾？"}
    PathCheck -->|否| ErrorPath["抛出错误：必须指向 /ai-sheet"]
    PathCheck -->|是| Clean["移除 search/hash 并清理尾部斜杠"]
    Clean --> ReturnUrl["返回规范化 URL"]
```

**图示来源**
- [lib/store.js:25-33](../../../../../lib/store.js#L25-L33)
- [index.js:132-170](../../../../../index.js#L132-L170)

**章节来源**
- [lib/store.js:150-160](../../../../../lib/store.js#L150-L160)
- [lib/store.js:25-33](../../../../../lib/store.js#L25-L33)
- [index.js:132-170](../../../../../index.js#L132-L170)

#### 7. `commitStaged`：批量事务的乐观并发校验

`commitStaged` 是面向导入/批量场景的重写 API。它把一个或多个工作簿的数据封装到 `staged.sheets` 中，并通过 `baseRevs`、`touched`、`created`、`deleted` 描述事务范围。

其一致性模型比单次 `updateSheet` 更强：

1. 把所有 staged 表按 id 建索引。
2. 遍历 created：要求该 id 不在已有表中，且存在于 staged 中。
3. 对 touched 和 deleted 中的每个 id：要求目标表存在，并根据 `baseRevs` 校验 rev。
4. 随后一次性写出新增或更新的表，并删除指定表。
5. 如果有 active 参数，会在同一次 `mutate` 中更新当前活动工作表。
6. 最终返回本次提交涉及的表摘要与新活动信息。

这种设计保证了：**即使外部并发修改了一张表，提交也会整体拒绝，不会出现部分表更新、另一张表未更新的情况**。

```mermaid
flowchart TD
    Enter(["commitStaged"]) --> BuildMap["构建 stagedById 与 bases Map"]
    BuildMap --> ValidateCreate["校验 created 列表"]
    ValidateCreate --> ValidateTouched["校验 touched 列表及 baseRev"]
    ValidateTouched --> ValidateDeleted["校验 deleted 列表及 baseRev"]
    ValidateDeleted --> ApplyChanges["替换/新增/删除表"]
    ApplyChanges --> MaybeDelete["删除关联 shares & 刷新 active"]
    MaybeDelete --> ActiveSet{"是否设置了 new active？"}
    ActiveSet -->|是| SetActive["写入 data.active"]
    ActiveSet -->|否| NoActive["保持原 active"]
    SetActive --> Summarize["生成提交摘要"]
    NoActive --> Summarize
    Summarize --> Done(["返回 sheets 摘要与 active"])
```

**图示来源**
- [lib/store.js:329-445](../../../../../lib/store.js#L329-L445)

**章节来源**
- [lib/store.js:329-445](../../../../../lib/store.js#L329-L445)

## 依赖关系分析

从模块导入与调用关系看，`lib/store.js` 与周边代码的耦合如下：

| 模块 | 依赖方向 | 说明 |
|---|---|---|
| `lib/sheet.js` | `lib/store.js` 依赖 | 提供 `buildStoredData`、`toStoredV3`、SHEET_START_ROWS/COLS，把工作表内存结构转成持久格式 |
| `lib/errors.js` | `lib/store.js` 依赖 | 提供 `codedError`、`revConflict`，统一错误 code 和状态码 |
| `index.js` | 依赖 `lib/store.js` | 获取 origin、读取 `store.publicState()`、暴露 settings.publicUrl |
| Node.js `fs` | `lib/store.js` 依赖 | 同步 I/O 保证磁盘落盘，不涉及连接池或缓冲复用 |
| Node.js `crypto` | `lib/store.js` 依赖 | 生成分享 token |
| `path` | `lib/store.js` 依赖 | 拼接绝对文件路径 |

```mermaid
graph LR
    SheetJs["lib/sheet.js"] --> StoreJs["lib/store.js"]
    ErrorsJs["lib/errors.js"] --> StoreJs
    IndexJs["index.js"] --> StoreJs
    StoreJs --> Fs["node:fs"]
    StoreJs --> Crypto["node:crypto"]
    StoreJs --> Path["node:path"]
```

**图示来源**
- [lib/store.js:1-12](../../../../../lib/store.js#L1-L12)
- [index.js:10-16](../../../../../index.js#L10-L16)

**章节来源**
- [lib/store.js:1-12](../../../../../lib/store.js#L1-L12)
- [index.js:10-30](../../../../../index.js#L10-L30)

## 性能与一致性特征

| 维度 | 现状 | 影响与建议 |
|---|---|---|
| 写放大 | `cloneJson`、`cloneSheet` 使用深拷贝 | 大数据表或大型 snapshot 会增加 GC 压力；应避免频繁大表重写的短间隔提交 |
| 同步 I/O | `fs.readFileSync`、`fs.writeFileSync`、`fs.fsyncSync`、`fs.renameSync` | 写路径会阻塞事件循环；适合桌面端或轻量服务端，不适合高吞吐多租户场景 |
| 隔离粒度 | 单实例内串行化 | 能避免同一 Node.js 进程的并发写，但不能阻止多个进程同时访问同一数据目录 |
| 备份成本 | 每次写前复制旧文件 | 大表 `.bak` 复制有额外磁盘 IO；可按需优化或限制备份频率 |
| 乐观并发 | baseRev + rev | 减少悲观锁开销；高频冲突下会出现较多 409 失败，需要客户端重试或刷新数据 |
| 事务粒度 | 一个 `commitStaged` 对应一次 `mutate` | 批越大原子性越强，但失败代价也越高；可根据业务拆分为多次小提交 |

本项目当前没有数据库，也不存在 WAL、redo log、MVCC 等数据库级 ACID 基础设施。其 ACID 是通过 JavaScript 进程内存模型与 POSIX 文件系统的有限组合实现的，适合单机、单进程运行的 AI 表格后端。

[本节为一般性讨论，不直接分析具体代码行]

## 故障排除指南

### A. 持久化失败：PERSIST_FAILED

**现象**
- 更新工作表或保存设置后，API 返回持久化相关错误。
- 错误 code 常为 `PERSIST_FAILED`，内部原因来自 `#writeJson` 抛出的底层 fs 错误。

**常见原因**
- 数据目录无写权限。
- 磁盘空间不足。
- 文件系统处于只读挂载状态。
- 临时文件或备份文件无法创建。

**诊断步骤**
1. 确认 `process.cwd()` 与 `dataDir` 所指向目录存在且进程用户可写。
2. 检查磁盘容量。
3. 查看 Node.js 堆栈中的底层 fs 异常，定位是哪个 syscall 失败。
4. 确认该目录下没有其他进程锁定 `store.json.tmp-*` 或 `store.json.bak`。

**建议处理**
- 修复目录权限。
- 清理剩余临时文件。
- 如果重启后主文件损坏，请信任 `.bak` 文件作为最新一致快照；不要手动覆盖。

**章节来源**
- [lib/store.js:118-148](../../../../../lib/store.js#L118-L148)

### B. 版本冲突：REV_CONFLICT

**现象**
- 客户端使用过期 `baseRev` 保存数据时报 409。
- 错误消息包含期望版本和当前版本。

**含义**
- 另一个请求已经修改了同一张工作表。
- 如果不重试并刷新 rev，数据可能被覆盖或提交被拒绝。

**处理策略**
- 客户端应先拉取最新工作表数据。
- 更新工作表或替换数据时使用最新 `rev` 作为 `baseRev`。
- 对于大批量导入，应通过 `commitStaged` 统一提交，以减少中间状态。

**章节来源**
- [lib/errors.js:18-23](../../../../../lib/errors.js#L18-L23)
- [lib/store.js:230-304](../../../../../lib/store.js#L230-L304)
- [lib/store.js:329-445](../../../../../lib/store.js#L329-L445)
- [lib/store.js:500-507](../../../../../lib/store.js#L500-L507)

### C. 表格不存在：SHEET_NOT_FOUND

**现象**
- 调用 `updateSheet`、`replaceData`、`deleteSheet`、`share`、`setActive` 时提示 id 不存在。

**常见原因**
- 传入的 id 不是数字。
- 客户端缓存的表格已被删除。
- id 来自旧 session 或旧 API 响应。

**处理策略**
- 客户端在操作前先通过 `listSheets()` 或 `sheetById` 确认表格仍存在。
- 如果删除后仍有缓存 id，应丢弃缓存并刷新列表。

**章节来源**
- [lib/store.js:194-204](../../../../../lib/store.js#L194-L204)
- [lib/store.js:230-418](../../../../../lib/store.js#L230-L418)

### D. 无效参数：INVALID_ARGS

**现象**
- baseRev 不是非负整数。
- updateSheet 的 data 不是合法对象。
- publicUrl 协议或路径不符合要求。

**处理策略**
- 确保 baseRev 是非负整数。
- 确保 workSheet 数据结构先经 `lib/sheet.js` 规范化和转换后再持久化。
- 修正 `publicUrl`：必须是完整的 http 或 https URL，且 pathname 以 `/ai-sheet` 结尾。

**章节来源**
- [lib/store.js:25-33](../../../../../lib/store.js#L25-L33)
- [lib/store.js:250-304](../../../../../lib/store.js#L250-L304)
- [lib/store.js:500-507](../../../../../lib/store.js#L500-L507)

### E. 数据目录或文件损坏

**现象**
- 服务启动后数据为空，但预期不应丢失。
- 或服务能够启动但仍报告“表格数据损坏”。

**行为说明**
- 如果 `store.json` 解析失败，Store 尝试使用 `store.json.bak`。
- 如果 `.bak` 也可用，它会尝试把 `.bak` 写回 `store.json`；即使回写失败，内存中的恢复数据仍可继续使用。
- `settings.json` 损坏时不会清空全部数据，只会忽略该文件。
- `activeSummary` 在解析工作表数据异常时，会返回带 error 字段的摘要而不是崩溃。

**处理策略**
1. 首先检查 `store.json.bak` 是否存在。
2. 若存在，优先信任 `.bak` 对应的数据。
3. 若 `settings.json` 损坏，可删除或修复该文件后重启。
4. 如果出现“表格数据损坏”，说明某个 sheet 的 data 结构不再兼容当前解析逻辑，应从备份或上游数据恢复该表格。

**章节来源**
- [lib/store.js:41-97](../../../../../lib/store.js#L41-L97)
- [lib/store.js:158-177](../../../../../lib/store.js#L158-L177)

### F. 公开地址 `publicUrl` 一直为空

**现象**
- 前端或导出功能得到默认自动生成 URL。
- 手动设置 `publicUrl` 后不生效或报错。

**排查要点**
- 检查设置是否正确传入了 `publicUrl`。
- 检查 URL 是否为 http(s) 协议。
- 检查 pathname 是否以 `/ai-sheet` 结尾。
- 注意空字符串表示自动 URL；如果希望固定域名路径，需要提供完整 URL。
- 如果传入值超长或被截断，也会被拒绝。

**章节来源**
- [lib/store.js:25-33](../../../../../lib/store.js#L25-L33)
- [lib/store.js:150-160](../../../../../lib/store.js#L150-L160)
- [index.js:132-170](../../../../../index.js#L132-L170)

## 结论

`lib/store.js` 在单机环境下以简洁的方式实现了接近 ACID 的持久化语义：

- **原子性**通过 `mutate` 的内存草稿 + 成功后替换实现。
- **持久性**通过 `#writeJson` 的临时文件、fsync 与 rename，结合 `.bak` 备份提升崩溃恢复能力。
- **隔离性**通过单 Promise 队列串行化所有写操作，避免并发写交叉。
- **一致性**通过每张表的 `rev` 与 `baseRev` 乐观并发检查，加上 `commitStaged` 的统一校验，防止部分提交造成的状态不一致。

它的局限性也很清晰：不提供跨进程分布式锁、没有独立事务日志与 MVCC，因此不适合高度并发或多实例共享同一个数据目录的生产场景。但对于 DSH 中单机运行的 AI 表格后端而言，它是足够可靠且易于理解的持久化方案。

[本节为总结性内容，不直接分析具体代码行]