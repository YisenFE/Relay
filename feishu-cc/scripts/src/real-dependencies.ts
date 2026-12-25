// mutator's test command keeps every module at its link path (--preserve-symlinks, gate-config.ts says why), and so
// also a dependency at its path under node_modules. Node strips the types of no file under node_modules
// (ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING), so a sibling workspace, which npm links there and whose exports are
// .ts, would not load. main/real-dependencies.ts registers this as a resolve hook in that command: what resolves under
// node_modules gets its real path, as it does without the flag, while the workspace under test keeps its link paths.

import { fileURLToPath, pathToFileURL } from 'node:url'

/** `url` with a file under node_modules replaced by its real path, query and fragment kept; any other URL as it is. */
export function realDependency(url: string, realpath: (path: string) => string): string {
  const parsed = new URL(url)
  if (parsed.protocol !== 'file:' || !parsed.pathname.includes('/node_modules/')) return url
  const real = pathToFileURL(realpath(fileURLToPath(parsed)))
  real.search = parsed.search
  real.hash = parsed.hash
  return real.href
}
