## 1. 采用的方式

本项目是一个 DeepSeek Harness / Cordis 插件，其 Web 端是**极简的单页静态页面**（`web/index.html`），由一个经过打包/压缩的 JS bundle（`assets/dsh-Q4xCUZWc.js`）和同名的 CSS bundle（`assets/dsh-4sy5R4ev.css`）组成。前端 UI 并非由传统 React/Vue/Svelte 等框架驱动，而是直接在 `client.js` 中通过手写 `h()` DOM 函数 + 内联 JavaScript style 对象构建页面。

视觉风格不引入 Tailwind、Styled Components、Emotion 等方案，也没有自建 Sass/Less。所有颜色、边框、背景色统一取自 **DSH Design System 的设计令牌（Design Tokens）**，CSS 变量前缀为 `--dsw-alias-*`。这保证了与宿主应用（DeepSeek Harness）的主题一致性——主题切换时只需在宿主侧提供这些 CSS 变量的值，JS 部分无需改动。

使用到的 `--dsw-alias-*` token 包括：

| Token | 用途 |
|---|---|
| `--dsw-alias-brand-primary` | 品牌主色（选中态图标、按钮） |
| `--dsw-alias-label-primary` | 主要文本 / 深色模式文本 |
| `--dsw-alias-label-secondary` | 次要说明文本 |
| `--dsw-alias-border-l1` | 一级边框（卡片、输入框） |
| `--dsw-alias-bg-layer-1` | 底层容器背景 |
| `--dsw-alias-bg-base` | 基础背景色（亮色背景下的文本色 fallback） |

每个 token 都带有合法的默认回退值（如 `#4c8bf5`、`#222`、`rgba(128,128,128,.25)`），确保脱离宿主运行时也能显示基本可用界面。

## 2. 关键文件

- `web/index.html` — 唯一 HTML 入口，只挂载 `<div id="root">`，并通过模块加载器和 stylesheet 标签引用两个已打包资产。没有内部 `<style>` 块。
- `client.js` — 用原生 DOM API（`createElement`、`appendChild`）+ `h()` 伪 JSX 渲染整个工具面板与表格编辑器视图；所有布局采用 flexbox，所有配色通过 `var(--dsw-alias-*)` 注入。
- `web/assets/dsh-Q4xCUZWc.js` — 编译后的浏览器 bundle（体积约 100 KB，gzip 后约 36 KB），包含 UI 逻辑以及按语言切分出的 i18n chunk。
- `web/assets/dsh-4sy5R4ev.css` — 被 `index.html` 引用但未被 `client.js` 直接使用的静态样式表；由于该文件名是哈希输出，来源是未纳入本仓库的构建过程产物。
- `package.json` — 依赖中包含 `@deepseek/dsh-components`（即 DS Design System 组件库，对应 CSS 变量来源）和 Vite 相关依赖，说明最终产物是通过外部构建脚本生成的，但其源码（如 `*.scss`、`tailwind.config.*`）不在本仓库里。

## 3. 架构约定

- **零模板引擎**：UI 完全用 `h(tag, props, children)` 函数生成 DOM，不使用任何模板语法。
- **无类名风格化**：未在 `client.js` 中创建或操作任何 CSS class；布局与配色全部以行内 style 对象实现（例如 `{ display: 'flex', alignItems: 'center', gap: '12px' }`）。
- **Token 优先**：色彩、边框、背景一律走 `var(--dsw-alias-*)`，避免硬编码十六进制颜色。
- **Flexbox 布局**：导航栏、表单区域、工作表列表卡片均采用 flexbox 组合，配合固定字号（11px–20px）与 px 级间距。
- **响应式策略**：未使用媒体查询；仅在 meta viewport 中声明 `width=device-width, initial-scale=1.0`，由宿主窗口自适应。
- **暗色/高对比度适配**：token 值在不同主题下会变化；JS 中根据 active/state 动态切换文本颜色和图标颜色，但不自行检测 prefers-color-scheme。

## 4. 约定与约束

- 新增 UI 颜色应使用 `var(--dsw-alias-*, <fallback>)` 形式，不得直接写死十六进制色值（现有代码中仅个别 fallback 值除外）。
- 布局元素通过 JS 对象的 style 属性直接写入；若样式增长复杂，应考虑拆分到 CSS 文件并改用 class，但目前仓库内不存在此路径。
- 所有交互组件的行为由 `client.js` 内的事件绑定实现，不涉及事件委托或第三方 UI 框架。
- 语言切换、i18n 资源以独立 chunk 形式与主 bundle 并列放在 `web/assets/` 下，由构建产物引入（`assets/*.js`），非运行时按需加载。
- 样式层是**构建产物**（`dsh-*.css` / `dsh-*.js`），源码并未提交；因此无法从当前仓库追溯到原始 SCSS/Tailwind 配置文件，仅能确认设计令牌来源于 `@deepseek/dsh-components`。