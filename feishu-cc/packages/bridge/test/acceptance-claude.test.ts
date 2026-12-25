// The `claude` run's self-test in the gate (M6 ticket 42; spec §19 "M6 的验收运行器"), as M5's self-test is for its
// run (acceptance.test.ts): the same steps and clean-up dev/acceptance.ts runs against Claude Code
// (acceptance-claude.ts), with Claude Code's side a fake (fake-claude.ts, whose head says how far it goes), through the
// man in the middle to the real bridge, the real `claude-code` adapter and the local fake Feishu. Each step is a subtest;
// the first that fails ends the steps, and the clean-up runs all the same. It runs on the system clock, as the runner
// does, and starts processes (the fake command, a `sleep` for each session's process), so it is not run for mutants
// (quality/gate.json). The clean-up is then held to what the fake saw: `claude stop` and `rm` only for the short ids
// the run recorded, and only the folders under projects/ computed from the run's own directories deleted.

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { systemClock } from '../src/host/clock.ts'
import { runFiles } from '../src/host/paths.ts'
import {
  type ClaudeCheck,
  type ClaudePlace,
  type ClaudeSide,
  claudeRoots,
  claudeRun,
  projectFolder,
} from './acceptance-claude.ts'
import { ACCEPTANCE_M6_ROOT, HOME_MAX, SELF_TEST_ROOT, SRC_PLUGINS } from './acceptance-run.ts'
import { FakeClaude } from './fake-claude.ts'
import { Exits, fakeEvents, scratch, stopAtEnd } from './helpers.ts'

/** Where the bridge's socket is under a home: the longest socket path of the run. */
const HOME_SOCKET = '/.local/state/feishu-cc/run/bridge.sock'

/** Each step a subtest of `t`; one that failed fails `t` there, so that the steps after it do not run. */
function subtests(t: TestContext): ClaudeCheck {
  return async (title, step) => {
    let passed = false
    await t.test(title, async () => {
      await step()
      passed = true
    })
    assert.ok(passed, `没通过：${title}`)
    return true
  }
}

/** A run's place under `dir`, with `home` as its home, on the system clock and fake process events. */
function placeOf(t: TestContext, dir: string, home: string, printed: string[]) {
  const exits = new Exits()
  const events = fakeEvents()
  const place: ClaudePlace = {
    home,
    a: join(dir, 'trusted', 'a'),
    b: join(dir, 'trusted', 'b'),
    evidence: join(dir, 'evidence'),
    ownHome: join(dir, 'own-home'),
    configDir: join(dir, 'claude-config'),
    trustFile: join(dir, 'claude.json'),
    other: join(dir, 'claude-ng2'),
    ports: { clock: systemClock, events, exit: exits.exit },
    hooks: t,
    repoStatus: () => '',
    waitMs: 15_000,
    slowSeconds: 2,
    print: (line) => {
      printed.push(line)
    },
    signal: new AbortController().signal,
  }
  return { place, exits, events }
}

/** A Claude Code side that must not be reached: every call fails the test. */
const UNREACHED: ClaudeSide = {
  install: () => assert.fail('install'),
  installDriver: () => assert.fail('installDriver'),
  claude: () => assert.fail('claude'),
  typed: () => assert.fail('typed'),
  reload: () => assert.fail('reload'),
  loggedIn: () => assert.fail('loggedIn'),
  command: undefined,
}

test('the claude run has the self-test’s feishu, src/plugins/ and the M6 fixture as its plugin roots, and not the M5 acceptance fixture', () => {
  assert.deepEqual(claudeRoots(), [SELF_TEST_ROOT, SRC_PLUGINS, ACCEPTANCE_M6_ROOT])
})

test('the claude run refuses to start with a <home> longer than 64 bytes or the person’s own home, and starts nothing', async (t) => {
  const dir = scratch(t, '')
  mkdirSync(join(dir, 'trusted'))
  const printed: string[] = []
  const long = join(dir, 'h'.repeat(HOME_MAX))
  const own = join(dir, 'own-home')
  for (const [home, said] of [
    [long, `${long} 太长：桥接程序的 socket 在它下面，它最多 64 个字节。`],
    [own, `${own} 是你自己的 home 目录：给运行器一个临时目录。`],
  ] as const) {
    printed.length = 0
    const { place } = placeOf(t, dir, home, printed)
    assert.deepEqual(await claudeRun(place, UNREACHED, subtests(t)), { status: 2, shorts: [], projectFolders: [] })
    assert.deepEqual(printed, [said])
    assert.deepEqual(readdirSync(join(dir, 'trusted')), [], 'no directory A or B made')
    assert.equal(existsSync(home), false, 'no home made')
  }
  assert.equal(HOME_MAX, 64)
})

test('the claude run refuses directories A and B that are there already, are one, or have no parent, and starts nothing', async (t) => {
  const dir = scratch(t, '')
  const home = scratch(t, HOME_SOCKET)
  const printed: string[] = []
  const { place } = placeOf(t, dir, home, printed)
  mkdirSync(join(dir, 'trusted'))
  mkdirSync(place.a)
  const nowhere = join(dir, 'nowhere', 'b')
  for (const [a, b, said] of [
    [place.a, place.b, `${place.a} 已经有了：运行器自己建目录甲、乙，跑完删掉，给不存在的目录。`],
    [place.b, place.b, '目录甲、乙要分开，谁也不在谁下面。'],
    [place.b, nowhere, `${join(dir, 'nowhere')} 不存在：目录甲、乙建在一个已信任的目录下。`],
  ] as const) {
    printed.length = 0
    assert.equal((await claudeRun({ ...place, a, b }, UNREACHED, subtests(t))).status, 2)
    assert.deepEqual(printed, [said])
  }
  assert.deepEqual(readdirSync(join(dir, 'trusted')), ['a'], 'nothing made')
  assert.deepEqual(readdirSync(home), [], 'nothing made in <home>')
})

test('the claude run aborted before it began runs no step and goes to its clean-up, each part of which runs', async (t) => {
  const dir = scratch(t, '')
  const home = scratch(t, HOME_SOCKET)
  mkdirSync(join(dir, 'trusted'))
  const { place } = placeOf(t, dir, home, [])
  const aborted = new AbortController()
  aborted.abort()
  const titles: [string, boolean][] = []
  const recorded: ClaudeCheck = async (title, step) => {
    const ok = await step().then(
      () => true,
      () => false,
    )
    titles.push([title, ok])
    return ok
  }
  const listed: string[][] = []
  const side = {
    ...UNREACHED,
    claude: (_cwd: string, args: readonly string[]) => (listed.push([...args]), Promise.resolve('[]')),
  }
  const outcome = await claudeRun({ ...place, signal: aborted.signal }, side, recorded)
  assert.equal(outcome.status, 1)
  const steps = titles.filter(([title]) => !title.startsWith('收尾'))
  assert.ok(steps.length > 10 && steps.every(([, ok]) => !ok), 'every step reported not run')
  assert.deepEqual(
    titles.filter(([title]) => title.startsWith('收尾')).map(([, ok]) => ok),
    [true, true, true, true, true],
    'the clean-up ran, each part',
  )
  assert.deepEqual(listed, [['agents', '--json', '--all']], 'nothing to stop or remove: only the listing')
  assert.deepEqual(readdirSync(join(dir, 'trusted')), [], 'no directory made')
  assert.ok(existsSync(join(place.evidence, 'steps.json')), 'steps.json written')
})

test('the self-test of the claude run, on a fake Claude Code: a throwaway session in A registers and is taken over; a message, /feishu, /resume and /Clear refused, an interruption, a message unknown after a reload until its result comes, a reload mid-command, /clear followed, a bridge restart, a new session in B, an untrusted directory, a resume of a stopped session and one that fails; then every recorded job stopped and removed and only the run’s own folders deleted', async (t) => {
  const dir = realpathSync(scratch(t, ''))
  const home = scratch(t, HOME_SOCKET)
  const printed: string[] = []
  const { place, exits, events } = placeOf(t, dir, home, printed)
  stopAtEnd(t, events, runFiles(join(home, '.local', 'state', 'feishu-cc')).lock)
  const trusted = join(dir, 'trusted')
  mkdirSync(trusted)
  writeFileSync(place.trustFile, JSON.stringify({ projects: { [trusted]: { hasTrustDialogAccepted: true } } }))
  const parentFolder = join(place.configDir, 'projects', projectFolder(trusted))
  mkdirSync(parentFolder, { recursive: true })
  writeFileSync(join(parentFolder, 'kept.jsonl'), '')
  const fake = await FakeClaude.start(t, {
    configDir: place.configDir,
    trusted,
    socket: join(dir, 'c.sock'),
    failAfterMs: 1000,
  })
  const outcome = await claudeRun(place, fake, subtests(t))
  assert.equal(outcome.status, 0, printed.join('\n'))
  const touched = fake.calls.filter((call) => call.via === 'run' && ['stop', 'rm'].includes(call.args[0] ?? ''))
  const shorts = new Set(outcome.shorts)
  assert.deepEqual(
    touched.filter((call) => !shorts.has(call.args[1] ?? '')),
    [],
    'the run stops and removes only the short ids it recorded',
  )
  for (const short of shorts) {
    for (const verb of ['stop', 'rm'])
      assert.ok(
        touched.some((call) => call.args[0] === verb && call.args[1] === short),
        `${verb} ${short}`,
      )
  }
  assert.equal(shorts.size, 3, 'the throwaway session, the new one (resumed under the same id), the failed resume')
  const made = [place.a, place.b].map((path) => join(place.configDir, 'projects', projectFolder(path)))
  assert.deepEqual(
    outcome.projectFolders.filter((folder) => !made.includes(folder)),
    [],
    'only folders computed from the run’s directories (the untrusted one has none: nothing ran there)',
  )
  assert.deepEqual(readdirSync(join(place.configDir, 'projects')), [projectFolder(trusted)], 'the parent’s folder kept')
  assert.ok(existsSync(join(parentFolder, 'kept.jsonl')))
  assert.deepEqual(fake.processes(), [], 'no session’s process left running')
  assert.deepEqual(
    exits.codes.every((code) => code === 0),
    true,
  )
})
