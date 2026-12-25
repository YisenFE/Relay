# Relay

One person leading many coding agents. What exists and runs today is feishu-cc (`feishu-cc/`), which takes over this machine's Claude Code sessions from Feishu. The secretary, the swarm, a desktop page and a phone app are plans.

- **Starting a session, or asked what is next:** read the first section of `docs/plan.md`, 「接下来聊什么」. It has the open topics in order, what each one waits for, and which feishu-cc the user has installed.
- **Project memory** holds the user's decisions and how they want the work done. It is kept in one place, `~/.claude-ng2/projects/-Users-bytedance-Developer-personal-Relay/memory/`, and a session started with plain `claude` does not load it. With no `MEMORY.md` index in your context, read that one before your first reply, and write new notes there.
- **Changing feishu-cc:** read `feishu-cc/CLAUDE.md` first. Work in the worktree `~/Developer/personal/Relay-worktrees/feishu-cc` (branch `feishu-cc-import`), one session at a time. Fast-forward it to the planning branch before the first edit, and fast-forward the planning branch to it when the work is done.
- **Writing a decision down:** how feishu-cc behaves goes into `feishu-cc/docs/requirements.md` and `feishu-cc/docs/spec.md`; direction and research go into `docs/`.
- **Pushing:** only after the user has agreed to that very push, docs-only pushes included. The branch carries company-internal domains, app IDs and the user's private kernel, and cleaning them out means rewriting the import commit (`feishu-cc/docs/requirements.md` §7, 「搬进 Relay」).
