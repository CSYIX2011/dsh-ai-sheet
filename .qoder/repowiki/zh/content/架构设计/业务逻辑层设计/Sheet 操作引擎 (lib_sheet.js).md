# Sheet 操作引擎（lib/sheet.js）

<cite>
**本文引用的文件**
- [lib/sheet.js](../../../../../../lib/sheet.js)
- [lib/cells.js](../../../../../../lib/cells.js)
- [lib/store.js](../../../../../../lib/store.js)
- [test/sheet.test.mjs](../../../../../../test/sheet.test.mjs)
- [package.json](../../../../../../package.json)
</cite>

## 目录

1. [引言](#引言)
2. [项目结构与定位](#项目结构与定位)
3. [v3 数据模型与纯函数边界](#v3-数据模型与纯函数边界)
4. [核心接口一览](#核心接口一览)
5. [单元格地址与范围转换性能](#单元格地址与范围转换性能)
6. [读取逻辑：readCells](#读取逻辑readcells)
7. [写入逻辑：setCells 与 clearRange](#写入逻辑setcells-与-clearrange)
8. [行列扩展与工作表映射构建](#行列扩展与工作表映射构建)
9. [插入与删除行、列的内部重构策略](#插入与删除行列的内部重构策略)
10. [工作表的创建与删除](#工作表的创建与删除)
11. [依赖关系与架构视图](#依赖关系与架构视图)
12. [性能分析与大型表格操作边界](#性能分析与大型表格操作边界)
13. [故障排查与验证路径](#故障排查与验证路径)
14. [总结](#总结)

## 引言

`lib/sheet.js` 是本仓库的 Sheet 操作引擎。它暴露一组面向“读写表格”的纯函数式接口，负责：

- 将外部数据或客户端版本转换为内部 v3 存储结构；
- 在扁平 `cells` 字典与渲染快照 `snapshot` 之间同步单元格的值、公式与尺寸；
- 支持按 A1 记法访问、范围清空、行列插入/删除、工作表增删；
- 为上层 `SheetStore` 提供不可变的数据副本和可提交的结果对象。

本引擎的核心设计原则是：**数据不变性优先、侧效应隔离、读写分离**。所有写操作都基于规范化的副本计算结果，再一次性打包成新的存储对象返回，而不是直接修改原始传入的工作表对象。

## 项目结构与定位

从包元信息可以看出，该工程是一个面向 DeepSeek Harness 插件的 Node 模块，入口导出工具、客户端桥接、本地化资源等能力。Sheet 引擎本身位于 `lib/sheet.js`，并由测试文件和持久化层共同使用。

```mermaid
graph TB
    pkg["包配置 package.json"]
    sheet["工作表引擎 lib/sheet.js"]
    cells["单元格工具 lib/cells.js"]
    store["本地存储 lib/store.js"]
    tests["单元测试 test/sheet.test.mjs"]

    pkg --> sheet
    pkg --> store
    pkg --> tests
    tests --> sheet
    tests --> cells
    tests --> store
    sheet --> cells
    store --> sheet
```

**图表来源**
- [package.json:1-67](../../../../../../package.json#L1-L67)
- [lib/sheet.js:1-200](../../../../../../lib/sheet.js#L1-L200)
- [lib/cells.js:1-59](../../../../../../lib/cells.js#L1-L59)
- [lib/store.js:1-80](../../../../../../lib/store.js#L1-L80)
- [test/sheet.test.mjs:1-20](../../../../../../test/sheet.test.mjs#L1-L20)

**分节来源**
- [package.json:1-20](../../../../../../package.json#L1-L20)
- [lib/sheet.js:1-25](../../../../../../lib/sheet.js#L1-L25)

## v3 数据模型与纯函数边界

### 固定版本约定

Sheet 引擎明确声明：

- 只接受 `v === 3` 作为当前数据格式；
- 对于来自客户端的 `v === 2`，仅在 `toStoredV3` 中做一次升级转换；
- `normalize` 对外拒绝其他任意非法结构，抛出错误；
- 快照 `snapshot` 是渲染与样式的事实来源；
- `worksheets` 是便于工具读写的扁平镜像。

这意味着调用方不能直接构造一个不符合 `normalize`/`buildSnapshot` 语义的对象并期望安全操作。引擎会把外部输入归一化为统一表示后再处理。

### v3 存储结构摘要

| 层级 | 关键字段 | 作用 |
|---|---|---|
| 顶层存储数据 | `v: 3` | 强制版本标记 |
| 顶层存储数据 | `active` | 活动工作表 id |
| 顶层存储数据 | `snapshot` | Univer 风格工作簿快照 |
| 顶层存储数据 | `worksheets` | 扁平工作表数组，每个含 `id/name/cells/rows/cols/widths` |
| 工作簿快照 | `sheets` | 以工作表 id 为键的单元格矩阵镜像 |
| 工作簿快照 | `sheetOrder` | 工作表顺序 |
| 工作表快照 | `cellData` | 二维稀疏矩阵，记录值、富文本、公式、样式 |
| 工作表快照 | `columnData` | 列宽等列级样式 |

```mermaid
flowchart TD
    Start["外部原始数据或客户端保存对象"] --> Normalize["normalize 规范化工序"]
    Normalize --> CheckV3{"是否为 v3？"}
    CheckV3 -->|是| FromV3["提取快照并重建扁平 worksheets"]
    CheckV3 -->|否| CheckV2{"是否为 v2？"}
    CheckV2 -->|是| FromV2["生成扁平 worksheets 与活动表标识"]
    CheckV2 -->|否| Error["抛出：不支持的表格数据格式"]
    FromV3 --> Result["{ worksheets, activeWsId, snapshot, fromV2: false }"]
    FromV2 --> ResultV2["{ worksheets, activeWsId, snapshot: null, fromV2: true }"]
    Result --> End["由上层 setCells/clearRange 等返回新存储"]
    ResultV2 --> End
```

**图表来源**
- [lib/sheet.js:120-199](../../../../../../lib/sheet.js#L120-L199)
- [lib/sheet.js:1-25](../../../../../../lib/sheet.js#L1-L25)

### 纯函数式应用的三个层次

1. **不可变数据更新**  
   写操作通过 `mutableNorm` 复制一份快照再处理。写入前克隆 `sheet.data`，避免修改 Store 中的原始对象；扁平 `cells` 也通过新建字典覆盖原引用。

2. **函数组合**  
   `insertRowsBefore/deleteRows/insertColumnsBefore/deleteColumns` 最终复用统一的 `shiftRowsOrCols`；`commitSheet` 把规范化后的工作表与快照封装成一致返回值。

3. **侧效应隔离**  
   Sheet 引擎自身不读写磁盘；I/O、事务串行、乐观并发校验交给 `lib/store.js`。`sheet.js` 只承诺：相同输入 + 相同状态 → 返回相同结果结构。

**分节来源**
- [lib/sheet.js:1-25](../../../../../../lib/sheet.js#L1-L25)
- [lib/sheet.js:25-60](../../../../../../lib/sheet.js#L25-L60)
- [lib/sheet.js:60-199](../../../../../../lib/sheet.js#L60-L199)

## 核心接口一览

| 接口 | 输入重点 | 主要职责 | 返回要点 |
|---|---|---|---|
| `normalize` | 原始 sheet data、默认行列数 | 解析 v2/v3，构造 worksheets、active、snapshot | 供引擎内部使用 |
| `buildSnapshot` | 工作表名、扁平 workSheets | 从扁平数据构建 Univer 风格快照 | 用于导入或初始化 |
| `buildStoredData` | sheet id、name、workSheets | 新建可持久化存储 | 新建工作表时使用 |
| `toStoredV3` | 工作表上下文、任意 raw | 把 v2 升级回 v3 | PUT 落盘前使用 |
| `worksheetInfo` | sheet 对象 | 列出工作表基本信息 | `{id,name,rows,cols,active}` 数组 |
| `sheetInfo` | sheet 对象 | 读取当前活动工作表及名称映射 | 内部读写辅助 |
| `readCells` | worksheet、range、maxCells | 过滤和排序单元格 | 支持截断统计 |
| `setCells` | worksheet、cells 列表 | 批量写入扁平 cells 和 snapshot | 返回 written/cleared |
| `clearRange` | worksheet、range | 清空区域内内容 | 返回 cleared 与 range |
| `insertRowsBefore` | worksheet、start、count | 在指定行前插入行 | 平移扁平与快照 |
| `deleteRows` | worksheet、start、count | 删除指定行 | 移除重叠合并 |
| `insertColumnsBefore` | worksheet、start、count | 在指定列前插入列 | 平移扁平与快照 |
| `deleteColumns` | worksheet、start、count | 删除指定列 | 移除重叠合并 |
| `createWorksheet` | name | 添加新工作表 | 带新 id |
| `deleteWorksheet` | name | 删除非最后一个工作表 | 更新 active |

**分节来源**
- [lib/sheet.js:201-580](../../../../../../lib/sheet.js#L201-L580)
- [test/sheet.test.mjs:21-200](../../../../../../test/sheet.test.mjs#L21-L200)

## 单元格地址与范围转换性能

`lib/cells.js` 提供底层 A1 地址工具，被 `sheet.js` 在以下路径广泛使用：

- `flattenCellData` 把快照转为扁平 keys；
- `readCells` 过滤区域；
- `setCells` 验证写入地址；
- `clearRange` 判断是否落入目标范围；
- `shiftRowsOrCols` 根据行列坐标重建位置；
- `selLabel` 将范围坐标输出给用户。

### 时间复杂度分析

| 操作 | 关键行为 | 时间复杂度 |
|---|---|---|
| `addr(r, c)` | 零基行号转 A1 地址 | O(k)，k 为列字母长度，最多 3 |
| `colLabel(c)` | 零基列号转列名 | O(k)，逐位模 26 |
| `parseAddr(a)` | 正则匹配 + 列号解析 + 越界检查 | O(k+m)，k 为列名长度，m 为行数字符长度 |
| `parseRange(range)` | 分割冒号 + 两次 parseAddr + 排序最小/最大 | O(1+parseAddr) |
| `usedRange(cells)` | 遍历 flat cells 并 parseAddr | O(n·k) |
| `fitSize(...)` | 常数数学运算 | O(1) |

其中 `n` 是扁平单元格数量，`k` 是 A1 地址字符长度。由于 Excel 最大列为 XFD、最大行为约一百零四万，这些算法在实践中可视为接近常数时间的字符串变换。

### 地址合法性约束

- 行数上限：`ADDR_MAX_ROWS = 1048576`
- 列数上限：`ADDR_MAX_COLS = 16384`
- A0、XFE1 等非合法 Excel 地址会被拒绝；
- 范围两端会自动取较小值与较大值，避免用户写出反向区间；
- 多余分段例如三端区域被视为非法。

**分节来源**
- [lib/cells.js:1-59](../../../../../../lib/cells.js#L1-L59)
- [lib/sheet.js:1-L25](../../../../../../lib/sheet.js#L1-L25)

## 读取逻辑：readCells

### 流程说明

`readCells` 的职责是：根据工作表名称选择目标工作表，可选按 A1 范围过滤，输出稳定的结构化数据，同时支持对超大单元格集合的截断保护。

```mermaid
sequenceDiagram
    participant Caller as "调用方"
    participant Sheet as "sheet.js"
    participant Cells as "cells.js"
    
    Caller->>Sheet: 调用 readCells
    Sheet->>Sheet: normalize(sheet.data)
    Sheet->>Sheet: resolveWorksheet(worksheet)
    alt 指定了 range
        Sheet->>Cells: parseRange(range)
        Cells-->>Sheet: {r1,r2,c1,c2}
        Sheet-->>Caller: 无效时抛错
    end
    Sheet->>Sheet: 遍历扁平 cells
    Sheet->>Cells: parseAddr(a)
    Sheet-->>Caller: 返回有序单元格数组
```

**图表来源**
- [lib/sheet.js:201-250](../../../../../../lib/sheet.js#L201-L250)
- [lib/cells.js:30-59](../../../../../../lib/cells.js#L30-L59)

### 关键细节

- 空值、空字符串、`null`、`undefined` 会被跳过；
- 未指定 range 时返回工作表所有非空单元格；
- 已读取条目先按行再按列排序，保证输出稳定；
- `maxCells` 默认 800，最大允许到 5000；
- 返回对象中包含 `total`、`returned`、`truncated`，方便上层提示数据被截断；
- 返回的行列维度来自实际工作表，不随已用区域缩小。

**分节来源**
- [lib/sheet.js:230-280](../../../../../../lib/sheet.js#L230-L280)
- [test/sheet.test.mjs:26-36](../../../../../../test/sheet.test.mjs#L26-L36)

## 写入逻辑：setCells 与 clearRange

### setCells 的行为契约

`setCells` 接收 `{ worksheet, cells }`，其中 `cells` 是若干 `{ addr, value }` 项。其职责包括：

1. 校验 `cells` 为非空数组；
2. 克隆快照，避免污染 Store 中的原对象；
3. 定位工作表名称对应的扁平 `cells` 和快照 sheet；
4. 逐条验证 A1 地址；
5. 空值删除、非空写入；
6. 同步更新扁平 cells、usedRange、fitSize、快照行列；
7. 调用 `commitSheet` 返回新存储结构。

#### 写入流程图

```mermaid
flowchart TD
    Enter["调用 setCells"] --> Validate["校验 cells 数组"]
    Validate --> Clone["克隆快照并 normalize"]
    Clone --> Resolve["定位目标工作表"]
    Resolve --> Loop["遍历 cells 列表"]
    Loop --> AddrParse["parseAddr 校验地址"]
    AddrParse --> RangeCheck{"行/列是否在合法范围内？"}
    RangeCheck -->|否| ErrAddr["抛出地址/越界错误"]
    RangeCheck -->|是| ValueMap{"value 是否为空？"}
    ValueMap -->|是| DeleteFlat["删除扁平 cells"]
    ValueMap -->|否| WriteFlat["写入扁平 cells"]
    DeleteFlat --> SyncSnap["写入快照并可能删除旧字段"]
    WriteFlat --> SyncSnap
    SyncSnap --> FitCalc["重新计算 usedRange 与 fitSize"]
    FitCalc --> Commit["commitSheet 返回新存储"]
    ErrAddr --> Exit["终止"]
    Commit --> Exit
```

**图表来源**
- [lib/sheet.js:282-348](../../../../../../lib/sheet.js#L282-L348)
- [lib/cells.js:19-29](../../../../../../lib/cells.js#L19-L29)

#### 重要实现特性

- 空值、`null`、`undefined` 在扁平 cells 中转为删除；
- 以字符串开头的值且首字符为 `=` 时，会作为公式写入快照；
- 快照写入使用 `setSnapshotCell`，保留原有 `v/f/s` 等字段中未被覆盖的部分；
- `SHEET_MAX_ROWS`、`SHEET_MAX_COLS` 直接复用 `ADDR_MAX_*` 上限；
- 行/列规模不会无限增长，而是由 `fitSize` 在起步值、已用区域与全局上限之间计算。

### clearRange 的行为契约

`clearRange` 接收 `{ worksheet, range }`，目标是“彻底清空某一矩形区域”。它不仅清理扁平 cells，还处理快照中可能存在的残留单元格。

#### 清空流程图

```mermaid
flowchart TD
    Entry["调用 clearRange"] --> ParseRange["parseRange 校验区域"]
    ParseRange --> Clone["cloneJson 快照并 normalize"]
    Clone --> Resolve["定位目标工作表"]
    Resolve --> CopyFlat["复制扁平 cells"]
    CopyFlat --> ScanFlat["扫描扁平 keys 并删除范围内键"]
    ScanFlat --> SyncRow["同步删除快照行内对应格子"]
    SyncRow --> RemoveEmpty["删除空行"]
    RemoveEmpty --> SnapScan["再次扫描快照矩形区域"]
    SnapScan --> CleanExtra["若扁平没有而快照有则补清"]
    CleanExtra --> UpdateFit["更新 rows/cols"]
    UpdateFit --> Commit["commitSheet 返回新存储"]
```

**图表来源**
- [lib/sheet.js:350-395](../../../../../../lib/sheet.js#L350-L395)
- [lib/cells.js:43-59](../../../../../../lib/cells.js#L43-L59)

#### 为什么需要两次清理

第一次扫描针对扁平 `cells`，第二次扫描针对 `snapshot.cellData`。这样即使某些单元格只存在于快照中（例如之前设置样式但后续值变化），也能被彻底清除。这也是测试中验证 `cellData['0']` 被置为 `undefined` 的原因。

**分节来源**
- [lib/sheet.js:282-395](../../../../../../lib/sheet.js#L282-L395)
- [test/sheet.test.mjs:43-72](../../../../../../test/sheet.test.mjs#L43-L72)

## 行列扩展与工作表映射构建

### 自动扩展策略

`usedRange` 通过遍历 flat `cells` 计算最大行号和列号；`fitSize` 在此基础上：

- 增加 `SHEET_GROW_ROWS = 200`、`SHEET_GROW_COLS = 20` 的余量；
- 不低于 `SHEET_MIN_ROWS = 500`、`SHEET_MIN_COLS = 50`；
- 不超过 `SHEET_MAX_ROWS / SHEET_MAX_COLS`；
- 不主动缩小于当前 `curRows/curCols`，防止误删已有可视容量。

这种设计适合“边写边看”的交互场景：写入新远端坐标后立刻获得足够空白区域，而不必频繁扩容。

### 工作表映射动态构建

`worksheetInfo` 对传入的 sheet 数据进行完整 `normalize`，然后将每个工作表投影为：

- `id`
- `name`
- `rows`
- `cols`
- `active`：是否等于活动表 id

```mermaid
erDiagram
  WORKBOOK_SNAPSHOT {
    string id PK
    string name
    string appVersion
  }

  WORKSHEET_SNAPSHOT {
    string id PK
    string name
    integer rowCount
    integer columnCount
  }

  FLAT_WORKSHEET {
    string id PK
    string name
    integer rows
    integer cols
  }

  CELL_DICT {
    string addr PK
    text value
  }

  SNAPSHOT_SHEETS ||--o{ CELL_DICT : "cellData 二维映射"
  FLAT_WORKSHEEET ||--o{ CELL_DICT : "扁平键"
```

注意：这个实体图仅用于表达概念，并非真实数据库结构。

**图表来源**
- [lib/sheet.js:25-60](../../../../../../lib/sheet.js#L25-L60)
- [lib/sheet.js:60-119](../../../../../../lib/sheet.js#L60-L119)
- [lib/sheet.js:201-220](../../../../../../lib/sheet.js#L201-L220)

**分节来源**
- [lib/sheet.js:25-60](../../../../../../lib/sheet.js#L25-L60)
- [lib/sheet.js:60-119](../../../../../../lib/sheet.js#L60-L119)
- [lib/sheet.js:201-220](../../../../../../lib/sheet.js#L201-L220)

## 插入与删除行、列的内部重构策略

### 统一的轴方向操作

所有插入/删除操作最终汇聚到 `shiftRowsOrCols`，按轴区分行或列：

```mermaid
flowchart TD
    Call["insertRowsBefore/deleteRows/..."] --> Core["shiftRowsOrCols"]
    Core --> ValidateStart{"start 是否合法？"}
    ValidateStart -->|否| ErrStart["抛出行号或列标识错误"]
    ValidateStart --> ValidateCount{"count 是否为 1–50？"}
    ValidateCount -->|否| ErrCount["抛出行/列数量错误"]
    ValidateCount --> BoundCheck{"插入后是否超过上限？"}
    BoundCheck -->|是| ErrLimit["超出最大行列数"]
    BoundCheck --> Rebuild["重建扁平 cells"]
    Rebuild --> ShiftAxis["按 axis 重映射 r/c"]
    ShiftAxis --> UpdateBounds["更新 ws.rows/ws.cols"]
    UpdateBounds --> SnapShift["平移 snapshot cellData 与 mergeData"]
    SnapShift --> Finish["返回统一动作结果"]
```

**图表来源**
- [lib/sheet.js:401-495](../../../../../../lib/sheet.js#L401-L495)
- [lib/sheet.js:497-580](../../../../../../lib/sheet.js#L497-L580)

### 核心算法：索引平移与删除判定

```mermaid
flowchart TD
    Start(["进入 shiftIndex"]) --> GetIdx["获取待移动索引 idx"]
    GetIdx --> IsInsert{"是否插入操作？"}
    IsInsert -->|是| InsertBranch{"idx >= start？"}
    InsertBranch -->|是| MoveRight["返回 idx + count"]
    InsertBranch -->|否| KeepLeft["保持 idx 不变"]
    IsInsert -->|否| DeleteBranch{"idx 是否在 [start, start+count) 内？"}
    DeleteBranch -->|是| MarkDelete["返回 null，表示被删除"]
    DeleteBranch -->|否| OutOfDelete{"idx >= start+count？"}
    OutOfDelete -->|是| MoveLeft["返回 idx - count"]
    OutOfDelete -->|否| KeepOriginal["保持 idx 不变"]
    MoveRight --> End(["退出"])
    KeepLeft --> End
    MarkDelete --> End
    MoveLeft --> End
    KeepOriginal --> End
```

**图表来源**
- [lib/sheet.js:401-L425](../../../../../../lib/sheet.js#L401-L425)

### 数据结构重组策略

| 结构 | 插入行为 | 删除行为 |
|---|---|---|
| 扁平 `cells` | 大于等于起始位置的键被向后平移 | 落在删除区间内的键被丢弃；后面的键前移 |
| `ws.rows` / `ws.cols` | 加 `count` | 减 `count`，下限为 1 |
| `snapshot.cellData` | 逐个单元格按轴平移，超界跳过 | 相交单元格删除并清理空行 |
| `snapshot.mergeData` | 起止点同样平移，跨删除区间合并项直接丢弃 | 与删除区间相交则整项删除 |
| `snapshot.rowCount/columnCount` | 与 ws 行列对齐 | 与 ws 行列对齐 |

### 安全性约束

- 行号必须是从 1 开始的整数；
- 列号通过字母解析；
- `count` 必须在 1 到 50 之间，不隐式 clamp，以便出错时能传递原始值；
- 插入会检查最终规模；删除时不允许起点超出当前大小；
- 单元格坐标超过 `SHEET_MAX_ROWS` / `SHEET_MAX_COLS` 会被跳过，防止脏数据产生越界布局。

**分节来源**
- [lib/sheet.js:401-L520](../../../../../../lib/sheet.js#L401-L520)
- [test/sheet.test.mjs:56-80](../../../../../../test/sheet.test.mjs#L56-L80)

## 工作表的创建与删除

### createWorksheet

新增工作表时：

1. 校验名称非空且不超过 64 字符；
2. 检查是否存在同名校验；
3. 分配形如 `uws_时间戳_随机后缀` 的 id；
4. 写入扁平 worksheet；
5. 如果存在快照，则在 `snapshot.sheets` 和 `sheetOrder` 中追加同名快照项；
6. 返回包含新数据、活动表维度、新工作表 id 的结果。

### deleteWorksheet

删除工作表时：

1. 名称必须非空；
2. 目标工作表必须存在；
3. 禁止删除最后一个工作表；
4. 从扁平 worksheets 列表中移除；
5. 如果活动表是所删工作表，活动表回退到剩余第一个；
6. 同步清理快照中同名项及其 `sheetOrder` 索引；
7. 返回新存储结构与活动表信息。

这种行为与测试中“已存在工作表名应失败、最后一个工作表不可删除、删除后无重名”的预期一致。

**分节来源**
- [lib/sheet.js:522-576](../../../../../../lib/sheet.js#L522-L576)
- [test/sheet.test.mjs:82-99](../../../../../../test/sheet.test.mjs#L82-L99)

## 依赖关系与架构视图

### 模块依赖

```mermaid
graph LR
    Sheet["lib/sheet.js<br/>工作表引擎"] --> Cells["lib/cells.js<br/>A1 地址工具"]
    Store["lib/store.js<br/>本地 JSON 存储"] --> Sheet
    Tests["test/sheet.test.mjs<br/>行为验证"] --> Sheet
    Tests --> Cells
    Tests --> Store
```

**图表来源**
- [lib/sheet.js:1-L25](../../../../../../lib/sheet.js#L1-L25)
- [lib/store.js:1-L30](../../../../../../lib/store.js#L1-L30)
- [test/sheet.test.mjs:1-L20](../../../../../../test/sheet.test.mjs#L1-L20)

### 数据写入一次生命周期

```mermaid
sequenceDiagram
    participant Client as "客户端或上层业务"
    participant Store as "SheetStore"
    participant Sheet as "sheet.js"
    participant Disk as "文件系统"

    Client->>Store: 调用 updateSheet/createSheet
    Store->>Store: mutate() 深拷贝草稿
    Store->>Sheet: 执行纯函数写操作
    Sheet-->>Store: 返回 {data, rows, cols, ...extra}
    Store->>Disk: #writeJson(tmp -> fsync -> rename)
    Disk-->>Store: 成功
    Store->>Store: this.data = draft
    Store-->>Client: 返回最新版本
```

**图表来源**
- [lib/store.js:120-180](../../../../../../lib/store.js#L120-L180)
- [lib/sheet.js:282-395](../../../../../../lib/sheet.js#L282-L395)

**分节来源**
- [lib/sheet.js:1-L25](../../../../../../lib/sheet.js#L1-L25)
- [lib/store.js:1-L150](../../../../../../lib/store.js#L1-L150)

## 性能分析与大型表格操作边界

### 复杂度汇总表

| 接口 | 典型场景 | 时间复杂度 | 空间代价 |
|---|---|---|---|
| `normalize` | v3 导入 | O(w + n) | 拷贝快照 + 构建扁平数组 |
| `buildSnapshot` | 扁平数据生成快照 | O(n + m) | 新建二维 `cellData` |
| `readCells` | 全表读取 | O(n) | 输出数组最多 `maxCells` |
| `readCells(range)` | 区域读取 | O(n) 扫描 + O(q) 过滤 | q 为范围内元素 |
| `setCells` | 单格更新 | O(k + |cells|) | 新扁平字典 + 新快照 |
| `clearRange` | 区域清空 | O(n + w×h) | 重写 cellData |
| `insertRowsBefore(i, n)` | 插入行 | O(n_cells + m_merge) | 重建扁平 dict + 新 cellData |
| `deleteRows(i, n)` | 删除行 | O(n_cells + m_merge) | 重建扁平 dict + 新 cellData |
| `insertColumnsBefore(j, n)` | 插入列 | O(n_cells + m_merge) | 同上，按列平移 |
| `deleteColumns(j, n)` | 删除列 | O(n_cells + m_merge) | 同上 |
| `createWorksheet` | 新建工作表 | O(1 + s) | s 为快照 sheets 数量 |
| `deleteWorksheet` | 删除工作表 | O(w + s) | 重排列表和快照索引 |

这里 `w` 是工作表数量，`n` 是扁平单元格数，`m_merge` 是合并单元格数量，`q` 是区域命中数，`w×h` 是清空区域的面积。

### 大型表格瓶颈与缓解建议

| 问题 | 原因 | 缓解策略 |
|---|---|---|
| 全表读取过大 | `Object.keys(ws.cells)` 遍历全部键 | 始终使用 `range` 限制返回范围；增大 `maxCells` 但要控制上限 |
| 区域清空过慢 | `clearRange` 二次扫描区域和快照 | 尽量避免大面积重复清空；批量化写入前先预估影响范围 |
| 行列操作慢 | 整表扁平字典和二维快照重建 | 单次 `count` 不超过 50；避免频繁大规模移位 |
| 快照内存放大 | 未用单元格仍可能占据二维结构键 | 写入空值时会删除键并尝试清理空行，但仍需控制历史变更 |
| 频繁 `JSON.stringify/parse` | `cloneJson` 深拷贝快照 | 对大批量操作尽量合并为单次调用 |

### 基准测试路径

当前仓库未提供专用性能基准脚本；可直接用 Node 测试模式验证行为和稳定性：

- 运行整个测试套件：[Node test runner 与 sheet.test.mjs 入口](../../../../../../test/sheet.test.mjs#L1-L10)
- 关注写扩散、范围清空、行列位移相关断言：[写入、清空、行列、边界与版本断言](../../../../../../test/sheet.test.mjs#L26-L120)
- 如需自行构造大数据基准，可参考：
  - v2 升级到 v3 的写入方式：[v2 to v3 调用路径](../../../../../../lib/sheet.js#L180-L199)
  - `insertRowsBefore/deleteRows/insertColumnsBefore/deleteColumns` 的参数契约：[行/列接口定义](../../../../../../lib/sheet.js#L497-L520)

**分节来源**
- [lib/sheet.js:25-60](../../../../../../lib/sheet.js#L25-L60)
- [lib/sheet.js:230-520](../../../../../../lib/sheet.js#L230-L520)
- [test/sheet.test.mjs:26-L120](../../../../../../test/sheet.test.mjs#L26-L120)

## 故障排查与验证路径

### 常见错误类型

| 错误类别 | 触发条件 | 推荐处理 |
|---|---|---|
| 不支持的数据格式 | `raw.v` 不是 3 且无法识别为 2 | 确保客户端 PUT 前调用 `toStoredV3` |
| 表格数据损坏 | 有效 v3 中没有工作表 | 检查上传的快照或 flatten 产物 |
| 工作表不存在 | `resolveWorksheet` 找不到名称 | 先通过 `worksheetInfo` 查询可用工作表 |
| 无效区域 | `range` 不符合 A1:A1 或 A1:B2 语法 | 检查前端选区构造逻辑 |
| 无效单元格地址 | `parseAddr` 返回 null | 使用 `addr/r`/`c` 构造而不是拼接字符串 |
| 行/列号越界 | 写入坐标超过 Excel 上限 | 限制编辑区域或使用滚动懒加载 |
| 行数无效 | insert/delete 行号不是从 1 开始的整数 | 前端显示时转为 1 基 |
| 列编号非法 | 列不在 A–XFD 范围内 | 限制用户只能使用合法列字母 |
| 数量非法 | `count` 不是 1–50 的整数 | 在 UI 上将增量按钮限制到允许范围 |
| 工作表名称冲突 | 同名工作表已存在 | 自动生成或显式提示用户更改 |
| 删除最后一个工作表 | 工作表数组只剩一项 | 禁止删除，改为清空内容 |

### 验证断言对照

| 场景 | 测试断言依据 |
|---|---|
| v2 升级为 v3 | 确认 `data.v === 3`、snapshot 存在、flat cells 内容正确 |
| setCells 保留样式 | 快照中 `s` 字段保留，值变为新值，公式仍保持 `f` 结构 |
| clearRange 清除快照 | `cellData[row][col]` 消失，甚至整行被清理 |
| 行/列插入或删除 | 原数据下移或左移，行列维度调整合理 |
| 边界错误 | 负行号、越界、非法列符号、Z级列以外的地址均抛错 |
| 多工作表增删 | 重名拒绝、最后一个不可删、快照索引同步 |

**分节来源**
- [lib/sheet.js:120-199](../../../../../../lib/sheet.js#L120-L199)
- [lib/sheet.js:282-520](../../../../../../lib/sheet.js#L282-L520)
- [lib/cells.js:15-47](../../../../../../lib/cells.js#L15-L47)
- [test/sheet.test.mjs:26-L120](../../../../../../test/sheet.test.mjs#L26-L120)

## 总结

`lib/sheet.js` 是一个以 v3 数据模型为中心、严格区分读写职责的 Sheet 操作引擎。它的技术特征可以概括为：

1. **模型稳定**：强制 v3，v2 仅在入口处升级，快照与扁平镜像职责清晰；
2. **读写解耦**：`snapshot` 维护值和样式事实，`worksheets` 提供工具可读写的扁平字典；
3. **纯函数式核心**：所有写方法返回新结构，副作用被限制在 I/O 层；
4. **安全的地址系统**：A1 地址解析、范围计算和 Excel 极限一致；
5. **可扩展但受控的操作**：行列插删统一迁移，附带合并区域、快照与维度同步；
6. **适合交互型表格**：自动扩展行列容量，同时通过 `maxCells`、范围参数和批量操作限制保护性能。

对于大型表格使用者，最重要的实践是：**尽可能使用范围参数、合并小批量写入、限制单行/列操作数量**，并在前端侧避免构造超过 Excel 能力的地址。这样既能享受引擎带来的不可变数据结构优势，又能控制内存和重建成本。