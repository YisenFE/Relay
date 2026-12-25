# Issue tracker: local markdown under `docs/tickets/`

Tickets, briefs and maps for feishu-cc are markdown files under `docs/tickets/`, committed locally with the work they
describe. Where a skill names `.scratch/`, GitHub issues or a push, use this directory and a local commit.

Why under `docs/`: the record of a passed full check covers every top-level entry of the project except `docs/`, and
is not written while anything outside `docs/` is uncommitted (`scripts/src/record.ts`). A ticket kept anywhere else
would cost a two-hour run each time it changed.

## Layout

- One effort per directory: `docs/tickets/<effort-slug>/`. An effort that is a milestone of `docs/plan.md` starts with
  its number: `m4-host-and-core`.
- `brief.md`: what `/to-spec` publishes (below).
- `issues/<NN>-<slug>.md`: one ticket per file, numbered from `01` in dependency order, never one combined file.
- `map.md`: the wayfinder map, when the effort has one.

Tickets, briefs and maps are written in Chinese, like the rest of `docs/`: they speak in the terms of `docs/spec.md`
§2 (`domain.md`).

## A ticket

Near the top, one per line:

- `Status:` a triage role from `triage-labels.md`; `claimed` while a session works on it; `resolved` when it is done.
- `Blocked by:` the numbers of the tickets that gate it, or `None`. A ticket is unblocked when each of them is
  `resolved`.
- `Type:` on a wayfinder ticket only: `research`, `prototype`, `grilling` or `task`.

Conversation and history are appended at the bottom, under `## Comments`.

- **Publish to the issue tracker**: create the file, and the effort's directory if it is new.
- **Fetch the ticket**: read the file at the path or number given.
- **Close a ticket**: tick its acceptance criteria and set `Status: resolved`, in the commit that finishes the work.

## Where a settled thing is written

A ticket holds a question or a piece of work, and one line saying where its outcome is. The outcome itself goes to
its home in the same turn:

- a product decision: a dated paragraph in `docs/requirements.md`, carrying the user's own words;
- a design decision: the section of `docs/spec.md` it belongs to, tagged [设计], [已测试] or [文档];
- a rule both the mod and the bridge follow: `packages/mod/src/protocol.ts`;
- a fact found by research or by measuring: a file under `docs/research/`, committed on the working branch, with the
  ticket pointing at it. No `research/<name>` branch, and nothing is pushed;
- work put off, and the milestone it waits for: `docs/plan.md`.

## The brief (`/to-spec`)

The design has one home, `docs/spec.md`, so `/to-spec` produces two things in one piece of work:

1. the design, written into `docs/spec.md`: each implementation decision in the section it belongs to, tagged;
2. `docs/tickets/<effort-slug>/brief.md`, which hands the effort to its implementers: the problem and the solution in
   a few lines; the sections of `docs/spec.md`, the rules of `packages/mod/src/protocol.ts` and the milestone of
   `docs/plan.md` the effort implements, by number; the seams to test at and the testing decisions; what is out of
   scope.

The brief links and never restates. A user story that `docs/requirements.md` or a scenario table of `docs/plan.md`
already tells is a link too.

## Wayfinding operations

Used by `/wayfinder`. The **map** is one file, with one **child** file per decision ticket.

- **Map**: `docs/tickets/<effort-slug>/map.md` (Destination, Notes, Decisions so far, Not yet specified, Out of scope).
- **Child ticket**: `docs/tickets/<effort-slug>/issues/<NN>-<slug>.md`, with the question in the body, a `Type:` line
  and a `Status:` line (`claimed`, `resolved`; none while it is open and unclaimed).
- **Blocking**: the `Blocked by:` line.
- **Frontier**: the files under `issues/` that are open, unblocked and unclaimed; the lowest number first.
- **Claim**: set `Status: claimed` and save, before any work.
- **Resolve**: write the outcome to its home (above), append the answer under `## Answer` with a pointer to that place,
  set `Status: resolved`, then add one line to the map's Decisions so far: the ticket's title, linked, and the gist.
- **Out of scope**: set `Status: resolved`, and leave one line in the map's Out of scope section saying why.
