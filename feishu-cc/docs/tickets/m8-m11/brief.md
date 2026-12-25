# M8、M9、M10、M11 并行：任务说明

目标：M7（第一个可用版本）之后，把用户还缺的几块补上，每块用户都能直接用。先交付功能，**写最简单、能改的实现**，不为少见的时序加机制，不写只为变异测试的测试（需求 §7，2026-12-21）。每条线一个工作树、一个分支，从 `feishu-cc-m7` 起，互不等待。

先读：`CLAUDE.md` 的 Working rules；`docs/tickets/m7-first-usable/brief.md`（“已经有的”“四条线的边界”“怎么算做完”三节照样有效）；`src/plugins/takeover/`、`src/plugins/main-chat/` 当写法的样板；下面各线点名的规格。

## 甲、选择题和审批（M8，规格 §7.6，计划 M8；分支 `m8-questions`）

用户看到的：接管中的会话弹出授权框、选择题、计划审批时，话题里出现一张带按钮的新卡片；两边都能答，先答的算；另一边先答了，卡片改成“已在终端回答 / 允许 / 拒绝 / 取消”。

- `src/plugins/questions/`：三种卡片和它们的按钮、表单（“其他”填文字，拒绝附说明，计划提修改意见，多选）；用核心的 `questions` 服务记账。问题挂着时，用户在话题里打字怎么处理，照核心现有的“排不排队”，不改。
- mod（`packages/mod/src`）：`tool.call` 拦 `AskUserQuestion`、`ExitPlanMode`，`next(e)` 和桥接程序的回答谁先到用谁；连接断开超过 30 秒就放行到终端。协议只在 `protocol.ts` 写一次。
- `feishu-cc hook permission-request` 子命令和本机接口里它的端点；`install`、`uninstall`、`doctor` 装、卸、查这条钩子（规格 §7.6 的规矩：解析符号链接、备份、临时文件加改名、只加一条、只删这一条）。钩子的入口要快、连不上立即不输出退出：它在用户每一次授权框前都会跑。
- 真的 Claude Code 由主会话跑：你按规格里 [已测试] 的事实写，拿不准的列在交回里，写明要主会话实测什么。

## 乙、空闲提醒（M9，规格 §12，计划 M9；分支 `m9-reminder`）

用户看到的：Claude 等了他 30 分钟，飞书来一张提醒卡片，说哪个会话、哪个目录、在等什么、最近一次回答的摘要；按钮“在飞书接管”“30 分钟后再提醒”“这个会话别再提醒”“这个会话改成 N 分钟”。

- `src/plugins/idle-reminder/`；配置段 `reminder` 按规格 §16.2 补全（`threshold`、`per_session`、`count_mode`、`repeat_every`、`max_times`、`exclude_dirs`、`remind_taken_over`），改动经 `config.update` 写回。“醒后合并”属于 M10，不做。
- 桥接程序重启不能把旧的等待重新提醒一遍；一个会话一次只有一张活的提醒卡片，用户回了话或接管了就把卡片改成过去式、去掉按钮。
- “在飞书接管”用现成的 `takeover.on` 动作。

## 丙、新建会话和设置（M11，规格 §15，计划 M11；分支 `m11-new-session`）

用户看到的：单聊里发 `/new`，填一张表单（选目录、写第一句话），话题建好、Claude 开始答；直接发的话也能在会话选择器里点“新建会话”，那句话预填进表单；`/settings` 出一张卡片，改常用项，写回配置文件。

- `src/plugins/new-session/`、`src/plugins/settings/`，`main-chat` 加 `/new`、`/settings`、选择器里的“新建会话”，`/help` 跟着改。配置段 `new_session: { dirs }`。目录选项：配置里的，加最近会话用过的，另有一个可填路径的输入框。目录不存在、没被 Claude Code 信任时说清楚怎么办（核心和适配插件已有的原因照用）。
- `/settings` 能改：显示粒度、每轮回完发短消息、新会话默认接管，和乙线的提醒阈值（`reminder.threshold`，乙线合并前先不放，在交回里说一声）。
- 菜单（`application.bot.menu_v6`）：照规格把 `inbound.menu` 接上，“新建会话”“设置”两个菜单键和文字命令走同一段代码；开发者后台由主会话改。离线期间点的菜单按事件时间忽略。

## 丁、离线补齐和阻止睡眠（M10 的第一部分，规格 §13，计划 M10；分支 `m10-catchup`）

用户看到的：电脑离线（睡眠、断网、桥接程序没开）时他在飞书发的话都不执行，恢复后每个话题、单聊里各有一条说明，列出是哪几句、几点发的，请他重发；离线期间终端里的输出补进话题；有会话被接管、电脑接着电源时，电脑不会自己闲置睡眠；睡醒之后很快重新连上。

- `src/plugins/catchup/`：每次连上和完整唤醒、时钟跳变后补拉（单聊和每个接管中的话题），经核心入口登记去重，合成一条说明。飞书补推的和补拉的不重复提示。先弄清核心、`render`、`feishu` 已经做了哪些（`inbound.replayNotices`、同步进度、`feishu.history`），只补缺的。补到一半断开，下次重来不丢不重就行，不必做精细的断点。
- `src/plugins/power/`：`caffeinate -i`（配置段 `power`：`prevent_idle_sleep`、`scope`），电源来源用 `pmset -g batt` 定时查；时钟跳变自己检测，发 `power.event`。桥接程序退出或崩溃后不留下 `caffeinate`（用 `-w <进程号>`）。
- 这一版**不做** Swift 电源辅助程序，所以没有“电脑即将睡眠”的通知，也分不出后台短暂唤醒；规格和计划里写明推迟，契约留着。问题卡片的重发等甲线合并后再接，留出一个清楚的位置即可。

## 每条线都一样

- 开工（在自己的工作树根，即 `simples` 仓库的根）：

      git checkout -b <分支> feishu-cc-m7 && cd feishu-cc
      npm ci --no-audit --no-fund
      M=/Users/bytedance/Developer/personal/simples/feishu-cc
      cp -cR $M/.tools .tools && cp -cR $M/packages/mod/.claude-plugin/types packages/mod/.claude-plugin/

- 迭代时只跑你动到的测试文件，在 `packages/bridge` 下：`nice -n 15 node --conditions=dreamux-source --test --test-concurrency=2 <文件>`。提交前跑一遍完整的 `FEISHU_CC_GATE_PROCESSES=5 npm run check`，放后台，同时接着干别的。
- 分两三次提交，英文提交说明；规格里和实现不同的地方同一个提交里改短、改对。
- 绝不：推送；起 Claude Code 会话；碰 `~/.claude`、`~/.claude-ng2`、`~/.claude.json`、`~/Library/LaunchAgents`、钥匙串、真的飞书应用；经入口脚本跑 `install`、`uninstall`、`doctor`；跑变异测试；开子代理；改别人的目录（共用文件的小改可以，交回里说）。`rm` 的目标写成绝对路径或 `"${A:?}"`，不用裸变量。
- 交回用中文，500 字以内：分支和最后一个提交；用户现在能做什么、看到什么；和规格不同的决定；没测到的、要主会话在真 Claude Code 或真飞书上试的；要主会话接线的。
