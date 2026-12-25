// Who holds each session, as the bridge decides it (protocol rules 1, 2, 10, 11, 16 and 17): the members of each
// session, keyed by process, each with its newest instance, its use time and adopted use, and whether it left; and the
// holder, the member whose registration the bridge took. The bridge's policy is here and nowhere else, at its defaults:
// the eligible member used last holds; when the holder's process ends, it leaves the session or turns its mod off, the
// eligible member used last holds next; a holder that stops answering keeps the session; turning the mod back on
// compares by the use time the member had. Nothing timed changes who is eligible.
// The members' logic of the `claude-code` plugin (spec §7.2 "状态库"). The reference bridge (packages/mod/e2e/bridge.ts)
// imports this module too (spec §7.2 "参考桥接程序"), so it imports nothing of the kernel.

import { type Registration, USE_ON_THE_SPOT_MS } from '@feishu-cc/mod/protocol'
import { type ProcessStart, UNREADABLE } from './process-start.ts'

export interface MembersPorts {
  /** The bridge's clock, in ms since the epoch. */
  now(): number
  /** The start of the process with `pid` as the bridge reads it (protocol rule 17). */
  startOf(pid: number): ProcessStart
  /**
   * The session the process is on as Claude Code's record of it says (`<configDir>/sessions/<pid>.json`), for a member
   * whose mod was turned off (protocol rule 1); UNREADABLE when it cannot be read or understood.
   */
  sessionOf(configDir: string, pid: number): string | typeof UNREADABLE
  /** The process of these instances ended: what they confirmed and never reported is unknown. */
  ended(instanceIds: readonly string[]): void
}

/** What a member's newest instance is to the bridge on a session, as a poll's answer says it. */
export type Standing = 'holder' | 'chosen' | 'standby' | 'replaced' | 'unknown'

interface Member {
  readonly pid: number
  /** Where the process keeps its record (protocol rule 1: a member that left is present while it names the session). */
  readonly configDir: string
  /** `${pid} ${start}`: the process. */
  readonly process: string
  instanceId: string
  /**
   * Every instance the process registered on the session, in the order they first did, the newest among them: a move
   * to another session hands them all to the core, which matches a barrier by process, not by instance (spec §4.4
   * "屏障落定"). They go with the member.
   */
  readonly instances: string[]
  usedAt: number
  /** The latest use adopted. */
  useSeq: number
  /** The mod was turned off in the process (protocol rule 11). */
  left: boolean
}

interface Place {
  /** In the order they joined the session: the earlier wins a tie when no holder is among the tied. */
  readonly members: Map<string, Member>
  /** The process of the member whose registration the bridge took; undefined while nobody holds it, or it is handed over. */
  holder: string | undefined
  /**
   * After a restart that kept the store, the holder it kept: chosen while it is the member used last (it wins a tie as
   * the holder would), and the holder only once its registration comes (protocol rule 18).
   */
  stored: string | undefined
}

/** What the store keeps of the members (protocol rule 18), and nothing else. */
export interface MembersStore {
  readonly places: readonly {
    readonly sessionId: string
    readonly members: readonly Member[]
    readonly holder: string | undefined
  }[]
  /** The newest instance of each process, and its `loadSeq`. */
  readonly newest: readonly { readonly process: string; readonly instanceId: string; readonly loadSeq: number }[]
  /** The config dirs registrations named, whose records show a terminal with its mod off (rule 1). */
  readonly configDirs: readonly string[]
}

interface Load {
  readonly process: string
  readonly loadSeq: number
}

/** A process's newest instance, and its `loadSeq`. */
interface Newest {
  readonly instanceId: string
  readonly loadSeq: number
}

/**
 * A process's move to another session, as a registration shows it (rule 10): the session it was a member of, and every
 * instance it used there and the one registering now, each once.
 */
export interface Move {
  readonly from: string
  readonly instances: readonly string[]
}

/** What a registration came to: whether its instance counts, and the instance it replaced, if any. */
export type Arrival = { readonly counts: false } | { readonly counts: true; readonly retired: string | undefined }

export class Members {
  private readonly ports: MembersPorts
  private readonly places = new Map<string, Place>()
  private readonly loads = new Map<string, Load>()
  /** The newest instance of each process, and its `loadSeq`. */
  private readonly newest = new Map<string, Newest>()
  private readonly replaced = new Set<string>()
  /** The config dirs registrations named, members or not any more (rule 1). */
  private readonly seenConfigDirs = new Set<string>()

  constructor(ports: MembersPorts) {
    this.ports = ports
  }

  /** The members as a bridge that restarted with `store` knows them: what rule 18 keeps, and nothing else. */
  static restored(ports: MembersPorts, store: MembersStore): Members {
    const members = new Members(ports)
    for (const { sessionId, members: kept, holder } of store.places) {
      const place: Place = { members: new Map(), holder: undefined, stored: holder }
      for (const member of kept) place.members.set(member.process, copied(member))
      members.places.set(sessionId, place)
    }
    for (const { process, instanceId, loadSeq } of store.newest) {
      members.newest.set(process, { instanceId, loadSeq })
      members.loads.set(instanceId, { process, loadSeq })
    }
    for (const configDir of store.configDirs) members.seenConfigDirs.add(configDir)
    return members
  }

  /**
   * What rule 18 has the bridge keep of the members: a session with no member and no holder is left out, and so is a
   * process that is no member of any session, so that the store does not only grow (spec §7.2 "状态库").
   */
  store(): MembersStore {
    const places = this.storedPlaces()
    const kept = new Set(places.flatMap((place) => place.members.map((member) => member.process)))
    const newest = [...this.newest]
      .filter(([process]) => kept.has(process))
      .map(([process, { instanceId, loadSeq }]) => ({ process, instanceId, loadSeq }))
    return { places, newest, configDirs: [...this.seenConfigDirs] }
  }

  /** The config dirs registrations named (rule 1), kept by the store (rule 18). */
  configDirs(): ReadonlySet<string> {
    return this.seenConfigDirs
  }

  /** The process a registration comes from, as the bridge reads it. */
  processOf(read: Pick<Registration, 'pid'>): string {
    return keyOf(read.pid, this.ports.startOf(read.pid))
  }

  /**
   * Whether the registering instance is its process's newest (rule 16): the largest `loadSeq`, the later registration
   * on a tie. An instance once replaced stays so.
   */
  arrive(read: Registration): Arrival {
    const process = this.processOf(read)
    const { instanceId, loadSeq } = read
    if (this.replaced.has(instanceId)) return { counts: false }
    this.loads.set(instanceId, { process, loadSeq })
    const current = this.newest.get(process)
    if (current !== undefined && current.instanceId !== instanceId && loadSeq < current.loadSeq) {
      this.replaced.add(instanceId)
      return { counts: false }
    }
    this.newest.set(process, { instanceId, loadSeq })
    const retired = current?.instanceId === instanceId ? undefined : current?.instanceId
    if (retired !== undefined) this.replaced.add(retired)
    return { counts: true, retired }
  }

  /**
   * A replaced instance reports a use it heard after the newer load came: it counts for its process's member on that
   * session, if there is one (rule 16).
   */
  credit(read: Registration): void {
    const place = this.places.get(read.sessionId)
    const member = place?.members.get(this.processOf(read))
    if (place === undefined || member === undefined) return
    this.adopt(place, member, read)
    this.settle(place)
  }

  /**
   * The process is on `read.sessionId` now: it leaves every other session (rule 10), joins this one or updates its
   * member there, and the session's holder is decided again. The answer the registration gets, and the move, when the
   * process was a member of another session.
   */
  join(read: Registration): {
    readonly holds: boolean
    readonly usedAt: number
    readonly holderPid?: number
    readonly moved?: Move
  } {
    const process = this.processOf(read)
    this.seenConfigDirs.add(read.configDir)
    const moved = this.leaveOthers(process, read)
    const place = this.place(read.sessionId)
    const member = this.joined(place, read, process)
    this.adopt(place, member, read)
    const chosen = this.settle(place)
    if (chosen === member) {
      place.holder = process
      place.stored = undefined
    }
    const holder = holding(place)
    return {
      holds: chosen === member,
      usedAt: member.usedAt,
      ...(holder === undefined ? {} : { holderPid: holder.pid }),
      ...(moved === undefined ? {} : { moved }),
    }
  }

  /**
   * The holder used: a use it did not report before takes one more than any other member's time, those that left
   * included; sent again, it only raises the time (rule 2). The adopted use, or undefined when it was not adopted.
   */
  used(sessionId: string, instanceId: string, usedAt: number, useSeq: number) {
    const place = this.places.get(sessionId)
    const load = this.loads.get(instanceId)
    if (place === undefined || load === undefined || place.holder !== load.process) return undefined
    const member = place.members.get(load.process)
    if (member === undefined) return undefined
    const latest = useSeq > member.useSeq ? this.latestOther(place, member) + 1 : Number.NEGATIVE_INFINITY
    member.usedAt = Math.max(member.usedAt, usedAt, latest)
    member.useSeq = Math.max(member.useSeq, useSeq)
    return { useSeq: member.useSeq, usedAt: member.usedAt }
  }

  /** The mod was turned off where `instanceId` runs: its member no longer counts, if it is the process's newest. */
  leave(sessionId: string, instanceId: string): boolean {
    const place = this.places.get(sessionId)
    const load = this.loads.get(instanceId)
    const member = load === undefined ? undefined : place?.members.get(load.process)
    // Only the newest instance is a member's: a newer load that registered took its place, here or elsewhere (10, 16).
    if (place === undefined || member === undefined || member.instanceId !== instanceId) return false
    member.left = true
    this.settle(place)
    return true
  }

  /** What `instanceId` is on `sessionId`, the holder decided again first (a member whose process ended is unknown). */
  standing(sessionId: string, instanceId: string): Standing {
    if (this.replaced.has(instanceId)) return 'replaced'
    const place = this.places.get(sessionId)
    if (place === undefined) return 'unknown'
    const chosen = this.settle(place)
    return this.standingAmong([...place.members.values()], place.holder, chosen, instanceId)
  }

  /**
   * What `instanceId` is on `sessionId` as things stand, changing nothing (the release signal's answer, spec §7.2
   * "长轮询和放手"): a member whose process ended counts as gone, but stays until a change drops it and tells whom it
   * concerns.
   */
  standingNow(sessionId: string, instanceId: string): Standing {
    if (this.replaced.has(instanceId)) return 'replaced'
    const place = this.places.get(sessionId)
    if (place === undefined) return 'unknown'
    const { present, holder, chosen } = this.judgedNow(place)
    return this.standingAmong(present, holder, chosen, instanceId)
  }

  /** The pid of the session's holder as things stand, changing nothing (`standingNow`). */
  holderPidNow(sessionId: string): number | undefined {
    const place = this.places.get(sessionId)
    if (place === undefined) return undefined
    const { present, holder } = this.judgedNow(place)
    return present.find((member) => member.process === holder)?.pid
  }

  /** The newest instance of the session's holder; undefined while nobody holds it. */
  holderOf(sessionId: string): string | undefined {
    const place = this.places.get(sessionId)
    if (place === undefined) return undefined
    this.settle(place)
    return holding(place)?.instanceId
  }

  /** The newest instance of the member chosen to hold the session, registered or not yet (rule 1). */
  chosenOf(sessionId: string): string | undefined {
    const place = this.places.get(sessionId)
    return place === undefined ? undefined : this.settle(place)?.instanceId
  }

  /** The pid of the session's holder, as a standby's answer names it. */
  holderPid(sessionId: string): number | undefined {
    const place = this.places.get(sessionId)
    return place === undefined ? undefined : holding(place)?.pid
  }

  /** Whether the session has an eligible member, one that can hold it (rule 1). */
  hasEligible(sessionId: string): boolean {
    const place = this.places.get(sessionId)
    if (place === undefined) return false
    return this.settle(place) !== undefined
  }

  /**
   * Whether the session has a present member: its process runs and is still on the session (rule 1). A member that
   * left (its mod off) registers nothing more, so Claude Code's record of its process says where it is; a record that
   * cannot be read or understood counts as on the session. No present member is the condition for resuming the session
   * in the background.
   */
  hasPresent(sessionId: string): boolean {
    const place = this.places.get(sessionId)
    if (place === undefined) return false
    this.settle(place)
    for (const member of place.members.values()) {
      const on = member.left ? this.ports.sessionOf(member.configDir, member.pid) : sessionId
      if (on === sessionId || on === UNREADABLE) return true
    }
    return false
  }

  /**
   * The process leaves every session but the one it registers (rule 10), each decided again: the move, when it was a
   * member of one, with every instance it used there and the one registering.
   */
  private leaveOthers(process: string, read: Registration): Move | undefined {
    let moved: Move | undefined
    for (const [sessionId, place] of this.places) {
      const left = sessionId === read.sessionId ? undefined : place.members.get(process)
      if (left === undefined) continue
      place.members.delete(process)
      this.settle(place)
      moved = { from: sessionId, instances: withInstance(left.instances, read.instanceId) }
    }
    return moved
  }

  /** The sessions the store keeps: those with a member or a holder. */
  private storedPlaces(): MembersStore['places'][number][] {
    const places: MembersStore['places'][number][] = []
    for (const [sessionId, place] of this.places) {
      const holder = place.holder ?? place.stored
      if (place.members.size === 0 && holder === undefined) continue
      places.push({ sessionId, members: [...place.members.values()].map(copied), holder })
    }
    return places
  }

  private place(sessionId: string): Place {
    const found = this.places.get(sessionId)
    if (found !== undefined) return found
    const created: Place = { members: new Map(), holder: undefined, stored: undefined }
    this.places.set(sessionId, created)
    return created
  }

  /**
   * The process's member of the place as `read` registers it: made with it, or else given its instance, which is the
   * newest, among its instances once, and counting again if it left.
   */
  private joined(place: Place, read: Registration, process: string): Member {
    const found = place.members.get(process)
    if (found !== undefined) {
      found.instanceId = read.instanceId
      if (!found.instances.includes(read.instanceId)) found.instances.push(read.instanceId)
      found.left = false
      return found
    }
    const member: Member = {
      pid: read.pid,
      configDir: read.configDir,
      process,
      instanceId: read.instanceId,
      instances: [read.instanceId],
      usedAt: read.usedAt,
      useSeq: 0,
      left: false,
    }
    place.members.set(process, member)
    return member
  }

  /**
   * A registration's use (rule 2): one as it happens takes the session whatever the clocks did, by one more than any
   * other member's time; any other only raises the time. Sent again, it changes nothing more.
   */
  private adopt(place: Place, member: Member, read: Registration): void {
    const { fresh, useSeq, observedAt, usedAt } = read
    const onTheSpot = observedAt !== undefined && Math.abs(observedAt - this.ports.now()) <= USE_ON_THE_SPOT_MS
    if (fresh && useSeq > member.useSeq && onTheSpot) {
      member.usedAt = Math.max(usedAt, this.latestOther(place, member) + 1)
    } else member.usedAt = Math.max(member.usedAt, usedAt)
    member.useSeq = Math.max(member.useSeq, useSeq)
  }

  private latestOther(place: Place, member: Member): number {
    let latest = Number.NEGATIVE_INFINITY
    for (const other of place.members.values()) if (other !== member) latest = Math.max(latest, other.usedAt)
    return latest
  }

  /**
   * Decides the session's holder again (rule 1): members whose process ended go first; the eligible member used last
   * is chosen, the holder staying on a tie. The holder stays only while it is the one chosen; otherwise the session is
   * handed over until the chosen one registers. The chosen member, if any.
   */
  private settle(place: Place): Member | undefined {
    this.dropEnded(place)
    const chosen = this.chosenAmong(place, place.members.values())
    if (place.holder !== chosen?.process) place.holder = undefined
    if (place.stored !== chosen?.process) place.stored = undefined
    return chosen
  }

  /** The eligible member of `present` used last, the holder staying on a tie (`settle`). */
  private chosenAmong(place: Place, present: Iterable<Member>): Member | undefined {
    let chosen: Member | undefined
    for (const member of present) {
      if (!member.left && (chosen === undefined || this.before(chosen, member, place))) chosen = member
    }
    return chosen
  }

  /** The session as `settle` would decide it, deciding nothing: the members whose process runs, the holder, the chosen. */
  private judgedNow(place: Place): { present: Member[]; holder: string | undefined; chosen: Member | undefined } {
    const present = [...place.members.values()].filter((member) => !this.hasEnded(member))
    const chosen = this.chosenAmong(place, present)
    return { present, holder: place.holder === chosen?.process ? place.holder : undefined, chosen }
  }

  /** What `instanceId` is among the `present` members of a session with `holder` and `chosen`. */
  private standingAmong(
    present: readonly Member[],
    holder: string | undefined,
    chosen: Member | undefined,
    instanceId: string,
  ): Standing {
    const process = this.loads.get(instanceId)?.process
    const member = present.find((each) => each.process === process)
    if (member === undefined || member.instanceId !== instanceId) return 'unknown'
    if (holder === member.process) return 'holder'
    return chosen === member ? 'chosen' : 'standby'
  }

  /**
   * Whether `member`, which joined after `best`, is chosen over it: used later, or as late and the holder (so that on a
   * tie the holder stays, or else the one that joined first).
   */
  private before(best: Member, member: Member, place: Place): boolean {
    const stays = place.holder ?? place.stored
    return member.usedAt > best.usedAt || (member.usedAt === best.usedAt && stays === member.process)
  }

  /**
   * Members whose process no longer runs with the start it had leave every session (rule 17); so does one whose process
   * the bridge never found running.
   */
  private dropEnded(place: Place): void {
    for (const [process, member] of place.members) {
      if (!this.hasEnded(member)) continue
      place.members.delete(process)
      const instances = this.instancesOf(process)
      this.ports.ended(instances)
      this.forgetProcess(process, instances)
    }
  }

  /**
   * The process ended: its loads, those it replaced included, go, so that memory does not only grow. A replaced load of
   * a running process is kept, since it may still report a use (rule 16).
   */
  private forgetProcess(process: string, instances: readonly string[]): void {
    for (const instanceId of instances) {
      this.loads.delete(instanceId)
      this.replaced.delete(instanceId)
    }
    this.newest.delete(process)
  }

  /** Whether the member's process no longer runs with the start it had, or was never found running. */
  private hasEnded(member: Member): boolean {
    const start = this.ports.startOf(member.pid)
    // Not read this time: the judgement stands until a later read says otherwise.
    return start !== UNREADABLE && (start === undefined || keyOf(member.pid, start) !== member.process)
  }

  private instancesOf(process: string): string[] {
    const found: string[] = []
    for (const [instanceId, load] of this.loads) if (load.process === process) found.push(instanceId)
    return found
  }
}

/** The member that holds the place; undefined while nobody does. A holder is always among the members (`settle`). */
function holding(place: Place): Member | undefined {
  return place.holder === undefined ? undefined : place.members.get(place.holder)
}

/** A member as another holds it: its own list of instances. */
function copied(member: Member): Member {
  return { ...member, instances: [...member.instances] }
}

/** `instances`, and `instanceId` after them unless it is among them. */
function withInstance(instances: readonly string[], instanceId: string): string[] {
  return instances.includes(instanceId) ? [...instances] : [...instances, instanceId]
}

/** A process as the bridge keys it: its pid and the start it read (a start not read, or none, counts as not running). */
function keyOf(pid: number, start: ProcessStart): string {
  return `${String(pid)} ${typeof start === 'string' ? start : 'not running'}`
}
