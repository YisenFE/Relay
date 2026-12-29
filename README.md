# Relay

让一个人带得动很多 Agent。现在能用的是 feishu-cc：在飞书里接管电脑上的 Claude Code 会话。以后的本机网页和手机 App 也在这个仓库里做。

**现状（2026-12-25）**：feishu-cc 装上试用中；叫号机在电脑上试一周；蜂群在定方案；手机 App 搁置。理由、数据和分步见[评估与方案](docs/plan.md)。

| 位置 | 是什么 |
|---|---|
| [feishu-cc/](feishu-cc/README.md) | 代码。在本目录运行 `npm run install:feishu-cc` 就装上或升级。动手前先读它的 [CLAUDE.md](feishu-cc/CLAUDE.md) 和 [CONTRIBUTING.md](feishu-cc/CONTRIBUTING.md)。和飞书行为有关的决定只写在 `feishu-cc/docs/requirements.md` 和 `feishu-cc/docs/spec.md` |
| [next-in-line/](next-in-line/README.md) | 叫号机的试用版：告诉你下一个该回哪个会话，点一下就到它的窗口。命令是 `jiaohao` |
| [docs/plan.md](docs/plan.md) | 开头是接下来要聊的事，后面是方向和分步 |
| [docs/research/](docs/research/one-person-many-agents.md) | 调研。先看「一个人带很多 Agent」 |
| [docs/prototypes/](docs/prototypes) | 能点的原型，浏览器双击打开 |

**推送**：`feishu-cc/` 进来以后的提交，用户单独点头之前都不能推，只想推文档时也一样。里面有公司内部域名和应用 ID，内核来自用户的私有仓库。原因和清理办法见 `feishu-cc/docs/requirements.md` 第 7 节「搬进 Relay」。

**feishu-cc 的旧提交**：2026-12-24 从本机的 `~/Developer/personal/simples` 搬进来，没带历史，旧提交号到那里查。

## 历史材料

2026-12-21 开工前的交接、设计和规划，说的都是搁置的手机 App。留作参考，不是现在的计划。

- [新会话交接与开发分工](docs/kickoff/relay-start.md)
- [产品边界和里程碑](docs/kickoff/relay-roadmap.md)
- [技术方案与接入风险](docs/kickoff/relay-design.md)
- [手机交互原型](docs/kickoff/relay-away-prototype.html)：用浏览器打开，从「相册上传重试」开始点。设备、数据和执行都是模拟的
- [离线交接包](docs/relay-kickoff.zip)
- [规划图和各张决策票](docs/wayfinder/relay-plan/map.md)
