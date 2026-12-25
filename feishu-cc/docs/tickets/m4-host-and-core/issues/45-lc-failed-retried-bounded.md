# 45: 目录变异 `LC-failed-retried` 改成以有界场景的断言失败被杀

Status: resolved
Blocked by: 22, 21

## 做成什么

票 22 之后，内核手写变异目录里 `LC-failed-retried`（失败的插件每次求值都重试）按新时限能被杀，但杀死它的是测试进程空转到堆内存耗尽崩溃：未变异全套 12 秒，变异 421 秒，同时两个测试进程各占约 4 GB。证据和超时一样弱，而且完整检查每跑一次就在用户正在用的机器上吃掉约 8 GB 内存。

照票 22 的办法（`packages/kernel/test/bounded.test.ts`、`test/spin-scenarios.ts`：场景放进工作线程，主线程计时，到时断言失败）给它一个有界场景，目录里这条只跑那个文件，打上变异后在十秒左右以断言失败结束。若实测发现它不是空转而是能在同一线程里用普通断言抓住（例如数重试次数），用更简单的那种。

## 依据

- 先读 `brief.md` 和 `CONTRIBUTING.md`（“The mutation catalog”）。
- 票 22 和它的两个提交（a5c98d5、06c7dc5）；plan M3“合并后再议”第二条末尾的“留下一件”。
- 现有代码：内核手写变异目录里 `LC-failed-retried` 一条和票 22 加的 `spin(...)` 写法。

## 在哪里测

内核自己的测试，不属于 brief 的三处接缝。门槛外跑测试一律 `nice -n 15`，`--test-concurrency=2`；整条目录的完整运行留给票 43。

## 验收

- [x] 新场景在未变异代码上通过，`nice -n 15`、`--test-concurrency=2` 下连续 5 次不误报。
- [x] 打上 `LC-failed-retried` 后，目录给它的命令以断言失败结束，在一分钟内，不靠内存耗尽；命令、用时和结果写进提交说明。
- [x] `catalog-plan` 通过；plan M3“合并后再议”第二条的“留下一件”标为已做。
- [x] `npm run check` 通过。

## 不在这张票里

- 目录时限的算法：票 22 已定，不动。

## Comments

- 2026-12-09，主会话开这张票：票 22 汇报 LC 靠内存耗尽被杀；票 43 的完整检查在用户的机器上跑，约 8 GB 的峰值不该留到那时。排在票 21 之后（两张都改 `mutations.mjs`），挡票 43。
- 2026-12-09，实现者：不是空转到要工作线程的那种，用了票里说的更简单的办法。这条变异让失败的插件每次求值都再激活一次（读 `Runtime.evaluate`、`Runtime.status`），所以一个只在第一次失败的 setup 第二次就成功，重试的内核自己停下，`use()` 不再拒绝，测试在同一个线程里以普通断言失败。新文件 `packages/kernel/test/failed-not-retried.test.ts`（一个测试），目录里这条改成只跑它（`mutations.mjs` 的 `NOT_RETRIED`）。没放进 `bounded.test.ts`：那几条空转变异下同线程的测试会饿死主线程的计时器，有界测试就失效了。
  - 实测（`nice -n 15`、`--test-concurrency=2`，目录给的命令）：打上变异后退出 1，“Missing expected rejection”，0.19 秒，最大常驻内存约 107 MB；未变异连续 5 次 1 过 0 败。`FEISHU_CC_GATE_PROCESSES=4 npm run check` 通过（catalog-plan：319 条，每条找得到一次）。
  - 没测：目录步骤和 mutator 本身（票 43）；这条变异下的内核全套测试，按内存的约定故意没跑。
  - 文档：CONTRIBUTING“The mutation catalog”里 LC 的 425 秒改成说明倍数 60 的来历，并写它现在跑自己的文件；plan M3“合并后再议”第二条“留下一件”标为已做；内核 `docs/kernel-spec.md` 的测试文件表补了新文件，也补了票 22 漏下的 `bounded.test.ts`（表里只缺这两个）。
  - 留下一处过时的注释，不在本票能动的范围：`scripts/src/catalog.ts` 的 `TIMES_UNMUTATED` 注释仍用现在时说 LC 的测试进程空转到内存耗尽（作为倍数 60 的依据，数字本身是对的历史测量）。下一张动 `scripts` 的票顺手改成过去时。
  - 变异基线（`mutation-baseline.json`）条目：0 条。内核源码没改（`git diff dd3ff0f -- packages/kernel/src` 为空）。
