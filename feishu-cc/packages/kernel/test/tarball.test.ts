// The kernel as a user gets it: packed (its prepack builds dist/), installed from the tarball into an empty project, and a
// minimal host run there, where the dreamux-source condition does not apply. Named failures the other tests cannot see,
// because they run src/ inside the workspace:
//   • a built file still imports `./runtime.ts`, or `exports` points at a file the tarball lacks;
//   • `exports` points `types` at the wrong declaration file: the code runs, and a TypeScript host fails to compile.
// The type-check test was added after implementation ticket 02's independent review: a mutant showed that clause
// unguarded.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const pkgDir = fileURLToPath(new URL('..', import.meta.url))
const repo = join(pkgDir, '../..')
// Without the npm_* variables of an enclosing `npm test`: npm reads them as settings, and refuses some in an install.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('npm_')))
const run = (cmd: string, args: string[], cwd: string) =>
  promisify(execFile)(cmd, args, { cwd, env, encoding: 'utf8', maxBuffer: 64 << 20 })

const HOST = `
import { createKernel, defineHost, hook } from '@excitedjs/dreamux-kernel'
const host = defineHost({ greet: hook.waterfall('greet') })
const kernel = createKernel(host)
await kernel.use(host.plugin({ name: 'hello', version: '1.0.0', greet: (s) => s + ', world' }))
console.log(JSON.stringify({ out: await kernel.root.call(host.greet, 'hello'), from: import.meta.resolve('@excitedjs/dreamux-kernel') }))
`

// Typed use of the public surface: `s` is a string only if the declarations load, and the expected error is an error
// only if the hook's type survives (untyped declarations would make every line compile).
const TYPED_HOST = `
import { createKernel, defineHost, hook, KernelError } from '@excitedjs/dreamux-kernel'
const host = defineHost({ greet: hook.waterfall<string>('greet') })
const kernel = createKernel(host, { onError: (e: KernelError) => void e.code })
await kernel.use(host.plugin({ name: 'hello', version: '1.0.0', greet: (s) => s.toUpperCase() }))
export const out: string = await kernel.root.call(host.greet, 'hello')
// @ts-expect-error: greet takes a string
await kernel.root.call(host.greet, 42)
`

let tmp: string
let app: string

before(async () => {
  tmp = await mkdtemp(join(tmpdir(), 'kernel-tarball-'))
  const [{ filename }] = JSON.parse((await run('npm', ['pack', '--json', '--pack-destination', tmp], pkgDir)).stdout)
  app = join(tmp, 'app')
  await mkdir(app)
  // No .npmrc of its own (feishu-cc has none to copy): the app installs through the same npm settings the workspace was
  // installed with.
  await writeFile(
    join(app, 'package.json'),
    JSON.stringify({
      name: 'app',
      private: true,
      type: 'module',
      dependencies: { '@excitedjs/dreamux-kernel': `file:../${filename}` },
    }),
  )
  await run('npm', ['install', '--prefer-offline', '--no-audit', '--no-fund'], app)
})

// npm pack's prepack built dist/ inside the package; it goes too. Left there, a workspace that imports the kernel without
// the dreamux-source condition would resolve it to dist/ instead of failing, as the bridge's test of that failure
// expects (it once started the bridge, which hung).
after(() =>
  Promise.all([rm(tmp, { recursive: true, force: true }), rm(join(pkgDir, 'dist'), { recursive: true, force: true })]),
)

test('the packed kernel installs into an empty project and runs a minimal host from dist/', async () => {
  await writeFile(join(app, 'host.mjs'), HOST)
  const { stdout } = await run(process.execPath, ['host.mjs'], app)
  const r = JSON.parse(stdout)
  assert.equal(r.out, 'hello, world')
  assert.match(r.from, /\/node_modules\/@excitedjs\/dreamux-kernel\/dist\/index\.js$/)
})

test('P-types-wrong-file §17.7: the installed package type-checks a TypeScript host that uses createKernel, defineHost and hook', async () => {
  await writeFile(join(app, 'host.ts'), TYPED_HOST)
  // The workspace's TypeScript, and its Node types (the declarations name AbortSignal); the app has neither.
  await writeFile(
    join(app, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        target: 'es2024',
        lib: ['es2024'],
        module: 'nodenext',
        moduleResolution: 'nodenext',
        strict: true,
        noEmit: true,
        types: ['node'],
        typeRoots: [join(repo, 'node_modules/@types')],
      },
      files: ['host.ts'],
    }),
  )
  const tsc = join(dirname(createRequire(import.meta.url).resolve('typescript/package.json')), 'bin/tsc')
  await run(process.execPath, [tsc, '-p', app, '--pretty', 'false'], app).catch(
    (e: { stdout?: string; message: string }) => assert.fail(e.stdout || e.message),
  )
})
