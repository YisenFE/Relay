// Toy host A: a mini bundler over an in-memory file map. Unrelated to chat on purpose.
import { defined } from '../../defined.ts'
import { createKernel, defineHost, hook, scope, type Kernel, type KernelOptions } from '@excitedjs/dreamux-kernel'

export interface ModuleInfo {
  id: string
  code: string
  imports: string[]
}
export interface Asset {
  fileName: string
  source: string
}
export interface Output {
  modules: ModuleInfo[]
  assets: Asset[]
}
export interface BuildInfo {
  entry: string
  files: Readonly<Record<string, string>>
  /**
   * A host operation bound to this build (Rollup's `this.resolve`): runs the resolveId hook for this build. Plugins
   * never call host hooks (K2); the host exposes the operation in the scope's data and makes the call itself.
   */
  resolve(source: string, importer?: string): Promise<string | undefined>
}

/** One scope per build: per-build state lives in plugins' `build` fragments and dies with the build. */
export const build = scope<BuildInfo>('build')

export const bundler = defineHost({
  resolveId: hook.first<[source: string, importer: string | undefined], string>('resolveId'),
  load: hook.first<[id: string], string>('load'),
  transform: hook.waterfall<string, [id: string]>('transform'),
  assets: hook.collect<[modules: readonly ModuleInfo[]], Asset>('assets'),
  done: hook.notify<[output: Output]>('done'),
  build,
})

export type BundlerKernel = Kernel<typeof bundler.members>
export const createBundler = (o?: KernelOptions): BundlerKernel => createKernel(bundler, o)

const IMPORT = /import\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g

function resolveInFiles(source: string, importer: string | undefined): string {
  if (!source.startsWith('.')) return source
  const base = importer ? importer.split('/').slice(0, -1) : []
  for (const seg of source.split('/')) {
    if (seg === '..') base.pop()
    else if (seg !== '.') base.push(seg)
  }
  return base.join('/')
}

/** The host's fixed pipeline. Plugins only ever see the hooks above. */
export async function bundle(kernel: BundlerKernel, files: Record<string, string>, entry: string): Promise<Output> {
  const info: BuildInfo = { entry, files, resolve: (source, importer) => s.call(bundler.resolveId, source, importer) }
  const s = await kernel.root.open(build, info)
  try {
    const modules: ModuleInfo[] = []
    const seen = new Set<string>()
    const queue: [string, string | undefined][] = [[entry, undefined]]
    while (queue.length) {
      const [source, importer] = queue.shift()!
      const id = (await s.call(bundler.resolveId, source, importer)) ?? resolveInFiles(source, importer)
      if (seen.has(id)) continue
      seen.add(id)
      const raw = (await s.call(bundler.load, id)) ?? files[id]
      if (raw === undefined) throw new Error(`cannot load ${id}${importer ? ` (imported by ${importer})` : ''}`)
      const code = await s.call(bundler.transform, raw, id)
      const imports = [...code.matchAll(IMPORT)].map((m) => defined(m[1]))
      modules.push({ id, code, imports })
      for (const i of imports) queue.push([i, id])
    }
    const out: Output = { modules, assets: await s.call(bundler.assets, modules) }
    await s.call(bundler.done, out)
    return out
  } finally {
    await s.close()
  }
}
