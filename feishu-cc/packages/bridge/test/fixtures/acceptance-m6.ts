// What the M6 acceptance fixture (test/fixtures/acceptance-m6-plugins/acceptance-m6/, ticket 36; spec §19 "M6 的验收运行
// 器") shares with the acceptance run, as test/fixtures/real-feishu.ts does for the `feishu` of the self-test: the run
// sets `<home>` and the directories A and B before it starts the bridge, the fixture's factory reads them, and the
// fixture's live generation hands the run the three things the run does as the other plugins would (`actions`). The
// loader imports the plugins in the run's own process, so the run, the bridge and the fixture share this one object.

import type { Binding, Cancelled, SpawnClaimed, SpawnForm } from '../../src/host/contract.ts'

/** The file under `<home>` the fixture writes the events it hears to, a line of JSON each. */
export const EVENTS_FILE = 'events.jsonl'

/** The fixture's name, the source of the takeovers it sets. */
export const ACCEPTANCE_M6 = 'acceptance-m6'

/** A session no process holds, which the run has the fixture register: bound, taken over and detached. */
export interface FakeSession {
  readonly sessionId: string
  readonly cwd: string
  readonly configDir: string
  readonly transcriptPath: string
}

/** What the run calls through the fixture's live generation. */
export interface M6Actions {
  /** `delivery.cancel`: interrupts the turn `promptId` of `sessionId` ("中断" on a turn's card). */
  cancel(sessionId: string, promptId: string): Promise<Cancelled>
  /** `inbound.claimSpawn`: a form's message, which starts a session (spec §4.4 "开会话路径"). */
  claimSpawn(form: SpawnForm): Promise<SpawnClaimed>
  /** Registers `session` as the `claude-code` adapter's, detached, takes it over and binds it to a topic. */
  register(session: FakeSession): Promise<Binding>
}

export const acceptanceM6: {
  /** `<home>`, where the fixture writes EVENTS_FILE. */
  home: string | undefined
  /** The directories A and B: a session registered in either, or under either, is bound and taken over. */
  dirs: readonly string[]
  /** The live generation's actions; undefined before it is live and once it stopped. */
  actions: M6Actions | undefined
} = { home: undefined, dirs: [], actions: undefined }
