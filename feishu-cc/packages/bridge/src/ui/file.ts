// A long text sent to Feishu as a file, for what no card holds.

import { randomUUID } from 'node:crypto'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Content, FeishuService } from '../plugins/feishu/contract.ts'

/** `text` as a Markdown file named `name`, uploaded; it is written under `cacheDir` only while it is. */
export async function textFile(feishu: FeishuService, cacheDir: string, name: string, text: string): Promise<Content> {
  const dir = join(cacheDir, 'files', randomUUID())
  await mkdir(dir, { recursive: true })
  try {
    const path = join(dir, `${name}.md`)
    await writeFile(path, text)
    return { file: await feishu.upload(path, 'file') }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
