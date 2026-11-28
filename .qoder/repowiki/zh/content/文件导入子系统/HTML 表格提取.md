# HTML 表格提取

<cite>
**本文引用的文件**
- [html-table.js](../../../../../lib/import/html-table.js)
- [cells.js](../../../../../lib/cells.js)
- [document.js](../../../../../lib/import/document.js)
- [shared.js](../../../../../lib/import/shared.js)
- [import.test.mjs](../../../../../test/import.test.mjs)
- [package.json](../../../../../package.json)
</cite>

## 目录
1. [引言](#引言)
2. [项目结构](#项目结构)
3. [核心组件](#核心组件)
4. [架构总览](#架构总览)
5. [详细组件分析](#详细组件分析)
6. [依赖分析](#依赖分析)
7. [性能与资源控制](#性能与资源控制)
8. [故障诊断](#故障诊断)
9. [结论](#结论)
10. [附录：解析选项与安全策略](#附录解析选项与安全策略)

## 引言
本模块负责从任意 HTML 文档中抽取结构化表格数据，并把 `<table>` 转换为工作表可消费的扁平单元格映射。其关键特性包括：

- 基于 `node-html-parser` 解析 HTML，并仅选取 `<table>` 元素进行处理。
- 递归处理 `<tr>/<th>/<td>`，支持合并单元格对应的 `rowSpan`/`colSpan`。
- 排除嵌套在其它 `<table>` 中的行，避免把子表格重复写入主表格。
- 将每格非空文本写入以 Excel A1 地址为键的网格对象。
- 提供裁剪逻辑，限制表格的行数、列数和单元格总数，避免恶意或异常尺寸破坏宿主进程。
- 与 Word（`.docx`）和 PDF 导入流程集成，其中 `.docx` 经 Mammoth 转 HTML 后再次走这套 HTML 表格解析流程。

注意：仓库当前并未实现“HTML 自动检测最外层容器 div、按 CSS class 模式匹配选择器”的通用功能；HTML 入口直接解析整段 HTML 中的所有 `<table>`。该能力属于“概念性扩展方向”，并非现存实现。

## 项目结构
与 HTML 表格提取直接相关的代码组织如下：

```mermaid
graph TB
    document["文档导入流程<br/>readDocumentTables"] --> htmlTable["HTML 表格提取<br/>htmlToTables"]
    document --> shared["共享工具<br/>clampTable / tablePreview"]
    htmlTable --> cells["单元格地址工具<br/>addr / parseAddr"]
    htmlTable --> parser["node-html-parser<br/>parse 与 DOM API"]

    subgraph "上游"
      docx["Word .docx → Mammoth → HTML"]
      pdf["PDF 直出表格结果"]
    end

    docx --> document
    pdf --> document
```

**图表来源**
- [document.js:1-53](../../../../../lib/import/document.js#L1-L53)
- [html-table.js:1-48](../../../../../lib/import/html-table.js#L1-L48)
- [cells.js:1-59](../../../../../lib/cells.js#L1-L59)
- [shared.js:1-131](../../../../../lib/import/shared.js#L1-L131)

**章节来源**
- [document.js:1-53](../../../../../lib/import/document.js#L1-L53)
- [html-table.js:1-48](../../../../../lib/import/html-table.js#L1-L48)
- [cells.js:1-59](../../../../../lib/cells.js#L1-L59)
- [shared.js:1-131](../../../../../lib/import/shared.js#L1-L131)

## 核心组件
| 组件 | 职责 | 关键输入 | 关键输出 |
|---|---|---|---|
| `htmlToTables(html)` | 解析 HTML 字符串，返回每个 `<table>` 的扁平单元格结构与边界信息 | HTML 字符串 | `{ cells, maxR, maxC }[]` |
| `tableToCells(table)` | 单表导航与二维网格重建 | 单个 `node-html-parser` 表格节点 | 上述对象的单次结果 |
| `isNestedInOtherTable(tr, table)` | 判断某个 `<tr>` 是否属于当前表格之外的上层父表 | 行节点 + 顶层表格节点 | `boolean` |
| `addr(r, c)` | 将行列索引转为 Excel 风格地址 | 行列索引 | `"A1"` 形式的地址字符串 |
| `clampTable(cells, maxR, maxC)` | 按行数、列数、单元格总量裁剪并记录截断标志 | 原始单元格映射和边界 | 安全后的单元格映射 |
| `readDocumentTables(filePath)` | 文档到表格的高层接口，组合格式识别、解析、清洗 | 文件路径 | 标准化表格数组与元信息 |

**章节来源**
- [html-table.js:1-48](../../../../../lib/import/html-table.js#L1-L48)
- [document.js:1-53](../../../../../lib/import/document.js#L1-L53)
- [shared.js:1-131](../../../../../lib/import/shared.js#L1-L131)

## 架构总览
端到端调用链如下：

```mermaid
sequenceDiagram
    participant Caller as "调用方"
    participant Document as "readDocumentTables"
    participant Mammoth as "Mammoth (仅 .docx)"
    participant HtmlTable as "htmlToTables"
    participant Parser as "node-html-parser"
    participant Shared as "clampTable"

    Caller->>Document: 传入文档路径
    alt Word 文档
        Document->>Mammoth: convertToHtml(文件路径)
        Mammoth-->>Document: HTML 文本
    else PDF 文档
        Document->>Document: 读取 PDF 表格数据
        Document-->>Caller: rawTables
    end

    alt Word
        Document->>HtmlTable: htmlToTables(HTML 文本)
        HtmlTable->>Parser: parse(html, comment:false)
        Parser-->>HtmlTable: DOM 根
        HtmlTable->>HtmlTable: 查找所有 <table>
        HtmlTable-->>Document: 原始表格结果
    end

    Document->>Shared: clampTable(cells, maxR, maxC)
    Shared-->>Document: 裁剪后表格与截断标记
    Document-->>Caller: tables[{index,name,cells,...}]
```

**图表来源**
- [document.js:10-53](../../../../../lib/import/document.js#L10-L53)
- [html-table.js:41-48](../../../../../lib/import/html-table.js#L41-L48)

**章节来源**
- [document.js:10-53](../../../../../lib/import/document.js#L10-L53)
- [html-table.js:41-48](../../../../../lib/import/html-table.js#L41-L48)

## 详细组件分析

### HTML 解析与 DOM 导航
`htmlToTables` 对输入执行三步操作：

1. **统一输入类型**：将任意输入转为字符串。
2. **禁用注释节点解析**：通过 `comment: false` 创建 `node-html-parser` 根节点，减少无关树分支。
3. **批量定位表格**：对 DOM 调用选择器查询所有 `<table>`，再逐个交给 `tableToCells`。

这里没有暴露通用的“根据 CSS class 名称自动检测容器”的能力。当前行为是全局扫描整段 HTML 内的所有 `<table>`，而不是先寻找指定容器再在其内查询。若后续要添加容器检测，需要在解析前增加一层可选的前处理器，例如根据正则类名或自定义属性限定查询范围。

**章节来源**
- [html-table.js:1-11](../../../../../lib/import/html-table.js#L1-L11)
- [html-table.js:41-48](../../../../../lib/import/html-table.js#L41-L48)

### 嵌套表格识别与分离处理
表格提取的核心难点之一是“一个表格可能包含另一个表格”。实现采用父祖先向上扫描策略：

```mermaid
flowchart TD
    Start["遍历 <tr>"] --> CheckParent["从 tr 开始向上访问 parentNode"]
    CheckParent --> IsTable{"父节点是否为 <table>"}
    IsTable -->|否| Continue["继续向上查找"]
    Continue --> DoneNone["未发现父表<br/>允许纳入当前表"]
    IsTable -->|是| Compare{"是否为自身之外更上层的表"}
    Compare -->|是| Skip["跳过该行<br/>归入子表处理"]
    Compare -->|否| Include["视为当前表的行"]
```

**图表来源**
- [html-table.js:6-10](../../../../../lib/import/html-table.js#L6-L10)

关键点：

- 使用节点的标签名与小写比较判断是否为表格。
- 如果行位于一个不同于当前遍历目标表的父表之下，则过滤掉该行。
- 因此，内嵌 `<table>` 不会被当作外层表格的数据行；内嵌表格会作为独立目标被后续遍历处理。
- 这种方式保证嵌套关系下，内外表格各自生成独立的扁平单元格集合。

**章节来源**
- [html-table.js:1-10](../../../../../lib/import/html-table.js#L1-L10)
- [html-table.js:12-21](../../../../../lib/import/html-table.js#L12-L21)

### `<tr>/<th>/<td>` 结构解析与合并单元格坐标转换
单表解析流程如下：

```mermaid
flowchart TD
    Entry["读取 <table> 的所有 <tr>"] --> RowLoop["逐行索引 r"]
    RowLoop --> CollectTds["收集 <td> 和 <th>"]
    ColScan["列指针 c=0"] --> CellLoop{"遍历 <td>/<th>"}
    CellLoop --> GapFill["跳过已被 rowSpan/colSpan 占用的列"]
    GapFill --> ReadAttr["解析 colspan / rowspan<br/>缺省时默认为 1"]
    ReadAttr --> ExtractText["取出单元格子树文本并去除首尾空白"]
    ExtractText --> EmptyCheck{"文本是否为非空"}
    EmptyCheck -->|是| WriteCell["写入 cells[地址] = 文本"]
    EmptyCheck -->|否| MarkOccupied["仅占用网格不写入内容"]
    WriteCell --> Occupied["双循环标记占用网格"]
    MarkOccupied --> Bounds["更新最大行列边界"]
    Bounds --> Advance["列指针前进 colspan 宽度"]
    Advance --> CellLoop
    CellLoop -->|完成| NextRow["下一行"]
    NextRow --> RowLoop
```

**图表来源**
- [html-table.js:12-39](../../../../../lib/import/html-table.js#L12-L39)
- [cells.js:11-16](../../../../../lib/cells.js#L11-L16)

算法细节与复杂度：

- **时间复杂度**：对每个 `<tr>` 内的每个 `<td>/<th>`，可能需要向右跳过已占用位置，且合并单元格会通过双重循环标记所占网格。总体近似为 O(单元格数量 × 平均合并跨度)，但在常规网页表格中通常很低。
- **空间复杂度**：主要消耗在于 `occupied` 哈希和最终 `cells` 映射。两者均以 `"行,列"` 字符串为键，属于稀疏网格存储，适合大多数 HTML 表格规模。
- **列对齐机制**：未参与合并单元格的首格所在列为真实起始列，但后续空位可能被先前跨列覆盖，需要移动列指针直到找到空位。
- **合并单元格语义**：只有左上角写入文本，其余被占单元格保持为空。这是为了兼容电子表格中“区域由首个单元格定义”的常见约定，同时保证网格大小计算正确。
- **行列边界**：通过累计 `r + rowSpan` 和 `c + colSpan` 更新最大行列，后续会被 `clampTable` 裁剪成安全范围。

地址转换使用 `addr(r, c)`，将 0 基行列转为 Excel 风格的 `A1` 表示。列标签计算使用基数为 26 的无零进制转换，与前端单元格工具保持一致。

**章节来源**
- [html-table.js:12-39](../../../../../lib/import/html-table.js#L12-L39)
- [cells.js:1-59](../../../../../lib/cells.js#L1-L59)

### 表格容器的自动检测逻辑
仓库现状：

- **不存在**按 CSS class 或自定义模式匹配选择器来自动定位“表格容器”的代码。
- `htmlToTables` 直接对整个 HTML DOM 执行 `querySelectorAll('table')`。
- 如果需求是“只解析某个 `<div class='data-table'>` 中的表格”，需要在前置阶段筛选子树，而不能依赖现有实现。
- 测试中也没有针对自动容器检测的断言，而是通过真实 `.docx` 和 `.pdf` 的完整导入流程验证表格内容。

概念上的扩展建议（未在当前仓库实现）：

| 策略 | 适用场景 | 实现思路 |
|---|---|---|
| CSS class 匹配 | 网页有明确容器类名 | 解析后先用 `$containerSelector` 取子节点，再对该子节点调用 `querySelectorAll('table')` |
| 最近包裹表格规则 | 页面中只有单个显著表格 | 选择距给定容器最近的 `<table>`，忽略远处无关表格 |
| 尺寸启发式 | 表格面积明显大于标题或小部件 | 对候选表格统计行数、列数、非空密度，并按阈值过滤 |
| 自定义属性标记 | 平台侧可注入稳定属性 | 如选择 `data-export-target`，仅解析带该属性的节点 |

以上都属于增强设计，不应误认为是当前 `htmlToTables` 的既有行为。

**章节来源**
- [html-table.js:41-48](../../../../../lib/import/html-table.js#L41-L48)

### 非标准 HTML 表格的重建策略
HTML 表格经常存在不规范结构，例如：

- 缺少显式 `<td>/<th>`。
- `<tr>` 内顺序错乱。
- `colspan`/`rowspan` 值缺失或非法。
- 文本存在于复杂子节点中。

当前实现的重建策略是“保守优先于精确还原视觉排版”：

1. **只接受明确的 `<td>` 和 `<th>`**：`tr.childNodes` 过滤时仅保留这两种标签，其它节点会被忽略。
2. **文本归一化**：取 `td.text` 并去掉首尾空白；如果是空字符串则不会写入单元格，但仍可能因 `rowspan/colspan` 占用网格。
3. **属性容错**：`colspan`/`rowspan` 用 `parseInt` 解析；不能解析时会回退到默认值 `1`；小于 1 的值也被修正为至少 1。
4. **缺失 `<tr>` 的风险**：如果 HTML 不规范导致某些单元格不在任何 `<tr>` 中，它们将被忽略。这不是错误，而是为了稳健性而牺牲少数畸形情况。
5. **布局恢复不是可视化引擎的职责**：表格还原为单元格地址映射，由上层构建工作表和渲染 UI。

这一设计与 Word 导入高度契合：Mammoth 会把 DOCX 转换为 HTML，再由该模块变成紧凑的单元格网格。

**章节来源**
- [html-table.js:12-39](../../../../../lib/import/html-table.js#L12-L39)
- [document.js:20-36](../../../../../lib/import/document.js#L20-L36)

### 数据清洗与裁剪
HTML 表格进入存储之前，要经过 `clampTable` 的安全清洗：

| 过滤条件 | 行为 |
|---|---|
| 空值、空字符串、`null`、`undefined` | 被丢弃，不参与计数 |
| 无法解析为有效地址的键 | 被丢弃 |
| 行号超出 `IMPORT_MAX_ROWS` | 被丢弃，并记录 `truncated=true` |
| 列号超出 `IMPORT_MAX_COLS` | 被丢弃，并记录 `truncated=true` |
| 已写入单元格超过 `IMPORT_MAX_CELLS` | 停止写入，记录 `truncated=true` |
| 正常单元格 | 强制转为字符串，写入输出映射 |

清洗后输出的字段包括：

- `cells`：清洗后的地址到文本映射。
- `maxR` / `maxC`：实际使用的行数和列数上限，但不超过安全阈值。
- `truncated`：是否出现过超界或超限数据。
- `preview`：前若干列非空单元格的预览片段，用于界面展示。

这些常量由 `shared.js` 集中定义，避免表格解析结果把宿主内存撑爆：

| 常量 | 值 | 含义 |
|---|---:|---|
| `IMPORT_MAX_BYTES` | 52,428,800 | 输入文件大小上限 |
| `IMPORT_MAX_ROWS` | 20,000 | 最大行数 |
| `IMPORT_MAX_COLS` | 512 | 最大列数 |
| `IMPORT_MAX_CELLS` | 300,000 | 最大单元格数量 |

**章节来源**
- [shared.js:1-131](../../../../../lib/import/shared.js#L1-L131)
- [document.js:30-53](../../../../../lib/import/document.js#L30-L53)

## 依赖分析
模块之间的直接依赖如下：

```mermaid
graph LR
    App["应用入口"] --> Document["document.js"]
    Document --> HtmlTable["html-table.js"]
    HtmlTable --> Cells["cells.js"]
    Document --> Shared["shared.js"]
    HtmlTable --> ParserDep["node-html-parser"]
    Document --> MammothDep["mammoth (按需加载)"]

    subgraph 外部依赖
        ParserDep
        MammothDep
    end
```

**图表来源**
- [document.js:1-53](../../../../../lib/import/document.js#L1-L53)
- [html-table.js:1-48](../../../../../lib/import/html-table.js#L1-L48)
- [package.json:1-200](../../../../../package.json#L1-L200)

依赖说明：

- `html-table.js` 唯一内部依赖是 `../cells.js`，外部依赖是 `node-html-parser`。
- `document.js` 在遇到 `.docx` 时才动态 `import('mammoth')`，避免对非 Word 流程引入额外开销。
- `shared.js` 提供统一的导入安全常量、文件格式识别、表格裁剪与工作表命名。
- 单元测试覆盖 XLSX、DOCX、PDF 的端到端流程和基础错误分支，从而间接验证 HTML 表格提取的正确性。

**章节来源**
- [document.js:1-53](../../../../../lib/import/document.js#L1-L53)
- [html-table.js:1-48](../../../../../lib/import/html-table.js#L1-L48)
- [package.json:1-200](../../../../../package.json#L1-L200)
- [import.test.mjs:1-133](../../../../../test/import.test.mjs#L1-L133)

## 性能与资源控制
### 解析阶段
- `node-html-parser` 被构造为禁用注释节点，可减少少量无关节点。
- 表格选择器一次作用于整棵 DOM；若输入极大，应先考虑截取可信片段或降低层级深度。
- 单表网格重建主要为线性扫描，真正成本来自合并单元格标记和地址转换。

### 存储阶段
- `clampTable` 确保即使底层产生超大网格，最终仍会被压进安全边界。
- 单元格计数提前触发截断，避免继续构造巨大哈希对象。
- 最大行列数控制在 20,000 × 512，单元格总数上限为 300,000。

### 可能的优化点
- 如果未来要加入“容器级过滤”，应在第一次 DOM 查询前先收缩待查子树，以减少选择器开销。
- 对于大规模合并单元格，可以考虑行列矩阵加引用计数的二维结构，替代字符串键哈希，但这会增加实现复杂度。
- 对非常长的 HTML 输入，可在 `htmlToTables` 入口增加可选的长度或深度限制参数。

**章节来源**
- [html-table.js:41-48](../../../../../lib/import/html-table.js#L41-L48)
- [shared.js:1-131](../../../../../lib/import/shared.js#L1-L131)

## 故障诊断
| 现象 | 可能原因 | 处理方式 |
|---|---|---|
| Word 文档中没有检测到表格 | 文档确实不包含表格，或 Mammoth 转换失败 | 检查文件是否为空、内容是否可读；查看错误信息中是否提示找不到表格 |
| PDF 中表格很少 | PDF 扫描件或复杂排版无法被可靠识别 | 先转换为可编辑表格 PDF |
| 表格内容偏少 | HTML 中存在嵌套表格、不规则结构或非 `<td>/<th>` 文本 | 检查源码中是否存在内嵌表格；确认文本是否落在允许的单元格节点内 |
| 合并单元格错位 | 原生 HTML 的 `rowspan/colspan` 数值不正确或语义不符合预期 | 校正源 HTML；或使用干净导出产物 |
| 运行时报表太大 | 表格尺寸或单元格数量超过内置上限 | 理解裁剪结果中 `truncated=true` 的含义，调整源数据 |
| 导入报错“无法识别的文件格式” | 文件名没有扩展名，或文件头与 ZIP/OLE/PDF 不符 | 通过真实附件或修复文件头，让 `detectFileKind` 能识别 |

测试用例覆盖了以下主要分支：

- XLSX 多工作表读取与格式化文本。
- 无扩展名 Excel 文件仍可内容识别。
- DOCX 表格提取、合并单元格占位。
- PDF 表格按位置聚类。
- 无扩展名的 DOCX/PDF 可识别。
- 不存在文件、不支持格式、空文件的错误路径。
- 通过 `opImportSpreadsheet` 和 `opImportDocumentTables` 写入 store 并返回工作表 ID。

**章节来源**
- [import.test.mjs:1-133](../../../../../test/import.test.mjs#L1-L133)
- [document.js:14-53](../../../../../lib/import/document.js#L14-L53)
- [shared.js:14-131](../../../../../lib/import/shared.js#L14-L131)

## 结论
HTML 表格提取模块是一个精简而稳健的中间层：它不追求完全忠实还原复杂 HTML 表格的视觉样式，而是以“单元格网格 + A1 地址映射”的形式输出结构化数据，以便上层电子表格模型消费。其重点优势在于：

- 正确处理嵌套表格和合并单元格。
- 使用稳定的地址工具和安全的容量上限。
- 无缝衔接 Word 到 HTML、再到电子表格的工作流。
- 通过单元测试覆盖常见业务路径和错误分支。

如果需要更强的 HTML 容器选择能力，应将其视为新增功能：在 `htmlToTables` 之上增加可选的选择器预处理层，而不改变现有解析与网格重建核心。

## 附录：解析选项与安全策略

### node-html-parser 配置
当前 `htmlToTables` 使用单一配置项：

| 选项 | 值 | 含义 |
|---|---|---|
| `comment` | `false` | 不解析 HTML 注释节点，减小树大小 |

目前没有暴露更细粒度的解析开关，例如：

- 自定义选择器规则。
- 表格最小行/列数阈值。
- 内容最大深度限制。
- XSS 清理过滤器。

若需要这些能力，应在模块入口增加显式选项对象并添加校验。

### 安全约束现状
当前仓库的安全措施主要来自“导入管道”的上层控制，而不是 `htmlToTables` 自身的 HTML sanitizer：

| 安全措施 | 作用域 | 说明 |
|---|---|---|
| 文件大小限制 | 文件读取阶段 | 超过 `IMPORT_MAX_BYTES` 的文件直接报错 |
| 行数/列数/单元格数限制 | 解析结果裁剪阶段 | 超出部分被丢弃，`truncated=true` 可上报 |
| 地址校验 | `cells.js` | 无效地址被拒绝，防止越界索引 |
| 按需加载 Mammoth | `.docx` 流程 | 非 Word 文档不引入额外模块 |
| PDF/ZIP/OLE 文件头识别 | 导入格式识别阶段 | 防止把不可信二进制当作已知格式误处理 |

### XSS 防护与恶意 HTML 隔离
当前实现**没有**对 HTML 字符串做 XSS 清理（例如移除 `<script>`、`on*` 属性、CSS `expression()`、URL 协议攻击等）。这意味着：

- 如果 HTML 输入可直接由用户控制，则在显示前应在使用侧进行严格清理。
- HTML 在此流程中是被“结构化解析并提取文本”，而不是“插入浏览器 DOM 执行脚本”。
- `node-html-parser` 主要用于结构化提取，其解析安全性不能等同于输出层面的 XSS 防御。
- 若必须允许用户提交恶意 HTML，应新增白名单策略：仅保留表格相关标签，并剥离不安全属性和事件监听器。

建议的未来实现方案（尚未在本仓库出现）：

1. 在 `htmlToTables` 前加入 HTML Sanitizer：
   - 保留 `<table>/<tbody>/<thead>/<tfoot>/<tr>/<th>/<td>` 及相关语义。
   - 删除 `<script>/<style>/<iframe>/<object>/<embed>` 等高风险标签。
   - 删除事件处理器和危险 URL 协议。
2. 为解析器增加可选限制：
   - 最大 DOM 节点数。
   - 最大表格数量。
   - 最深表格层级。
   - 每格最大文本长度。
3. 对含外部脚本或可疑样式的 HTML 返回隔离标志，并在前端以沙盒 iframe 或纯文本方式呈现。

这些改进应单独审计 XSS 边界，因为“解析正确”并不等于“输出安全”。

**章节来源**
- [html-table.js:1-48](../../../../../lib/import/html-table.js#L1-L48)
- [cells.js:1-59](../../../../../lib/cells.js#L1-L59)
- [shared.js:1-131](../../../../../lib/import/shared.js#L1-L131)