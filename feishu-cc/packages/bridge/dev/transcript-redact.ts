#!/usr/bin/env node
// The redaction of the transcript fixtures (M6 ticket 24; spec §7.4 "夹具"): a dev script, run by hand, outside the
// gate (quality/gate.json, `outside`); dev/transcript-fixtures.ts calls it on the transcripts it makes, and its test
// (test/transcript-redact.test.ts) runs in the gate. It keeps, by a list of field names, only what the transcript's
// parse reads, so a field a later Claude Code adds goes unless someone adds it here:
//
// - an entry with a `uuid`: the fields of KEPT;
// - an `attachment` entry: its `type`, its chain fields and its attachment's `type` (hook_success and the like, so the
//   fixture still shows which leaf a hook left);
// - a `derived-from` entry: its `type` and, of each session it names, `type`, `id` and `via`;
// - any other entry without a `uuid`: its `type` alone.
//
// In every string it keeps, each local path given is replaced by `/work`, the name of its folder under projects/ by
// `-work`, and each session ID by its stand-in. The
// result must then hold none of the words it is told to refuse (the home directory, the user name): redact throws
// when one is left, naming the entry, rather than write it.
//
//   dev/transcript-redact.ts <in.jsonl> <out.jsonl> <path>… [--session <id>=<stand-in>]… [--refuse <word>]…

import { readFileSync, writeFileSync } from 'node:fs'

/** The fields kept on an entry with a `uuid` (spec §7.4 "夹具"). */
export const KEPT: readonly string[] = [
  'type',
  'subtype',
  'uuid',
  'parentUuid',
  'logicalParentUuid',
  'promptId',
  'turnOrigin',
  'origin',
  'isMeta',
  'isCompactSummary',
  'isSidechain',
  'message',
  'toolUseResult',
  'sourceToolAssistantUUID',
  'timestamp',
  'sentAtMs',
]

/** The fields kept on an `attachment` entry: its type and the chain. */
export const ATTACHMENT_KEPT: readonly string[] = ['type', 'uuid', 'parentUuid', 'logicalParentUuid', 'timestamp']

/** What a redaction replaces, and what must not be left. */
export interface Redaction {
  /** Local paths, each replaced by `/work` wherever it occurs in a string; the longest first. */
  readonly paths: readonly string[]
  /** Real session IDs and the fixed values that stand in for them. */
  readonly sessions: ReadonlyMap<string, string>
  /** Words that must not be left anywhere in the result, such as the home directory and the user name. */
  readonly refuse: readonly string[]
}

type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json }
type JsonObject = Readonly<Record<string, Json>>

function isObject(value: Json | undefined): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The name Claude Code gives a project's folder under projects/: its path with every other character a dash. */
export function sanitized(path: string): string {
  return path.replaceAll(/[^A-Za-z0-9]/g, '-')
}

/** The string with each path (and its folder name under projects/) and session ID of the redaction replaced. */
export function redactString(text: string, redaction: Redaction): string {
  let out = text
  for (const path of [...redaction.paths].sort((a, b) => b.length - a.length)) {
    out = out.replaceAll(path, '/work').replaceAll(sanitized(path), '-work')
  }
  for (const [real, standIn] of redaction.sessions) out = out.replaceAll(real, standIn)
  return out
}

/** The value with every string in it redacted, keys included. */
export function redactValue(value: Json, redaction: Redaction): Json {
  if (typeof value === 'string') return redactString(value, redaction)
  if (Array.isArray(value)) return value.map((item: Json) => redactValue(item, redaction))
  if (!isObject(value)) return value
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [redactString(key, redaction), redactValue(item, redaction)]),
  )
}

function pick(entry: JsonObject, fields: readonly string[]): Record<string, Json> {
  const out: Record<string, Json> = {}
  for (const field of fields) {
    const value = entry[field]
    if (value !== undefined) out[field] = value
  }
  return out
}

function derivedSessions(entry: JsonObject): Json[] {
  const sessions = entry['sessions']
  if (!Array.isArray(sessions)) return []
  return sessions.flatMap((session: Json) => (isObject(session) ? [pick(session, ['type', 'id', 'via'])] : []))
}

/** The entry cut down to the fields the parse reads (the list at the top of this file), not yet redacted. */
export function keep(entry: JsonObject): JsonObject {
  const type = entry['type']
  if (type === 'attachment') {
    const kept = pick(entry, ATTACHMENT_KEPT)
    const attachment = entry['attachment']
    if (isObject(attachment) && typeof attachment['type'] === 'string')
      kept['attachment'] = { type: attachment['type'] }
    return kept
  }
  if (typeof entry['uuid'] === 'string') return pick(entry, KEPT)
  if (type === 'derived-from') return { type, sessions: derivedSessions(entry) }
  return type === undefined ? {} : { type }
}

/** One entry kept and redacted; throws when a refused word is left in it. */
export function redactEntry(entry: JsonObject, redaction: Redaction): Json {
  const out = redactValue(keep(entry), redaction)
  const text = JSON.stringify(out)
  for (const word of redaction.refuse) {
    if (word !== '' && text.includes(word)) {
      throw new Error(
        `a redacted ${JSON.stringify(entry['type'] ?? null)} entry still holds ${JSON.stringify(word)}: ${text}`,
      )
    }
  }
  return out
}

/** A whole transcript, one entry per line, redacted; a line that is not a JSON object is dropped. */
export function redactTranscript(text: string, redaction: Redaction): string {
  const lines: string[] = []
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue
    const entry = JSON.parse(line) as Json
    if (isObject(entry)) lines.push(JSON.stringify(redactEntry(entry, redaction)))
  }
  return `${lines.join('\n')}\n`
}

/** The command line's redaction: the paths, `--session <id>=<stand-in>` and `--refuse <word>`. */
export function parseArguments(args: readonly string[]): Redaction {
  const paths: string[] = []
  const sessions = new Map<string, string>()
  const refuse: string[] = []
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? ''
    const value = args[index + 1] ?? ''
    if (arg === '--session') {
      const [real = '', standIn = ''] = value.split('=')
      sessions.set(real, standIn)
      index += 1
    } else if (arg === '--refuse') {
      refuse.push(value)
      index += 1
    } else paths.push(arg)
  }
  return { paths, sessions, refuse }
}

function main(args: readonly string[]): void {
  const [input, output, ...rest] = args
  if (input === undefined || output === undefined) {
    throw new Error('usage: dev/transcript-redact.ts <in.jsonl> <out.jsonl> <path>… [--session <id>=<stand-in>]…')
  }
  writeFileSync(output, redactTranscript(readFileSync(input, 'utf8'), parseArguments(rest)))
}

if (import.meta.main) main(process.argv.slice(2))
