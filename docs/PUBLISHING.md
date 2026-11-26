# 发布到 npm（维护者用）

包名：`dsh-ai-sheet`（无 scope，npmjs 上可注册）。仓库：<https://github.com/CSYIX2011/dsh-ai-sheet>。

## 发布前检查

```bash
npm view dsh-ai-sheet version     # 404 = 名字可用
npm whoami                        # 必须已登录
node --test "test/*.test.mjs"     # 应全部通过（当前 34 个）
npm pack --dry-run                # 检查打包内容：不应包含 node_modules / 日志 / 本机路径
```

`package.json` 必须满足：

- `name` 为 `dsh-ai-sheet`（小写、无空格），`private` 不能是 `true`；
- `dsh.bundle.patch` 指向 `./cordis.patch.yml`（这是 DSH 0.2.x 的 bundle 声明方式，不是 `bundle: true`）；
- `files` 显式列出运行文件与 `web/**`；
- `cordis.patch.yml` 里不要出现本机绝对路径；当前只有 `DSH_INSTALL_DIR` 环境变量，安全。

## 发布

```bash
npm login                 # 需要 npm 账号与 2FA
npm publish               # 无 scope 包直接发布；不要加 --access public
```

发布后验证：

```bash
npm view dsh-ai-sheet dist-tags.latest
```

> 首次发布新包时，npm 会先创建 `0.0.0-stage` 占位版本，真实版本在 npmjs 上显示为 **Validating**，通常 5–10 分钟后才成为 `latest`。占位版本已用 `npm deprecate dsh-ai-sheet@0.0.0-stage` 标记，不要安装它。

同一版本号不能重复发布；改代码后先 `npm version patch`（或手动改 `version`），再 `npm publish`。

## 让国内镜像可装

npmmirror 从 npmjs 按需同步，不自动收录。发布 5–10 分钟后：

```bash
npx cnpm sync dsh-ai-sheet
# 或访问 https://npmmirror.com/package/dsh-ai-sheet 触发同步
npm view dsh-ai-sheet dist-tags.latest --registry=https://registry.npmmirror.com
```

镜像未同步时，可让用户显式指定源：

```bash
dsh plugin add dsh-ai-sheet --registry=https://registry.npmjs.org
```

## 在 DSH 中安装与验证

```bash
dsh plugin add dsh-ai-sheet
```

或在 DSH 的 **Plugins → Add plugin** 中填 `dsh-ai-sheet`。安装后重启 DSH，新建会话应能看到「AI表格模式」预设与 19 个表格工具。

## 本机开发链接

本机 profile 以 `link:` 方式指向 worktree 的 `dsh-plugin`，包名同样是 `dsh-ai-sheet`。迁移时已同步：

- `~/.dsh/profiles/desktop/package.json` 的依赖键与 `dsh.profile.bundles`；
- `pnpm-lock.yaml` 的 importer 键；
- `node_modules/dsh-ai-sheet` 目录联接。

## 发现渠道

- npm 搜索依赖 `keywords` 里的 `dsh-plugin` / `dsh-plugins` / `deepseek-harness`；
- GitHub 仓库 topics 已包含 `dsh-plugin`、`dsh-plugins`；
- 可向社区插件清单提交 PR（通常要求仓库创建满 1 天、包已上线）。
