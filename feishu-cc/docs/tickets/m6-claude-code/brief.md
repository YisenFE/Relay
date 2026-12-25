# M6 Claude Code 适配与 mod：任务说明

## 问题和解法

M5（飞书收发这个里程碑）做完后，桥接程序连得上飞书，但不认识任何 Claude Code 会话：会话端点没有处理函数，mod 只能连参考桥接程序，核心里给适配插件留的动作没人调。M6（Claude Code 适配与 mod 这个里程碑）写出 `claude-code` 适配插件：协议规则 1–18 的会话端点、成员和持有者、长轮询、事件、对账、中断、斜杠命令的归类、新开和续接、读转录。成员逻辑从参考桥接程序搬过来、整个同步地跑在核心的事务里（读进程用 `sysctl` 同步读）。核心和宿主为它补几处：中断的 `delivery.cancel`、斜杠命令的 `classify`、“排不排队”表在 M6 多的四行（交接中、终端没有响应、终端还没执行完、换会话的屏障；判断函数只多三条，“终端还没执行完”不加判断行，只加广播 `delivery.stuck`）和落定后的挪话与改绑（从 M7 提前）、工厂的 `installed()`。协议只改常量和写法，不改消息。验收扩 M5 的验收运行器，连本机的假飞书服务和真 Claude Code，不用飞书测试应用。设计的来龙去脉在本目录的决策图 `map.md` 和 `issues/01` 到 `12`。

## 实现什么

- **规格**（`docs/spec.md` v1.10）：
  - §7.2 全部，尤其“谁持有会话”（进程在不在、多久查一次、会话的三种情况和 `setup()` 里报什么）、“先确认、后执行”第 10、11 条、“顺序”、“状态库”、“参考桥接程序”、“适配插件的结构和测试”、“长轮询和放手”、“事件翻成核心动作”；§7.4 全部（含“夹具”）；§7.5（谁认这些命令、名单、大小写、核对的办法、“中断”和“适配插件里的 `abort`”、终端按 Esc）；§7.7、§7.8；§7.1 的协议版本一段；
  - §4.2 `sessions.holding`、`inbound.requeued`、`inbound.move` 几列和“不在核心表里的”；§4.3 表里 `sessions`、`delivery` 两行，“`confirm` 回 `void` 的各格”的 30 秒，“票 35 的实现”的“续接”，“票 36 的实现”的“撤回”“改绑”，“票 37 的实现”的“`spawn` 字段”“新开”“第一步”，“票 38 的实现”的“终端里的 `/feishu`”，“票 53 的实现”的“写结果前再查”末尾 M6 加的一句，“M6 的改动”整段；§4.4 “路由（消息）”表后一段、“排不排队”表里 M6 的四行、“事实变化时”的“回合被中断”、“M6 加的行”整段、状态表的 `failed`、`rejected` 两行、“落库”；
  - §3.3 `install.json` 的 `configDirs`；§3.4 经登录 shell 调 `claude`、`CLAUDE_CONFIG_DIR` 的原值、socket 最后开那段的 6 秒；§5.2 “工厂收到的东西”的 `installed()`、“规则 14 的顺序”；§5.4 的 `session.moved`、`inbound.stuck`、`agent.adapter` 三行；§6.1“M6 交出的那一层”；§6.2 的 `cancel`、`classify`；§9.5；§9.7 第 1–3 步（第 2 步的顺序是先挪话、再改绑、再带过接管）；§10.5；§11.4 `rejected` 一行；§16.2 `claude.command`；§19“本机接口”“转录”“M6 的接缝”“M6 的验收运行器”；§20 第 26–35 条；§21 V23、V24。
- **协议**（`packages/mod/src/protocol.ts`）：规则 4、18 改引用导出的 mod 退避上限；规则 8 的撤回时机和 abort 的两条例外；规则 9 加名单在哪和 `SESSION_MOVING`；规则 17 末句；`RESUME_ALIASES`、`PROTOCOL_VERSION` 的注释。原话见 `docs/plan.md` M6 第 2 条。不改消息，版本仍是 3（规格 §7.1）。
- **计划**（`docs/plan.md`）：M6 一节的分界、顺序、第 1–7 条，退出标准以第 7 条为准。
- **需求**：会话替用户定的几项在 `docs/requirements.md` §7 2026-12-18 一段，照它实现；用户知悉并可否决（`docs/plan.md` §3 第 22 项）。

## 在哪里测

测试写法和代码形状的硬要求以 `CONTRIBUTING.md` 为准。机器在用：在门槛之外自己跑测试或变异时用 `nice -n 15` 并加 `--test-concurrency=2`。

接缝五处（规格 §19“M6 的接缝”，`docs/plan.md` M6 第 6 条）：

1. **适配插件的逻辑**：经构造函数 `createClaudeCode(input, ports)` 换上假的读进程、读记录、执行 `claude`、读任务状态、跟随转录五个端口，用假时钟和工厂给的存储测（规格 §7.2“适配插件的结构和测试”）。转录的解析和翻译用在一次性会话里现造、按白名单脱敏的夹具（规格 §7.4“夹具”）。
2. **真端口**：读进程对真进程（测试进程自己、退出了的子进程、僵尸、进程号 1、不存在的进程号），缓冲区长度做成参数走出错分支；读记录对临时目录；执行 `claude` 对假的可执行脚本。不加覆盖率豁免。
3. **契约测试一组用例跑两遍**（决策票 01 第 5 项）：放 `packages/bridge/test/`，一遍对参考桥接程序（经 mod 的 `exports` 新加的子路径导入 `e2e/bridge.ts`），一遍对真的（夹具插件根目录里的 `claude-code` 夹具用假端口调构造函数，配假的 `feishu` 服务和真核心）。两边的差别收进一个 `Side`，照 M5 的 `packages/bridge/test/feishu-contract.test.ts`；只对真的跑的用例在 `Side` 上标出，清单在 `docs/plan.md` M6 第 6 条；规则 9 那条从 `inbound.claim` 驱动。留在 `packages/mod/test/bridge.test.ts` 的只有 `violations` 和 `faults` 两类。
4. **核心的改动**：在核心动作这一层测，和 M4 的核心接缝一样；判断的新行在 `packages/bridge/test/core-decide.test.ts` 每行一条、行序一条。逐条要测的在 `docs/plan.md` M6 第 6 条和规格 §4.4“M6 加的行”的“测试”。
5. **宿主的改动**：`installed()` 和“启动时 `setup()` 从存储报出 `attached`、其余 6 秒后再报”从“启动桥接程序”的入口测；票 54 没测的另几种用 `test/fixtures/wiring-plugins/` 的假适配插件补（决策票 04 第 6 项）。

验收（决策票 12）：验收运行器 `packages/bridge/dev/acceptance.ts` 加 `claude` 跑法，门槛外，做法见规格 §19“M6 的验收运行器”，逐项的跑法、判法和证据见决策票 12 第 1 节的表，退出标准是 `docs/plan.md` M6 第 7 条。mod 自己的 `packages/mod/e2e/run.ts` 照旧连参考桥接程序，换了核对别名的那一步后再跑一遍。实验卫生（只用已信任的 `simples` 下的测试目录、不碰用户的配置目录、跑完 `claude stop`、`claude rm`、删目录）见决策票 12 第 4 节；撞上信任提示或登录过期就停在那一步，留给用户。

可以参照的：实测记录 `docs/research/m6-adapter-endpoint.md`、`m6-abort-and-queue-head.md`、`m6-spawn-and-resume.md`、`m6-slash-commands.md`、`m6-transcript.md`；mod 一侧的局限 `packages/mod/docs/limits.md`；M5 的契约测试和验收运行器（`packages/bridge/test/feishu-contract.test.ts`、`test/acceptance-run.ts`），用法见 `docs/tickets/m5-feishu-io/brief.md`“在哪里测”。

## 不在范围内

- `takeover`、`render`、`inbound`、`main-chat` 插件，飞书里看得到的提示、小卡片、回合卡片和“中断”按钮的样子，手打换会话后的“跟不跟”卡片：M7（`docs/plan.md` M7 第 0–4 条）。M6 只做核心认得的事实和适配插件一侧。
- 分支和回退的判断、`sync.rebase` 的调用、工具种类和摘要、计划、折叠、`details`、接管打开时把同步进度设到末尾：M7 第 2 条（决策票 10）。
- “不带参数会弹框”的命令名单逐个实测后填：M7（规格 §7.5）。
- 选择题、授权和计划审批（`answer` 命令、审批钩子）：M8。
- 正式安装时重写 mod 文件会不会让正在运行的会话重载 mod：M7 第 8 条，要动用户的配置目录。
- 用 `sessions/<pid>.json` 认没有响应的持有者、约 51 秒的那条、时钟跳变和 `loadSeq`、`Uses.used` 的延迟：不做，见 `docs/plan.md` M6“状态”段。
- 被后台服务回收之后的续接：不在 M6 跑，M7 试用时看。
- Linux：没有机器可测，读 `/proc` 那一支照规则 17 写、标 [设计]。
- 门槛只跑改过的文件：M6 第 0 条，已做。

## 实现票

实现票由下一步（`/to-tickets`）拆，列在本目录 `map.md` 的“实现票”一节，接着决策票从 13 起编。
