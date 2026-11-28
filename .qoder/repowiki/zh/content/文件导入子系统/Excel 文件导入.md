# Excel 文件导入

<cite>
**本文引用的文件**   
- [lib/import/xlsx.js](../../../../../lib/import/xlsx.js)
- [lib/import/shared.js](../../../../../lib/import/shared.js)
- [lib/sheet.js](../../../../../lib/sheet.js)
- [lib/app.js](../../../../../lib/app.js)
- [lib/cells.js](../../../../../lib/cells.js)
- [package.json](../../../../../package.json)
- [test/import.test.mjs](../../../../../test/import.test.mjs)
</cite>

## 目录
1. [简介](#简介)
2. [项目结构与定位](#项目结构与定位)
3. [核心组件](#核心组件)
4. [架构总览](#架构总览)
5. [详细组件分析](#详细组件分析)
6. [依赖关系分析](#依赖关系分析)
7. [性能与内存优化](#性能与内存优化)
8. [导入配置选项](#导入配置选项)
9. [错误处理与故障排查](#错误处理与故障排查)
10. [结论](#结论)

## 简介
本模块负责将本地或宿主提供的 Excel 文件解析为系统内部可存储、可查询的工作表数据。它支持 `.xlsx` 和 `.xls` 两种格式，并通过 xlsx 库进行工作表遍历、文本值提取和安全裁剪，最终把结果适配到 v3 数据模型，供表格读写操作使用。

## 项目结构与定位
Excel 导入逻辑主要集中在 `lib/import` 目录：
- `xlsx.js` 负责解析 Excel 文件，遍历工作表并生成扁平的单元格映射。
- `shared.js` 提供文件格式识别、大小限制、安全范围裁剪以及工作表名称与行列表构建工具。
- `sheet.js` 定义 v3 数据存储结构，并提供快照构建、规范化与行列尺寸计算等逻辑。
- `app.js` 作为对外接口入口，统一协调解析、构建工作表和持久化流程。
- `cells.js` 提供单元格地址解析与转换能力。

```mermaid
graph TB
    A["应用调用层<br/>lib/app.js"] --> B["Excel 解析器<br/>lib/import/xlsx.js"]
    A --> C["通用导入工具<br/>lib/import/shared.js"]
    A --> D["v3 数据模型<br/>lib/sheet.js"]
    B --> E["xlsx 第三方库"]
    B --> F["单元格地址工具<br/>lib/cells.js"]
    C --> F
    C --> D
```

图表来源
- [lib/app.js:1-60](../../../../../lib/app.js#L1-L60)
- [lib/import/xlsx.js:1-61](../../../../../lib/import/xlsx.js#L1-L61)
- [lib/import/shared.js:1-60](../../../../../lib/import/shared.js#L1-L60)
- [lib/sheet.js:1-40](../../../../../lib/sheet.js#L1-L40)

章节来源
- [lib/import/xlsx.js:1-61](../../../../../lib/import/xlsx.js#L1-L61)
- [lib/import/shared.js:1-60](../../../../../lib/import/shared.js#L1-L60)
- [lib/sheet.js:1-120](../../../../../lib/sheet.js#L1-L120)

## 核心组件
- **Excel 解析器**：加载 xlsx 库、读取文件、遍历工作表对象、过滤前缀属性、提取显示文本，并基于非空单元格推断最大行列。
- **共享工具**：路径校验、文件大小上限、格式检测（包括无扩展名时的二进制签名判断）、工作表裁剪、预览文本生成和工作表数组构建。
- **v3 数据模型**：将导入的扁平单元格转为 v3 snapshot 快照，并维护活跃工作表、行列尺寸和列宽等元信息。
- **操作接口**：暴露 `opImportSpreadsheet` 等方法，串联解析、构建工作表和创建新表格。

章节来源
- [lib/import/xlsx.js:1-61](../../../../../lib/import/xlsx.js#L1-L61)
- [lib/import/shared.js:1-131](../../../../../lib/import/shared.js#L1-L131)
- [lib/sheet.js:1-120](../../../../../lib/sheet.js#L1-L120)
- [lib/app.js:1-200](../../../../../lib/app.js#L1-L200)

## 架构总览
下面的时序图展示从外部文件到 v3 存储数据的完整导入流程：

```mermaid
sequenceDiagram
    participant Call as "调用方"
    participant App as "应用接口<br/>app.js"
    participant Parser as "Excel 解析器<br/>xlsx.js"
    participant XLSX as "xlsx 库"
    participant Shared as "共享工具<br/>shared.js"
    participant Model as "v3 数据模型<br/>sheet.js"
    participant Store as "数据存储"

    Call->>App: "opImportSpreadsheet(path)"
    App->>Parser: "readSpreadsheet(path)"
    Parser->>XLSX: "readFile(...)"
    XLSX-->>Parser: "工作簿对象"
    Parser->>Parser: "遍历工作表<br/>提取文本值"
    Parser-->>App: "tables（含 cells、maxR、maxC）"
    App->>Shared: "buildImportWorksheets(tables)"
    Shared->>Model: "usedRange / fitSize"
    Shared-->>App: "worksheets"
    App->>Store: "createUniqueSheet(name, worksheets)"
    Store-->>Call: "导入结果（工作表 ID、来源、是否截断）"
```

图表来源
- [lib/app.js:150-234](../../../../../lib/app.js#L150-L234)
- [lib/import/xlsx.js:18-61](../../../../../lib/import/xlsx.js#L18-L61)
- [lib/import/shared.js:60-131](../../../../../lib/import/shared.js#L60-L131)
- [lib/sheet.js:40-120](../../../../../lib/sheet.js#L40-L120)

## 详细组件分析

### Excel 解析器（xlsx.js）
该模块承担以下职责：
- 动态引入 xlsx 库，避免不必要的启动依赖。
- 通过 `assertReadableFile` 和 `detectFileKind` 保证文件存在、可读、大小合法且格式受支持。
- 调用 xlsx 的 `readFile` 获得工作簿对象，枚举 `SheetNames`。
- 对每个工作表执行 `sheetToCells`：
  - 跳过以 `!` 开头的前缀键。
  - 优先取 `cell.w`（格式化后的显示值），回退到 `cell.v`（原始值）。
  - 忽略空字符串、null、undefined 和非空地址。
  - 利用 `parseAddr` 解析单元格地址，再经 `addr` 转成稳定的坐标键。
  - 跟踪 `maxR`、`maxC`，以便后续裁剪。
- 调用 `clampTable` 裁剪过大范围，并生成预览片段。
- 返回统一结构的解析结果，包含 `kind`、`name`、`tables` 数组。

```mermaid
flowchart TD
    Start["开始：接收文件路径"] --> Validate["校验可读性和大小"]
    Validate --> Detect["检测文件格式"]
    Detect --> Read["调用 xlsx readFile"]
    Read --> CheckSheets{"存在工作表？"}
    CheckSheets -- 否 --> ErrorEmpty["抛出无工作表错误"]
    CheckSheets -- 是 --> LoopSheets["遍历工作表名称"]
    LoopSheets --> ParseCell["遍历工作表键<br/>跳过 '!' 前缀"]
    ParseCell --> GetValue["取值 w 优先，否则 v"]
    GetValue --> FilterEmpty{"值为空？"}
    FilterEmpty -- 是 --> NextKey["跳过当前键"]
    FilterEmpty -- 否 --> ParseAddr["解析地址"]
    ParseAddr --> MapCell["写入 cells[key]"]
    MapCell --> UpdateBounds["更新 maxR/maxC"]
    UpdateBounds --> NextKey
    NextKey --> Clamp["安全裁剪"]
    Clamp --> Collect["收集 tables"]
    Collect --> End["返回解析结果"]
    ErrorEmpty --> End
```

图表来源
- [lib/import/xlsx.js:12-61](../../../../../lib/import/xlsx.js#L12-L61)
- [lib/import/shared.js:1-35](../../../../../lib/import/shared.js#L1-L35)

#### 数据类型处理策略
- **值优先级**：先尝试 `cell.w`，它是 xlsx 渲染后的“显示值”；若不存在则回退到 `cell.v`。这使导入结果更接近网页端可见文本。
- **类型强制为字符串**：所有保留值都会转为 `String(value)`。这意味着数字、布尔、日期等在存储阶段被序列化为纯文本。
- **空值过滤**：仅保留有效、非空的显示文本，以减少无效单元格污染数据边界。
- **公式处理**：当前实现没有直接解析 `cell.f`；如果用户希望保持公式原文，需要依赖上层在写入时使用 sheet.js 中公式检测逻辑。就 xlsx 解析而言，导入的是文本表示，而非公式语法本身。

章节来源
- [lib/import/xlsx.js:8-61](../../../../../lib/import/xlsx.js#L8-L61)
- [lib/sheet.js:20-40](../../../../../lib/sheet.js#L20-L40)

### 合并单元格处理策略
当前 Excel 导入模块**没有显式处理 xlsx 的合并区域**。其策略可以概括为：
- **不追踪合并元数据**：解析器只读取工作表中定义的单个单元格键，不会单独解析合并区间集合。
- **起始单元标记缺失**：由于最终输出是扁平的 `{ 地址: 文本 }` 映射，合并区域不会被记录为独立结构体。
- **覆盖区域填充规则**：根据测试与行为，xlsx 库通常会把合并区域的多个目标单元格也写出对应的值键，因此文本会出现在对应地址上。这属于“间接覆盖”，不是通过显式合并字段推导。
- **对导出影响**：后续构建 v3 snapshot 时只关注单元格值是否为空、是否为公式，不写入合并信息。因此，合并在导入阶段表现为普通已填充单元格；样式和合并布局不会自动继承到 v3 存储中。

建议理解方式：

```mermaid
flowchart TD
    MergeStart["Excel 合并区域"] --> XLSXRead["xlsx 库展开为单元格"]
    XLSXRead --> Flatten["转为扁平 cells 映射"]
    Flatten --> NoMergeMeta["不保存合并元信息"]
    NoMergeMeta --> V3Snap["写入 v3 快照"]
    V3Snap --> Render["渲染/工具读写"]
```

图表来源
- [lib/import/xlsx.js:12-38](../../../../../lib/import/xlsx.js#L12-L38)
- [lib/sheet.js:60-120](../../../../../lib/sheet.js#L60-L120)

章节来源
- [lib/import/xlsx.js:12-61](../../../../../lib/import/xlsx.js#L12-L61)
- [lib/sheet.js:60-120](../../../../../lib/sheet.js#L60-L120)

### 公式、样式与批注的处理方式
- **公式**：
  - 当前 Excel 导入路径主要读取显示值；如果需要保留公式语法，应使用能直接保留公式的结构并在写入 v3 时使用公式节点。
  - 在 v3 数据模型中，公式可通过 cellData 中以 `=` 开头的字符串转换为 `{ f }` 节点，由 `flattenCellData` 和 `buildSnapshot` 处理。
- **样式**：
  - xlsx.js 未解析并传递 xlsx 的样式节点；shared.js 的构建过程也不构造 `widths` 以外的样式信息。
  - 因此，当前导入默认丢弃字体、边框、背景色等样式。
- **批注与注释**：
  - 解析器未访问批注或注释相关属性。批注内容不会被加入导入结果。

如果需要增强公式和样式支持，应在 `sheetToCells` 中捕获更多字段，或在 shared.js 的数据构建阶段向 v3 snapshot 扩展额外属性。

章节来源
- [lib/import/xlsx.js:8-38](../../../../../lib/import/xlsx.js#L8-L38)
- [lib/sheet.js:40-120](../../../../../lib/sheet.js#L40-L120)

### 工作表名称映射与命名
- 每个工作表使用原 `SheetNames` 中的名称。
- `safeWorksheetName` 会将名称裁剪至 64 个字符，并允许回退到默认名称。
- 导入后，sheets API 返回的工作表名称来自 `buildImportWorksheets`。

章节来源
- [lib/import/xlsx.js:40-61](../../../../../lib/import/xlsx.js#L40-L61)
- [lib/import/shared.js:110-131](../../../../../lib/import/shared.js#L110-L131)

### 空行、空列过滤与数据范围优化
- Excel 端的空值过滤发生在 `sheetToCells`：只有非空显示值才会进入 cells。
- 安全裁剪发生在 `clampTable`：超过导入行上限、列上限或单元格总数的单元格会被丢弃，并标记 `truncated`。
- 已用区域计算发生在 `usedRange`：扫描 cells 键的最小/最大行列。
- 合适尺寸计算发生在 `fitSize`：在已用区域基础上增加缓冲行数/列数，并限制在 v3 模型的上限和最小起步尺寸之间。

```mermaid
flowchart TD
    RawCells["原始单元格映射"] --> Clamp["clampTable 裁剪"]
    Clamp --> Used["usedRange 计算已用区域"]
    Used --> Fit["fitSize 计算合适行列"]
    Fit --> Snapshot["构建 v3 快照"]
```

图表来源
- [lib/import/shared.js:80-131](../../../../../lib/import/shared.js#L80-L131)
- [lib/sheet.js:20-80](../../../../../lib/sheet.js#L20-L80)

章节来源
- [lib/import/xlsx.js:12-61](../../../../../lib/import/xlsx.js#L12-L61)
- [lib/import/shared.js:70-131](../../../../../lib/import/shared.js#L70-L131)
- [lib/sheet.js:20-80](../../../../../lib/sheet.js#L20-L80)

### 与 v3 数据模型的适配与数据结构转换
导入结果的生命周期大致如下：

1. **解析阶段**：`xlsx.js` 返回 `tables`，每个 table 包含：
   - `name`：工作表名称。
   - `cells`：扁平坐标到文本值的映射。
   - `maxR`、`maxC`：源文件中出现过的最大行列。
   - `truncated`：是否因上限被截断。
   - `preview`：前两行前几个非空值的预览文本。

2. **工作表构建阶段**：`shared.js` 的 `buildImportWorksheets` 将每个 table 转换为 v3 所需的 worksheet 项：
   - 生成带时间戳后缀的稳定 `id`。
   - 使用 `safeWorksheetName` 规范化名称。
   - 使用 `usedRange` 与 `fitSize` 计算 `rows`、`cols`。
   - 保留 cells 副本。

3. **快照构建阶段**：`sheet.js` 的 `buildSnapshot` 把 worksheet 列表转换为 workbook snapshot：
   - 为每个工作表建立 cellData。
   - 对以 `=` 开头的字符串视为公式节点。
   - 维护 sheetOrder 和列宽（宽度目前仅在明确提供时写入）。

4. **存储阶段**：`opImportSpreadsheet` 调用 store 创建新表，并把来源路径、来源类型、是否截断等信息一并返回。

```mermaid
classDiagram
    class ImportTable {
        +string name
        +Object cells
        +number maxR
        +number maxC
        +boolean truncated
        +string preview
    }

    class Worksheet {
        +string id
        +string name
        +Object cells
        +number rows
        +number cols
    }

    class SnapshotSheet {
        +string id
        +string name
        +number rowCount
        +number columnCount
        +Object cellData
        +Object columnData
    }

    ImportTable --> Worksheet : "shared.js 转换"
    Worksheet --> SnapshotSheet : "sheet.js 快照"
```

图表来源
- [lib/import/xlsx.js:40-61](../../../../../lib/import/xlsx.js#L40-L61)
- [lib/import/shared.js:110-131](../../../../../lib/import/shared.js#L110-L131)
- [lib/sheet.js:60-120](../../../../../lib/sheet.js#L60-L120)

章节来源
- [lib/import/xlsx.js:40-61](../../../../../lib/import/xlsx.js#L40-L61)
- [lib/import/shared.js:110-131](../../../../../lib/import/shared.js#L110-L131)
- [lib/sheet.js:60-140](../../../../../lib/sheet.js#L60-L140)

## 依赖关系分析

```mermaid
graph LR
    APP["app.js"] --> IMPORT_XLSX["import/xlsx.js"]
    APP --> IMPORT_SHARED["import/shared.js"]
    IMPORT_XLSX --> CELLS["cells.js"]
    IMPORT_SHARED --> CELLS
    IMPORT_SHARED --> SHEET["sheet.js"]
    IMPORT_XLSX --> XLSX_PKG["xlsx 包"]
```

图表来源
- [lib/app.js:1-30](../../../../../lib/app.js#L1-L30)
- [lib/import/xlsx.js:1-10](../../../../../lib/import/xlsx.js#L1-L10)
- [lib/import/shared.js:1-10](../../../../../lib/import/shared.js#L1-L10)
- [package.json:50-62](../../../../../package.json#L50-L62)

章节来源
- [lib/app.js:1-100](../../../../../lib/app.js#L1-L100)
- [package.json:50-62](../../../../../package.json#L50-L62)

## 性能与内存优化
现有代码已经内置多项防御性限制：

- **文件大小上限**：`IMPORT_MAX_BYTES` 限制单个导入文件为 50 MB。
- **行、列上限**：`IMPORT_MAX_ROWS=20000`，`IMPORT_MAX_COLS=512`。
- **单元格数量上限**：`IMPORT_MAX_CELLS=300000`。
- **表格裁剪**：`clampTable` 遇到超限行列或单元格总数后停止累计并设置 `truncated`。
- **空闲前缀跳过**：`sheetToCells` 跳过以 `!` 开头的所有 xlsx 内部键。
- **惰性加载**：xlsx 库在解析前才动态 import，减少主包体积和启动成本。

优化建议：
- 对超大文件应先通过外部工具拆分或抽样。
- 如果需要更高并发导入，应避免单线程批量读取多张极大工作表；可在调用层控制并发任务数量。
- 不要盲目增大导入上限，因为裁剪后仍然会产生扁平 cells 映射，可能占用较多内存。
- 如果仅需少量工作表，可以在上层筛选后再调用导入。
- 对于只需预览的场景，可以考虑提前终止较大文件的深度解析。

章节来源
- [lib/import/shared.js:10-30](../../../../../lib/import/shared.js#L10-L30)
- [lib/import/shared.js:80-131](../../../../../lib/import/shared.js#L80-L131)
- [lib/import/xlsx.js:12-38](../../../../../lib/import/xlsx.js#L12-L38)
- [package.json:50-62](../../../../../package.json#L50-L62)

## 导入配置选项
当前 `opImportSpreadsheet` 支持的选项较少，重点参数如下：

| 选项 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `path` | 字符串 | 必填 | 要导入的 Excel 文件绝对路径。 |
| `name` | 字符串 | 文件基础名称 | 新表格的名称；如果未提供，则使用文件名。 |

目前的行为特点：
- **工作表选择**：没有 `sheets`、`selectedSheets` 或 `includeSheets` 等选项，会遍历全部可用工作表。
- **数据类型强制**：不能在此处设置强制类型策略；数值和日期等都会被转为字符串。
- **格式化选项**：不提供样式保留或清洗开关；导入结果是文本与基础 v3 结构。
- **错误行为**：文件为空、不存在、格式不支持或没有任何工作表时会抛出错误。

如果需要更精细的导入配置，应在 `xlsx.js` 和 `shared.js` 中新增参数，例如：
- `selectedSheets`：指定工作表名称数组。
- `forceType`：例如 `'string' | 'raw' | 'formula'`。
- `keepStyle`：决定是否尝试保留部分样式或列宽。
- `maxRows`、`maxCols`、`maxCells`：按需调整裁剪阈值。

章节来源
- [lib/app.js:210-234](../../../../../lib/app.js#L210-L234)
- [lib/import/xlsx.js:20-61](../../../../../lib/import/xlsx.js#L20-L61)
- [lib/import/shared.js:10-30](../../../../../lib/import/shared.js#L10-L30)

## 错误处理与故障排查

常见错误及原因：
| 现象 | 可能原因 | 排查方法 |
| --- | --- | --- |
| “需要文件的绝对路径” | 传入相对路径 | 使用平台兼容的路径工具转换为绝对路径。 |
| “文件不存在或不可读” | 文件被删除或权限不足 | 检查文件系统状态和进程权限。 |
| “文件是空的” | 上传或复制失败产生空文件 | 检查文件大小是否大于 0。 |
| “文件过大” | 文件超过 50 MB | 使用外部工具拆分或压缩预览集。 |
| “无法识别的文件格式” | 扩展名与实际内容不符或不是支持格式 | 确认实际格式为 xlsx、xls、docx 或 pdf。 |
| “读取 Excel 失败” | xlsx 库解析出错 | 检查 Excel 文件是否损坏。 |
| “文件里没有任何工作表” | 成功读取但未找到 SheetNames | 确认文件不是空的模板或仅含隐藏空表。 |
| “文件里没有可导入的数据” | 所有工作表都经过裁剪后变为空 | 检查是否有非空单元格或扩大导入限制。 |

验证示例参考测试：
- Excel 多工作表读取与文本值检查。
- 无扩展名附件按内容识别。
- docx、pdf 表格导入。
- 各种异常分支的拒绝行为。
- 端到端导入后读取单元格和列出工作表。

```mermaid
flowchart TD
    Input["接收导入请求"] --> CheckPath["路径与可读性检查"]
    CheckPath --> SizeCheck{"大小是否小于 50MB"}
    SizeCheck -- 否 --> ErrSize["抛出文件过大错误"]
    SizeCheck -- 是 --> KindDetect["格式识别"]
    KindDetect --> KindSupported{"是否受支持"}
    KindSupported -- 否 --> ErrKind["抛出不支持格式错误"]
    KindSupported -- 是 --> ReadExcel["解析工作表"]
    ReadExcel --> HasSheets{"是否存在工作表"}
    HasSheets -- 否 --> ErrNoSheet["抛出无工作表错误"]
    HasSheets -- 是 --> HasCells{"是否存在可导入单元格"}
    HasCells -- 否 --> ErrNoData["抛出无可导入数据错误"]
    HasCells -- 是 --> Build["构建 v3 工作表"]
```

图表来源
- [lib/import/shared.js:30-80](../../../../../lib/import/shared.js#L30-L80)
- [lib/import/xlsx.js:20-61](../../../../../lib/import/xlsx.js#L20-L61)

章节来源
- [lib/import/shared.js:15-80](../../../../../lib/import/shared.js#L15-L80)
- [lib/import/xlsx.js:20-61](../../../../../lib/import/xlsx.js#L20-L61)
- [test/import.test.mjs:1-133](../../../../../test/import.test.mjs#L1-L133)

## 结论
当前 Excel 导入模块以简洁、健壮为目标：它优先保证安全性，通过严格的文件大小、行列与单元格数量上限避免内存失控；通过显示文本优先的策略保证导入结果与页面呈现一致；通过扁平 cells 映射简化后续数据处理。其主要局限在于不显式保留合并区域、样式和批注，也没有细粒度的导入选项。对于大多数常规导入场景，这套设计已经足够清晰、稳定；如需 richer 的 Excel 语义保留，建议在解析与工作表构建层扩展数据模型和配置参数。