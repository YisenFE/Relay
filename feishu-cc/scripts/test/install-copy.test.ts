// npm run install:feishu-cc end to end (scripts/install-copy.sh), under a home directory of its own, in a scratch
// repository whose feishu-cc command only prints where it runs from and what it was given: no test installs anything.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const SCRIPT = 'feishu-cc/scripts/install-copy.sh'
const ENTRY = 'feishu-cc/packages/bridge/src/cli/feishu-cc.ts'
const RELAY = fileURLToPath(new URL('../../..', import.meta.url))

function says(what: string): string {
  return `#!/usr/bin/env node\nconsole.log('${what}', import.meta.filename, process.argv.slice(2).join(' '))\n`
}

/** A checkout like Relay's with its feishu-cc committed, and an empty home directory. */
function checkout(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'install-copy-')))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  const [repo, home] = [join(dir, 'relay'), join(dir, 'home')]
  mkdirSync(home)
  const write = (path: string, text: string, mode?: number): void => {
    mkdirSync(dirname(join(repo, path)), { recursive: true })
    writeFileSync(join(repo, path), text, { mode })
  }
  const git = (...args: string[]): string => {
    const identity = ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false']
    const run = spawnSync('git', [...identity, ...args], { cwd: repo, encoding: 'utf8' })
    assert.equal(run.status, 0, run.stderr)
    return run.stdout.trim()
  }
  const commit = (): string => {
    git('add', '-A')
    git('commit', '-q', '-m', 'a commit')
    return git('rev-parse', '--short', 'HEAD')
  }
  const manifest = { name: 'feishu-cc', version: '1.0.0', type: 'module' }
  write('feishu-cc/package.json', JSON.stringify(manifest))
  write('feishu-cc/package-lock.json', JSON.stringify({ ...manifest, lockfileVersion: 3, packages: { '': manifest } }))
  write(ENTRY, says('one'), 0o755)
  for (const file of ['package.json', SCRIPT]) {
    mkdirSync(dirname(join(repo, file)), { recursive: true })
    cpSync(join(RELAY, file), join(repo, file))
  }
  git('init', '-q')
  return {
    write,
    commit,
    app: join(home, '.local/share/feishu-cc/app'),
    /** Runs the npm command as a person does, at the root of the checkout. */
    install: (...args: string[]) => {
      const env = { ...process.env, HOME: home }
      const run = spawnSync('npm', ['run', '-s', 'install:feishu-cc', '--', ...args], {
        cwd: repo,
        env,
        encoding: 'utf8',
      })
      return { code: run.status, lines: run.stdout.trimEnd().split('\n'), stderr: run.stderr }
    },
  }
}

test('one npm command copies the committed feishu-cc to the home directory and installs it from there, its options passed on; again, it takes the place of the one before', (t) => {
  const c = checkout(t)
  const first = c.commit()
  const entry = join(c.app, 'packages/bridge/src/cli/feishu-cc.ts')
  const made = c.install('--dir', '/work')
  assert.equal(made.code, 0, made.stderr)
  assert.equal(made.lines[0], `✓ 要装的提交：${first} a commit`)
  assert.equal(made.lines.at(-1), `one ${entry} install --dir /work`)
  assert.equal(readFileSync(join(c.app, 'COMMIT'), 'utf8'), `${first}\n`)

  c.write(ENTRY, says('two'), 0o755)
  c.write('feishu-cc/new.txt', '')
  const second = c.commit()
  c.write(ENTRY, says('not committed'), 0o755)
  const again = c.install()
  assert.equal(again.code, 0, again.stderr)
  assert.match(again.lines[1] ?? '', /没提交的改动，这次不会装上/)
  assert.equal(again.lines.at(-1), `two ${entry} install`)
  assert.equal(readFileSync(join(c.app, 'COMMIT'), 'utf8'), `${second}\n`)
  assert.ok(existsSync(join(c.app, 'new.txt')))
  assert.ok(!existsSync(`${c.app}.next`))
})

test('when the copy cannot be made whole, the installed one stays, and nothing is installed', (t) => {
  const c = checkout(t)
  const first = c.commit()
  assert.equal(c.install().code, 0)
  c.write('feishu-cc/package-lock.json', '{')
  c.commit()
  const failed = c.install()
  assert.notEqual(failed.code, 0)
  assert.doesNotMatch(failed.lines.join('\n'), /复制到了|install$/)
  assert.equal(readFileSync(join(c.app, 'COMMIT'), 'utf8'), `${first}\n`)
})
