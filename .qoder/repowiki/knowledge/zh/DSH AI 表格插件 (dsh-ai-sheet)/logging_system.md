## 1. 使用方式
本仓库**未引入任何独立的日志库**（无 `console.log`、`winston`、`pino`、`log4js`、`debug` 等包或初始化代码）。所有服务端日志通过一个内部 helper ——

```js
const log = (message) => ctx.logger?.info?.(`ai-sheet: ${message}`);
```

—— 转发到 DSH 宿主提供的 `ctx.logger`。调用处仅有两处：
- `index.js:206`：启动时输出 data dir。
- `index.js:346, 376`：静态资源服务异常时以 `warn` 级别记录。

客户端侧的 `console.*` 调用全部位于已打包构建产物 (`web/assets/*.js`)，由第三方库生成，不属于项目源码层面的日志策略。

## 2. 关键文件
- `index.js` — 唯一存在结构化日志调用的文件，提供 `log()` 包装与错误日志。

## 3. 架构与约定
- **无本地 logger 实现**：应用本身不维护 logger 实例，完全委托给宿主 Cordis/DSH 传入的 `ctx.logger`。
- **消息前缀约定**：所有手动日志在消息开头加上 `ai-sheet:` 字面量前缀，便于在宿主日志中过滤。
- **容错调用**：日志调用统一使用可选链 `ctx.logger?.info? / warn?`，使插件能在没有宿主 logger 的环境中静默降级（不抛错）。
- **无日志级别配置**：没有环境变量控制 level、没有格式器、没有输出目标；level 是硬编码为 `info`/`warn`。
- **无结构化字段对象**：日志内容为字符串模板，不传递 structured fields。
- **异步调用未被 await**：`log()` 仅返回 Promise 而不 await，即日志写入对主流程非阻塞。

## 4. 约定与约束
- 观察到且应遵循的约定：对外暴露的调试/状态信息通过 `ctx.logger` 上报并以 `ai-sheet:` 为消息前缀；出错路径走 `warn` 而非直接 throw。
- 真正由实现的“规则”：**必须通过宿主的 `ctx.logger` 访问日志能力**，因为本项目零依赖、不声明也不初始化任何 logger；若宿主持 `ctx.logger` 为空或缺少 `info/warn` 方法，调用会安全短路（基于 `?.` 防护），但这属于兼容性行为而非功能保障。