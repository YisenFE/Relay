// The settings card (spec §15.2): the settings a person changes now and then, each with what it is set to and a button
// for each choice. Pure functions of the configuration. A setting is a row of SETTINGS, and nothing else.

import type { Config } from '../../host/config-schema.ts'
import { button, card, divider, type Element, markdown, note, row } from '../../ui/card.ts'
import type { Card } from '../feishu/contract.ts'

/** The action of a choice's button. */
export const SET = 'settings.set'

/** What a setting is set to, as config.yaml has it. */
export type Value = string | boolean

/** One thing a setting can be: what the person reads, and the value as config.yaml has it. */
interface Choice {
  readonly label: string
  readonly value: Value
}

export interface Setting {
  /** Its key in config.yaml, dotted; it names the setting in a button's value too. */
  readonly key: string
  readonly title: string
  readonly about: string
  readonly choices: readonly Choice[]
  /** What `config` sets it to, as one of `choices` has it. */
  readonly read: (config: Config) => Value
}

function onOff(): readonly Choice[] {
  return [
    { label: '开', value: true },
    { label: '关', value: false },
  ]
}

/** A length of time in ms as config.yaml has it: in whole hours when it is some, else in minutes. */
function durationOf(ms: number): string {
  const minutes = Math.round(ms / 60_000)
  return minutes % 60 === 0 ? `${String(minutes / 60)}h` : `${String(minutes)}m`
}

function awayAfter({ reminder: { away_after: after } }: Config): Value {
  return after === 'off' ? after : durationOf(after)
}

export const SETTINGS: readonly Setting[] = [
  {
    key: 'display.granularity',
    title: '显示多少',
    about: '除了 Claude 的回答，要不要显示它做事的过程',
    choices: [
      { label: '显示过程', value: 'summary' },
      { label: '只看回答', value: 'text_only' },
      { label: '过程更详细', value: 'verbose' },
    ],
    read: (config) => config.display.granularity,
  },
  {
    key: 'reminder.reply_notice',
    title: '出错时提醒',
    about: 'Claude 出错停下或拒绝了请求，另发一条短消息，手机会响',
    choices: onOff(),
    read: (config) => config.reminder.reply_notice,
  },
  {
    key: 'reminder.away_after',
    title: '离开电脑多久后叫我',
    about: '到时候有会话停了 5 分钟还没人理，叫号机响一次；锁屏满 1 分钟就算离开',
    choices: [
      { label: '5 分钟', value: '5m' },
      { label: '15 分钟', value: '15m' },
      { label: '30 分钟', value: '30m' },
      { label: '不响', value: 'off' },
    ],
    read: awayAfter,
  },
  {
    key: 'takeover.default_new',
    title: '新会话自动接管',
    about: '在电脑上新开的会话，不用再发 /feishu on',
    choices: onOff(),
    read: (config) => config.takeover.default_new,
  },
]

/**
 * The card, `current` giving what each setting is set to. `at` makes the buttons of each rendering their own, since the
 * core drops the same one pressed twice within 10 seconds (spec §4.4 "去重").
 */
export function settingsCard(current: (setting: Setting) => Value, at: number): Card {
  return card(
    [
      ...SETTINGS.flatMap((setting) => [...shown(setting, current(setting), at), divider()]),
      note('改了几秒内生效，写在电脑上的 config.yaml 里；别的设置在那个文件里改。'),
    ],
    { title: '设置', summary: '设置' },
  )
}

function shown({ key, title, about, choices }: Setting, value: Value, at: number): readonly Element[] {
  const now = choices.find((choice) => choice.value === value)?.label ?? String(value)
  const buttons = choices.map((choice) =>
    button(choice.label, SET, { key, value: choice.value, at }, choice.value === value ? 'primary' : 'default'),
  )
  return [markdown(`**${title}**：${now}`), note(about), row(...buttons)]
}
