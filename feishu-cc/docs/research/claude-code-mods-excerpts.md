# Claude Code mods 接口摘录（2.1.337）

- 日期：2026-12-05。
- 来源：Claude Code 2.1.337 随 plugin-authoring 技能写出的类型声明 `claude-code.d.ts`。它在每个进程自己的临时目录里（本次是 `/private/tmp/claude-501/bundled-skills/2.1.337/…/plugin-authoring/types/claude-code.d.ts`），进程重启后路径会变，所以把规格依赖的段落原样摘到这里。行号是那份文件里的行号。
- 证据级别：[文档]。和 research/claude-code-capabilities.md 第 2.8 节的关系：那里写的 `$.http.fetch` “单次 30 秒”是默认值；`timeoutMs` 最多可放宽到 10 分钟，见下面第 1、3 段。

## 1. `$.http.fetch`：socketPath、超时

- 规格里的用处：规格 §7.2 的传输和超时上限。
- 行 5005–5012：

```ts
           *
           * @param url the URL (http or https)
           * @param init `{ method, headers, body, auth, socketPath, timeoutMs,
           *             redirect }` (body a string, or `{ base64 }` for bytes;
           *             socketPath a Unix socket to go over instead of TCP; timeout
           *             30 s by default, ten minutes at most; redirects followed
           *             unless `manual`)
           * @returns `{ status, ok, headers, text }` once the body is read
```

## 2. `$.http.stream`：有 hook 监听时整段到达

- 规格里的用处：规格 §7.2 不用流式读取的理由。
- 行 5043–5056：

```ts
           * piece, whatever its status, then `{ status, ok, headers }`, `text` empty.
           *
           * The request goes at the first pull, under every rule and limit `fetch`
           * is under, its 4 MiB and its timeout too. The loop is the call's life:
           * leaving it, `return()`, the signal or the module unloading cancels it.
           *
           * It is no event of its own: hooks hear it once, as `http.fetch` (`*` and
           * `http.*` too), and refuse, rewrite or answer it there. Where any hook
           * hears the call the body arrives as one piece once they are done. The
           * piece is the `text` they answer: as bytes, the response's own where they
           * are UTF-8 and still read as that text, else the text's UTF-8.
           *
           * @param url the URL (http or https)
           * @param init what `fetch` takes
```

## 3. `HttpInit.socketPath` 与 `timeoutMs`

- 规格里的用处：socket 路径长度、超时上限。
- 行 8010–8030：

```ts
      /**
       * The absolute path of a Unix domain socket the request goes over instead
       * of TCP (near 100 B at most): one per session, in a private directory.
       *
       * The URL still gives path, query and Host; redirects stay on it; no proxy;
       * `https:` is TLS verified against the URL's host (always, once `auth`
       * rides), so a credential reaches only its host. No relative path, no NUL.
       *
       * @example
       * await $.http.fetch(url, { socketPath: `${runDirectory}/bridge.sock` })
       */
      socketPath?: string;
      /**
       * How long the whole call may take, redirects and body included, before the
       * request is canceled and the call rejects, in milliseconds; 30 seconds
       * when absent, ten minutes at most. A stream is held to it too.
       *
       * Read on a plugin's own fetch alone: an engine request ignores it.
       */
      timeoutMs?: number;
      /**
```

## 4. 插件提交的来源

- 规格里的用处：规格 §7.4 来源标注。
- 行 13889–13909：

```ts
  } | {
      /**
       * A plugin's `$.prompt.submit`.
       *
       * The model reads the prompt under the plugin's name ("The <name> plugin
       * sent a message: ...") unless the plugin submitted it `asUser`.
       */
      kind: 'plugin';
      /**
       * The submitting plugin's name.
       */
      name: string;
      /**
       * True when the plugin submitted the text as the person's own words
       * (`$.prompt.submit({ text, asUser: true })`).
       *
       * The model reads it bare; the origin is still the plugin's for every
       * hook and provenance gate.
       */
      asUser?: true;
  };
```

## 5. `$.prompt.submit` 的 `asUser` 与 `wait`

- 规格里的用处：转录记下插件；默认等空闲再开回合。
- 行 13998–14025：

```ts
   *
   * `origin` is the calling plugin's name; `turnId` is the running turn the
   * prompt enters, where it enters one.
   */
  export type PromptSubmitArgs = Omit<PromptSubmitInput, 'origin' | 'turnId' | 'wait' | 'context' | 'command' | 'isMeta'> & {
      /**
       * Submit the text as the person's own words, read bare without the "The
       * <plugin> plugin sent a message" frame; absent means framed.
       *
       * The origin every hook sees stays `{ kind: 'plugin', name, asUser: true }`
       * and the transcript still names the plugin; `@file` mentions and pasted
       * images are not expanded for a plugin's prompt, `asUser` or not.
       * The turn is listed in /rewind, as a typed prompt is.
       *
       * @example
       * await $.prompt.submit({ text: 'what the person typed', asUser: true })
       */
      asUser?: true;
      /**
       * `false` lets the prompt enter the running turn of the main conversation,
       * after the tool calls under way; absent or `true`, it waits for idle.
       *
       * Hooks read it once; the call resolves as it enters. It interrupts nothing,
       * may wait to start the next turn, and speaks for no person, `asUser` or not.
       *
       * @example
       * void $.prompt.submit({ text: 'Skip the docs folder.', wait: false })
       */
```

## 6. `$.ui.ask`：没有撤下的选项

- 规格里的用处：规格 §7.6 排除 `$.ui.ask`。
- 行 3294–3308：

```ts
           * Asks the user `question` in the engine's own AskUserQuestion dialog and
           * resolves to the label they chose, or the text typed under "Other".
           *
           * A `tool.call` of `AskUserQuestion` through the hooks that hear it
           * (Tier), drawn by `ui.render` on `AskUserQuestion`; a multi-select answer is
           * comma-joined. Rejects when dismissed, and in a `-p` run (no one to ask).
           *
           * @param question the question, ending in a question mark
           * @param options 2-4 option labels, or `{ options, header, multiSelect }`
           * @returns the label chosen, the chosen labels comma-joined, or free text
           *          typed under "Other" (so compare it with the labels exactly)
           * @example
           * const mood = await $.ui.ask("How careful?", ["Bold", "Careful"])
           */
          ask: (question: string, options?: readonly string[] | AskOptions) => Promise<string>;
```

## 7. `tool.check`：对必须由人回答的工具只能收紧

- 规格里的用处：规格 §7.6 排除 `tool.check`。
- 行 20950–20962：

```ts
  type ToolCheckResult = {
      /**
       * `allow` runs the tool; `ask` puts it to the mode's decider, or to a
       * person when a hook made it (`plugin`); `deny` refuses it, the reason the
       * model's error.
       *
       * For a tool that requires the person (a question put to them, a plan to
       * approve) a hook only tightens: its `allow` does not dismiss the dialog.
       * In plan mode a hook only tightens a call not shown to be a read, too.
       * For a tool only auto mode's classifier may allow (a subagent's report) a
       * hook's `allow` is ignored and core's verdict stands, except on a mod's
       * own `$.tool.call`.
       */
```

## 8. `turn.start` 的 `turnId`

- 规格里的用处：规格 §7.4 回合对应。
- 行 21831–21855：

```ts
  export type TurnStartInput = {
      /**
       * The user's text as the turn proceeds with it ("" for a turn started without
       * a typed prompt, e.g. a continuation).
       *
       * In a subagent's run, the prompt the run begins with: the Agent call's
       * as the `agent.spawn` hooks left it, or the message that woke the loop;
       * "" for a continued turn and for a run whose steps no hook sees.
       */
      text: string;
      /**
       * The turn's id, minted here; the same one every `turn.step` and the
       * `turn.complete` of this turn carry.
       */
      turnId: string;
      /**
       * The loop the turn runs in: a subagent's or teammate's id, as `agent.spawn`
       * answers it and `$.agent.list()` lists it; absent on the main loop.
       *
       * Each run of the loop is one turn. Pinned: a different value is refused,
       * one left out is kept. Every hook hears its start, the spawner's too, but
       * for the hook whose `$` call ran a skill or command as this fork.
       */
      agentId?: string;
  };
```

## 9. `SessionInfo.promptId`

- 规格里的用处：规格 §7.4 回合对应。
- 行 17351–17356：

```ts
      scratchpadDir?: string;
      /**
       * The id of the prompt the session is on (`prompt_id`); absent before the
       * first.
       */
      promptId?: string;
```

## 10. 本机转录里观察到的字段 [已测试]

2026-12-05 统计本会话自己的转录（`~/.claude-ng2/projects/…/152fd713-….jsonl`）：

- 条目类型：`user`、`assistant` 之外，还有 `data-flow-records`、`attachment`、`api-request`、`last-prompt`、`mode`、`permission-mode`、`session-owner`、`api-request-route` 等，都不是对话内容。
- `user` 条目都带 `promptId`；`assistant` 条目不带。
- 真正的输入带 `origin`：`{"kind":"human"}`，或 `{"kind":"task-notification","producer":"session-task","runId":…}`。
- 工具结果是 `user` 条目，内容为 `tool_result`，带 `toolUseResult`，`promptId` 与开启该回合的输入相同，不带 `origin`。
- 技能内容、本地命令说明带 `isMeta: true`；压缩摘要带 `isCompactSummary`、`isVisibleInTranscriptOnly`；斜杠命令记录（`<command-name>…`）和 “[Request interrupted by user]” 不带 `origin`。
- 插件提交的条目：`$.prompt.submit` 的返回值是 `origin:{kind:"plugin", name, asUser:true}`（research/local-experiments.md 第 7 节），转录里的具体形式还没核对（规格 V8）。
