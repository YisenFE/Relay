#!/usr/bin/env node
// 收件页: shows a finished batch to the user and ends when they have taken it, so that the session which runs this in
// the background is woken by its end and reads here what they said.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { type Answers, answersOf, type Batch, problemsOf, report } from './batch.ts'
import { show } from './serve.ts'

const args = process.argv.slice(2)
const path = args.find(arg => !arg.startsWith('--'))
if (path === undefined) {
  console.error('用法：main.ts <batch.json> [--check]')
  process.exit(2)
}
const file = resolve(path)
const dir = dirname(file)
const batch: Batch = JSON.parse(readFileSync(file, 'utf8'))

const problems = problemsOf(batch, picture => existsSync(join(dir, picture)), isDelivered)
if (problems.length > 0) {
  console.error(`还不能给用户看：\n${problems.map(problem => `- ${problem}`).join('\n')}`)
  process.exit(1)
}
if (args.includes('--check')) {
  console.log(`${batch.items.length} 条都齐了`)
  process.exit(0)
}

const kept = join(dir, 'answers.json')
const shown = await show({ batch, dir, answers: answersOf(batch, existsSync(kept) ? JSON.parse(readFileSync(kept, 'utf8')) : {}), save })
const mark = markOpen()
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => stop(130))
console.log(`收件页开好了：${shown.url}`)
const answers = await shown.taken
console.log(report(batch, answers))
stop(0)

function stop(code: number): never {
  shown.close()
  if (mark !== undefined) rmSync(mark, { force: true })
  process.exit(code)
}

/** Written whole or not at all: the page can be shown again after a crash, with everything the user wrote. */
function save(value: Answers): void {
  writeFileSync(`${kept}.new`, JSON.stringify(value), { mode: 0o600 })
  renameSync(`${kept}.new`, kept)
}

/** Whether the evidence made with `commit` shows the code the user gets: no difference in the directories that count. */
function isDelivered(commit: string): boolean {
  const { repo, commit: delivered, paths } = batch.delivered
  try {
    execFileSync('git', ['-C', repo, 'diff', '--quiet', commit, delivered, '--', ...paths], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

/** Tells 叫号机 that this session waits for the user, though a background command of it runs: this one. */
function markOpen(): string | undefined {
  const session = process.env['CLAUDE_CODE_SESSION_ID']
  if (session === undefined || !/^[\w-]+$/.test(session)) return undefined
  const marks = join(homedir(), '.local/state/receiving')
  mkdirSync(marks, { recursive: true, mode: 0o700 })
  const own = join(marks, `${session}.json`)
  writeFileSync(own, JSON.stringify({ pid: process.pid }), { mode: 0o600 })
  return own
}
