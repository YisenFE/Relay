// What a message becomes on its way into its session (spec §11.3): its attachments are downloaded only now, and their
// paths written after its text, where Claude reads them with its own tools; and a prompt written `//name` loses one `/`,
// the way to say something that would otherwise be a slash command. A download that fails throws, which turns the
// message away with "重新发送": a message whose picture is missing is not the one that was sent.

import type { Attachment, Draft, Inbound, InboundContext } from '../../host/contract.ts'
import type { FeishuService } from '../feishu/contract.ts'
import { unsupported } from './contract.ts'

/** What follows attachments sent without a word: left out, Claude guesses at a task and sets to work on it. */
const WORDLESS = '（我只发了附件，还没说要做什么：先看一下内容，用一句话说收到了什么，别做别的，等我下一句。）'

/** The draft of `message` as its session is given it; one no session can be given is left for the veto to refuse. */
export async function rewritten(
  draft: Draft,
  { kind }: InboundContext,
  message: Inbound | undefined,
  feishu: Pick<FeishuService, 'download'>,
): Promise<Draft> {
  const text = kind === 'prompt' && draft.text.startsWith('//') ? draft.text.slice(1) : draft.text
  if (message === undefined || unsupported(message) !== undefined) return { text }
  const files = await Promise.all(
    message.attachments.map(async (attachment) =>
      attached(attachment, await feishu.download(message.key, attachment.key, attachment.kind)),
    ),
  )
  const said = text === '' && files.length > 0 ? [...files, WORDLESS] : [text, ...files]
  return { text: said.filter((line) => line !== '').join('\n') }
}

/** An attachment as its message says it: the path it was saved at, and the name the person knows it by, if any. */
export function attached({ name }: Attachment, path: string): string {
  return name === null ? `（附件：${path}）` : `（附件 ${name}：${path}）`
}
