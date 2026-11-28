## 1. 采用的构建系统

本仓库是一个纯 Node.js (ESM) 插件，没有自定义 Makefile、Dockerfile 或 build 脚本。构建与打包完全依赖 npm / Node 工具链：
- 依赖声明：`package.json` 中 `dependencies`（`xlsx`、`mammoth`、`node-html-parser`、`pdfjs-dist`）与 `peerDependencies`（`@deepseek-ai/schemastery ^3.19.0`）。
- 安装命令：`npm install --ignore-scripts --no-audit --no-fund`（CI 明确跳过可选依赖脚本以避免跨平台 `@napi-rs/canvas` 不一致，见 `.github/workflows/ci.yml` 注释）。
- 测试命令：`node --test "test/*.test.mjs"`（Node 内置 Test Runner）。
- 打包产物：发布时由 `npm pack` 依据 `files` 白名单组装（无额外构建步骤）。
- 版本管理：通过 `npm version patch|minor|major` 在 `package.json` 里修改版本号。

## 2. 关键文件

- `package.json` — 包元信息、exports 入口（`.`、`./tools`、`./client`、`./locale/*.json`、`./icon`）、`files` 打包清单、`dsh.bundle.patch` 绑定 `cordis.patch.yml`。
- `package-lock.json` — 锁定依赖树。
- `.github/workflows/ci.yml` — GitHub Actions CI：push / PR 触发，Node 22，执行全部 `test/*.test.mjs`。
- `docs/PUBLISHING.md` — 维护者发布的权威文档（npm login/publish、国内镜像同步、发布前检查）。
- `cordis.patch.yml` — DSH bundle 注入补丁配置，被 `package.json.dsh.bundle.patch` 引用。
- `web/` — 预编译静态资源（`index.html` + 按语言拆包的 JS），不经本地构建生成；构建产物已在仓库中提交。

## 3. 架构与约定

- **导出模型**：库通过 `package.json.exports` 暴露多个入口（`index.js`、`tools.js`、`client.js`），其余路径按需访问（如 `./locale/*.json`、`./icon`）。这是一个“零构建”插件——运行时直接 require/import 源码。
- **DSH 集成模式**：通过 `dsh.bundle.patch` 指向 `cordis.patch.yml`，以声明式补丁形式注入到 DSH（Cordis）运行时；这不是标准的 npm plugin hook，而是 DSH 0.2.x 的 bundle patch 机制（`PUBLISHING.md` 明确说明不是 `bundle: true`）。
- **客户端静态页**：`web/index.html` 引用 `web/assets/` 下哈希化的 JS 资源（如 `as-BPtSu6VN-CYxxmKqh.js`），这些 JS 是按 i18n 语言分包产出，已预提交进仓库，不参与本地 CI 构建。
- **单仓即包**：根目录即为可安装的 npm 包，不存在多包 monorepo 结构。
- **测试覆盖**：`node --test "test/*.test.mjs"` 并行运行 `client.test.mjs`、`import.test.mjs`、`sheet.test.mjs`、`tools.test.mjs`、`txn.test.mjs` 五个测试文件。

## 4. 约定与约束

- **CI 固定 Node 版本**：`.github/workflows/ci.yml` 使用 `actions/setup-node@v4` with `node-version: 22`，所有环境行为以此为基准。
- **跳过脚本安装**：CI 始终加 `--ignore-scripts`，原因是“跨平台 optional deps (`@napi-rs/canvas`) 容易与 lockfile 不同步”（CI 内注释陈述）。
- **发布内容白名单**：`package.json.files` 显式列出 `index.js`、`tools.js`、`client.js`、`lib/**`、`locale/*.json`、`icon.svg`、`cordis.patch.yml`、`docs`、`web/**`；发布物不得包含其他未列入的文件。
- **包名与私有性**：`name` 必须为 `dsh-ai-sheet`（小写无空格），`private` 不能是 `true`（`docs/PUBLISHING.md` 明文要求，否则 `npm publish` 拒绝）。
- **patch 安全约束**：`cordis.patch.yml` 不应出现本机绝对路径，仅允许 `DSH_INSTALL_DIR` 环境变量（同上文档声明）。
- **版本号不可重复**：同一版本号不能重复发布，发布前需先执行 `npm version patch`（`docs/PUBLISHING.md` 约束）。
- **首次发布占位版本处理**：首次发布会创建 `0.0.0-stage` 占位版本显示 `Validating`，该版本已被 `npm deprecate` 标记，用户不应安装（`docs/PUBLISHING.md` 警告）。
- **国内镜像策略**：npm 包经 npmmirror 异步同步，未同步时需通过 `npx cnpm sync dsh-ai-sheet` 手动触发；或让用户指定 `--registry=https://registry.npmjs.org`（`docs/PUBLISHING.md`）。
- **peerDependency 版本窗口**：`@deepseek-ai/schemastery` 仅要求 `^3.19.0`，意味着它作为宿主运行时提供、不随包安装（`package.json peerDependencies` 定义）。
- **无 Docker / Cross-compile**：仓库未发现 `Dockerfile`、`*.yml`（除 CI）或交叉编译脚本，目标平台仅为 Node.js (x64 为主，optional deps 可能带原生扩展)。