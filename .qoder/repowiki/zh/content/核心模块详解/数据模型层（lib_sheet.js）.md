# 数据模型层（lib/sheet.js）

<cite>
**本文引用的文件**   
- [lib/sheet.js](../../../../../lib/sheet.js)
- [lib/cells.js](../../../../../lib/cells.js)
- [test/sheet.test.mjs](../../../../../test/sheet.test.mjs)
- [index.js](../../../../../index.js)
- [client.js](../../../../../client.js)
</cite>

## 目录
1. [引言](#引言)
2. [项目结构定位](#项目结构定位)
3. [v3 存储格式与双轨制架构](#v3-存储格式与双轨制架构)
4. [常量配置：行列上限与预留空间策略](#常量配置行列上限与预留空间策略)
5. [向后兼容的 normalize 版本升级流程](#向后兼容的-normalize-版本升级流程)
6. [buildSnapshot 与 toStoredV3 的数据转换](#buildsnapshot-与-tostoredv3-的数据转换)
7. [尺寸优化：usedRange 与 fitSize](#尺寸优化usedrange-与-fitsize)
8. [纯函数式工作表操作规范](#纯函数式工作表操作规范)
9. [cellText 统一序列化规则与公式前缀约定](#celltext-统一序列化规则与公式前缀约定)
10. [与 cells.js 地址解析器的协作关系](#with-cellsjs-地址解析器的协作关系)
11. [依赖关系与架构图](#依赖关系与架构图)
12. [性能考量与最佳实践](#性能考量与最佳实践)
13. [故障排查指南](#故障排查指南)
14. [结论](#结论)

## 引言
本文件面向数据模型层的实现文档，聚焦 `lib/sheet.js` 中 v3 数据结构的设计。该层承担三项核心职责：将任意受支持的表格数据规范化为 v3 存储格式；在工作表扁平镜像与 Univer workbook snapshot 之间保持一致性；提供一组纯函数式的读写、增删工作表和行列的操作。对外暴露的接口以“输入 → 新对象”为主，避免直接修改宿主对象的引用，从而便于测试、原子落盘和并发安全。

## 项目结构定位
AI 表格的整体运行边界由 `index.js` 定义，它注册静态页面路径 `/ai-sheet/*` 和本地 API 路径 `/api/ai-sheet/*`；浏览器侧则通过 `client.js` 中的 JSON API 调用服务端状态与工作表操作。在此上下文中，`lib/sheet.js` 是纯 JavaScript 数据层，不关心 HTTP，只关注工作表快照、扁平镜像、地址解析、行列尺寸和增量更新。

```mermaid
flowchart TD
    Client["客户端网页应用<br/>发起 GET/PUT 请求"] --> Host["Host 端路由<br/>index.js"]
    Host --> Store["持久化存储<br/>store.json 等"]
    Host --> SheetLayer["数据模型层<br/>lib/sheet.js"]
    SheetLayer --> Cells["地址解析工具<br/>lib/cells.js"]
    Store --> Host
```

**图表来源**   
- [index.js:1-80](../../../../../index.js#L1-L80)
- [lib/sheet.js:1-20](../../../../../lib/sheet.js#L1-L20)
- [lib/cells.js:1-20](../../../../../lib/cells.js#L1-L20)

**分节来源**   
- [index.js:1-60](../../../../../index.js#L1-L60)
- [client.js:1-40](../../../../../client.js#L1-L40)
- [lib/sheet.js:1-20](../../../../../lib/sheet.js#L1-L20)

## v3 存储格式与双轨制架构
v3 存储采用双轨制：

| 轨道 | 字段 | 角色 | 适用场景 |
|---|---|---|---|
| 快照轨道 | `snapshot` | Univer workbook snapshot；渲染和样式的事实来源 | 渲染引擎、样式、合并区域、列宽等结构化事实 |
| 扁平轨道 | `worksheets[].cells` | 每张工作表的 `{A1: 值}` 映射 | 工具读取、写入、快速遍历、JSON 序列化体积小 |

一个典型 v3 数据包具有以下顶层字段：

| 字段 | 类型 | 含义 |
|---|---|---|
| `v` | 数字 | 固定为 `3` |
| `active` | 字符串 | 当前活动工作表 id |
| `snapshot` | 对象 | Univer workbook snapshot；包含 `id`、`name`、`appVersion`、`sheetOrder`、`sheets` |
| `worksheets` | 数组 | 扁平镜像列表，每项含 `id`、`name`、`cells`、`rows`、`cols`、可选 `widths` |

快照轨道中的工作表以 id 为键，每个 sheet 拥有结构化字段，例如：

| 快照字段 | 含义 |
|---|---|
| `id` | 工作表标识，同扁平 `worksheet.id` |
| `name` | 工作表显示名 |
| `rowCount` | 行数 |
| `columnCount` | 列数 |
| `cellData` | `rowKey` → `colKey` → 单元格对象，如 `{ v, f, s }` |
| `columnData` | 列宽等列级元数据 |

这种设计避免了每次读取都把二维 cellData 展开成 A1 记法的扁平键，也避免了每次写把扁平结构重新打包成二维结构，形成稳定的读优与写简组合。

**分节来源**   
- [lib/sheet.js:1-12](../../../../../lib/sheet.js#L1-L12)
- [lib/sheet.js:116-170](../../../../../lib/sheet.js#L116-L170)
- [lib/sheet.js:325-390](../../../../../lib/sheet.js#L325-L390)
- [test/sheet.test.mjs:20-30](../../../../../test/sheet.test.mjs#L20-L30)

## 常量配置：行列上限与预留空间策略
v3 模型通过常量集中管理 Excel 对齐策略和成长预留：

| 常量 | 值或推导 | 语义 |
|---|---:|---|
| `SHEET_MAX_ROWS` | 与 `ADDR_MAX_ROWS` 一致 | 最大行号，等于 Excel 硬上限 |
| `SHEET_MAX_COLS` | 与 `ADDR_MAX_COLS` 一致 | 最大列号，等于 Excel 硬上限 |
| `SHEET_MIN_ROWS` | `500` | 默认最小行数 |
| `SHEET_MIN_COLS` | `50` | 默认最小列数 |
| `SHEET_GROW_ROWS` | `200` | 已用区之外的增长余量 |
| `SHEET_GROW_COLS` | `20` | 已用区之外的增长余量 |
| `SHEET_START_ROWS` | `SHEET_MIN_ROWS` | 新建工作表起始行数 |
| `SHEET_START_COLS` | `SHEET_MIN_COLS` | 新建工作表起始列数 |

这些常量的意义在于：导入外部电子表格时不会立刻创建接近上限的巨大二维结构；写入后会按实际使用区域加上固定余量再增长；最终仍被截断到 Excel 可表示范围。

**分节来源**   
- [lib/sheet.js:9-16](../../../../../lib/sheet.js#L9-L16)
- [lib/cells.js:4-7](../../../../../lib/cells.js#L4-L7)

## 向后兼容的 normalize 版本升级流程
normalize 负责把原始数据归一化为内部结构，支持两条主要分支：

1. **v3 数据直接接受**：要求存在 `snapshot.sheets`，并从中提取扁平 `cells`、活动工作表和从 v2 升来的标记。
2. **v2 客户端数据自动升级**：当传入 `v === 2` 且 `worksheets` 为非空数组时，补全 `id`、`name`、`cells`、`rows`、`cols`、`widths`，并把 `snapshot` 设为 `null`，同时返回 `fromV2: true`。
3. **其他数据拒绝**：抛出“不支持的表格数据格式”错误，说明 DSH 版仅接受 v3，但 PUT 时会对客户端 v2 做一次性升级。

需要注意的是，normalize 返回的并不是可直接作为数据库 row 的对象；真正落盘的持久化 v3 通常通过 `toStoredV3` 生成。

```mermaid
flowchart TD
    Input["原始数据 raw"] --> CheckV3{"是否包含 v=3<br/>且 snapshot.sheets？"}
    CheckV3 -->|是| ExtractV3["提取 worksheet 列表<br/>计算 activeWsId"]
    CheckV3 -->|否| CheckV2{"是否 v=2 且 worksheets 非空？"}
    CheckV2 -->|是| NormalizeV2["补齐 flat worksheet 字段<br/>snapshot=null<br/>fromV2=true"]
    CheckV2 -->|否| Reject["抛出错误：<br/>不支持的表格数据格式"]
    ExtractV3 --> Output["规范化结果"]
    NormalizeV2 --> Output
```

**图表来源**   
- [lib/sheet.js:172-200](../../../../../lib/sheet.js#L172-L200)
- [lib/sheet.js:202-226](../../../../../lib/sheet.js#L202-L226)

**分节来源**   
- [lib/sheet.js:172-200](../../../../../lib/sheet.js#L172-L200)
- [lib/sheet.js:202-226](../../../../../lib/sheet.js#L202-L226)
- [test/sheet.test.mjs:102-121](../../../../../test/sheet.test.mjs#L102-L121)

## buildSnapshot 与 toStoredV3 的数据转换
### buildSnapshot：扁平镜像 → Univer snapshot
`buildSnapshot(sheetId, sheetName, worksheets)` 接收若干扁平工作表对象，并为每个工作表构建 Univer snapshot sheet。其处理逻辑包括：

- 工作表 id：优先使用现有 id；否则用带时间戳和序号的随机 id。
- 单元格展开：从 `cells[A1]=值` 解析地址，字符串中以 `=` 开头的视为公式，放入 `f`；其他值放入 `v`。
- 列宽转换：正值 `widths[c]` 转为 `{ w }`。
- 尺寸计算：对每个工作表调用 `usedRange(w.cells)` 与 `fitSize(...)` 得到 `rowCount`、`columnCount`。
- 返回 workbook snapshot：`id` 形如 `wb-{sheetId}`，并以 `sheetOrder` 保持工作表顺序。

### toStoredV3：任何受支持输入 → 可持久化 v3
`toStoredV3(sheet, raw)` 常用于 PUT 入参校验和标准化：

1. 调用 `normalize(raw, sheet.rows, sheet.cols)`。
2. 如果 normalize 已有快照，直接使用；否则根据扁平 worksheets 调用 `buildSnapshot` 重建。
3. 按 `activeWsId` 选择活跃工作表，确定输出所需的 `rows`、`cols`。
4. 返回 `data.v=3`、`data.active`、`data.snapshot`、`data.worksheets`，以及新的维度。

这一路径保证无论客户端传来的是已存在的 v3、需要临时创建的 v2，还是经过批量调整后的扁平镜像，最终都落到统一的 v3 结构。

```mermaid
sequenceDiagram
    participant Client as "客户端"
    participant Host as "Host API"
    participant Sheet as "lib/sheet.js"
    participant Cells as "lib/cells.js"
    
    Client->>Host: PUT /api/ai-sheet/:id
    Host->>Sheet: toStoredV3(sheet, raw)
    Sheet->>Sheet: normalize(raw)
    alt v2 数据
        Sheet-->>Host: snapshot=null
        Sheet->>Sheet: buildSnapshot(sheetId, sheetName, worksheets)
    else v3 数据
        Sheet-->>Host: snapshot 已存在
    end
    Sheet-->>Host: { data: v3, rows, cols }
    Host->>Client: 成功响应
```

**图表来源**   
- [lib/sheet.js:202-226](../../../../../lib/sheet.js#L202-L226)
- [lib/sheet.js:116-148](../../../../../lib/sheet.js#L116-L148)
- [lib/sheet.js:172-200](../../../../../lib/sheet.js#L172-L200)

**分节来源**   
- [lib/sheet.js:116-148](../../../../../lib/sheet.js#L116-L148)
- [lib/sheet.js:202-226](../../../../../lib/sheet.js#L202-L226)

## 尺寸优化：usedRange 与 fitSize
### usedRange 已用区域算法
`usedRange(cells)` 遍历扁平 `cells` 的所有键，解析 A1 地址后取最大行和最大列索引加一。复杂度为 O(n)，其中 n 是非空单元格个数。由于已经跳过空值和无法解析的地址，适合在写入后快速估算所需尺寸。

### fitSize 尺寸预算
`fitSize(usedRows, usedCols, curRows, curCols)` 计算下一步合理的行列数：

- 候选行数 = 已用行数 + 200。
- 候选列数 = 已用列数 + 20。
- 二者至少达到最小值 `SHEET_MIN_ROWS` / `SHEET_MIN_COLS`。
- 二者至少保留原有尺寸，避免意外收缩。
- 最终被上限 `SHEET_MAX_ROWS` / `SHEET_MAX_COLS` 截断。

这相当于为未来用户写入预留固定缓冲区，而不是每次都精确匹配刚用完的最后一格，从而降低频繁扩容造成的结构抖动。

```mermaid
flowchart TD
    Start(["传入 usedRows, usedCols, curRows, curCols"]) --> WantRows["wantRows = max(usedRows+200, SHEET_MIN_ROWS, curRows)"]
    WantRows --> WantCols["wantCols = max(usedCols+20, SHEET_MIN_COLS, curCols)"]
    WantCols --> ClampRows["rows = min(wantRows, SHEET_MAX_ROWS)"]
    ClampRows --> ClampCols["cols = min(wantCols, SHEET_MAX_COLS)"]
    ClampCols --> End({rows, cols})
```

**图表来源**   
- [lib/sheet.js:41-57](../../../../../lib/sheet.js#L41-L57)

**分节来源**   
- [lib/sheet.js:32-57](../../../../../lib/sheet.js#L32-L57)
- [lib/sheet.js:138-147](../../../../../lib/sheet.js#L138-L147)
- [lib/sheet.js:228-270](../../../../../lib/sheet.js#L228-L270)

## 纯函数式工作表操作规范
所有公开工作表操作均遵循“输入一个 sheet 数据对象，返回新的数据对象”的原则，核心副作用（持久化）由上层 store 完成。下面是各函数的输入输出契约。

### setCells
- **输入**：`sheet`，参数 `worksheet`、`[{ addr, value }]`。
- **约束**：
  - `cells` 必须为非空数组。
  - 每个条目必须有字符串 `addr`。
  - `addr` 必须符合 A1 记法且行列落在 Excel 上限内。
  - `value` 为 `null` 或 `undefined` 时表示清空；其他值会被转为字符串。
- **效果**：
  - 更新扁平 `ws.cells`。
  - 同步快照 `snapshot.sheets[...].cellData`；字符串以 `=` 开头时写入 `f`，否则写入 `v`。
  - 重新计算已用区、调用 `fitSize`，并更新快照行数和列数。
- **输出**：包含 `data`、`rows`、`cols`、`active_worksheet`、`written`、`cleared`。

### clearRange
- **输入**：`sheet`，参数 `worksheet`、`range`（A1 或 A1:Cn）。
- **约束**：`range` 必须可由 `parseRange` 解析。
- **效果**：
  - 从扁平镜像删除范围内单元格。
  - 从快照中删除对应单元；即使某单元格在扁平镜像中不存在，只要快照中存在也被清理。
  - 自动移除空的快照行对象。
- **输出**：包含 `data`、`rows`、`cols`、`active_worksheet`、`cleared`、`range`。

### createWorksheet
- **输入**：`sheet`、`name`。
- **约束**：名称非空、不超过 64 字符，且工作表列表中不得有同名工作表。
- **效果**：
  - 生成新 id。
  - 新增扁平工作表对象。
  - 若快照存在，同步新增快照 sheet 与 `sheetOrder`。
- **输出**：包含 `data`、`rows`、`cols`、`worksheet`、`worksheet_id`。

### deleteWorksheet
- **输入**：`sheet`、`name`。
- **约束**：不能删除最后一个工作表；目标工作表必须存在。
- **效果**：
  - 从扁平列表中删除目标工作表。
  - 如果活动工作表被删除，回退到剩余的第一个工作表。
  - 从快照 `sheets` 和 `sheetOrder` 中删除对应项。
- **输出**：包含 `data`、`rows`、`cols`、`worksheet`。

### insertRowsBefore / deleteRows
- **输入**：`sheet`、工作表名称、1-based `start`、可选 `count`（1–50）。
- **约束**：`start` 必须为非负整数；插入时不得超出当前行数上限；删除时 `start` 不得等于当前行数；`count` 必须为 1–50 的整数。
- **效果**：
  - 平移扁平 `cells` 的地址。
  - 同步平移快照 `cellData`。
  - 同步平移合并区域 `mergeData`。
  - 更新行数和快照行列数。
- **输出**：包含 `data`、`rows`、`cols`、`worksheet`、`action`、`axis`、`count`、`start`。

### insertColumnsBefore / deleteColumns
- **输入**：同行列操作，但以字母列表示，例如 B。
- **约束**：列索引通过 `columnIndex(letter)` 解析；`letter` 必须为合法 1–3 个英文字母；其它行为与行列操作对称。
- **效果**：对称地对列执行地址重映射、快照平移与合并区域更新。

```mermaid
flowchart TD
    Call(["setCells / clearRange / insertRowsBefore ..."]) --> Validate["参数校验：<br/>地址、范围、边界、count"]
    Validate --> Copy["mutableNorm：克隆 snapshot 数据"]
    Copy --> Transform["更新扁平 mirror + 快照 cellData"]
    Transform --> Resize["usedRange → fitSize → 更新 rows/cols"]
    Resize --> Commit["commitSheet：构造 v3 数据结构"]
    Commit --> Return(["返回新数据对象"])
```

**图表来源**   
- [lib/sheet.js:390-450](../../../../../lib/sheet.js#L390-L450)
- [lib/sheet.js:452-520](../../../../../lib/sheet.js#L452-L520)
- [lib/sheet.js:522-567](../../../../../lib/sheet.js#L522-L567)

**分节来源**   
- [lib/sheet.js:390-450](../../../../../lib/sheet.js#L390-L450)
- [lib/sheet.js:452-520](../../../../../lib/sheet.js#L452-L520)
- [lib/sheet.js:522-567](../../../../../lib/sheet.js#L522-L567)
- [lib/sheet.js:569-580](../../../../../lib/sheet.js#L569-L580)
- [test/sheet.test.mjs:31-101](../../../../../test/sheet.test.mjs#L31-L101)

## cellText 统一序列化规则与公式前缀约定
cellText 用于把不同运行时值转换为统一文本，其规则如下：

| 输入值 | 输出 |
|---|---|
| `null` / `undefined` | 空字符串 |
| 字符串 | 原样返回 |
| 数字 | `String(number)` |
| 布尔值 | `String(boolean)` |
| 富文本对象（具有 `p` 字段） | `String(v.p)` |
| 其他对象 | `String(value)` |

此外，数据在 snapshot 与扁平镜像之间流转时有明确的公式约定：

- 公式在快照中写入 `f` 字段，并且值必须以 `=` 开头。
- 扁平 `cells` 中，以 `=` 开头的字符串被视为公式原文。
- `flattenCellData` 会把快照 `cell.f` 直接保存，并把普通值转为 cellText 字符串；未显式赋值时会补 `=` 前缀以保证公式一致性。
- `buildSnapshot` 中，扁平值为字符串且以 `=` 开头时转为 `{ f }`，否则转为 `{ v }`。

因此，公式不应依赖 `v` 字段来识别；判断时应检查 `f` 是否存在、或扁平值是否以 `=` 开头。

**分节来源**   
- [lib/sheet.js:17-26](../../../../../lib/sheet.js#L17-L26)
- [lib/sheet.js:60-74](../../../../../lib/sheet.js#L60-L74)
- [lib/sheet.js:116-148](../../../../../lib/sheet.js#L116-L148)
- [lib/sheet.js:407-419](../../../../../lib/sheet.js#L407-L419)
- [test/sheet.test.mjs:36-51](../../../../../test/sheet.test.mjs#L36-L51)

## 与 cells.js 地址解析器的协作关系
`lib/cells.js` 提供纯地址工具，不与业务状态耦合；`lib/sheet.js` 通过导入复用这些能力：

| 功能 | cells.js 出口 | 在 sheet.js 中的用法 |
|---|---|---|
| 常量 | `ADDR_MAX_ROWS`、`ADDR_MAX_COLS` | 导出为 `SHEET_MAX_ROWS`、`SHEET_MAX_COLS` |
| 行列转 A1 | `addr(r, c)` | 将坐标写入扁平镜像 |
| A1 解析 | `parseAddr(a)` | 验证地址、计算已用区、平移行列 |
| 范围解析 | `parseRange(range)` | `clearRange`、`readCells` 的区间校验 |
| 选区标签 | `selLabel(sel)` | 输出 `clearRange` 操作的范围描述 |

`parseAddr` 是边界守卫：非法格式、负行号、超过 Excel 上限的行/列都会返回 `null`，使 sheet.js 可以显式抛错而非静默破坏数据。

```mermaid
graph LR
    CellsJS["lib/cells.js"] --> Addr["addr()"]
    CellsJS --> Parse["parseAddr()"]
    CellsJS --> Range["parseRange()"]
    CellsJS --> Label["selLabel()"]
    SheetJS["lib/sheet.js"] --> Addr
    SheetJS --> Parse
    SheetJS --> Range
    SheetJS --> Label
```

**图表来源**   
- [lib/cells.js:4-59](../../../../../lib/cells.js#L4-L59)
- [lib/sheet.js:10-11](../../../../../lib/sheet.js#L10-L11)

**分节来源**   
- [lib/cells.js:4-59](../../../../../lib/cells.js#L4-L59)
- [lib/sheet.js:10-11](../../../../../lib/sheet.js#L10-L11)
- [lib/sheet.js:390-450](../../../../../lib/sheet.js#L390-L450)

## 依赖关系与架构图
整体数据流围绕 `sheet.js` 构建：

```mermaid
graph TB
    Index["index.js"] --> Sheet["lib/sheet.js"]
    Client["client.js"] --> Index
    Sheet --> Cells["lib/cells.js"]
    Test["test/sheet.test.mjs"] --> Sheet
    Test --> Cells

    subgraph "数据层"
        Snapshot["snapshot<br/>Univer workbook"]
        Flat["worksheets[]<br/>扁平镜像"]
        Ops["setCells / clearRange / insert / delete / create / deleteWorkSheet"]
    end

    Sheet --> Snapshot
    Sheet --> Flat
    Sheet --> Ops
```

**图表来源**   
- [index.js:1-80](../../../../../index.js#L1-L80)
- [client.js:1-40](../../../../../client.js#L1-L40)
- [lib/sheet.js:1-17](../../../../../lib/sheet.js#L1-L17)
- [lib/cells.js:1-12](../../../../../lib/cells.js#L1-L12)
- [test/sheet.test.mjs:1-15](../../../../../test/sheet.test.mjs#L1-L15)

**分节来源**   
- [index.js:1-80](../../../../../index.js#L1-L80)
- [client.js:1-60](../../../../../client.js#L1-L60)
- [lib/sheet.js:1-200](../../../../../lib/sheet.js#L1-L200)
- [lib/cells.js:1-59](../../../../../lib/cells.js#L1-L59)
- [test/sheet.test.mjs:1-121](../../../../../test/sheet.test.mjs#L1-L121)

## 性能考量与最佳实践
### 避免深拷贝宿主机型
sheet.js 中大多数操作并不直接修改传入的 sheet 数据对象，而是先通过 `normalize` 获取内部状态。对于写操作，`mutableNorm` 会先克隆 `sheet.data`，然后再在副本上执行变更，从而保证 normalize 返回的 snapshot 引用不会被脏写回原始 store 对象。这对并发写入和重试场景尤其重要。

### 增量更新而非整表重算
- 扁平镜像仅在受影响单元格或区域更新。
- 快照在 `setSnapshotCell`、`clearRange` 和行列移位时进行局部删除或平移。
- 尺寸变化仅在必要时调用 `usedRange` 和 `fitSize`。
- 列移和行移使用 `shiftIndex` 重算偏移，而不是逐个解析并重建大量 A1 键名。

### 避免不必要的二次分配
扁平映射到快照时，尽量基于现有行键和列键建立对象，而不是先建超大二维矩阵再压缩。`flattenCellData`、`shiftCellData`、`shiftMerges` 都是按需填充键对象。

### 限制批量操作的规模
- `readCells` 默认最多返回 800 条记录，最大可达 5000 条，防止一次读取拖垮 UI 或 API。
- 插入删除的行数/列数 `count` 限制为 1–50，防止单次提交过大成本。

### 体积优化
- 扁平 `cells` 使用稀疏 A1 键，空字符串会被视作空值删除。
- 宽度列数据只在正数值时才写入 `columnData.w`。
- 空的快照行对象在删除后被剪枝，减少 JSON 体积。

**分节来源**   
- [lib/sheet.js:66-74](../../../../../lib/sheet.js#L66-L74)
- [lib/sheet.js:400-449](../../../../../lib/sheet.js#L400-L449)
- [lib/sheet.js:452-519](../../../../../lib/sheet.js#L452-L519)
- [lib/sheet.js:423-449](../../../../../lib/sheet.js#L423-L449)

## 故障排查指南
| 症状 | 可能原因 | 排查建议 |
|---|---|---|
| 报错“不支持的表格数据格式” | normalize 收到的数据既不是 v3，也不是合法的 v2 | 检查输入是否有 `v=3` 和 `snapshot.sheets`，或 `v=2` 与 `worksheets` 数组 |
| 报错“工作表不存在” | `worksheet` 名称无法匹配活动表或指定名称 | 确认传入的工作表名称是否正确，或是否应省略以使用活动工作表 |
| 报错“无效的单元格地址” | `parseAddr` 返回 null | 检查 A1 格式是否为字母在前、数字在后 |
| 报错“行号越界”或“列号越界” | 地址超过 Excel 上限 | 检查 `r < 0` 或 `r >= SHEET_MAX_ROWS` / `c >= SHEET_MAX_COLS` |
| 报错“无效的区域” | `parseRange` 返回 null | 确保 range 形式是 A1 或 A1:Bn，不要有多段冒号 |
| 公式丢失或变成值 | 快照中公式误写入 `v` 而非 `f`，或扁平值缺少 `=` 前缀 | 检查公式是否以 `=` 开头；确认 `setSnapshotCell` 中字符串首字符判断 |
| 尺寸突然缩小 | `fitSize` 被传入错误的 curRows/curCols，或 usedRows 远小于实际数据分布 | 检查 write 后是否调用了 `usedRange` 和 `fitSize` |
| 插入删除后地址错位 | 旧数据没有经历地址平移流程 | 确认走的是行列插删流程，而非手动覆盖 `cells` |
| 工作表名称冲突 | 同名工作表已存在 | 创建前先检测名称重复 |
| 无法删除工作表 | 当前只剩最后一个工作表 | 必须先创建新工作表，再删除目标 |
| 单测失败但肉眼正常 | normalize 读取到的活动表不等于预期 | 检查 `raw.active` 是否在 worksheets 的 id 集合中 |

**分节来源**   
- [lib/sheet.js:172-226](../../../../../lib/sheet.js#L172-L226)
- [lib/sheet.js:272-287](../../../../../lib/sheet.js#L272-L287)
- [lib/sheet.js:390-450](../../../../../lib/sheet.js#L390-L450)
- [lib/sheet.js:452-519](../../../../../lib/sheet.js#L452-L519)
- [lib/sheet.js:522-580](../../../../../lib/sheet.js#L522-L580)

## 结论
v3 数据模型的核心价值在于把两个容易相互污染的职责解耦：渲染事实来源由 `snapshot` 维护，读写便捷性由扁平 `worksheets[].cells` 保障；同时通过 normalize 和 toStoredV3 实现 v2 → v3 的一次性升级。常量配置使系统始终对齐 Excel 的上限，并在写入后留下固定缓冲。整套工作表操作保持纯函数式输入输出，配合 address parsing 工具、增量更新、浅克隆和范围限制，兼顾了正确性、可测试性和可扩展性。