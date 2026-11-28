# DOCX 文档处理

<cite>
**本文引用的文件**   
- [lib/import/document.js](../../../../../lib/import/document.js)
- [lib/import/html-table.js](../../../../../lib/import/html-table.js)
- [lib/import/shared.js](../../../../../lib/import/shared.js)
- [lib/import/pdf.js](../../../../../lib/import/pdf.js)
- [lib/cells.js](../../../../../lib/cells.js)
- [lib/sheet.js](../../../../../lib/sheet.js)
- [lib/app.js](../../../../../lib/app.js)
- [package.json](../../../../../package.json)
- [test/import.test.mjs](../../../../../test/import.test.mjs)
</cite>

## 目录
1. [简介](#简介)
2. [项目结构与入口](#项目结构与入口)
3. [核心处理管线](#核心处理管线)
4. [基于 mammoth 的 Word 表格解析](#基于-mammoth-的-word-表格解析)
5. [HTML 到电子表格的单元格重建](#html-到电子表格的单元格重建)
6. [安全边界、裁剪与资源上限](#安全边界裁剪与资源上限)
7. [工作表组织与导入结果](#工作表组织与导入结果)
8. [架构总览与数据流图](#架构总览与数据流图)
9. [配置选项与扩展点](#配置选项与扩展点)
10. [大文档处理策略与优化建议](#大文档处理策略与优化建议)
11. [故障排查](#故障排查)
12. [结论](#结论)

## 简介
本模块负责把非结构化或半结构化的文档，尤其是 `.docx` 和 `.pdf` 中的表格内容，解析为电子表格应用可直接存储的二维表格数据。对于 `.docx`，项目使用 `mammoth` 将文档转换为 HTML，再用 `node-html-parser` 解析 HTML `<table>` 节点，最终输出以地址为键（如 `A1`）的扁平化单元格映射。PDF 通过独立的 PDF 解析路径识别文本位置并聚类成表格。整个流程包含文件校验、类型识别、表格提取、内存上限保护、工作表构造和错误诊断，重点在于“只提取表格”，而不是完整保留文档的全部排版、字体样式和图片附件。

当前实现的关键限制是：Word 文档的段落层级、字体样式、颜色信息和图片附件没有被直接暴露到电子表格单元格结构中；DOCX 内部 XML 结构也没有被本项目直接解析。所有可观察的数据对象都围绕 `cells`、`maxR`、`maxC`、`truncated` 和 `preview` 等字段构建。

## 项目结构与入口
该仓库是一个 Node.js ES module 插件项目，主入口提供电子表格能力、工具注册和客户端相关导出。DOCX 相关的文档处理逻辑集中在 `lib/import/` 目录下，并通过 `lib/app.js` 暴露为可被上层系统调用的操作。

```mermaid
graph TB
    Root["dsh-ai-sheet 项目"] --> ImportDir["lib/import 子目录"]
    ImportDir --> Document["document.js"]
    ImportDir --> HtmlTable["html-table.js"]
    ImportDir --> Shared["shared.js"]
    ImportDir --> Pdf["pdf.js"]
    ImportDir --> Cells["../cells.js"]
    ImportDir --> Sheet["../sheet.js"]
    ImportDir --> App["../app.js"]
    Root --> Package["package.json"]
```

**图表来源**
- [lib/import/document.js:1-53](../../../../../lib/import/document.js#L1-L53)
- [lib/import/html-table.js:1-48](../../../../../lib/import/html-table.js#L1-L48)
- [lib/import/shared.js:1-131](../../../../../lib/import/shared.js#L1-L131)
- [package.json:1-67](../../../../../package.json#L1-L67)

**章节来源**
- [lib/import/document.js:1-53](../../../../../lib/import/document.js#L1-L53)
- [package.json:1-67](../../../../../package.json#L1-L67)

## 核心处理管线
`.docx` 文档的处理由以下阶段组成：

| 阶段 | 主要责任 | 关键函数 | 输入 | 输出 |
|---|---|---|---|---|
| 文件访问与校验 | 验证路径、存在性、文件大小 | `assertReadableFile` | 用户提供的路径 | 标准化文件信息 |
| 格式识别 | 通过扩展名和魔数判断文档类型 | `detectFileKind`、`assertSupportedKind` | 文件信息 | 类型字符串 |
| 文档转换 | `.docx` → HTML | 动态加载 `mammoth.convertToHtml` | `.docx` 文件 | HTML 字符串 |
| HTML 解析 | 找出所有 `<table>` 及其行列 | `htmlToTables` | HTML 字符串 | 原始表格数组 |
| 单元格重建 | 行合并、列合并、占位填充 | `tableToCells` | 单个 `<table>` | `{ cells, maxR, maxC }` |
| 安全裁剪 | 限制行、列、单元格数量和预览范围 | `clampTable`、`tablePreview` | 原始单元格 | 受控表格 |
| 结果封装 | 添加索引、名称、预览、截断标记 | `readDocumentTables` 内部组装 | 多个原始表格 | `{ kind, name, tables }` |
| 工作表写入 | 生成工作表元数据并保存 | `opImportDocumentTables`、`buildImportWorksheets` | 表格数组 | 已导入的工作表 |

```mermaid
sequenceDiagram
    participant Caller as "调用方"
    participant App as "lib/app.js<br/>opImportDocumentTables"
    participant Doc as "lib/import/document.js<br/>readDocumentTables"
    participant Shared as "lib/import/shared.js"
    participant Mammoth as "外部库 mammoth"
    participant Html as "lib/import/html-table.js<br/>htmlToTables"
    participant Store as "Store"

    Caller->>App: 传入 filePath 与可选 tables/name
    App->>Doc: 调用 readDocumentTables
    Doc->>Shared: assertReadableFile + detectFileKind
    alt 文件格式为 docx
        Doc->>Mammoth: convertToHtml(path)
        Mammoth-->>Doc: HTML
        Doc->>Html: htmlToTables(html)
        Html-->>Doc: 原始表格列表
    else 其他文件或错误
        Doc->>Caller: 抛出错误
    end
    Doc->>Shared: clampTable + tablePreview
    Doc-->>App: {kind, name, tables}
    App->>Shared: buildImportWorksheets
    App->>Store: createUniqueSheet
    App-->>Caller: sheet 元数据与导入摘要
```

**图表来源**
- [lib/app.js:202-234](../../../../../lib/app.js#L202-L234)
- [lib/import/document.js:10-53](../../../../../lib/import/document.js#L10-L53)
- [lib/import/html-table.js:1-48](../../../../../lib/import/html-table.js#L1-L48)
- [lib/import/shared.js:27-131](../../../../../lib/import/shared.js#L27-L131)

**章节来源**
- [lib/app.js:202-234](../../../../../lib/app.js#L202-L234)
- [lib/import/document.js:1-53](../../../../../lib/import/document.js#L1-L53)
- [lib/import/html-table.js:1-48](../../../../../lib/import/html-table.js#L1-L48)
- [lib/import/shared.js:1-131](../../../../../lib/import/shared.js#L1-L131)

## 基于 mammoth 的 Word 表格解析
### 动态依赖加载
代码没有直接静态引入 `mammoth`，而是通过 `loadMammoth()` 异步动态导入。这样做可以减少不需要的模块加载成本，但也意味着首次调用 DOCX 解析时需要完成一次延迟初始化。如果导入失败，上层会包装为读取错误。

### mammoth 转换行为
项目只把 `mammoth.convertToHtml` 返回的 `value` 传给后续 HTML 解析器。它并不消费 `messages`、`options` 或更深层的配置对象，因此本项目对 `mammoth` 的使用属于“最小可用模式”：将 Word 转为 HTML，再假设表格能够用 HTML `<table>` 表示。

```mermaid
flowchart TD
    Start(["进入 readDocumentTables"]) --> Assert["检查可读性与大小"]
    Assert --> Detect["检测为 docx 还是 pdf"]
    Detect -->|docx| Load["动态导入 mammoth"]
    Load --> Convert["convertToHtml(path)"]
    Convert --> Parse["htmlToTables(value)"]
    Convert -->|失败| Error["抛出读取 Word 错误"]
    Parse --> Tables["得到多个 HTML 表格"]
    Detect -->|pdf| PdfPath["走 PDF 解析路径"]
```

**图表来源**
- [lib/import/document.js:10-28](../../../../../lib/import/document.js#L10-L28)

**章节来源**
- [lib/import/document.js:10-28](../../../../../lib/import/document.js#L10-L28)
- [package.json:33-41](../../../../../package.json#L33-L41)

### 与 Word 内部 XML 的关系
DOCX 本质上是 ZIP 包，其中 `word/document.xml` 描述了段落、表格、单元格等内容。项目的文件识别逻辑会在 ZIP 尾部寻找该条目名来判断一个未知扩展名文件是否可能为 DOCX。但实际的 DOCX 解析并不直接使用 `xml-js`、`cheerio` 或其他 XML 解析器；XML 树被 `mammoth` 隐式消费。因此，当前实现无法直接从 `word/document.xml` 的自定义属性、样式引用符、表格边框元素或图片关系中提取结构化样式数据。

这意味着：

- 能可靠恢复的是表格中能被 mammoth→HTML 序列化的文本内容和基本的行、列跨度信息。
- Word 特有的边框线、背景色、单元格对齐、复杂嵌套容器通常无法直接还原。
- 如需更高保真度的样式提取，应在现有流水线之前增加专门解析 DOCX ZIP 结构的阶段。

目前没有证据表明项目已经实现了该层 XML 级解析。

**章节来源**
- [lib/import/shared.js:47-71](../../../../../lib/import/shared.js#L47-L71)
- [lib/import/document.js:15-25](../../../../../lib/import/document.js#L15-L25)

## HTML 到电子表格的单元格重建
HTML 解析阶段依赖 `node-html-parser` 解析 HTML DOM，然后对每个 `<table>` 独立处理。其核心是 `tableToCells`：

1. 筛选出当前表格的所有 `<tr>`，排除属于更外层父表的嵌套行。
2. 逐行扫描 `<td>` 和 `<th>`。
3. 按顺序查找尚未被“占用”的列位置。
4. 从元素的 `colspan` 和 `rowspan` 属性读取行列合并数量。
5. 用第一个单元格的可见文本作为目标地址的值。
6. 将该区域中除左上角之外的格子标记为 `occupied`，从而形成“占位”效果。
7. 更新 `maxR` 和 `maxC`，以便后续知道实际使用的最大行数与列数。

```mermaid
flowchart TD
    Begin["遍历表格的行 tr"] --> GetRows["获取当前行的 td/th 节点"]
    GetRows --> NextRow{"还有下一行？"}
    GetRow --> CellIter["遍历单元格 td/th"]
    CellIter --> FindCol["找到未被 occupied 覆盖的最左列 c"]
    FindCol --> ReadSpan["读取 rowspan 和 colspan"]
    ReadSpan --> UseText["取单元格文本并去除空白"]
    UseText --> WriteCell{"文本是否为空？"}
    WriteCell -->|否| Record["写入 cells[addr(r,c)]"]
    WriteCell -->|是| MarkOnly["仅标记占位"]
    Record --> FillSpan["标记合并区域内其余格为 occupied"]
    MarkOnly --> FillSpan
    FillSpan --> UpdateSize["更新 maxR / maxC"]
    UpdateSize --> CellIter
    CellIter -->|结束| RowDone["行结束"]
    RowDone --> NextRow
```

**图表来源**
- [lib/import/html-table.js:10-37](../../../../../lib/import/html-table.js#L10-L37)

### 单元格地址与坐标转换
`addr` 来自 `lib/cells.js`，它将 `(行, 列)` 坐标转换为 A1 风格的单元格地址。相反方向由 `parseAddr` 提供，用于 `clampTable` 判断某个地址对应的行列值，决定它是否超过导入上限。

### 表格边界识别
当前边界的依据是：

| 维度 | 计算方式 | 特点 |
|---|---|---|
| 最大列 `maxC` | `c + colSpan` 的最大值 | 若最后一行有合并单元格，可正确跨越到右侧边界 |
| 最大行 `maxR` | `r + rowSpan` 的最大值 | 若某跨多行单元格在最底部出现，可正确跨越到底部边界 |
| 有效数据范围 | 后续由 `usedRange` 和 `fitSize` 计算 | 用于生成最小紧凑的工作表尺寸 |

当 HTML 表格包含复杂布局时，mamnmoth 输出的结构可能变化；如果 HTML 中没有明确 `colspan`/`rowspan`，则合并区域不会被重建，而只是逐格填值。当前逻辑不会“推断” Word 的视觉合并关系，只会忠实还原 HTML 属性。

**章节来源**
- [lib/import/html-table.js:1-48](../../../../../lib/import/html-table.js#L1-L48)
- [lib/cells.js:未展开]

## 安全边界、裁剪与资源上限
DOCX 解析的最终目标是安全的电子表格数据。项目设置了多层防护：

| 限制项 | 常量或机制 | 作用 |
|---|---|---|
| 最大文件字节数 | `IMPORT_MAX_BYTES`（约 50 MB） | 打开前拒绝超大文件 |
| 最大行数 | `IMPORT_MAX_ROWS = 20000` | 防止极长表 |
| 最大列数 | `IMPORT_MAX_COLS = 512` | 符合常见电子表格引擎限制 |
| 最大单元格数量 | `IMPORT_MAX_CELLs = 300000` | 控制单元格映射规模 |
| 单元格预览 | `tablePreview` | 取首行最多 3 个非空值 |
| 表内截断标志 | `truncated` | 下游可用于 UI 提示 |

`clampTable` 会对每个键值做地址解析，丢弃空值、无效地址、超界坐标以及超出 `IMPORT_MAX_CELLS` 的部分。最终返回的对象中包含 `truncated` 标志，便于上层判断是否需要向用户报告截断。

```mermaid
flowchart TD
    Start(["原始 cells 集合"]) --> ForEach["枚举每个地址与值"]
    ForEach --> FilterEmpty{"值为空或非字符串？"}
    FilterEmpty -->|是| Skip["跳过"]
    FilterEmpty -->|否| ParseAddr["解析 A1 地址"]
    ParseAddr --> ValidAddr{"地址有效？"}
    ValidAddr -->|否| Skip
    ValidAddr --> CheckRowsCols{"行 ≥ 20000 或 列 ≥ 512？"}
    CheckRowsCols -->|是| MarkTruncate["标记 truncated"]
    CheckRowsCols -->|否| CountCheck{"计数 < 300000？"}
    CountCheck -->|否| MarkTruncate
    CountCheck --> Keep["保留到输出 cells"]
    Keep --> UpdateUsed["更新 usedR / usedC"]
    UpdateUsed --> ForEach
    Skip --> ForEach
```

**图表来源**
- [lib/import/shared.js:89-114](../../../../../lib/import/shared.js#L89-L114)

**章节来源**
- [lib/import/shared.js:8-14](../../../../../lib/import/shared.js#L8-L14)
- [lib/import/shared.js:27-36](../../../../../lib/import/shared.js#L27-L36)
- [lib/import/shared.js:89-114](../../../../../lib/import/shared.js#L89-L114)
- [lib/import/shared.js:118-120](../../../../../lib/import/shared.js#L118-L120)

## 工作表组织与导入结果
`readDocumentTables` 返回的是一个抽象的表格描述，而不是直接把每个 DOCX 表格写进工作簿。真正的写入由 `lib/app.js` 中的 `opImportDocumentTables` 完成：

- 动态导入 `document.js` 和 `shared.js`。
- 调用 `readDocumentTables`。
- 如果指定了 `tables` 编号列表，只选择指定索引的表格。
- 为每个选择的表格创建新的工作表，名称形如 `表格 N`。
- 使用 `buildImportWorksheets` 计算 `rows`、`cols`、紧凑尺寸和安全工作表名称。
- 保存到 store，并返回包含 `source_path`、`source_kind`、`detected_tables`、`tables`、`truncated` 的结果。

```mermaid
classDiagram
    class OpImportResult {
        +number sheet_id
        +string sheet_name
        +string source_path
        +string source_kind
        +number detected_tables
        +Array tables
        +boolean truncated
    }

    class ImportedTable {
        +number index
        +string name
        +number rows
        +number cols
        +number source_rows
        +number source_cols
        +string preview
        +boolean truncated
    }

    OpImportResult "1" o--> "*" ImportedTable : "包含"
```

**图表来源**
- [lib/app.js:202-234](../../../../../lib/app.js#L202-L234)
- [lib/import/shared.js:123-131](../../../../../lib/import/shared.js#L123-L131)

测试用例确认了一些行为约定：

- DOCX 导入会被识别为 `kind === 'docx'`。
- 文档中包含至少一个表格时，测试期望找到预期单元格的文本。
- PDF 导入会使用不同的解析路径。
- 缺失文件、不支持格式、空文件等场景应抛出异常。

**章节来源**
- [lib/app.js:202-234](../../../../../lib/app.js#L202-L234)
- [test/import.test.mjs:66-108](../../../../../test/import.test.mjs#L66-L108)

## 架构总览与数据流图
下面把 DOCX 处理放在整个导入子系统视角中：

```mermaid
graph LR
    File["外部文件"] --> Kind["detectFileKind / assertSupportedKind"]
    Kind -->|xlsx/xls| Xlsx["readSpreadsheet"]
    Kind -->|docx| Doc["readDocumentTables"]
    Kind -->|pdf| PdfRead["readPdfTables"]

    subgraph "DOCX 路径"
        Doc --> Mam["mammoth.convertToHtml"]
        Mam --> HtmlParse["htmlToTables"]
        HtmlParse --> Clamp["clampTable"]
    end

    subgraph "PDF 路径"
        PdfRead --> Clamp
    end

    Clamp --> Build["buildImportWorksheets"]
    Build --> Store["store.createUniqueSheet"]
```

**图表来源**
- [lib/import/document.js:10-53](../../../../../lib/import/document.js#L10-L53)
- [lib/import/shared.js:37-131](../../../../../lib/import/shared.js#L37-L131)
- [lib/app.js:202-234](../../../../../lib/app.js#L202-L234)

**章节来源**
- [lib/import/document.js:1-53](../../../../../lib/import/document.js#L1-L53)
- [lib/import/shared.js:1-131](../../../../../lib/import/shared.js#L1-L131)
- [lib/app.js:202-234](../../../../../lib/app.js#L202-L234)

## 配置选项与扩展点
在当前源代码范围内，DOCX 处理没有显式面向用户的配置接口，例如“保留样式级别”“图片附件策略”“样式映射表”等选项。相关常量集中位于 `lib/import/shared.js`，可以视为内部可扩展的阈值：

| 配置概念 | 当前状态 | 实现情况 |
|---|---|---|
| 文件体积限制 | 已定义 `IMPORT_MAX_BYTES` | 同步检查，超限时抛错 |
| 最大行数 | 已定义 `IMPORT_MAX_ROWS = 20000` | `clampTable` 中过滤 |
| 最大列数 | 已定义 `IMPORT_MAX_COLS = 512` | `clampTable` 中过滤 |
| 最大单元格数 | 已定义 `IMPORT_MAX_CELLS = 300000` | `clampTable` 中计数截断 |
| mammoth 选项 | 未暴露 | `convertToHtml` 只传 `path` |
| HTML 解析选项 | 部分开放 | `parse(html, { comment: false })` |
| 样式映射规则 | 未实现 | 无样式映射数据结构 |
| 图片附件提取 | 未实现 | 只提取 HTML 表格文本 |
| 段落层级与标题语义 | 未暴露 | 只关注 `<table>` 及单元格文本 |
| 字体颜色与格式保留 | 未实现 | HTML 表格解析不记录富文本元信息 |
| 流式处理 | 未实现 | mammoth 和 node-html-parser 均以整块数据处理 |

如果未来要支持这些需求，应首先扩展 `readDocumentTables` 或新增专用解析器，然后在 `opImportDocumentTables` 中添加参数校验、默认值和回退策略。

**章节来源**
- [lib/import/shared.js:8-14](../../../../../lib/import/shared.js#L8-L14)
- [lib/import/document.js:15-25](../../../../../lib/import/document.js#L15-L25)
- [lib/import/html-table.js:1-7](../../../../../lib/import/html-table.js#L1-L7)
- [package.json:33-41](../../../../../package.json#L33-L41)

## 大文档处理策略与优化建议
### 当前实现的行为
- mammoth 一次性读入文件路径并返回完整 HTML。
- `node-html-parser` 解析完整 HTML DOM。
- `queryAll('table')` 收集所有表格后逐一处理。
- `clampTable` 再做一轮全量单元格迭代。

这套方式在中等大小的文档上可行，但如果文档非常大，可能出现：

1. 单次转换产生巨大 HTML 字符串。
2. DOM 树驻留较高内存。
3. 表格较多时重复查询和处理开销增大。
4. 无法流式输出表格：必须先拿到全部结果才能知道是否有表格。

### 可考虑的改进方向
这些建议是基于当前代码结构提出的工程方向，当前仓库尚未实现：

| 目标 | 建议方案 | 注意事项 |
|---|---|---|
| 降低单次内存峰值 | 在 mammoth 输出阶段启用更大缓冲；优先处理小表格 | mammoth 的 API 限制需评估 |
| 避免不必要 DOM | 只对 `<table>` 所在分支进行深度解析 | 需要自定义 walker 或分块解析 |
| 提前中断 | 达到 `IMPORT_MAX_CELLS` 后立即停止继续解析更多表格 | 必须保留 `truncated` 标志 |
| 并行与顺序权衡 | 表格数量多时可考虑分批处理，但要注意线程间共享状态 | Node.js 单事件循环更适合串行流水线 |
| 增量预览 | `tablePreview` 可结合解析进度输出初步头部信息 | 需要变更返回结构 |
| 流式解析器 | 替换为基于 SAX 或流式 DOM 的解析器 | 兼容性成本和测试回归风险 |
| XML 级预处理 | 先提取 `word/document.xml`，按需转换局部 XML | 复杂度显著上升，应单独模块 |

当前仓库并未实现上述任何一种高级优化；因此不应对外承诺流式解析或对超大文件的稳定性能。

```mermaid
flowchart LR
    Current["当前：整文件 HTML 解析"] --> Risk1["HTML 字符串过大"]
    Current --> Risk2["DOM 树占内存"]
    Current --> Risk3["所有表格必须全部构建"]

    Future1["分块 DOM 解析"] --> Benefit1["降低峰值内存"]
    Future2["按表流式聚合"] --> Benefit2["到达限制可提前停止"]
    Future3["XML 级提取"] --> Benefit3["可选保真级别"]
```

[本图为概念流程图，不对应具体代码结构，因此不提供图表来源]

## 故障排查
### 常见错误与定位
| 现象 | 可能原因 | 对应逻辑 | 建议处理 |
|---|---|---|---|
| “需要文件的绝对路径” | 传入非绝对路径或空路径 | `assertReadableFile` | 始终传入绝对路径 |
| “文件不存在或不可读” | 路径不存在、权限不足 | `fs.statSync` 捕获 | 检查 DSH attachment 存储路径 |
| “文件是空的” | 上传了空二进制或损坏文件 | `stat.size === 0` | 重新上传源文件 |
| “文件过大” | 超过 ~50 MB | `IMPORT_MAX_BYTES` | 拆分文档或缩小表格范围 |
| “无法识别的文件格式” | 不是 xlsx/xls/docx/pdf | `assertSupportedKind` | 先另存为支持的格式 |
| “读取 Word 失败” | mammoth 抛出底层错误 | `convertToHtml` 捕获 | 检查 DOCX 是否损坏 |
| “没有检测到表格” | 文档纯文本、扫描件或模板没有表格 | `readDocumentTables` 返回空 `tables` | 先转为含表格的格式 |
| HTML 表格错位 | mammoth 转出的 HTML 结构不符合预期 | `tableToCells` | 检查源表格是否复杂嵌套 |

### 单元测试覆盖
测试中覆盖了以下关键点：

- xlsx 读取与格式化文本。
- 无扩展名附件仍能按内容识别类型。
- DOCX 提取表格和合并单元格占位。
- PDF 按文本位置识别表格。
- 无扩展名的 docx/pdf 也能被识别。
- 不存在、不支持、空文件等错误分支。
- `opImportSpreadsheet` 和 `opImportDocumentTables` 写入 store 并返回结果。

这些测试为理解行为契约提供了强证据，但不证明 mammoth 所有边缘文档都能被完美解析。

**章节来源**
- [lib/import/shared.js:27-36](../../../../../lib/import/shared.js#L27-L36)
- [lib/import/document.js:29-53](../../../../../lib/import/document.js#L29-L53)
- [test/import.test.mjs:56-133](../../../../../test/import.test.mjs#L56-L133)

## 结论
该项目的 DOCX 处理模块采用“低侵入、高容错”的设计：它依赖成熟的外部库 `mammoth`，把 Word 转换为 HTML，再通过轻量级的 HTML `<table>` 解析得到二维表格。其优势是结构清晰、易于集成到现有的多格式导入管线中；劣势是对 Word 的高级特征保持沉默——段落层级、字体样式、颜色信息、图片附件、边框与精确布局没有被提取为结构化数据。

在实际使用中，应把该模块理解为“DOCX 中的表格抽取工具”，而非完整文档渲染引擎。如果需要更高的格式保真度，应将其视为一个起点，并在文档类型识别之后、HTML 解析之前增加专门的 DOCX ZIP/XML 解析层，同时保持统一的 `cells`、`truncated` 和预览数据契约，以避免破坏上层工具和工作表写入逻辑。