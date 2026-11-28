# 单元格地址工具（lib/cells.js）

<cite>
**本文引用的文件**
- [cells.js](../../../../../lib/cells.js)
- [sheet.js](../../../../../lib/sheet.js)
- [tools.js](../../../../../tools.js)
- [sheet.test.mjs](../../../../../test/sheet.test.mjs)
- [tools.test.mjs](../../../../../test/tools.test.mjs)
</cite>

## 目录
1. [简介](#简介)
2. [项目结构与定位](#项目结构与定位)
3. [核心组件概览](#核心组件概览)
4. [架构总览](#架构总览)
5. [详细组件分析](#详细组件分析)
6. [依赖关系分析](#依赖关系分析)
7. [性能与复杂度分析](#性能与复杂度分析)
8. [测试与边缘情况验证](#测试与边缘情况验证)
9. [上层复用说明](#上层复用说明)
10. [故障排查指南](#故障排查指南)
11. [结论](#结论)

## 简介
本技术文档对 `lib/cells.js` 中的“单元格地址工具”进行完整说明。该模块是 DSH AI Sheet 的后端数据层中，负责“人类可读的 A1 记号”与“内部 0-based 行列索引”之间互转的核心实现。它同时为工作表数据模型、序列化/反序列化流程以及上层 AI 工具调用提供统一的地址语义和严格边界检查。

关键点：
- 列标签使用类 26 进制变体编码，例如 `0 → A`、`25 → Z`、`26 → AA`。
- 地址解析严格遵循 Excel 最大行号上限 `1,048,576` 和最大列号上限 `XFD = 16,384`。
- 区间解析器接受单点或双端点形式，自动排序得到矩形范围。
- 选区字符串支持双向转换，可用于 API 输入校验与结果输出。

## 项目结构与定位
在仓库结构中，`lib/cells.js` 属于后端业务库层：
- 位置：`lib/cells.js`
- 被上层模块引用：`lib/sheet.js` 直接导入其所有导出符号；`tools.js` 通过 sheet 操作间接受益于地址一致性。
- 前端对齐要求：文件首行注释明确说明该实现需与 `client/src/utils/cells.js` 保持一致，以保证浏览器端与服务器端的地址转换规则完全一致。

```mermaid
graph TB
  Cells["lib/cells.js<br/>A1 地址工具"] --> Sheet["lib/sheet.js<br/>工作表数据模型与操作"]
  Sheet --> Tools["tools.js<br/>AI 表格工具注册与执行"]
  Cells -. "应与前端保持一致" .-> FE["client/src/utils/cells.js<br/>前端地址工具"]
```

图示来源
- [cells.js:1-2](../../../../../lib/cells.js#L1-L2)
- [sheet.js:8-14](../../../../../lib/sheet.js#L8-L14)

章节来源
- [cells.js:1-2](../../../../../lib/cells.js#L1-L2)
- [sheet.js:8-14](../../../../../lib/sheet.js#L8-L14)

## 核心组件概览
`lib/cells.js` 只定义少量但高内聚的工具函数和两个常量：

| 名称 | 类型 | 职责 | 返回约定 |
|---|---|---|---|
| `ADDR_MAX_ROWS` | 常量 | Excel 最大行数限制，用于越界判定 | 正整数 `1,048,576` |
| `ADDR_MAX_COLS` | 常量 | Excel 最大列数限制，对应 XFD | 正整数 `16,384` |
| `colLabel(c)` | 函数 | 将 0-based 列号转为字母标签 | 大写字母字符串 |
| `addr(r, c)` | 函数 | 组合行号与列标签生成标准 A1 地址 | 字符串，如 `'A1'` |
| `parseAddr(a)` | 函数 | 解析 A1 记号并返回 0-based 行列对象 | `{ r, c }` 或 `null` |
| `parseRange(range)` | 函数 | 解析单点或区间表达式，返回规范矩形 | `{ r1, r2, c1, c2 }` 或 `null` |
| `selLabel(sel)` | 函数 | 将选区对象序列化为 A1/A1:C3 文本 | 字符串 |

章节来源
- [cells.js:5-59](../../../../../lib/cells.js#L5-L59)

## 架构总览
从调用方向看，单元格地址工具处于“语义转换底层”：
- 上层写入逻辑把传入的地址字符串先交给 `parseAddr` / `parseRange` 校验并转为数字坐标。
- 读取和展示时再使用 `addr` 和 `selLabel` 恢复人类可读地址。
- `lib/sheet.js` 还重新导出 `ADDR_MAX_ROWS`、`ADDR_MAX_COLS`，使其成为工作表维度上限的权威值源。

```mermaid
flowchart TD
  In["用户输入地址或地址区域"] --> Parse["parseAddr / parseRange<br/>正则匹配 + 行列边界校验"]
  Parse --> Valid{"是否合法？"}
  Valid -->|否| NullOut["返回 null / 触发上层错误"]
  Valid -->|是| Internal["内部 0-based 坐标 {r,c}"]
  Internal --> Model["sheet.js 写表/读表/序列化"]
  Model --> OutAddr["addr / selLabel<br/>输出 A1 或 A1:C3"]
```

图示来源
- [cells.js:20-59](../../../../../lib/cells.js#L20-L59)
- [sheet.js:8-14](../../../../../lib/sheet.js#L8-L14)

## 详细组件分析

### colLabel：0-based 列号到字母标签
`colLabel` 是将 0-based 列索引转换为 A/Z/AA 这类列名的编码器。其算法本质是基于 26 个字符的带进位表示，但它不是纯数学上的“纯 26 进制”，而是按 1-based 的字母编号循环处理：
- 先将输入的 `c` 加 1，进入 1-based 编码空间。
- 每次取末位 `(n % 26)`，映射到 `A-Z`。
- 然后 `n -= 1` 并整除 26，消除已输出字符的影响。
- 重复直到 `n <= 0`。

时间复杂度
- 列标长度通常是常数级别（Excel 最多三位）。对于列号 `c`，循环次数等于结果字符串长度，也就是 `O(log₂₆(c))`，在固定工作表示规模下等价于 `O(1)`。

空间复杂度
- 输出字符串长度同样为 `O(1)`。

正确性要点
- 必须对 `c=0` 输出 `A`，对 `c=25` 输出 `Z`，对 `c=26` 输出 `AA`。
- 由于上层可能未预先校验 `c ≥ 0`，调用方应在构造地址前保证列号非负。

章节来源
- [cells.js:9-17](../../../../../lib/cells.js#L9-L17)

### addr：行号与列号生成标准 A1 地址
`addr` 的职责很单一：组合列标签和行号生成标准地址。
- 行号使用 0-based `r`，所以显示行号为 `r + 1`。
- 列号走 `colLabel(c)`。

典型契约
- `addr(0, 0) === 'A1'`
- `addr(n, 0)` 始终位于第 A 列
- `addr(0, c)` 始终位于第 1 行

章节来源
- [cells.js:20-21](../../../../../lib/cells.js#L20-L21)

### parseAddr：A1 记号解析与边界检查
`parseAddr` 承担解析和校验两大责任：
1. 正则匹配
   - 字母部分：1 至 3 个大写或小写字母，随后紧接至少一个数字。
   - 空白处理：先对输入 `String(a).trim()`，使形如 `' A1 '` 这类边缘输入更容易通过格式检查。
2. 计算列号
   - 字母部分统一大写后，从左到右按 26 进制累加，以 ASCII `A` 对应的数值 65 为基数计算 1-based 编号。
3. 计算行号
   - 数字部分用十进制解析后再减 1，转为内部 0-based。
4. 边界检查
   - 若行小于 0 或大于等于 `ADDR_MAX_ROWS`，返回 `null`。
   - 若列小于 0 或大于等于 `ADDR_MAX_COLS`，返回 `null`。

行为约定
- 非法结构：没有匹配正则，返回 `null`。
- 越界：`A0`、`A1048577`、`XFE1` 等都会返回 `null`。
- 合法：如 `A1`、`Z100`、`XFD1048576`。

复杂度
- 字母长度为 1–3，逐字符迭代，列计算 `O(1)`。
- 数字部分长度取决于位数，解析为 `O(d)`，其中 `d` 为数字串长度；实际场景下仍视为常数。

```mermaid
flowchart TD
  Start(["parseAddr 入口"]) --> Trim["标准化输入<br/>转为字符串并去除两端空白"]
  Trim --> Match{"正则 /^([A-Za-z]{1,3})(\\d+)$/ 匹配？"}
  Match -->|否| ReturnNull1["返回 null"]
  Match -->|是| CalcCol["按 26 进制累加计算 1-based 列号"]
  CalcCol --> To0Based["列号减 1，得到 0-based c"]
  To0Based --> RowStr["解析行数字串为 10 进制 r_raw"]
  RowStr --> ToR["r = r_raw - 1"]
  ToR --> CheckRow{"r ∈ [0, ADDR_MAX_ROWS) ?"}
  CheckRow -->|否| ReturnNull2["返回 null"]
  CheckRow --> CheckCol{"c ∈ [0, ADDR_MAX_COLS) ?"}
  CheckCol -->|否| ReturnNull3["返回 null"]
  CheckCol -->|是| ReturnObj["返回 { r, c }"]
```

图示来源
- [cells.js:24-36](../../../../../lib/cells.js#L24-L36)

章节来源
- [cells.js:5-23](../../../../../lib/cells.js#L5-L23)
- [cells.js:24-36](../../../../../lib/cells.js#L24-L36)

### parseRange：区间解析与矩形规范化
`parseRange` 处理如下输入：
- 单点：如 `A1`
- 区间：如 `A1:C3`

核心处理流程：
1. 以冒号分割字符串，分割段数量必须为 1 或 2，否则返回 `null`。
2. 不允许某一段为空；空段意味着像 `A1:` 或 `:B2` 这类不完整输入被拒绝。
3. 两端分别经 `parseAddr` 解析；若任一为 `null`，整体返回 `null`。
4. 若只有一个端点，则两个端点都使用该点，即单点区间仍成立。
5. 输出矩形边界，自动排序确保 `r1 ≤ r2`、`c1 ≤ c2`。

注意
- 形如 `A1:B2:C3` 会被拆出三段，因段数大于 2 而立即失败。这避免了只取前两段造成“半隐式截断”的安全隐患。

复杂度
- 主要成本是两次 `parseAddr`，每个均为常数级；整体 `O(1)`。

```mermaid
flowchart TD
  RStart(["parseRange 入口"]) --> Split["按冒号分割字符串"]
  Split --> LenCheck{"段数是否为 1 或 2？"}
  LenCheck -->|否| RNul1["返回 null"]
  LenCheck --> EmptyCheck{"是否存在空片段？"}
  EmptyCheck -->|是| RNul2["返回 null"]
  EmptyCheck --> P1["解析第一端点 p1"]
  P1 --> P1Ok{"p1 是否合法？"}
  P1Ok -->|否| RNul3["返回 null"]
  P1Ok --> P2{"是否有第二端点？"}
  P2 -->|否| UseP1["p2 ← p1"]
  P2 -->|是| ParseP2["解析第二端点 p2"]
  ParseP2 --> P2Ok{"p2 是否合法？"}
  P2Ok -->|否| RNul4["返回 null"]
  P2Ok --> SortMin["取较小值为上左角：r1=c1=最小值"]
  SortMin --> SortMax["取较大值为下右下角：r2=c2=最大值"]
  SortMax --> REnd(["返回规范化矩形"])
```

图示来源
- [cells.js:39-52](../../../../../lib/cells.js#L39-L52)

章节来源
- [cells.js:39-52](../../../../../lib/cells.js#L39-L52)

### selLabel：选区对象到地址字符串
`selLabel` 完成选区对象到 A1 文本的双向配对：
- 输入预期为一个类似 `{ r1, c1, r2, c2 }` 的对象，其坐标已是 0-based。
- 先用 `addr(sel.r1, sel.c1)` 写出左上角地址。
- 如果 `r1 === r2` 且 `c1 === c2`，退化为单点地址。
- 否则拼接冒号和右下角地址。

这个函数适合用作 API 返回值字段，如“选区标识”“复制目标区域”之类。

章节来源
- [cells.js:55-59](../../../../../lib/cells.js#L55-L59)

## 依赖关系分析
- `lib/sheet.js`：
  - 直接从 `./cells.js` 导入 `addr`、`parseAddr`、`parseRange`、`selLabel`、`ADDR_MAX_ROWS`、`ADDR_MAX_COLS`。
  - 将其中的行、列上限赋值给 `SHEET_MAX_ROWS`、`SHEET_MAX_COLS`，形成工作表维度的权威上限值。
- `tools.js`：
  - 作为 AI 工具注册和执行层，调用底层 sheet 接口；其对 A1 地址语义的依赖最终汇聚到 `lib/cells.js`。
- `client/src/utils/cells.js`：
  - `lib/cells.js` 注释明确要求与其保持一致，目的是避免前后端对 `A1`、列号、超大行号的解析差异。

```mermaid
graph LR
  Cells["lib/cells.js"]
  Sheet["lib/sheet.js"]
  Tools["tools.js"]
  Front["client/src/utils/cells.js"]
  
  Cells --> Sheet
  Sheet --> Tools
  Cells --- Front
```

图示来源
- [cells.js:1-2](../../../../../lib/cells.js#L1-L2)
- [sheet.js:8-14](../../../../../lib/sheet.js#L8-L14)

章节来源
- [cells.js:1-2](../../../../../lib/cells.js#L1-L2)
- [sheet.js:8-14](../../../../../lib/sheet.js#L8-L14)

## 性能与复杂度分析
下表汇总主要函数的渐进复杂度：

| 函数 | 时间复杂度 | 空间复杂度 | 说明 |
|---|---|---|---|
| `colLabel(c)` | `O(log₂₆(c))` | `O(1)` | 输出长度固定很小，最大三位 |
| `addr(r, c)` | `O(1)` | `O(1)` | 一次 `colLabel` + 字符串拼接 |
| `parseAddr(a)` | `O(1)` | `O(1)` | 定长正则与固定上限判断 |
| `parseRange(range)` | `O(1)` | `O(1)` | 至多两次 `parseAddr`，固定拆分 |
| `selLabel(sel)` | `O(1)` | `O(1)` | 至多两次 `addr` |

潜在瓶颈场景
- 正常单个单元格解析几乎不存在性能问题。
- 批量扫描扁平 cells 时使用 `parseAddr` 会产生线性扫描开销，例如 `usedRange` 会对 `Object.keys(cells)` 中每一个键解析一次，复杂度近似 `O(k)`，其中 `k` 为非空单元格数量。
- 大规模区域处理应尽量避免逐单元格遍历；可通过合并相邻行列、按矩形划分批次等方式减少解析次数和内存分配。

优化建议
- 缓存热点列标签：可建立从列号到标签的短数组缓存，尤其对连续小列号提升明显。
- 预编译正则：当前正则已在运行时固定使用，多数 JS 引擎会缓存；若有高频路径可显式提取为顶层正则实例。
- 对超大范围区域优先计算边界矩形，再将区域切分成合理大小的块进行批量处理，而不是逐个地址解析。
- 输入预处理阶段集中校验，避免在深层数据处理中重复做 `trim`、类型转换和越界判断。

章节来源
- [cells.js:9-59](../../../../../lib/cells.js#L9-L59)
- [sheet.js:27-47](../../../../../lib/sheet.js#L27-L47)

## 测试与边缘情况验证
以下用例覆盖了文档要求的常见及异常输入。它们可直接嵌入单元测试。

### 基础正向用例
- `colLabel(0) → 'A'`
- `colLabel(25) → 'Z'`
- `colLabel(26) → 'AA'`
- `addr(0, 0) → 'A1'`
- `addr(0, 26) → 'AA1'`
- `addr(1, 0) → 'A2'`
- `parseAddr('A1') → { r: 0, c: 0 }`
- `parseAddr('XFD1') → { r: 0, c: 16383 }`
- `parseRange('A1:C3') → { r1: 0, r2: 2, c1: 0, c2: 2 }`
- `parseRange('C3:A1') → { r1: 0, r2: 2, c1: 0, c2: 2 }`
- `parseRange('M5') → { r1: 4, r2: 4, c1: 12, c2: 12 }`
- `selLabel({ r1: 0, c1: 0, r2: 0, c2: 0 }) → 'A1'`
- `selLabel({ r1: 0, c1: 0, r2: 2, c2: 2 }) → 'A1:C3'`

### 非法与越界用例
- `parseAddr('A0') → null`：第 0 行不在允许范围。
- `parseAddr('A1048577') → null`：超过最大行号上限。
- `parseAddr('XFE1') → null`：XFD 已是最大列，XFE 超出。
- `parseAddr('ZZZ1') → null`：超长列标记不被正则匹配。
- `parseAddr('') → null`
- `parseAddr(' ') → null`
- `parseAddr('123') → null`
- `parseAddr('ABC') → null`
- `parseAddr('-5') → null`
- `parseAddr('A-1') → null`
- `parseAddr('A1:'): null`：末尾冒号无右端点。
- `parseAddr(':B2') → null`：开头冒号无左端点。
- `parseRange('A1:B2:C3') → null`：多段落区间被视为非法。
- `parseRange('') → null`
- `parseRange(' : ') → null`

### 大小写和空白边界
- `parseAddr('a1') → { r: 0, c: 0 }`：小写列名应被兼容。
- `parseAddr(' A1 ') → { r: 0, c: 0 }`：外层空白应被修剪。
- `parseAddr(' zZz1 ') → null`：合法字母长度外仍越界或被拒。

### 超大数字溢出场景
- 行数字符串很长但不是合法行号时，例如极大正整数，应由 `parseInt` 的结果和越界检查共同拦截；对 `parseAddr` 而言，只要结果 `r` 小于 `ADDR_MAX_ROWS` 才会合法，因此极大值最终返回 `null`。
- 列号经过 26 进制累计后，也应满足 `c < ADDR_MAX_COLS`，否则会因列边界检查失败而被拒绝。

### 与现有测试的关系
`test/sheet.test.mjs` 中已经包含针对 sheet 操作的测试，包括：
- 写入单元格地址覆盖。
- 行插入、删除、列插入、删除对扁平 cells 与快照同步性的检查。
- 对非法行列、无效地址的正向抛错断言，比如 `insertRowsBefore(sheet, 'Sheet1', -1, 1)`、`setCells(..., { addr: 'ZZZ1', ... })` 等。

`test/tools.test.mjs` 中验证了工具层的注册和调用，例如：
- 工具总数和命名。
- `create_sheet`、`set_cells`、`get_sheet_data`、`clear_range`、`insert_rows`、`delete_rows`、`list_worksheets`、`create_worksheet`、`delete_worksheet`、`import_spreadsheet_file`、`import_document_tables` 等工具可用。

章节来源
- [sheet.test.mjs:1-130](../../../../../test/sheet.test.mjs#L1-L130)
- [tools.test.mjs:1-200](../../../../../test/tools.test.mjs#L1-L200)

## 上层复用说明

### lib/sheet.js 的复用方式
`lib/sheet.js` 是主要的复用者，具体体现为：
- 重新暴露 `ADDR_MAX_ROWS` 和 `ADDR_MAX_COLS` 为工作表维度常量。
- `buildSnapshot` 使用 `parseAddr` 将扁平 cells 中的地址字符串解析为数字坐标，写入 snapshot。
- `flattenCellData` 使用 `addr` 将二维数据转换为扁平 `{A1: 值}` 视图。
- `usedRange` 对扁平 cell keys 逐一 `parseAddr` 推断已用行列。
- `fitSize` 使用 SHEET_MAX_* 控制动态扩容上限。

这意味着所有工作表的尺寸、扁平化、快照序列化、反序列化都必须遵守 `lib/cells.js` 的地址约定。

章节来源
- [sheet.js:8-19](../../../../../lib/sheet.js#L8-L19)
- [sheet.js:27-47](../../../../../lib/sheet.js#L27-L47)
- [sheet.js:60-97](../../../../../lib/sheet.js#L60-L97)

### tools.js 的复用方式
`tools.js` 本身不直接大量重写地址转换逻辑，而是：
- 注册一组高级工具，如写入单元格、读取区域、清空范围、增删行列、创建工作表等。
- 这些工具最终会通过 app/store/sheet 层落到数据操作，而地址解析和边界检查则由 `lib/cells.js` 统一保障。
- `test/tools.test.mjs` 断言了这些工具的存在性和基本执行路径，从而间接验证了地址输入在工具链中的传递。

章节来源
- [tools.js:1-80](../../../../../tools.js#L1-L80)
- [tools.test.mjs:52-200](../../../../../test/tools.test.mjs#L52-L200)

### 前端 client/src/utils/cells.js 的对齐要求
`lib/cells.js` 的注释明确指出其需要与前端 `client/src/utils/cells.js` 保持一致。这意味着：
- 列号到字母转换算法应一致。
- A1 解析的正则和边界限制应一致。
- 可选地，选区序列化方式也应一致。
任何改动都需要同时评估前端镜像实现，否则可能出现服务器与客户端对同一地址解析结果不一致的问题。

章节来源
- [cells.js:1-2](../../../../../lib/cells.js#L1-L2)

## 故障排查指南
遇到“A1 地址相关”问题时，可按下列思路定位：

1. **解析结果为 null**
   - 检查输入是否包含空白、大小写、多余冒号。
   - 确认行号不为 0 且不超过 `ADDR_MAX_ROWS`。
   - 确认列号不超过 `ADDR_MAX_COLS`，即不超过 XFD。
   - 确认没有超过 3 个字母的列号，如 `AAAA`。

2. **区域解析意外失败**
   - 检查是否为多于两个分段，如 `A1:B2:C3`。
   - 检查冒号前后是否都为合法 A1。
   - 检查是否误以为 `A1:B2:` 会保留 `B2`；当前实现会返回 `null`。

3. **超大数字导致越界**
   - 行或列数值非常大时，应先看 `parseInt` 结果和上限检查是否配合生效。
   - 建议在 UI 层也限制用户输入数字长度，避免生成超大字符串。

4. **前后端不一致**
   - 若服务端接受而前端不接受（或反之），比较两端 `lib/cells.js` 与 `client/src/utils/cells.js` 的实现。
   - 特别关注列标签编码、正则、行/列上限常量。

5. **sheet.js 层面报错**
   - 若报错涉及“无效的单元格地址”或“列号越界”，通常由 `parseAddr` 或上游坐标校验返回空值后被上层转化为错误。
   - 参考 [test/sheet.test.mjs](../../../../../test/sheet.test.mjs#L85-L100) 中对 `insertRowsBefore(-1, 1)` 和 `setCells(ZZZ1, ...)` 的断言风格补充测试。

章节来源
- [cells.js:9-59](../../../../../lib/cells.js#L9-L59)
- [sheet.test.mjs:85-L100](../../../../../test/sheet.test.mjs#L85-L100)

## 结论
`lib/cells.js` 是一个简洁但关键的底层工具：它以很少的代码实现了 Excel 风格的 A1 地址与内部 0-based 行列坐标之间的稳定转换，并提供明确的边界保护。其行为被 `lib/sheet.js` 广泛复用，支撑扁平 cells、快照序列化、工作表构建及后续工具层的数据访问。

在继续开发时应遵循：
- 所有 A1 输入必须经过 `parseAddr` 或 `parseRange` 校验。
- 所有面向用户的地址输出使用 `addr` 或 `selLabel`。
- 不要绕过 `ADDR_MAX_ROWS`、`ADDR_MAX_COLS` 自行扩展合法地址空间。
- 修改此模块时必须同步核对 `client/src/utils/cells.js` 的前端实现，保持双端一致性。