// The report port (spec §5.2 "工厂收到的东西", §18 "插件报的状态"): each object a plugin's factory builds gets a port of
// its own, `report(detail)`, through which the plugin tells the host its state now. The host keeps the latest report of
// each plugin; the status summary lists it with the plugin, and `feishu-cc status` prints its message under it.
//
// Only the plugin's current object is recorded. A new object's port puts its reports aside until the kernel takes the
// object, and the latest of them is recorded then; until the object reports, the record stays what the object before it
// reported. While an upgrade runs, the port of the object it would replace puts its reports aside too: the kernel
// commits the new object before use() resolves, and may have disposed the old one by then, so the host cannot tell
// which of the old one's reports came after the commit. Taken, the upgrade drops what the old port put aside and all it
// is told later (a dispose() that says the old connection is closed must not stand over the new object's report);
// refused, it records what the old port put aside, and goes on recording, while the new objects' ports drop theirs. A
// plugin that stops (turned off, disabled by the fault boundary or for a clash, failed to start) loses its report, and
// its port drops what it is told from then on, so that what the plugin left behind (a timer) does not bring the report
// back; the fault boundary's retry enables the same object, whose port puts reports aside again until it runs.
//
// The port also tells the object when it first became the plugin's current one (`current`), the moment the host first
// records what it reports: a plugin that tells other plugins of its state through a hook (the `feishu` plugin's
// feishu.connection) waits for it, so that a staged object an upgrade then refuses has told them nothing.

import type { Json } from '../core/plugin-store.ts'

/**
 * What a plugin reports: `message` is the line `feishu-cc status` prints under the plugin; the other keys are facts for
 * a program that reads the status summary (for the `feishu` plugin, whether it is connected, since when, and why not).
 */
export interface PluginReport {
  readonly message: string
  readonly [key: string]: Json
}

/** What `report` throws, as a TypeError, for a detail of another shape. */
export const REPORT_SHAPE = 'report(detail): detail must be a JSON object whose message is a string'

/** What a port does with a report: records it, keeps the latest aside, or drops it. */
type Mode = 'on' | 'aside' | 'off'

/** The latest report of each plugin, as its current object made it. */
export class Reports {
  private readonly latest: Map<string, PluginReport>

  constructor() {
    this.latest = new Map()
  }

  /** A port for a new object of `plugin`, which puts its reports aside until the object is taken (ReportPort.on). */
  port(plugin: string): ReportPort {
    return new ReportPort(plugin, this.latest)
  }

  /** The latest report of `plugin`; undefined when none was made, or the plugin stopped since. */
  of(plugin: string): PluginReport | undefined {
    return this.latest.get(plugin)
  }
}

/** The report port of one object of a plugin. */
export class ReportPort {
  /** What the object's factory gets as `report`: bound, so a plugin may keep the function alone. */
  readonly report: (detail: PluginReport) => void
  /**
   * What the object's factory gets as `current`: resolves once the object first is the plugin's current one (`on`),
   * and never when the kernel never takes it.
   */
  readonly current: Promise<void>
  private readonly plugin: string
  private readonly latest: Map<string, PluginReport>
  private mode: Mode
  /** The latest report put aside. */
  private kept: PluginReport | undefined
  /** What resolves `current`. */
  private readonly taking: PromiseWithResolvers<undefined>

  constructor(plugin: string, latest: Map<string, PluginReport>) {
    this.plugin = plugin
    this.latest = latest
    this.mode = 'aside'
    this.kept = undefined
    this.report = this.tell.bind(this)
    this.taking = Promise.withResolvers()
    this.current = this.taking.promise
  }

  /**
   * The object is the plugin's current one: the latest report it put aside is recorded now, and every later one; and
   * `current` resolves, the first time.
   */
  on(): void {
    this.mode = 'on'
    this.taking.resolve(undefined)
    if (this.kept !== undefined) this.latest.set(this.plugin, this.kept)
    this.kept = undefined
  }

  /**
   * An operation that may replace the object, or start it again, begins: what it reports is put aside, until `on` says
   * it is the current one, or `off` that it is not.
   */
  aside(): void {
    this.mode = 'aside'
  }

  /** The object is not the plugin's current one: what it put aside, and what it is told from now on, is dropped. */
  off(): void {
    this.mode = 'off'
    this.kept = undefined
  }

  /** The plugin stopped: its report is gone, and what this port is told from now on is dropped, until `aside`. */
  stop(): void {
    this.off()
    this.latest.delete(this.plugin)
  }

  /** One report, checked and copied: recorded, put aside or dropped. */
  private tell(detail: unknown): void {
    const report = copied(detail)
    if (this.mode === 'on') this.latest.set(this.plugin, report)
    else if (this.mode === 'aside') this.kept = report
  }
}

/**
 * `detail` as JSON gives it back: a copy the plugin cannot change afterwards, which the status summary writes as it is.
 * Throws a TypeError when it is not a JSON object whose message is a string, or JSON cannot write it (a cycle, a
 * BigInt): the status summary must always be JSON.
 */
function copied(detail: unknown): PluginReport {
  const text = written(detail)
  const copy: unknown = text === undefined ? undefined : JSON.parse(text)
  if (!isReport(copy)) throw new TypeError(REPORT_SHAPE)
  return copy
}

/**
 * JSON.stringify, typed as it behaves: undefined for what JSON cannot write as a value (undefined, a function, a symbol,
 * an object whose toJSON gives one of them), which its declared type leaves out.
 */
function written(value: unknown): string | undefined {
  return JSON.stringify(value)
}

/** Whether `value`, as JSON.parse gave it, is a report: an object with a string `message` (an array has no such key). */
function isReport(value: unknown): value is PluginReport {
  return typeof value === 'object' && value !== null && 'message' in value && typeof value.message === 'string'
}
