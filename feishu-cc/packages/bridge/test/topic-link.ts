// The link of a session's topic in the holder's answers (protocol rules 1 and 4), kept as the mod keeps it: the latest
// one goes out with the next poll, so that the poll is held. The tests that are not about the link never see it; the one
// that is sends its requests itself (claude-code-poll.test.ts).

type Body = Readonly<Record<string, unknown>>

export class TopicLinks {
  /** By session. */
  private readonly links = new Map<string, unknown>()

  /** The session got the topic `threadId` of `chatId` with nobody told of it. */
  bound(sessionId: string, chatId: string, threadId: string): void {
    const url = `https://applink.feishu.cn/client/thread/open?open_chat_id=${chatId}&open_thread_id=${threadId}`
    this.links.set(sessionId, url)
  }

  /** `body` as an instance that knows the link would send it to `path`. */
  asked(path: string, body: unknown): unknown {
    const link = this.links.get(path.split('/')[2] ?? '')
    return link === undefined || (body as Body)['role'] !== 'holder' ? body : { topicUrl: link, ...(body as Body) }
  }

  /** `answer` to `body` without the link, which is kept. */
  told(path: string, body: unknown, answer: unknown): unknown {
    if (typeof answer !== 'object' || answer === null || (answer as Body)['kind'] !== 'holder') return answer
    const { topicUrl, ...rest } = answer as Body
    this.links.set(path.split('/')[2] ?? String((body as Body)['sessionId']), topicUrl)
    return rest
  }
}
