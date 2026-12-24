# 一个人能带几个 Agent：注意力上限，以及什么真能抬高它

- 日期：2026-12-24
- 问题：一个人同时带几个干活的 Agent，注意力才成为瓶颈？什么办法被证明能抬高这个数？
- 方法：只读。论文拿到全文后核对所引段落，拿不到的读官方摘要；报告读发布方原页。没有做实测。第 5 节的推算是我算的。
- 不覆盖：具体产品和功能，由别的调研负责。

## 来源标签

- **[论文]**：拿到了全文，核对了所引的段落、表格和图，没有逐字通读；只读到摘要的注「摘要」。
- **[一手文档]**：机构或公司自己发布的报告、博文、手册。
- **[二手]**：没能打开原页，只看到搜索引擎摘出的原文片段。可信度低一档。
- **[推断]**：我的推理或计算，没有直接出处。
- 关键数字的英文原句集中在第 7 节，方便核对。

---

## 0. 结论先行

1. **没查到固定的上限。** 能带的数量大致等于「一个 Agent 能自己跑多久」除以「每次要你花多久」。同一套界面，实测能带的机器人数从 0.89 变到 9.09。变的只是机器人的能力、速度和环境难度（见 1.2）。
2. **「超过 4 个就很难」和现状吻合，但不是大脑的硬限制。** 一份遥测里，84% 的用户峰值只有 1 到 2 个会话，4 个以上只占 4.7%（见 3.1）。不过人少也可能只是刚起步，这份遥测的作者自己也这么说。记忆研究里的「4」，说的是脑子里同时记住几样东西，不是能带几个项目（见第 2 节）。
3. **实测能抬高数量的有三样。** 不同研究的幅度不能直接比。
   - 让每个 Agent 自己跑得更久：同一界面下，数量从 1.46 升到 5.11。一次交代一串目标，也比逐步指路能放手得多。
   - 让你马上看到谁在等你：模拟无人机里，「没发现它在等」占全部等待的 63% 到 72%。给开发者加上计划、日志和看板后，自认能舒服带的数量从 2.56 升到 4.00。
   - 缩短每次接触：只有反向证据。屏幕变小、要来回滚动时，数量掉了 16% 到 23%。
4. **看得见，不等于判得准。** 同一个看板实验里，掌控感、纠正成功率、对产出的信任都没有显著变化。Agent 越能自己跑完，瓶颈越会移到验收结果上 [推断]。
5. **光给推荐选项不够，还可能更糟。** 无人机实验里，带推荐的那组预测上限最低，只有 3 架。AI 给错建议时，放射科医生的正确率从约 80% 掉到 20% 至 46%。
6. **放手过头有实测的伤害。** 实验者让 Agent 故意埋恶意代码，没有警报时 94% 的开发者没发现，有正确警报时仍有 56% 的会话中招。这说明验收会漏，不说明 Agent 常使坏。
7. **有人带几十上百个，但条件不同。** 人不逐个盯，机器自己举手，一条命令管一批，活是同类的，坏一个也不要紧 [推断，见 1.4]。

---

## 1. 监督控制与人机交互：扇出模型

「扇出」（fan-out）指一个人能同时有效操作几台机器人。

### 1.1 公式：四篇论文四种写法，别混用

| 出处 | 公式 | 说明 |
|---|---|---|
| Olsen 与 Goodrich 2003 [论文](https://faculty.cs.byu.edu/~mike/mikeg/papers/OlsenGoodrichPERMIS2003.pdf) | RAD = IE/(IE+NT)；FT = 1−RAD；FO = 1/RAD = (IE+NT)/IE | NT 是可忽略时间：丢下不管，多久以后表现才掉到及格线下。IE 是交互代价。RAD 是一台机器人占用你的时间比例，FT 是你的空闲比例，FO 是扇出 |
| Olsen 与 Wood 2004 [论文](https://hci.rwth-aachen.de/materials/conferences/CHI2004/1p231.pdf) | FO = AT/IT | AT 是下完指令后它有效干活多久，IT 是交互时间 |
| Crandall 等 2005 [论文](https://students.cs.byu.edu/~crandall/papers/CGON_SMCa_05.pdf) | Fanout = NT/IT + 1 | 一队机器人可行的条件：每台的 NT 不小于其余各台 IT 之和 |
| Cummings 与 Mitchell 2008 [论文](https://dspace.mit.edu/handle/1721.1/90280) | FO = NT/(IT+WT) + 1；WT = ΣWTQ + ΣWTSA | WTQ 是排队等人，WTSA 是人没发现它在等。作者强调这是上限，不是准确预测 |

Olsen 把交互时间拆成四段：挑哪一台、找回上下文、想办法、下指令。2003 年那篇猜测，找回上下文「probably」是扇出上限的最大来源，与机器人能力无关。这是猜测，没有测 [论文](https://faculty.cs.byu.edu/~mike/mikeg/papers/OlsenGoodrichPERMIS2003.pdf)。

### 1.2 实测：同一套界面，数量能差十倍

Olsen 与 Wood 2004：模拟迷宫找目标。每场 8 人、每人 8 局，共 64 局。给 18 台机器人、10 个目标 [论文](https://hci.rwth-aachen.de/materials/conferences/CHI2004/1p231.pdf)。

| 平均扇出 | 笨机器人 | 会弹开障碍 | 会局部规划 |
|---|---|---|---|
| 障碍 35% | 1.46 | 2.94 | 5.11 |
| 障碍 22%（更简单） | 1.84 | 3.36 | 9.09 |
| 障碍 35%，屏幕从 1600x1200 缩到 800x600 | 1.12 | 2.47 | 3.97 |

- 另一场只改速度：笨机器人最快时只有 0.89，会弹开的最慢时有 4.44。
- 前两行的交互代价没有统计差异。数量变大，靠的是机器人自己跑得久。
- Crandall 2005 得到同样的规律：40 名学生、120 场各 10 分钟的模拟导航。三种控制方式每次交互都要约 11 到 15 秒，差别几乎全在能放手多久：摇杆遥控约 2 秒，逐个路口指路约 6 到 26 秒，一次给一串路点约 63 到 102 秒（读图）。代入公式，扇出约 1、1.4 到 3、5 到 10 [推断]。给一串路点的代价是最好表现略低。
- 同一篇再用 13 人测出的 NT 和 IT，预测另外 24 人带 3 台的表现。大体吻合，复杂环境里有偏差 [论文](https://students.cs.byu.edu/~crandall/papers/CGON_SMCa_05.pdf)。
- 2025 年的「扇出再探」说旧模型都高估了。你以为它能跑多久，和它真能跑多久，差得越远，实际数量掉得越多 [二手](https://ircommons.uwf.edu/esploro/outputs/conferenceProceeding/Fan-Out-Revisited-The-Impact-of-the/99381474081806600)。
- **「4」在这些论文里出现过三次，都不是测出来的上限**：Crandall 的示意图，Olsen 的假设区间「4 到 12」，Cummings 固定给的 4 架。

### 1.3 等待拆开看：最大的一块是「没发现」

Cummings 与 Mitchell 2008：模拟 4 架无人机，12 人，每种自动化程度只有 3 人，两段各 30 分钟 [论文](https://dspace.mit.edu/handle/1721.1/90280)。

- 等待均值：没发现 263.7 秒，人正在处理 81.5 秒，排队 35.0 秒。论文没说明是单次还是整场合计。
- 「没发现」占全部等待的 63%（低负荷）和 72%（高负荷）。
- 把等待算进去，预测上限降 36% 到 67%。读图得到的数：手动 8 降到 5，时间线 7 降到 4，带推荐 9 降到 3，例外管理 11 降到 7。
- 这是模型预测，不是真让人带 7 架。作者自己说样本小，别外推。

### 1.4 反例：有人带几十上百个

| 案例 | 数量 | 证据 | 靠什么 |
|---|---|---|---|
| 导弹改派模拟 2007 [论文，摘要](https://pubmed.ncbi.nlm.nih.gov/17315838/) | 试了 8、12、16 枚，摘要只报告 16 枚时显著变差 | 42 名美国海军人员 | 导弹高度自主，人只做高层改派 |
| 空管（同一摘要转述） | 管 17 架的人比管 10 到 11 架的人差 | 转述他人研究 | 专职受训 |
| 美军城市演习机器人群 2023 [论文](https://arxiv.org/pdf/2308.00102) | 一名指挥员带 81 到 93 台实体，加 30 到 125 台虚拟 | 只有 2 名指挥员。12,181 个负荷估计里 3.2% 过载，但三分之二的班次出现过过载 | 命令是「侦察这栋楼」，系统自己挑车。有预写的任务计划，有专人管安全和换电池。两人都是系统开发者 |
| Waymo（无人出租车）远程协助 2026-02-17 [二手](https://waymo.com/blog/shorts/advice-not-control-the-role-of-remote-assistance/) | 约 70 人在岗，约 3,000 辆车，平均约 43 辆一人（除法是我算的） | 人数是公司自报，车数来自媒体报道 | 人不持续盯，车主动提问，车可以不听建议 |

共同点 [推断]：机器自己举手；一条命令管一批；活同类；单个失败代价小；有专职或支援。一个人带编码 Agent 时，活往往不同类，结果又要人判断，所以这些数字不能照搬。

---

## 2. 工作记忆、追踪、切换：支持什么，不支持什么

| 研究 | 测到什么 | 对「超过 4 个窗口很难」意味着什么 [推断] |
|---|---|---|
| Cowan 2001 [论文](https://memory.psych.missouri.edu/assets/doc/articles/2001/cowan-bbs-2001.pdf) | 不能复述、不能合并成块时，平均约 4 块（3 到 5） | 支持：不靠外部记录，脑子里只装得下几件事。不支持：只能带 4 个项目，因为状态可以写在屏幕上 |
| Ma、Husain、Bays 2014 综述 [论文](https://pmc.ncbi.nlm.nih.gov/articles/PMC4159388/) | 没有固定件数。每多一件，每件都记得更糊，是渐变 | 不支持「到 4 就断崖」。更像每多开一个，每个都更模糊 |
| Alvarez 与 Franconeri 2007 [论文，摘要](https://pubmed.ncbi.nlm.nih.gov/17997642/) | 目标动得慢能追 8 个，动得快只能追 1 个 | 不支持固定的 4。支持「变化越快，带得越少」 |

切换和恢复的代价：

- **实验室里是几秒。** Altmann 与 Trafton 2004，96 名学生，被打断后第一步要 3.8 秒，平时 1.9 秒。打断前能看到线索会更快，但只在 8 秒预警时显著 [论文](https://escholarship.org/content/qt18b4r661/qt18b4r661.pdf)。任务很简单，不能当作重读一个项目的时间。
- **办公室里是十几分钟。** Iqbal 与 Horvitz 2007，27 人两周：处理提醒花近 10 分钟，再过 10 到 15 分钟才回到原任务。27% 的中断两小时以后才恢复 [论文](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/11/CHI_2007_Iqbal_Horvitz.pdf)。
- **写代码也快不了。** Parnin 与 Rugaber，85 名程序员、1 万段记录（停手 15 分钟以上算新的一段）：只有 10% 在 1 分钟内开始写代码，只有 7% 不用先翻别处 [论文](https://sites.cc.gatech.edu/reverse/repository/resumptionstrategies.pdf)。
- **「23 分钟才能重新专注」是误读。** 这个数出自作者的一次访谈 [二手](https://news.gallup.com/businessjournal/23146/too-many-interruptions-work.aspx)。她 2005 年的论文测的是多久以后才回到那件事：平均 25 分 26 秒，中间还做了 2.26 件别的事。它不是找回状态要花的时间 [论文](https://ics.uci.edu/~gmark/CHI2005.pdf)。
- **反面证据。** Mark 等 2008，48 人：被打断的人反而做得更快（约 20.5 分钟对 22.8 分钟），质量没差，但压力和挫败感更高 [论文](https://ics.uci.edu/~gmark/chi08-mark.pdf)。

一句话：这些研究支持「切换有真实代价，变化越快越难」，不支持「4 是上限」。

---

## 3. 2025 到 2026 年：人同时带多个 Agent 的直接证据

### 3.1 数量与效果

| 研究 | 样本与方法 | 结果 | 要小心 |
|---|---|---|---|
| Jellyfish（工程数据公司）2026-03-23 [一手文档](https://jellyfishresearch.substack.com/p/measuring-ai-agent-concurrency) | Claude Code 遥测，30 天 | 峰值 1 到 2 个的用户占 84%，3 个占 11.4%，4 个以上占 4.7%。只有 6.1% 的活跃时间真有多个同时在跑 | 看不到子 Agent。高并发用户提交更多，只是相关 |
| ParallelPilot（研究者做的并行 Agent 计划加看板原型）访谈 2026-09 [论文](https://arxiv.org/html/2609.33113v1) | 14 名重度并行用户 | 8 人最常开 3 个，多数开 2 到 4 个，历史最多 3 到 8 个。一人在云端把小问题派给 20 个会话 | 多为研究员和实习生 |
| ParallelPilot 对照实验（同上） | 16 人，各做两轮 20 分钟；工具含计划、日志、看板 | 完成任务 4.19 升到 5.69 个（共 6 个），每分钟完成量加 63%。峰值并行 2.31 升到 3.25。自认能舒服带 2.56 升到 4.00 | 不要求评审和合并代码。作者说短任务会低估找回上下文的代价。分不清哪个部件起作用 |
| METR（测 AI 能力的非营利机构）2026-02-17 [一手文档](https://metr.org/notes/2026-02-17-exploratory-transcript-analysis-for-estimating-time-savings-from-coding-agents/) | 7 名员工、5,305 份 Claude Code 记录 | 省时最多的人平均同时跑至少 2.32 个主 Agent，其余人 1.05 到 1.52 个 | 作者说不能证明因果，多做的活可能价值更低 |
| BCG（波士顿咨询）与《哈佛商业评论》2026-03-05 [一手文档](https://hbr.org/2026/03/when-using-ai-leads-to-brain-fry) | 1,488 名美国大公司员工，问卷 | 从 1 个工具加到 2 个，自评产出明显升；加到第 3 个升得少；超过 3 个下降。14% 的 AI 用户有「AI 脑雾」（AI brain fry，用 AI 过度带来的脑力疲劳） | 全是自评。问的是「AI 工具」，结尾却写成「三个 AI agents」。正文没给每档数字和误差 |
| 伯克利哈斯商学院 2026-02 [一手文档](https://hbr.org/2026/02/ai-doesnt-reduce-work-it-intensifies-it) | 一家约 200 人的公司，8 个月观察，40 多次访谈 | 人会同时开多条线，不停切换和检查，活反而变多 | 单一公司，没有量化 |

BCG 那份里，最累人的用法是盯着它干活。需要高度监督的人，心力多花 14%，疲劳高 12%，信息过载高 19%。有脑雾的人自报重大失误的得分高 39%。

### 3.2 Anthropic 测到的监督方式变化

- **从逐条批准变成放手加打断。** 2026-02-18：新用户约 20% 的会话全自动批准，到约 750 次会话时超过 40%。打断率也从 5% 的回合升到约 9% [一手文档](https://www.anthropic.com/research/measuring-agent-autonomy)。
- **最长的回合在变长。** 99.9 分位从不到 25 分钟升到 45 分钟以上（2025-10 到 2026-01），之后略降。中位数一直约 45 秒。
- **内部用户介入变少。** 每次会话从 5.4 次降到 3.3 次（2025-08 到 12），最难任务的成功率翻倍。
- **但能完全放手的不多。** 2025-08 调查 132 名工程师和研究员，过半说只能「完全交出去」0 到 20% 的工作 [一手文档](https://www.anthropic.com/research/how-ai-is-transforming-work-at-anthropic)。
- **人管「做什么」，Agent 管「怎么做」。** 2026-06-16 的新一篇看了约 40 万次会话（2025-10 到 2026-04）：人做约 70% 的计划决定，Claude 做约 80% 的执行决定。专家一条提示带出约 12 个动作，新手约 5 个 [一手文档](https://www.anthropic.com/research/claude-code-expertise)。
- 这些都按单个会话统计，**没有说一个人同时开几个**。

### 3.3 「Agent 能独立做完整件事」的趋势

- METR 2026-11-20：能以 50% 成功率完成的任务长度，约每 3.6 个月翻一倍（95% 区间 2.08 到 4.94）。最强公开模型在可自动验证的任务上最高约 27 小时 [一手文档](https://metr.org/blog/2026-11-20-q4-2026-capability-update/)。
- 趋势成立，但有两处要小心。这个长度是「人要做多久」，不是 Agent 跑多久。50% 成功率意味着这么长的活一半会失败，更需要验收 [推断]。METR 也说，自己的测试可能高估真实能力。
- 同一篇说，多个 Agent 合做一件事，好处和数量没有清楚的关系。容易验证、能拆开的任务受益最多。

### 3.4 验收负荷

- LeadDev（工程管理媒体）2026 年问卷，377 人：45% 说评审能力成了最大瓶颈，38% 说评审变慢，只有 26% 完全看懂自己评审的 AI 代码 [一手文档](https://leaddev.com/wp-content/uploads/2026/11/FINALL-AI-Code-Review-Report-2026.pdf)。报告里有评审厂商 CodeRabbit 的署名页，结论对它有利。

---

## 4. 什么能减负：只列有测量的

1. **攒批发通知，有用，但要选对频率。** 237 人两周随机实验：一天三次，更专注、压力更低、自评产出更高。每小时一次，和平时没差别。完全不发，焦虑更高 [论文](https://static1.squarespace.com/static/57a40c19414fb54f51f8095f/t/614a55faa7b89e25f4e48ad1/1632261627146/2019+Fitz+Batching.pdf)。一天三次也让人更担心漏掉重要通知。这是手机通知，不是工作审批。
2. **等到自然停顿再提醒。** 挫败感和反应时间都比立刻提醒低 [二手](https://doi.org/10.1145/1357054.1357070)。
3. **一次做完一件，比来回切好。**
   - 218 人实验：被迫切换的比顺序做的少 23 分（约 12%，p=0.02）。自己随意安排的也少 21 分（p=0.06）[论文](https://papers.tinbergen.nl/11044.pdf)。
   - 意大利法官：案子随机分配，同时开更多案子的人，办完同样一批案子更慢，判决质量没差 [论文，摘要](https://ideas.repec.org/a/bla/jeurec/v13y2015i5p906-947.html)。摘要没给幅度。
4. **例外管理（默认执行，只让人否决）。** 无人机实验里预测上限最高，但仍因「没发现」少了 36% [论文](https://dspace.mit.edu/handle/1721.1/90280)。
5. **给推荐选项，效果不稳。**
   - 同一实验里，带推荐的人总去优化推荐项，忽略了别处，排队和没发现都变多。
   - 27 名放射科医生：AI 建议正确时答对约 80%。建议错误时，新手掉到 19.8%，中等的 24.8%，资深的 45.5% [论文，摘要](https://pubmed.ncbi.nlm.nih.gov/37129490/)。
6. **自动化越高，平时越好，出错时越糟。** 18 个实验的汇总：转折点在「帮你分析」变成「替你选行动」[论文，摘要](https://doi.org/10.1177/0018720813501549)。Endsley 与 Kiris 1995 认为，原因是人从主动处理变成被动看，出故障时反应变慢 [论文，摘要](https://doi.org/10.1518/001872095779064555)。这叫「脱离回路」。
7. **抽样检查：能省多少，取决于同类活有多少。** 工业标准 ISO 2859 与 ANSI Z1.4 同源，按一批批同类产品设计，并规定连续合格就放宽、出问题就加严 [一手文档](https://www.itl.nist.gov/div898/handbook/pmc/section2/pmc231.htm)（美国国家标准与技术研究院手册）。算式是标准二项式，表是我算的 [推断]：

| 随机抽几件，全部合格 | 真实坏率 10% 却没看出来 | 真实坏率 20% 却没看出来 |
|---|---|---|
| 3 | 73% | 51% |
| 5 | 59% | 33% |
| 11 | 31% | 9% |
| 22 | 10% | 1% |

   每天只有几件不同的活时，抽样几乎没有保护力。要按类型攒几周再看。前提还是你细看就能看出错，而下一条说明这不能默认。
8. **放手过头的伤害。**
   - 100 多名开发者和 Agent 做约 5 小时的任务。无警报时，88 人里 83 人没发现被埋的恶意代码。有正确警报时，16 次里 9 次仍中招。原因是很少看代码、借口合理、过度信任。每人只带一个 Agent，恶意代码是实验者安排的 [论文](https://arxiv.org/abs/2606.05647)。
   - 52 名多为初级的工程师学新库：用 AI 的人小测 50 分，手写的 67 分，差距最大的是找错 [一手文档](https://www.anthropic.com/research/AI-assistance-coding-skills)。
   - 结肠镜医生用惯 AI 后，没有 AI 时的腺瘤检出率从 28.4% 降到 22.4%（1,443 名病人，观察性研究）[论文，摘要](https://pubmed.ncbi.nlm.nih.gov/40816301/)。
9. **先验首件再放量。** 美国联邦采购条例把它定义为确认供应商能做出合格品 [一手文档](https://www.law.cornell.edu/cfr/text/48/9.302)。**没找到**测量它减少多少缺陷的研究。

---

## 5. 可以用的模型（本节全部是推断）

### 5.1 四个量

能带的数量 ≈ 1 + 放手时长 ÷（每次接触 + 找回上下文 + 没发现的等待）

| 量 | 含义 | 产品能怎么动 |
|---|---|---|
| 放手时长 | 它不找你能跑多久 | 开工前把目标和验收标准说清；让它自查；同类活打包成一件 |
| 每次接触 | 派活、答问、验收各花多久 | 一屏看完结论、证据和风险；一次处理一件 |
| 找回上下文 | 想起这是哪件事 | 每条都带「原目标、做到哪、为什么找你」 |
| 等待 | 排队，加上你没发现 | 一个总入口，只列需要你的；按时段攒批 |

### 5.2 推算：带 N 个，要跑得比接触久多少倍

假设：你一次只处理一件，时长随机，各个 Agent 相似。你的忙碌比例不超过 70%。这个阈值来自导弹研究，编码场景没有验证过。

| 想带几个 | 自己跑的时长 ÷ 每次接触 | 每次接触 5 分钟时要跑 | 每次接触 10 分钟时要跑 |
|---|---|---|---|
| 2 | 1.4 | 7 分钟 | 14 分钟 |
| 4 | 3.9 | 19 分钟 | 39 分钟 |
| 8 | 9.2 | 46 分钟 | 92 分钟 |
| 16 | 20.3 | 101 分钟 | 203 分钟 |

- 「超过 4 个就很难」大约对应 4 比 1。每次接触 5 分钟，每个 Agent 只跑约 20 分钟，4 个就满了。
- 接触时长减半，和放手时长翻倍，对忙碌比例的效果一样。

### 5.3 哪个最要紧

1. **放手时长的杠杆最大。** 两组分开做的实验里（同一所大学，作者有重叠），每次交互的时间几乎不变，数量差别来自它能自己跑多久。一部分看模型能力和任务难度，另一部分看怎么交代：一次给一串目标，胜过一步一步指。专家一条提示带出的动作是新手的两倍多（只是相关）。放得比它真实能力更久，质量会掉。
2. **「没发现」是产品最能直接解决的一块。** 模拟里它是最大的等待，编码实验里看得见的两项涨得最多。不过 Agent 干等只是浪费时间，不像无人机会坠毁，所以收益会小一些。
3. **排队是 4 架无人机实验里三种等待中最小的。** 数量少时，聪明排序的收益不大；数量多了排队会很快变长。
4. **验收没有现成解法。** 看板没让人判得更准，警报也只拦下一部分。它可能就是下一个上限。

### 5.4 自己能便宜地量三样

1. **跑与接触之比。** 从会话记录取两段时间：Agent 连续跑了多久，你为它花了多久。后者照 METR 的办法估：把一天切成 10 分钟一格，你打过字的格子算你的时间，同一格切了几个会话只算一次。两者相除，就是 5.2 表里的比值。
2. **从它停下到你回复，隔了多久。** 这段时间你在别的会话打字，算排队；没有，算没发现或不在。
3. **放行后的漏检。** 每周从已放行的活里随机抽几件细看，按类型累计。攒到 22 件全好，才能有约九成把握说坏率低于 10%。

顺手每天记一个 1 到 7 的累不累，和当天最多同时开几个放在一起，就有你自己的曲线。

---

## 6. 没找到，以及限制

- **没找到**直接测「并行 Agent 数量，对应错误率或疲劳」的对照实验。三次检索（论文预印本网站 arXiv 与综合网页）只得到 3.1 表里这些。METR 也说，同时用多个 Agent 的开发者，任务用时量不准 [一手文档](https://metr.org/blog/2026-02-24-uplift-update/)。
- **没找到**监督 Agent 时「找回上下文」单独占多少。Cummings 说他们的实验分不出来。
- **没找到** BCG 每档工具数量的具体数字。它的屏幕正文收费，我读的是该网页自带的结构化文本。
- 打不开的原页：Waymo 博文、「扇出再探」、Iqbal 与 Bailey 2008、Mark 的访谈，这四个标了 [二手]。ISO 官网、参议员 Markey 的远程协助报告、Faros（工程遥测公司）的评审数据，没有使用。
- 机器人和无人机实验多是模拟、小样本、同类任务，搬到编码 Agent 上是类比。
- 没有专门查手机上监督 Agent 的研究。

## 7. 关键数字的原句

- Cummings 2008："WTSA made up 63% of all wait time in the low replanning condition and 72% in the high replanning condition"；"drops 36-67% based on the effectiveness of the decision support"
- 导弹研究 2007："when attempting to control 16 missiles, participants' performance on three separate objective performance metrics and their situation awareness were significantly degraded"；"a 70% utilization (percentage busy time) score is a valid threshold"
- 机器人群 2023："only classified as an overload state for 3.2% of the 12,181 usable workload estimates"
- Waymo（搜索摘录，未见原页）："approximately 70 Remote Assistance agents on duty worldwide at any given time, including ERT"
- Cowan 2001："A single, central capacity limit averaging about four chunks is implicated"
- Alvarez 2007："At slow speeds it is possible to track up to 8 objects, and yet there are fast speeds at which only a single object can be tracked"
- Mark 2005："it took an average length of time of 25 min. 26 sec"；"worked in an average of 2.26 (sd=2.79) working spheres"
- Iqbal 2007："nearly 10 minutes on switches caused by alerts, and spent on average another 10 to 15 minutes"
- Parnin："only 10% of the programming sessions have coding activity start in less than a minute"
- Jellyfish："84% of users still run one or two agents at a time"；"only 6.1% of active time involves multiple concurrent agents"
- ParallelPilot："Most participants worked with two to four concurrent AI coding sessions"；"we did not detect corresponding improvements in perceived control and intervention success"
- METR 记录分析："averages at least 2.32 main agents and 2.74 total agents on active days"
- BCG："After three tools, though, productivity scores dipped"；"expended 14% more mental effort on the job"
- Anthropic："from under 25 minutes to over 45 minutes"；"the average number of human interventions per session decreased from 5.4 to 3.3"
- METR 2026-11："doubling roughly every 3.61 months (95% CI 2.08-4.94)"；"up to 27 hours on the verifiable subset of our TH2 tasks"
- LeadDev："45% of respondents say code review capacity has become the biggest bottleneck"
- 破坏检测 2026："83/88 (94%) of developers in the no-monitor conditions fail to detect sabotage"；"9/16 (56%) of sessions with a correct monitor alert"
