// npm run lockfile:public: point every tarball URL in package-lock.json at the public npm registry. The lockfile step
// of npm run check fails until this has been run after an install through a mirror.
import { readFileSync, writeFileSync } from 'node:fs'
import { rewriteLockfile, rewriteMessage } from '../lockfile.ts'

const path = new URL('../../../package-lock.json', import.meta.url)
const text = readFileSync(path, 'utf8')
const rewritten = rewriteLockfile(text)
writeFileSync(path, rewritten)
console.log(rewriteMessage(text, rewritten))
