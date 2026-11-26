# Third-party notices

本仓库由两部分组成：

1. 插件 Host/Client 代码（Node + 浏览器零构建模块）；
2. 随包发布的 `web/` 预构建网页（来自 AI Sheet 项目的 client）。

## 运行时依赖（npm）

| Package | License | 用途 |
|---|---|---|
| [xlsx](https://www.npmjs.com/package/xlsx)（SheetJS Community Edition） | Apache-2.0 | 读取 .xlsx / .xls |
| [mammoth](https://www.npmjs.com/package/mammoth) | BSD-2-Clause | .docx 转 HTML |
| [node-html-parser](https://www.npmjs.com/package/node-html-parser) | MIT | 解析 HTML 表格 |
| [pdfjs-dist](https://www.npmjs.com/package/pdfjs-dist) | Apache-2.0 | PDF 文本提取 |
| [@deepseek-ai/schemastery](https://www.npmjs.com/package/@deepseek-ai/schemastery) | MIT | 插件 Config 校验（peer） |

## web/ 预构建产物包含的主要开源项目

| Project | License |
|---|---|
| [React](https://react.dev/) | MIT |
| [Univer](https://github.com/dream-num/univer) | Apache-2.0 |
| [Zustand](https://github.com/pmndrs/zustand) | MIT |
| [SheetJS (xlsx)](https://sheetjs.com/) | Apache-2.0 |
| [Mammoth](https://github.com/mwilliamson/mammoth.js) | BSD-2-Clause |
| [PDF.js](https://mozilla.github.io/pdf.js/) | Apache-2.0 |

图标 `icon.svg` 为本项目自绘，不含第三方品牌素材。

如你重新分发本仓库或 `web/`，请保留上述项目的许可证与版权声明。
