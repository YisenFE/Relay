// The `new-session` plugin's constructor (spec §15.1): a session opened from Feishu. `/new`, the bot's menu and the
// selector's "新建会话" all show the same form (form.ts); submitted, it goes to the core's `inbound.claimSpawn`, which
// opens the session, makes its topic and sends the first message. What becomes of that message is told on the form's
// card by the `inbound` plugin, as of any message (spec §4.4 "在哪里提示"), until the `takeover` plugin makes that card the
// header card of the session, with the topic under it (spec §8.4).

import {
  type CardAction,
  type CardAnswer,
  type ChatCommand,
  type Clock,
  type FactoryInput,
  host,
  inbound,
  type InboundService,
  type PluginLog,
  sessions,
  type SessionsService,
  type SpawnForm,
} from '../../host/contract.ts'
import manifest from '../../../package.json' with { type: 'json' }
import { argument } from '../../ui/card.ts'
import { type Card, feishu, type FeishuService } from '../feishu/contract.ts'
import {
  ACTIONS,
  asked,
  type Computer,
  directories,
  type Filled,
  filledIn,
  type FormState,
  formCard,
  type Origin,
  originOf,
} from './form.ts'

/** What the plugin is told of the computer: the agent it opens sessions of, and the home directory. */
export interface NewSessionPorts {
  readonly agent: string
  readonly home: string
}

interface Parts extends NewSessionPorts {
  readonly clock: Clock
  readonly log: PluginLog
  readonly dirs: readonly string[]
  /** The person whose chat it is; undefined before the computer is paired. */
  readonly user: string | undefined
  readonly feishu: FeishuService
  readonly inbound: InboundService
  readonly sessions: SessionsService
}

class NewSession {
  private readonly parts: Parts

  constructor(parts: Parts) {
    this.parts = parts
  }

  /** `/new`, what follows it already the first message; or the bot's menu, with nothing. */
  async post(command?: ChatCommand): Promise<true> {
    const { feishu: service, user } = this.parts
    const card = formCard(this.fresh(command === undefined ? undefined : this.origin(command.key)))
    if (user !== undefined) await service.send({ user }, { card })
    return true
  }

  /** The selector's "新建会话": the form in its place, the message that waits there as the first one. */
  open({ value }: CardAction): CardAnswer {
    const origin = this.origin(argument(value, 'key'))
    return origin === undefined || gone(origin) ? CHANGED : { card: formCard(this.fresh(origin)) }
  }

  /**
   * "开始": the form comes back when something is wrong with it. Otherwise the session is being opened, and the card is
   * the first message's from here on: nothing is put in its place here, so that no answer overtakes a notice.
   */
  submit(action: CardAction): CardAnswer {
    const origin = this.origin(argument(action.value, 'key'))
    if (origin !== undefined && gone(origin)) return CHANGED
    const filled = filledIn(action)
    const what = asked(origin, filled, this.computer)
    if ('trouble' in what) return { card: formCard({ ...this.fresh(origin), filled, trouble: what.trouble }) }
    void this.start({ ...what, cardId: action.cardId, path: 'new', agent: this.parts.agent }, origin, filled)
    return { toast: { kind: 'info', text: '正在开新会话' } }
  }

  /** Hands the form to the core; when that fails nothing was started, and the form comes back. */
  private async start(form: SpawnForm, origin: Origin | undefined, filled: Filled): Promise<void> {
    const { inbound: entry, log } = this.parts
    const { cardId, cwd } = form
    try {
      const { outcome } = await entry.claimSpawn(form)
      log.write('info', 'new-session.submitted', { detail: { cardId, cwd, outcome } })
    } catch (error) {
      log.write('error', 'new-session.failed', { error, detail: { cardId, cwd } })
      const trouble = '出错了，新会话没有开成，详情记在电脑的日志里。可以再提交一次。'
      await this.show(cardId, formCard({ ...this.fresh(origin), filled, trouble }))
    }
  }

  private async show(cardId: string, card: Card): Promise<void> {
    try {
      await this.parts.feishu.patch(cardId, card)
    } catch (error) {
      this.parts.log.write('warn', 'new-session.not-shown', { error, detail: { cardId } })
    }
  }

  /** A form nobody filled in yet: the first directory chosen, the words of `origin` written. */
  private fresh(origin: Origin | undefined): FormState {
    const { clock, dirs: configured, home, sessions: known } = this.parts
    const dirs = directories(configured, known.list(), this.computer)
    return { origin, dirs, filled: { dir: dirs[0] ?? '', path: '', text: origin?.text ?? '' }, home, at: clock.now() }
  }

  private get computer(): Computer {
    return { home: this.parts.home, admits: (cwd) => this.parts.sessions.admits(cwd) }
  }

  private origin(key: unknown): Origin | undefined {
    const row = typeof key === 'string' ? this.parts.inbound.get(key) : undefined
    return row === undefined ? undefined : originOf(row)
  }
}

/** Whether the selector's message of `origin` waits no more: it was sent elsewhere, recalled, or expired. */
function gone({ waiting }: Origin): boolean {
  return waiting !== undefined && waiting.state !== 'awaiting_pick'
}

const CHANGED: CardAnswer = { toast: { kind: 'warning', text: '这条消息的状态已经变了' } }

/** The `new-session` plugin, versioned as the bridge is. */
export function createNewSession(
  { config, clock, log }: FactoryInput<'security' | 'new_session'>,
  ports: NewSessionPorts,
) {
  return host.plugin({
    name: 'new-session',
    version: manifest.version,
    deps: [feishu, inbound, sessions],
    setup(ctx) {
      const plugin = new NewSession({
        ...ports,
        clock,
        log,
        dirs: config.new_session.dirs,
        user: config.security.allowlist[0],
        feishu: ctx.use(feishu),
        inbound: ctx.use(inbound),
        sessions: ctx.use(sessions),
      })
      return {
        'command.chat': { '/new': (command) => plugin.post(command) },
        'menu.click': { new_session: () => plugin.post() },
        'card.action': {
          [ACTIONS.open]: (action: CardAction) => plugin.open(action),
          [ACTIONS.submit]: (action: CardAction) => plugin.submit(action),
        },
      }
    },
  })
}
