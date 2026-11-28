# PDF 文档解析

<cite>
**本文引用的文件**
- [lib/import/pdf.js](../../../../../lib/import/pdf.js)
- [lib/import/document.js](../../../../../lib/import/document.js)
- [lib/import/shared.js](../../../../../lib/import/shared.js)
- [lib/cells.js](../../../../../lib/cells.js)
- [package.json](../../../../../package.json)
</cite>

## 目录
1. [介绍](#介绍)
2. [项目结构](#项目结构)
3. [核心组件](#核心组件)
4. [架构总览](#架构总览)
5. [详细组件分析](#详细组件分析)
6. [依赖关系分析](#依赖关系分析)
7. [性能与内存特性](#性能与内存特性)
8. [配置参数说明](#配置参数说明)
9. [故障排查指南](#故障排查指南)
10. [结论](#结论)

## 介绍
本项目实现了一个基于 Mozilla PDF.js 的 PDF 表格解析模块，用于从 `.pdf` 文件中扫描页面文本、按坐标聚类行、以间距切列，并进一步识别其中的表格区域。PDF 解析入口由通用文档导入流程统一调用，最终输出扁平化的单元格映射及尺寸信息。该实现专注于“可编辑 PDF”的文本结构；对于纯扫描图片或高度排版复杂的文档，默认策略不会输出表格。

核心特点：
- 使用 `pdfjs-dist` 获取页面级文本项及其几何坐标。
- 按 Y 坐标容差进行行聚类，再按 X 方向字符间距做列切分。
- 用常见行列长度分布确定列数，并将连续多行组合成候选表格块。
- 对超大结果进行行数、列数和单元格总量的安全裁剪。
- 当前未实现跨页表格合并或头部重复检测逻辑。

**章节来源**
- [lib/import/pdf.js:1-110](../../../../../lib/import/pdf.js#L1-L110)
- [lib/import/document.js:1-53](../../../../../lib/import/document.js#L1-L53)

## 项目结构
PDF 相关代码集中在 `lib/import` 下，并与通用导入能力、单元格地址工具共享。

```mermaid
graph TB
    A["文档导入入口<br/>document.js"] --> B["PDF 解析器<br/>pdf.js"]
    A --> C["HTML 表格解析器<br/>html-table.js"]
    B --> D["单元格地址工具<br/>cells.js"]
    A --> E["共享导入约束<br/>shared.js"]
    E --> D
    F["依赖声明<br/>package.json"] --> B
```

图表来源
- [lib/import/document.js:1-53](../../../../../lib/import/document.js#L1-L53)
- [lib/import/pdf.js:1-110](../../../../../lib/import/pdf.js#L1-L110)
- [lib/import/shared.js:1-131](../../../../../lib/import/shared.js#L1-L131)
- [lib/cells.js:1-59](../../../../../lib/cells.js#L1-L59)
- [package.json:35-55](../../../../../package.json#L35-L55)

**章节来源**
- [lib/import/document.js:1-53](../../../../../lib/import/document.js#L1-L53)
- [lib/import/shared.js:1-131](../../../../../lib/import/shared.js#L1-L131)
- [package.json:1-67](../../../../../package.json#L1-L67)

## 核心组件
- PDF 解析器：负责加载 PDF、读取页面文本、聚类行与列、拼接表格数据结构。
- 文档导入入口：统一处理 `.docx` 与 `.pdf`，选择正确的解析器并对结果做安全裁剪和预览。
- 共享约束：定义文件大小、行列上限、截断标志、工作表命名与安全校验。
- 单元格地址工具：在行/列索引与“A1”记法之间转换，供生成单元格键值。

**章节来源**
- [lib/import/pdf.js:1-110](../../../../../lib/import/pdf.js#L1-L110)
- [lib/import/document.js:1-53](../../../../../lib/import/document.js#L1-L53)
- [lib/import/shared.js:1-131](../../../../../lib/import/shared.js#L1-L131)
- [lib/cells.js:1-59](../../../../../lib/cells.js#L1-L59)

## 架构总览
PDF 表格解析的整体调用顺序如下。

```mermaid
sequenceDiagram
    participant Client as "调用方"
    participant Doc as "文档导入入口<br/>document.js"
    participant Pdf as "PDF 解析器<br/>pdf.js"
    participant FS as "文件系统"
    participant PJS as "Mozilla PDF.js<br/>pdfjs-dist"
    
    Client->>Doc: 调用 readDocumentTables(路径)
    Doc->>Doc: 校验文件并判断格式
    Doc->>Pdf: 调用 readPdfTables(路径)
    Pdf->>FS: 同步读取文件字节
    Pdf->>PJS: getDocument({data,...})
    loop 逐页 p=1..numPages
        PJS-->>Pdf: 返回 Page 对象
        Pdf->>PJS: getPage(p).getTextContent()
        PJS-->>Pdf: items[]
        Pdf->>Pdf: 行聚类 + 列切分
        Pdf->>Pdf: 合并行块为表格
    end
    Pdf-->>Doc: tables[]
    Doc->>Doc: clampTable / preview
    Doc-->>Client: {kind, name, tables[]}
```

图表来源
- [lib/import/document.js:1-53](../../../../../lib/import/document.js#L1-L53)
- [lib/import/pdf.js:66-110](../../../../../lib/import/pdf.js#L66-L110)
- [package.json:35-55](../../../../../package.json#L35-L55)

## 详细组件分析

### PDF 解析器：页面扫描与文本提取
- 动态加载 PDF.js：优先尝试兼容版本路径，失败时回退到主包入口。
- 通过 `getDocument` 接收二进制数据启用系统字体，并关闭部分可选能力以提升稳定性。
- 枚举所有页码，获取每页 `textItems`；跳过空字符串项，仅保留有可见文本的内容。

```mermaid
flowchart TD
    Start(["进入读 PDF"]) --> Load["加载 PDF.js 模块"]
    Load --> Open["打开 PDF 文档"]
    Open --> Loop{"是否还有下一页？"}
    Loop -->|是| GetPage["读取当前页内容"]
    GetPage --> Items["获取 textItems 列表"]
    Items --> NextPage["处理下一行 / 下一列"]
    NextPage --> BuildRows["按 y 容差聚合成行"]
    BuildRows --> CutCols["按 x 间距分割为列"]
    CutCols --> CollectCells["收集行中单元格"]
    CollectCells --> Loop
    Loop -->|否| Close["销毁文档对象"]
    Close --> End(["返回 tables[]"])
```

图表来源
- [lib/import/pdf.js:66-110](../../../../../lib/import/pdf.js#L66-L110)

关键点：
- 页面文本项来源于 PDF.js，因此 PDF 的坐标系、字符宽度等由底层库决定。
- 当前没有显式筛选注释、隐藏层、图片文字等非关键元素，仅依赖 PDF.js 已提取到的 `textItems`。
- 文档生命周期通过 `finally` 释放资源，降低大文档解析后的内存残留风险。

**章节来源**
- [lib/import/pdf.js:66-110](../../../../../lib/import/pdf.js#L66-L110)

### 页面扫描算法：行聚类与列切分
- **行聚类**：将同一页的所有文本项按 `y` 坐标归并；若与已有行距离不超过容差，则加入该行。
- **列切分**：按行内文本项的 `x` 排序，并检查前一项右边缘与本项左边缘的距离；超过阈值则认为属于新列。
- **单元格拼接**：相邻且较近的单词会拼接为一个单元内容；空格作为自然分隔，避免把同一单词拆到不同列。

```mermaid
flowchart TD
    S(["扫描 textItems"]) --> SortY["按 y 排序并聚行"]
    SortY --> ForEachRow["遍历每一行"]
    ForEachRow --> SortX["行内按 x 排序"]
    SortX --> ScanItem["逐个扫描文本项"]
    ScanItem --> NearCheck{"与前一个字符区间重叠/接近？"}
    NearCheck -->|是| MergeText["拼接文本"]
    NearCheck -->|否| NewCell["切割为新单元格"]
    MergeText --> UpdateEnd["更新结束位置"]
    NewCell --> FlushPrev["刷新上一个单元格"]
    FlushPrev --> UpdateEnd
    UpdateEnd --> NextItem{"是否还有下一项？"}
    NextItem -->|是| ScanItem
    NextItem -->|否| FlushRow["flush 最后一个单元格"]
    FlushRow --> E(["得到 row[] => cells[]"])
```

图表来源
- [lib/import/pdf.js:8-35](../../../../../lib/import/pdf.js#L8-L35)

复杂度说明（单页，n 个文本项）：
- 行聚类：线性扫描 + 查找第一个匹配行的数组操作，近似 O(n·k)，其中 k 为行数，通常远小于 n。
- 行内排序：O(r log r)，r 为某行文本项数量。
- 列切分：线性扫描行内项，时间 O(r)。
- 整体约 O(n log n) 受排序主导，空间 O(n) 暂存行与单元格。

**章节来源**
- [lib/import/pdf.js:8-35](../../../../../lib/import/pdf.js#L8-L35)

### 表格识别：行列边界检测与区域划分
- **行判定**：只要一行切出至少两个非空单元格，即被视为潜在表格行。
- **列数估计**：统计每个单元格长度的出现次数，选出最常见列数的众数为表格列宽。
- **区域构造**：只填充前 `colCount` 列的有效单元格；记录最大行列规模以便后续裁剪和尺寸估算。
- **连续块合并**：连续出现多行两列及以上的数据视为一块候选表格；遇到稀疏单行会“冲刷”当前块，可能开始新的候选区域。

```mermaid
flowchart TD
    Start(["行集合 rows[]"]) --> InitBlock["初始化候选区块 run=[]"]
    InitBlock --> LoopRows["遍历每一行 cells"]
    LoopRows --> CheckWidth{"cells 长度≥2？"}
    CheckWidth -->|是| AppendRun["追加到候选区块"]
    CheckWidth -->|否| Flush["flush 候选区块"]
    AppendRun --> LoopRows
    Flush --> Estimate["统计最常见列数 colCount"]
    Estimate --> Valid{"colCount≥2？"}
    Valid -->|是| BuildMap["构建 cells 映射"]
    Valid -->|否| Drop["丢弃该块"]
    BuildMap --> Store["推入 tables[]"]
    Drop --> Reset["清空 run"]
    Store --> Reset
    Reset --> LoopRows
    LoopRows --> End(["返回 tables[]"])
```

图表来源
- [lib/import/pdf.js:37-63](../../../../../lib/import/pdf.js#L37-L63)

要点：
- 表格检测不依赖边框线，而依赖“密集的多行网格行为”。
- 如果某行存在错位或空白单元格较多，容易中断当前候选区块。
- 该算法对“规整表格+稳定行高、列距”效果最好；复杂排版需先转换为可编辑表格以提高成功率。

**章节来源**
- [lib/import/pdf.js:37-63](../../../../../lib/import/pdf.js#L37-L63)

### 坐标系统与单位
- PDF.js `textItems` 提供 `transform` 数组，其第 4、5 个分量分别对应 x、y 坐标；width 字段表示字符宽度。
- 项目中假设这些坐标以 PDF 点（pt）为单位，并使用 pt 级的常量控制聚类与切列。

| 参数 | 含义 | 当前值 | 行为影响 |
|---|---|---:|---|
| ROW_TOL | 同行 y 容差（pt） | 2.5 | 越大越易把偏移较大的文本项归为一行；过小会把同一行拆开 |
| COL_GAP | 列切分最小间隔（pt） | 10 | 越小越易把相近列连在一起；过大可能错切单元格 |

注意：这两个参数目前硬编码在解析器内部，不是运行时可配置接口。

**章节来源**
- [lib/import/pdf.js:6-10](../../../../../lib/import/pdf.js#L6-L10)

### 跨页表格合并与头部重复检测
- **跨页合并**：当前实现是对每页独立执行 `pageToRows → rowsToTables`，然后将各页结果串联。这意味着同一张表格若被多页分割，会被当作多个候选表格，而不是自动合并。
- **头部重复检测**：现有逻辑没有跨行对比头部语义、也没有专门识别“表格标题行重复出现”的算法。
- **单元格连续性判断**：仅在单页内通过行连续性和列数一致性判断；不会在不同页之间建立连续性契约。

如果要增强这部分，建议引入：
- 表格元标识：比较行首几个单元格的相似度来标记是否为重复头部。
- 跨页锚点：根据列名、编号模式或单元格内容哈希建立分页表间的连接。
- 合并优先级规则：当相邻候选表格具有相同列数与相似头部时触发合并。

**章节来源**
- [lib/import/pdf.js:86-105](../../../../../lib/import/pdf.js#L86-L105)

### 非表格内容过滤与噪音清理
- **空项清理**：直接跳过 `str` 为空或仅含空格的文本项，减少噪声行。
- **表格过滤**：单行不足两列、或列数众数小于 2 的候选区块直接丢弃。
- **裁剪保护**：后续通过通用 `clampTable` 忽略非法地址、超出上限行列以及超出单元格总量限制的数据。
- **不可见/无意义片段**：由于直接消费 PDF.js 输出的 `textItems`，无法单独剔除水印、批注、隐藏层等；这类内容应优先通过源 PDF 质量或预处理解决。

**章节来源**
- [lib/import/pdf.js:8-63](../../../../../lib/import/pdf.js#L8-L63)
- [lib/import/shared.js:90-121](../../../../../lib/import/shared.js#L90-L121)

## 依赖关系分析
- `pdfjs-dist`：提供 PDF 文档加载、页面与文本内容解析。
- `node:fs`：服务器端读取二进制数据。
- `addr` 工具：将 0-based 行列转为 “A1” 形式，作为单元格键存储到扁平映射中。

```mermaid
graph LR
    Shared["shared.js"] --> Cells["cells.js"]
    Doc["document.js"] --> Cells
    Doc --> Pdf["pdf.js"]
    Pdf --> Cells
    Pdf --> PDFJS["pdfjs-dist"]
```

图表来源
- [lib/import/shared.js:1-131](../../../../../lib/import/shared.js#L1-L131)
- [lib/cells.js:1-59](../../../../../lib/cells.js#L1-L59)
- [lib/import/pdf.js:1-110](../../../../../lib/import/pdf.js#L1-L110)

**章节来源**
- [lib/import/document.js:1-53](../../../../../lib/import/document.js#L1-L53)
- [package.json:35-55](../../../../../package.json#L35-L55)

## 性能与内存特性
- 文件读取：采用同步方式一次性载入整个 PDF 字节到内存；适用于中大小可编辑 PDF。
- 逐页解析：对每页调用 `getTextContent()` 后逐步推进；文档生命周期结束时释放对象。
- 内存上限：通过导入公共约束限制最大可处理字节数、行列规模与单元格总数，防止单个 PDF 引发资源耗尽。

相关约束如下：

| 约束项 | 限制 |
|---|---:|
| 最大文件大小 | 50 MB |
| 最大行数 | 20,000 |
| 最大列数 | 512 |
| 最大单元格数 | 300,000 |

这些值在通用导入层生效，PDF 解析结果也会经历相同裁剪流程。

**章节来源**
- [lib/import/shared.js:13-31](../../../../../lib/import/shared.js#L13-L31)
- [lib/import/shared.js:90-121](../../../../../lib/import/shared.js#L90-L121)
- [lib/import/pdf.js:86-110](../../../../../lib/import/pdf.js#L86-L110)

## 配置参数说明

### PDF 解析相关参数
| 参数名 | 类型 | 默认值 | 含义与建议 |
|---|---:|---:|---|
| 行坐标容差 ROW_TOL | 浮点数 | 2.5 | 同页内文本项 y 坐标差异小于该值即视为同行。数值增大可提高对齐容错，但可能导致不同行混在一起 |
| 列间距阈 COL_GAP | 浮点数 | 10 | 同一行内相邻文本项的左右距离超过该值即切割列。数值减小更易连字，数值增大更保守 |

注意事项：
- 当前这些参数为模块内常量，未暴露函数签名或配置文件接口。
- 不同字体大小、缩放、旋转或 PDF 坐标系异常时，可能需要调整这两个值。

### 文档导入相关参数
| 参数名 | 类型 | 默认值 | 含义 |
|---|---:|---:|---|
| 最大文件大小 | 整数 | 50×1024×1024 字节 | 超过该值直接拒绝 |
| 最大行数 | 整数 | 20,000 | 裁剪阶段忽略超出行 |
| 最大列数 | 整数 | 512 | 裁剪阶段忽略超出行 |
| 最大单元格数 | 整数 | 300,000 | 达到上限后停止写入并标注 truncation |

这些参数由 `shared.js` 统一管理，适合放在环境变量或平台配置中扩展。

### 用户侧可调入口
当前仓库未提供面向用户的 PDF 解析配置 UI 或 API；最佳实践是：
- 若识别率不佳，优先重新导出为可编辑 PDF。
- 如果需要更高精度，可在未来为 `readPdfTables` 增加函数参数，例如页面范围、置信度阈值、ROUGE_TOL/COL_GAP 的注入接口。
- 在外部封装层增加重试与提示机制，当结果为空时引导用户更换来源格式。

**章节来源**
- [lib/import/pdf.js:6-10](../../../../../lib/import/pdf.js#L6-L10)
- [lib/import/shared.js:13-31](../../../../../lib/import/shared.js#L13-L31)

## 故障排查指南

### 找不到 PDF 中的表格
**现象**：导入成功但返回错误“这个 PDF 里没有检测到表格”。

**可能原因**：
- PDF 是扫描图片，不包含结构化文本。
- PDF 表格行高不一致、列距极小或单元格错位明显。
- 表格不完整，只有少量行符合“两列以上”的条件。
- 页面旋转、缩放导致坐标混乱。

**处理建议**：
- 转换为 Word 或 Excel 后再导入。
- 手动整理 PDF，使其表格呈现规整行高和列距。
- 将来可在解析器中开放 ROW_TOL 与 COL_GAP 参数并进行灰度测试。

**章节来源**
- [lib/import/document.js:36-50](../../../../../lib/import/document.js#L36-L50)

### 读取 PDF 失败
**现象**：抛出类似“读取 PDF 失败：……”的错误。

**可能原因**：
- PDF 损坏或加密。
- PDF.js 模块加载路径在当前环境下不兼容。
- 文件路径无效或被截断。

**处理建议**：
- 确认文件可用且不是扫描扫描件。
- 确认运行环境支持动态 import PDF.js。
- 捕获 error.message 并展示给用户。

**章节来源**
- [lib/import/pdf.js:86-95](../../../../../lib/import/pdf.js#L86-L95)

### 结果被截断
**现象**：返回表格带有“truncated=true”，并且预览较少。

**可能原因**：
- 单元格数量、行数或列数超过全局上限。
- PDF 中存在大量噪声文本被误识别为表格。

**处理建议**：
- 拆分 PDF 或缩小目标页面范围。
- 提高源 PDF 的结构质量，减少无关文本。
- 在上层应用对用户显示截断提醒。

**章节来源**
- [lib/import/shared.js:90-121](../../../../../lib/import/shared.js#L90-L121)

### 多语言支持
- 当前实现只提取并拼接 `textItems.str`，不依赖特定语言模型，因此理论上支持任意能由 PDF.js 正确渲染的语言。
- 难点来自 PDF 布局而非语言本身；东亚语言若以竖排、异形字符矩阵排版，可能被切分成更多短文本段。
- 建议在 PDF.js 配置开启系统字体，帮助更好地还原复杂字体下的文本结构。

**章节来源**
- [lib/import/pdf.js:86-95](../../../../../lib/import/pdf.js#L86-L95)

## 结论
本 PDF 表格解析模块以轻量、稳定的思路实现：利用 PDF.js 提供的结构化文本数据，结合简单的坐标聚类与常见列数估计完成表格发现。它在可编辑 PDF 上表现稳健，但在扫描图、跨页长表和复杂排版场景下需要额外优化。

推荐后续演进方向：
1. 暴露 ROW_TOL、COL_GAP 及页面范围等解析参数。
2. 实现跨页表格头部重复检测与单元格连续性合并。
3. 增加解析置信度评分与质量报告，包括行列稳定性、空白比例、列齐整度等指标。
4. 为非表格段落与干扰文本提供更细粒度的分类标签，便于上层 AI 决策是否丢弃或保留。

**章节来源**
- [lib/import/pdf.js:1-110](../../../../../lib/import/pdf.js#L1-L110)
- [lib/import/document.js:1-53](../../../../../lib/import/document.js#L1-L53)
- [lib/import/shared.js:1-131](../../../../../lib/import/shared.js#L1-L131)