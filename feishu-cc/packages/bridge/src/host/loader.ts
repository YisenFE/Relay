// The loader (spec §5.2 "加载器"): the plugins are the directories of the plugin roots that hold an index.ts, each named
// as its plugin. The roots are a list: src/plugins/ alone when the bridge runs, fixture directories in tests, by the
// same path; the acceptance runner (spec §19) adds its fixtures. A name with a directory in two roots is the earlier
// root's: the later directory is not loaded, and the driver says which two in a host notice. Each index.ts exports
// `plugin`, a `{ sections, factory }` (src/host/contract.ts, PluginModule). A plugin that cannot be loaded, or whose
// factory does not give an object named as its directory, is not installed, and a host notice says which directory and
// why; the others go on. The names are checked only here, for the plugin roots: the host's own `core` is not loaded
// from them (spec §3.1).

import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { AnyPlugin } from '@excitedjs/dreamux-kernel'
import { messageOf } from '../core/store.ts'
import { type Config, SECTIONS } from './config-schema.ts'
import type { FactoryInput, Section } from './contract.ts'
import { CORE } from './core-plugin.ts'

/** A plugin module as loaded and checked, under its directory's name. */
export interface Loaded {
  readonly name: string
  /** The plugin's index.ts. */
  readonly file: string
  readonly sections: readonly Section[]
  readonly factory: Factory
}

/** A factory as the loader can know it: a function. What it returns is checked when it is called. */
type Factory = (input: FactoryInput) => unknown

/** Why a plugin is not installed, whatever the reason: what to do about it. */
export const FIX_AND_RESTART = '改完代码要重启桥接程序'

/** A plugin directory under a plugin root: the plugin's name, which is the directory's, and the directory. */
export interface PluginDir {
  readonly name: string
  readonly dir: string
}

/** A plugin directory that is not loaded, as an earlier plugin root has one of the same name. */
export interface Shadowed {
  readonly name: string
  /** The directory loaded instead: the earlier root's. */
  readonly used: string
  /** The directory not loaded. */
  readonly ignored: string
}

/** What the plugin roots hold. */
export interface PluginDirs {
  /** One for each name, the first root's that has it: by the order of the roots, and within a root by name. */
  readonly dirs: readonly PluginDir[]
  /** The later directories of a name, in the order found. */
  readonly shadowed: readonly Shadowed[]
}

/**
 * The plugin directories of `roots` (spec §5.2 "加载器"): of each name, the directory in the first root that has one;
 * those of the same name in later roots are shadowed. A root that does not exist holds none; any other error reading a
 * root is thrown.
 */
export function pluginDirs(roots: readonly string[]): PluginDirs {
  const dirs: PluginDir[] = []
  const shadowed: Shadowed[] = []
  for (const root of roots) {
    for (const name of namesIn(root)) {
      const dir = join(root, name)
      const used = dirs.find((plugin) => plugin.name === name)
      if (used === undefined) dirs.push({ name, dir })
      else shadowed.push({ name, used: used.dir, ignored: dir })
    }
  }
  return { dirs, shadowed }
}

/**
 * The names of the directories under `root` that hold an index.ts, sorted; a link to such a directory is one too, as
 * importing its index.ts follows the link. A root that does not exist holds no plugins: the bridge has no built-in
 * plugin before M7. Any other error reading it is thrown.
 */
function namesIn(root: string): string[] {
  if (!existsSync(root)) return []
  return readdirSync(root)
    .filter((name) => existsSync(join(root, name, 'index.ts')))
    .sort()
}

/** Loads the plugin `name` from its directory `dir`; a string says why it cannot be. */
export async function loadPlugin({ name, dir }: PluginDir): Promise<Loaded | string> {
  const file = join(dir, 'index.ts')
  const plugin = name === CORE ? `插件目录 ${CORE} 和宿主自己的能力插件同名` : await importPlugin(file)
  return typeof plugin === 'string' ? plugin : { name, file, ...plugin }
}

/** Imports `file` and checks its `plugin` export; a string says what is wrong. */
async function importPlugin(file: string): Promise<Omit<Loaded, 'name' | 'file'> | string> {
  let module: unknown
  try {
    module = await import(pathToFileURL(file).href)
  } catch (error) {
    return `加载 ${file} 出错：${messageOf(error)}`
  }
  const plugin = typeof module === 'object' && module !== null && 'plugin' in module ? module.plugin : undefined
  return checkPlugin(plugin, file)
}

/** A module's `plugin` export, checked to be a `{ sections, factory }`; a string says what is wrong. */
function checkPlugin(plugin: unknown, file: string): Omit<Loaded, 'name' | 'file'> | string {
  if (typeof plugin !== 'object' || plugin === null) return `${file} 没有导出 plugin`
  const sections = 'sections' in plugin ? plugin.sections : undefined
  const factory = 'factory' in plugin ? plugin.factory : undefined
  if (!isSections(sections)) {
    return `${file} 的 plugin.sections 应是配置段名的列表（${SECTIONS.join('、')}）`
  }
  if (!isFactory(factory)) return `${file} 的 plugin.factory 应是函数`
  return { sections, factory }
}

function isSections(value: unknown): value is readonly Section[] {
  return Array.isArray(value) && value.every(isSection)
}

function isSection(value: unknown): value is Section {
  return SECTIONS.some((section) => section === value)
}

/** All the loader can check of a factory before calling it: that it is a function. */
function isFactory(value: unknown): value is Factory {
  return typeof value === 'function'
}

/**
 * What a factory gives, checked: a plugin object named as its directory, or why not. The kernel checks the rest of it
 * at use(), naming it, so that only the name is checked here (spec §3.4, start order step 5).
 */
export function buildPlugin(plugin: Loaded, input: FactoryInput): AnyPlugin | string {
  let built: unknown
  try {
    built = plugin.factory(input)
  } catch (error) {
    return `插件 ${plugin.name} 的工厂出错：${messageOf(error)}`
  }
  if (!isNamed(built)) return `插件目录 ${plugin.name} 的工厂没有返回带名字和版本的插件对象`
  if (built.name !== plugin.name) return `插件目录 ${plugin.name} 里的插件名是 ${built.name}，和目录名不一致`
  return built
}

function isNamed(value: unknown): value is AnyPlugin {
  if (typeof value !== 'object' || value === null || !('name' in value) || !('version' in value)) return false
  return typeof value.name === 'string' && typeof value.version === 'string'
}

/**
 * The sections of `config` a plugin declared, by section name (spec §5.2 "工厂收到的东西"). `Object.fromEntries`
 * loses the keys' type; every section in `sections` is copied, so the object is the Pick its type says.
 */
export function sliceConfig<S extends Section>(config: Config, sections: readonly S[]): Pick<Config, S> {
  return Object.fromEntries(sections.map((section) => [section, config[section]])) as Pick<Config, S>
}
