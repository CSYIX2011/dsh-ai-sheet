## 概述

该项目没有使用外部配置框架（无 `config/`、`.env`、YAML/TOML），而是采用「单文件 JSON 持久化 + 进程内配置对象」的轻量方案，面向 DSH（DeepSeek Harness）插件场景。运行时参数通过宿主注入的 `configure()` / `buildState()` 选项传入；少数部署级开关走环境变量或本地文件。

## 配置来源与加载顺序

| 来源 | 取值位置 / 入口 | 用途 | 默认值 |
|---|---|---|---|
| 宿主调用参数 | `index.js:204` `const config = { dataDir, openInBrowser: true, ...rawConfig }` | 覆盖数据目录、是否自动打开浏览器 | `openInBrowser=true` |
| 环境变量 | `lib/app.js:11` 读 `process.env.DSH_HOME` | 决定用户数据根目录（DSH 插件标准变量） | `$HOME/.dsh` |
| 本地持久化设置 | `<dataDir>/settings.json`（仅 `publicUrl` 字段） | 覆盖 web 客户端对外暴露的 `/ai-sheet` URL | `''`（空则自动探测） |
| CLI / 启动命令行 | 未实现 | — | — |

加载时序：`index.js` 把宿主传入的 raw config 合并出最终 `config`，然后调用 `lib/app.configure({ dataDir })`，再初始化 Web 路由并挂载 `/state`、`/settings` API。

## 核心文件

- `lib/app.js`：插件级单例工厂。
  - `defaultDataDir()`：按 `DSH_HOME`（非空时取该值，否则拼接 `os.homedir()/'.dsh'`）+ `'ai-sheet'`。
  - `configure(options)`：以 `options.dataDir` 构造 `SheetStore`，复用已创建的 store（同目录才返回缓存实例）。
- `lib/store.js`：数据 + 设置的统一持久化层。
  - `store.json`：sheets / active / shares / nextId。
  - `settings.json`：仅保存 `publicUrl`。
  - `normalizePublicUrl(value)`：白名单校验（只接受 http(s)，pathname 必须指向 `/ai-sheet`，长度 ≤ 2048）。
  - `SheetStore.getSettings()` / `saveSettings(patch)`：读取 / 原子写入 settings。
- `index.js`：HTTP 服务器装配。
  - `GET /state`：暴露 `{ sheets, count, active, settings, autoUrl, publicUrl, openInBrowser }`。
  - `POST /api/ai-sheet/settings`：更新 `publicUrl` 后重新序列化 state。
  - `buildState()`：组装 host 能看到的最终状态，`publicUrl` 优先取 `settings.publicUrl`，否则回退到 `autoUrl`。

## 持久化一致性约定

`lib/store.js` 头部注释明确声明了 ACID 语义（由实现强制保证，不是建议）：

- **原子性**：每次修改先在深拷贝的草稿上完成，写盘成功才替换内存中的 `this.data`；失败则内存与磁盘均保持旧值（见 `mutate` 实现）。所有 write 落盘使用「写 tmp → fsync → copy 为 `.bak` → rename 原文件」顺序，中途崩溃不损坏主文件。
- **隔离性**：所有写操作经 `this.queue` 串行队列，不存在并发写同一文件的竞态。
- **一致性**：通过 `rev`（每个 sheet 自增）+ `baseRev` / `expect_rev` 做乐观并发冲突检测，`commitStaged()` 在批量事务提交前集中检查 baseRevs，任一张被外部改过就整体拒绝（抛出 `revConflict` 或 `TXN_CONFLICT`）。
- **持久性**：恢复策略是「主文件损坏时尝试同名 `.bak` 文件恢复」，而非清空。

## 行为约束（由实现代码硬编码）

- 表格名称经过 `normalizeName()`：Trim + 截断至 64 字符；空名归约为 `未命名表格`。
- 工作表行宽上限：`rows` 最大 1048576，`cols` 最大 16384（在 `updateSheet` 中 `Math.min` 截断）。
- `publicUrl` 若校验失败或被破坏会静默回退为空串，不影响其他功能。
- `DSH_HOME` 只要非空字符串即生效，无需额外配置文件。
- 项目依赖集中在 `package.json.dependencies`（xlsx、mammoth、pdfjs-dist、node-html-parser），peer 依赖 `@deepseek-ai/schemastery`，不涉及锁版本之外的“平台配置”。

## 缺失能力

- 无环境变量 schema / 验证（只有单个 `DSH_HOME`）。
- 无分层配置（prod/staging/dev 等环境区分）。
- 无密钥/证书管理逻辑，也不存在 secrets 注入通道——作为离线本地表格运行时，它不需要远程认证凭据。
- 不处理 `NODE_ENV`、日志级别、连接池大小等通用 Node 应用配置项。