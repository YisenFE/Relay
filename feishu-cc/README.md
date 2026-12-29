# feishu-cc

在飞书里接管自己电脑上的 Claude Code 会话：看它的输出，接着跟它说话，让它停下。电脑上的终端照常能用，两边是同一个会话。

只在 macOS 上用过。需要 Node 26 或更新，已登录的 Claude Code，和一个自己企业里的飞书自建应用（开了机器人、长连接收事件）。

## 安装

在仓库的根目录（这个目录的上一层）里：

```
npm run install:feishu-cc -- --app-id <App ID> --dir <哪个目录里的会话可以进飞书>
```

它会先把已提交的代码复制到 `~/.local/share/feishu-cc/app`，再依次：写配置文件，要 App Secret（存进钥匙串），把 mod 装进 Claude Code 的配置目录，往它的 `settings.json` 加一条授权钩子（原文件备份在 `~/.config/feishu-cc/backup/`，卸载时拿掉），让桥接程序随登录启动，最后给你一个 6 位配对码，在飞书里发给机器人。每一步打印一行，哪步不行就停下，说明怎么办；改好后重新运行同一条命令就行。

- 只有 `--dir` 给的目录（连同子目录，可以写几个）里的会话进飞书；别处的不提醒、不列出、不能接管。
- 已经开着的 Claude Code 会话，在里面敲一次 `/reload-plugins` 就接得上，不用关。
- 装好以后从那份复制品运行，这个仓库切分支、改代码都不影响它。更新代码后，在仓库根目录运行 `npm run install:feishu-cc`；开着的会话会自己换上新的，不用关，没换上的它会列出来。
- 出了问题先运行 `feishu-cc doctor`；看日志用 `feishu-cc logs`。
- 卸载：`feishu-cc uninstall`，连配置和密钥一起删加 `--purge`。

## 怎么用

在 Claude Code 里输入 `/feishu on`，飞书单聊里会出现这个会话的话题，在话题里发的话就是对它说的。在单聊里发 `/help` 看全部命令。

完整的说明见[使用指南](docs/guide.md)：话题、授权和计划、提醒、离开电脑之后、每个配置项、出了问题怎么办。

## 开发

`docs/requirements.md` 是需求和每个决定，`docs/spec.md` 是设计，`docs/plan.md` 是里程碑，`CONTRIBUTING.md` 是质量门槛。
