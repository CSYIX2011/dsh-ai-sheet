## 1. 使用的系统/方法

仓库使用 **npm**（Node.js 生态）作为唯一的包管理器，依赖通过 `package.json` 声明、`package-lock.json` 锁定版本。除此之外：
- 没有 `go.mod` / `vendor`；没有 Go 或 Rust 相关锁文件。
- 前端 `web/assets/*.js` 为构建产物目录（文件名带内容哈希），未纳入版本控制；源码本身（如 i18n JSON 资源）直接以明文发布到 npm。
- 项目类型为 `"type": "module"`（ESM），但 `main` 与所有 `exports` 入口仍使用 `.js` 后缀。
- 无私有 npm registry、无 `.npmrc` 配置文件（仓库根未发现）。依赖来源默认为公共 npm。

## 2. 关键文件

- `package.json` — 包的元数据、运行时依赖与导出契约。
- `package-lock.json` — 完整的依赖树快照，用于保证 CI/本地安装可重现。
- `cordis.patch.yml` — DSH Cordis 插件编排配置，定义宿主 bundle（ai-sheet、preset-ai-sheet）及其引用的 `@deepseek-ai/dsh-*` 等第三方插件清单。
- `THIRD_PARTY_NOTICES.md` — 第三方法令文件汇总。
- `.github/workflows/ci.yml` — CI 脚本中负责运行测试（间接触发 `npm install`）。
- `web/index.html` — 引用预构建的静态 JS，由 web 构建步骤产出。

## 3. 架构与约定

### 分层依赖
- **运行时依赖**（`dependencies`）：仅引入电子表格与文档解析库：`mammoth` (`^1.12.0`)、`node-html-parser` (`^7.0.1`)、`pdfjs-dist` (`^6.2.108`)、`xlsx` (`^0.18.5`)。这些是 DSH AI Sheet 自身启动所需的最小集合。
- **对等依赖**（`peerDependencies`）：`@deepseek-ai/schemastery` (`^3.19.0`)。它不由本包提供，而是要求宿主 DSH 环境自带该包——本包只声明契约，不持有其代码。
- **捆绑依赖**（`cordis.patch.yml`）：通过 Cordis 配置把大量 `@deepseek-ai/dsh-*` 插件聚合进 `preset-ai-sheet` preset，与本包 runtime 解耦。平台差异用 `!!js process.platform === 'win32'` 等表达式在配置层启用/禁用（例如 Windows 上禁用 `tool-bash`、非-Windows 禁用 `tool-pwsh`）。

### 版本策略
- 所有运行时依赖使用 `^` 范围语义（caret ranges），允许小版本升级但不突破次版本。
- peerDependency 同样使用 caret range。
- `package-lock.json` 锁定实际解析出的精确子版本。

### 发布策略
- `private: false`，表示此包会作为 npm package 发布。
- `files` 字段显式筛选发布内容：`index.js`、`tools.js`、`client.js`、`lib/**`、`locale/*.json`、`icon.svg`、`cordis.patch.yml`、`docs`、`web/**`。`web/assets/*.{js,css}` 由构建产物生成，因此未被纳入 `files` 列表 —— 这符合“发布物不含构建临时产物”的约定。
- `dsh.bundle.patch` 指向 `./cordis.patch.yml`，使包被 DSH 发现时自动应用 bundle patch。
- `dsh.client.platform="web"` + `immediately: true` 暴露 Web 客户端给宿主。

### 外部依赖来源
- 宿主侧的大量工具由 `@deepseek-ai/dsh-*-xxx` 系列 npm 包提供，全部通过 `cordis.patch.yml` 的插件清单引入，而不经过本包的 `dependencies`。
- `THIRD_PARTY_NOTICES.md` 用于跟踪上游许可证信息（对应打包分发场景）。