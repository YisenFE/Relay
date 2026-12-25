# Domain docs

feishu-cc keeps its domain language and its decisions in the documents it had before the engineering skills arrived:
one context, no `GLOSSARY.md`, no `docs/adr/`. Where a skill names one of those, use the home given here.

## Before exploring, read

- **`docs/spec.md` §2 术语**: the glossary. Then the sections of the spec for the area you are about to work in; each
  claim there is tagged [已测试], [文档] or [设计].
- **`docs/requirements.md`**: the decisions, each a dated paragraph with the user's own words; they play the part ADRs
  play elsewhere. Read the ones that touch your area. Its §7 holds those made after the spec was first written, in
  order: a later paragraph that replaces an earlier one says so.
- **`packages/mod/src/protocol.ts`**, the opening comment: the words of the local interface (session, process,
  instance, member, holder, use, command) and the eighteen rules both sides follow.
- **`packages/kernel/docs/kernel-spec.md` §1 Concepts**, when the work touches the kernel or the host built on it; the
  Chinese names of the same terms are in `docs/research/kernel-ub-review.md` §4.

## Use the glossary's vocabulary

Prose (a ticket title, a brief, a doc, a hypothesis) names a domain concept by its Chinese term in `docs/spec.md` §2.
Code names it by the English word `packages/mod/src/protocol.ts` or the kernel spec uses: 会话 is `session`, 持有者 is
`holder`, 使用 is a `use`.

A concept neither names is a signal: either the word is one the project does not use (reconsider it), or the glossary
has a gap. Close a real gap by adding the row to `docs/spec.md` §2 in the same piece of work; that is what "update
`GLOSSARY.md`" means here. §2 holds meanings only; how a thing is built belongs in the spec's later sections.

## Record decisions where they live

"Record an ADR" means here:

- a product decision: a dated paragraph in `docs/requirements.md`, in the turn it is made, with the user's words
  quoted and the reason;
- a design decision: the section of `docs/spec.md` it belongs to, tagged, changed in the same piece of work as the
  behaviour.

## Flag conflicts with a recorded decision

Output that contradicts a paragraph of `docs/requirements.md` or a section of `docs/spec.md` says so, naming the place
and the reason it is worth reopening:

> _与需求 §7（2026-12-06，“飞书发来的话什么时候排队”）不一致，值得重提，因为……_

A decision the user made stands until the user changes it: raise it, and build the recorded behaviour meanwhile.
