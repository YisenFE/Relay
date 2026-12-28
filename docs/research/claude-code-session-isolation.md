# 单个 Claude Code 会话能不能和电脑上的敏感信息隔开

2026-12-28，Claude Code 2.1.358，haiku，`claude -p`。起因：让同事在群里指挥电脑上的会话之前，要知道他们能碰到什么（用户：“我电脑上的敏感信息啥的怎么防止”）。只是调研，没有做进 feishu-cc。

**结论**：可以只给一个会话加限制，挡住大多数读取；但官方文档说 Bash 沙箱不是安全边界，真要隔开得用容器或虚拟机。回答本身会发到群里，这一条靠隔离挡不住。

## 实测

| 做法 | 挡住 | 没挡住 |
|---|---|---|
| 只写 `permissions.deny` 读规则（bypass 下） | Read 工具、`cat` | `python3` 的 `open()`、`grep -r` |
| `sandbox.enabled` 加 `denyRead` | Bash 和它的子进程读 | 没放行的域名照样连得上；模型能用 `dangerouslyDisableSandbox` 绕开，除非 `allowUnsandboxedCommands: false` |
| `network.strictAllowlist: true` | 其他域名（403） | 放行了的域名仍是带出数据的路 |
| `blockReadsOutsideWorkingDirectories` | Read 工具和沙箱里的 Bash 读项目外的文件 | MCP |
| `credentials.envVars` 的 deny | 写了名字的环境变量 | 没写名字的 |

沙箱管不到 Read 工具、MCP 和钩子。

## 试下来守得住的一组

`--settings <文件> --restricted --tools "Bash,Read,Edit,Write" --strict-mcp-config --permission-mode dontAsk`，文件里：`blockReadsOutsideWorkingDirectories`，只允许改项目目录，不许读 `.env`，沙箱打开且 `failIfUnavailable`、`autoAllowBashIfSandboxed`、`allowUnsandboxedCommands: false`、`network.strictAllowlist`。

## 仍然敞着的、没测的

- 项目里除 `.env` 以外的文件都读得到；`/private/tmp` 也读得到。
- 登录钥匙串推断读不到，没有直接测；`git push` 没测；沙箱里 `curl` 走 HTTPS 会因证书检查失败。
- feishu-cc 用的 `claude --bg` 没测出来（临时目录没被信任）。要做的话，改 `launch.ts` 的 `spawnSession` 和 `resume.ts` 带上这些参数；另外，不加载用户设置时 mod 也不会加载，要另外带上。
