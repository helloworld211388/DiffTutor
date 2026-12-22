# 构建和测试 DiffTutor

[返回首页](../README.md) · [English](README.en.md)

## 从源码打包

请先安装 Node.js 22 或更高版本、npm 和 Git，然后在仓库根目录运行以下命令。

```bash
npm ci
npm run package
```

在 VS Code 的扩展视图中，点击 **… → 从 VSIX 安装** 并选择生成的 `git-diff-explainer-*.vsix`。如果已经安装旧的本地版本 `local.git-diff-explainer`，请先禁用旧版，以免重复注册命令。不同发布者的学习记录和已保存密钥相互独立。

## 调试

单元测试使用本地样例或模拟服务。

```bash
npm ci
npm test
npm run build
```

按 F5 打开扩展开发宿主，在新窗口中打开一个可用于测试的 Git 仓库。修改 `ui/` 后重新构建并重新加载窗口。手动触发讲解会使用配置的模型。

## 验证安装包

下面的命令需要 macOS、unzip 和可用的 VS Code 桌面会话。测试使用模拟客户端，无需登录模型服务。用全新的临时目录存放测试配置和结果。可通过 `TEST_CODE_CLI` 和 `TEST_CODE_BINARY` 指定 VS Code 的命令行工具和主程序路径。

```bash
npm run package
OUT="$(mktemp -d)"
node scripts/audit.js "$OUT"
node scripts/offline.js "$OUT"
node scripts/desktop.js "$(mktemp -d)" "$OUT/desktop"
```

- `audit.js` 检查 VSIX 的文件清单、源码和构建产物。
- `offline.js` 在模拟的扩展宿主里用本地 Git 验证单段定位、敏感内容过滤和输入预算。
- `desktop.js` 在独立的 VS Code 配置中安装 VSIX，检查源码跳转、追问、练习和重启后恢复。截图和验证结果保存在 `$OUT/desktop`。

`npm run package` 会先构建界面和离线分词器。VSIX 使用四语的 `docs/marketplace.md` 作为扩展说明，仓库首页的演示图片仅供 GitHub 阅读。
