// package-lock.json records where each tarball was downloaded from. Installed through a private mirror, those are
// mirror URLs, which must not be published. npm maps a public registry URL back to whatever registry the installing
// machine is configured for (its `replace-registry-host` default), so the committed lockfile names only the public
// registry and still installs through a mirror.

import { isJsonObject, type JsonObject } from './parse.ts'

const PUBLIC_REGISTRY = 'https://registry.npmjs.org/'
/** `<origin>[/<path prefix>]/<name>/-/<file>.tgz`, the shape of a tarball URL on npm and on registry mirrors. */
const TARBALL = /^https?:\/\/[^/]+(?:\/[^/]+)*?\/((?:@[^/]+\/)?[^/@]+)\/-\/([^/]+\.tgz)$/

interface Entry {
  readonly raw: JsonObject
  /** The tarball URL npm downloads; none for a workspace link, whose `resolved` is a local path. */
  readonly download: string | undefined
}

/** A lockfile checked at the boundary. `whole` and each `raw` keep every field, so a rewrite loses nothing. */
interface Lockfile {
  readonly whole: JsonObject
  readonly packages: Readonly<Record<string, Entry>>
}

/** The same tarball on the public registry: `<registry>/<name>/-/<file>`, where `<name>` may be `@scope/name`. */
export function publicTarballUrl(resolved: string): string {
  if (resolved.startsWith(PUBLIC_REGISTRY)) return resolved
  if (!TARBALL.test(resolved)) throw new Error(`not a registry tarball URL: ${resolved}`)
  return resolved.replace(TARBALL, `${PUBLIC_REGISTRY}$1/-/$2`)
}

/** Every downloaded tarball URL in the lockfile that is not on the public registry. */
export function foreignResolved(text: string): string[] {
  return Object.values(parseLockfile(text).packages).flatMap(({ download }) =>
    download === undefined || download.startsWith(PUBLIC_REGISTRY) ? [] : [download],
  )
}

/** What npm run lockfile:public says it did. */
export function rewriteMessage(before: string, after: string): string {
  return `package-lock.json ${after === before ? 'already named' : 'rewritten to'} the public registry`
}

/** The lockfile with every tarball URL pointed at the public registry, formatted the way npm writes it. */
export function rewriteLockfile(text: string): string {
  const { whole, packages } = parseLockfile(text)
  const rewritten = Object.fromEntries(
    Object.entries(packages).map(([key, { raw, download }]) => [
      key,
      download === undefined ? raw : { ...raw, resolved: publicTarballUrl(download) },
    ]),
  )
  return `${JSON.stringify({ ...whole, packages: rewritten }, null, 2)}\n`
}

function parseLockfile(text: string): Lockfile {
  const whole: unknown = JSON.parse(text)
  if (!isJsonObject(whole)) throw new Error('package-lock.json is not a lockfile object')
  if (whole['lockfileVersion'] !== 3) throw new Error('package-lock.json must be lockfileVersion 3')
  const packages = whole['packages']
  if (!isJsonObject(packages)) throw new Error('package-lock.json has no packages map')
  const entries = Object.entries(packages).map(([key, raw]) => [key, parseEntry(key, raw)] as const)
  return { whole, packages: Object.fromEntries(entries) }
}

function parseEntry(key: string, raw: unknown): Entry {
  const resolved = isJsonObject(raw) ? raw['resolved'] : null
  if (!isJsonObject(raw) || (resolved !== undefined && typeof resolved !== 'string')) {
    throw new Error(`package-lock.json entry ${key} has a malformed resolved field`)
  }
  return { raw, download: raw['link'] === true ? undefined : resolved }
}
