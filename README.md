# Relay

手机上的个人 Agent 工作台。电脑上的会话继续运行，你可以从手机接着聊、检查成果、授权一件委托，再回到原来的终端。

## 从这里开始

- [新会话交接与开发分工](docs/kickoff/relay-start.md)
- [产品边界和里程碑](docs/kickoff/relay-roadmap.md)
- [技术方案与接入风险](docs/kickoff/relay-design.md)
- [手机交互原型](docs/kickoff/relay-away-prototype.html)
- [离线交接包](docs/relay-kickoff.zip)

将仓库克隆到本机后，用浏览器打开 `docs/kickoff/relay-away-prototype.html`。从「相册上传重试」体验直接对话、预览、验收和委托。原型中的设备、数据和执行均为模拟。

首个里程碑 M0 验证手机和电脑能否共同操作同一段真实的 Claude Code 会话。需要分别记录真机、回放和未验证的结果。Codex 负责集成与验收，claude-ng2 独立负责故障测试。两者的推理强度均为 high。
