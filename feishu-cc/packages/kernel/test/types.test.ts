import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const root = fileURLToPath(new URL('..', import.meta.url)) // the package directory
// The workspace's typescript, found the way Node finds a dependency: not a path into one package's layout. TypeScript 7
// exports no bin/tsc, so the path goes through its package.json.
const tsc = join(dirname(createRequire(import.meta.url).resolve('typescript/package.json')), 'bin/tsc')

/**
 * Type-checks `include` (absolute paths) with the kernel's settings (tsconfig.json, which extends the repository's
 * tsconfig.base.json; the gate's copies of the workspace carry that file), as the tests import the kernel: by package
 * name, resolved to src/ through the dreamux-source condition. The config lives in a scratch directory inside the
 * package (ignored by git), so `types: ["node"]` and the package name resolve as they do for the package itself.
 */
async function tscOn(include: string[], scratch: string) {
  const config = join(scratch, 'tsconfig.json')
  await writeFile(config, JSON.stringify({ extends: join(root, 'tsconfig.json'), include }))
  return promisify(execFile)(process.execPath, [tsc, '-p', config]).then(
    () => ({ code: 0, out: '' }),
    (e) => ({ code: e.code as number, out: `${e.stdout}` }),
  )
}
const scratchDir = async () => {
  await mkdir(join(root, '.tmp'), { recursive: true })
  return mkdtemp(join(root, '.tmp', 'types-'))
}

// tsc fails on an unused @ts-expect-error, so a clean run proves every marked line is a real type error.
async function typecheck(file: string) {
  const scratch = await scratchDir()
  try {
    const r = await tscOn([join(root, 'test/types', `${file}.ts`)], scratch)
    const expected = ((await readFile(join(root, 'test/types', `${file}.ts`), 'utf8')).match(/@ts-expect-error/g) ?? [])
      .length
    return { ...r, expected }
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

test('T1 handler types are inferred from the hook kind', async () => {
  const r = await typecheck('t1-kinds')
  assert.equal(r.code, 0, r.out)
  assert.equal(r.expected, 7)
})
test('T2 a non-owner cannot call a published hook (type error)', async () => {
  const r = await typecheck('t2-owner')
  assert.equal(r.code, 0, r.out)
  assert.equal(r.expected, 6)
})
test('T3 typed service consumption without casts', async () => {
  const r = await typecheck('t3-services')
  assert.equal(r.code, 0, r.out)
  assert.equal(r.expected, 4)
})

test("T4 a plugin factory can name its type (PluginOf<typeof host>), as with Rollup's (): Plugin", async () => {
  const r = await typecheck('t4-authoring')
  assert.equal(r.code, 0, r.out)
  assert.equal(r.expected, 2)
})

test("T6 taps: (tap) => [...] types each tap handler with the plugin's strict ctx (plugin object, setup and scope fragments); the array form is a type error", async () => {
  const r = await typecheck('t6-strict-taps')
  assert.equal(r.code, 0, r.out)
  assert.equal(r.expected, 7)
})

test('T7 setup() and scope handlers get a SetupCtx, hook handlers a Ctx without resource: resource in a hook handler, or its ctx where a SetupCtx is needed, is a type error', async () => {
  const r = await typecheck('t7-ctx-kinds')
  assert.equal(r.code, 0, r.out)
  assert.equal(r.expected, 4)
})

// The newcomer review found that the commonest mistakes read "parameter of type 'never'". The allowed sets now
// carry a named type, so the message says which declaration is missing.
test('T5 type errors for the commonest mistakes name the missing declaration (NotInPublishes, NotInDeps, KeyedTaps)', async () => {
  const dir = await scratchDir()
  const file = join(dir, 'messages.ts')
  await writeFile(
    file,
    [
      `import { defineHost, hook, service } from '@excitedjs/dreamux-kernel'`,
      `const host = defineHost({ run: hook.waterfall<string>('run'), cmd: hook.first<[string], string>('cmd', { keyed: true }) })`,
      `const pub = hook.waterfall<string>('other/pub')`,
      `const kv = service<{ get(): string }>('kv', { get: true })`,
      `host.plugin({ name: 'a', version: '1', run: async (s, ctx) => ctx.call(pub, s) })`,
      `host.plugin({ name: 'b', version: '1', run: (s, ctx) => s + ctx.use(kv).get() })`,
      `host.plugin({ name: 'c', version: '1', cmd: () => 'x' })`,
    ].join('\n'),
  )
  try {
    const { out } = await tscOn([file], dir)
    // TypeScript 7 no longer heads these with "not assignable to parameter of type …"; the line naming the missing
    // property and the type that requires it is in the output of both 5.9 and 7.
    assert.match(
      out,
      /ctx\.call accepts only the hooks listed in this plugin\\?'s publishes'+ is missing in type .* but required in type 'NotInPublishes'/,
    )
    assert.match(
      out,
      /ctx\.use accepts only the services listed in this plugin\\?'s deps or optional'+ is missing in type .* but required in type 'NotInDeps'/,
    )
    assert.match(out, /not assignable to type 'KeyedTaps</)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('P1-P11 judge type probes: every hole the correctness judge tried is a type error (P5 structural twin documented)', async () => {
  const r = await typecheck('p-judge')
  assert.equal(r.code, 0, r.out)
  assert.equal(r.expected, 11)
})

// Since issue 18 both mistakes below are type errors (T6); plain JS or a cast still gets past tsc, and the runtime refuses.
test("P6-runtime a tap handler's ctx is also checked at runtime: undeclared service UNDECLARED, unowned call NOT_OWNER", async () => {
  const { createKernel, defineHost, hook, service } = await import('@excitedjs/dreamux-kernel')
  const run = hook.waterfall<string>('run')
  const host = defineHost({ run })
  const pub = hook.waterfall<string>('owner/pub')
  const kv = service<{ get(): string }>('kv', { get: true })
  const errors: unknown[] = []
  const k = createKernel(host, { onError: (e) => void errors.push(e) })
  await k.use([
    host.plugin({ name: 'owner', version: '1', publishes: [pub], run: (s, ctx) => ctx.call(pub, s) }),
    host.plugin({
      name: 'sneaky',
      version: '1',
      taps: (tap) => [
        tap(pub, async (s, ctx) => {
          // @ts-expect-error kv is not in deps
          ctx.use(kv)
          return s
        }),
      ],
    }),
  ])
  await assert.rejects(
    k.root.call(run, 'x'),
    (e: any) => e.culprit.plugin === 'sneaky' && e.cause.cause.code === 'UNDECLARED',
  )
  await k.remove('sneaky')
  await k.use(
    host.plugin({
      name: 'thief',
      version: '1',
      taps: (tap) => [
        tap(pub, async (s, ctx) => {
          // @ts-expect-error thief does not publish owner/pub
          await ctx.call(pub, s)
          return s
        }),
      ],
    }),
  )
  await assert.rejects(k.root.call(run, 'x'), (e: any) => e.culprit.plugin === 'thief' && e.cause.code === 'NOT_OWNER')
})
