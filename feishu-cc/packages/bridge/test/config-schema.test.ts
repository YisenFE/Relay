// The configuration's validation as a pure function (ticket 27, "在哪里测"): a table of texts and what each parses to.
// feishu.app_id is required (M5 ticket 23), so each text that is not about it ends with the `feishu` section, after its
// own lines, which keep their numbers.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  type Config,
  defaults,
  type Parsed,
  parseConfig,
  placeText,
  pluginEnabled,
  problemText,
  SECTIONS,
} from '../src/host/config-schema.ts'
import { APP_ID, defaultConfig, FEISHU_SECTION } from './helpers.ts'

function valid(text: string): { config: Config; unknown: Extract<Parsed, { ok: true }>['unknown'] } {
  const parsed = parseConfig(text)
  assert.ok(parsed.ok, `${JSON.stringify(text)} validates: ${JSON.stringify(parsed)}`)
  return parsed
}

/** The problems of an invalid text, as the status shows them. */
function problems(text: string): string[] {
  const parsed = parseConfig(text)
  assert.ok(!parsed.ok, `${JSON.stringify(text)} does not validate`)
  return parsed.problems.map(problemText)
}

test('what is not written takes its default; plugins not named are on', () => {
  const { config, unknown } = valid(`takeover:\n  default_new: true\n${FEISHU_SECTION}`)
  assert.deepEqual(config, { ...defaultConfig(), takeover: { default_new: true } })
  assert.deepEqual(unknown, [])
  assert.equal(
    valid(`log:\n  include_content: true\n${FEISHU_SECTION}`).config.takeover.default_new,
    false,
    'spec §16.2',
  )
  assert.deepEqual(defaults().claude.config_dirs, ['~/.claude'])
  assert.deepEqual(defaults().security.allowlist, [])
  assert.equal(pluginEnabled(config, 'watch'), true)
})

test('a required key has no default: the defaults have no feishu.app_id, nor its section, which has no other key', () => {
  assert.equal(Object.hasOwn(defaults(), 'feishu'), false)
  assert.deepEqual(valid(FEISHU_SECTION).config, { ...defaults(), feishu: { app_id: APP_ID } })
})

test('the sections are the keys of a parsed configuration, feishu among them', () => {
  assert.deepEqual(Object.keys(valid(FEISHU_SECTION).config).toSorted(), SECTIONS.toSorted())
  assert.deepEqual(SECTIONS, [
    'security',
    'takeover',
    'plugins',
    'log',
    'claude',
    'display',
    'reminder',
    'new_session',
    'power',
    'feishu',
  ])
})

test('every section is read as written', () => {
  const text = [
    '# comment',
    'security:',
    '  allowlist: [ou_1, ou_2]',
    '  dirs: [~/work, /srv]',
    'takeover:',
    '  default_new: true',
    'plugins:',
    '  watch: false',
    '  render: true',
    'log:',
    '  include_content: true',
    'claude:',
    '  config_dirs:',
    '    - ~/.claude-ng2',
    '    - ~/.claude',
    'display:',
    '  granularity: verbose',
    '  stream_interval: 0.8s',
    '  fold_tools_after: 3',
    'reminder:',
    '  reply_notice: false',
    '  threshold: 1h',
    '  per_session:',
    '    0c4e: off',
    '    ~/work: 45m',
    '  count_mode: since_last_activity',
    '  repeat_every: 10m',
    '  max_times: 1',
    '  exclude_dirs: [~/tmp]',
    '  remind_taken_over: false',
    'new_session:',
    '  dirs: [~/work, /srv/app]',
    'power:',
    '  prevent_idle_sleep: false',
    '  scope: always',
    'feishu:',
    '  app_id: cli_0123456789abcdef',
    '',
  ].join('\n')
  const { config } = valid(text)
  assert.deepEqual(config, {
    security: { allowlist: ['ou_1', 'ou_2'], dirs: ['~/work', '/srv'] },
    takeover: { default_new: true },
    plugins: { watch: false, render: true },
    log: { include_content: true },
    claude: { config_dirs: ['~/.claude-ng2', '~/.claude'] },
    display: { granularity: 'verbose', stream_interval: 800, fold_tools_after: 3 },
    reminder: {
      reply_notice: false,
      threshold: 3_600_000,
      per_session: { '0c4e': 'off', '~/work': 2_700_000 },
      count_mode: 'since_last_activity',
      repeat_every: 600_000,
      max_times: 1,
      exclude_dirs: ['~/tmp'],
      remind_taken_over: false,
    },
    new_session: { dirs: ['~/work', '/srv/app'] },
    power: { prevent_idle_sleep: false, scope: 'always' },
    feishu: { app_id: 'cli_0123456789abcdef' },
  })
  assert.equal(pluginEnabled(config, 'watch'), false)
  assert.equal(pluginEnabled(config, 'render'), true)
  assert.equal(pluginEnabled(config, 'inbound'), true)
})

test('a display setting written wrong names its path and what it should be', () => {
  const wrong = `display:\n  granularity: all\n  stream_interval: 4\n  fold_tools_after: -1\n${FEISHU_SECTION}`
  assert.deepEqual(problems(wrong), [
    'display.granularity（第 2 行）：应是 summary、text_only、verbose 之一',
    'display.stream_interval（第 3 行）：应是带单位的时长，比如 0.4s、400ms、30m、1h',
    'display.fold_tools_after（第 4 行）：应是不小于 0 的整数',
  ])
})

test('a reminder threshold written wrong names its path and what it should be', () => {
  const wrong = `reminder:\n  threshold: 30\n  per_session:\n    s1: never\n${FEISHU_SECTION}`
  assert.deepEqual(problems(wrong), [
    'reminder.threshold（第 2 行）：应是带单位的时长，比如 0.4s、400ms、30m、1h',
    'reminder.per_session.s1（第 4 行）：应是时长（如 30m、1h）或 off',
  ])
  assert.deepEqual(problems(`reminder:\n  per_session: [s1]\n${FEISHU_SECTION}`), [
    'reminder.per_session（第 2 行）：应是会话 ID 或目录到时长的映射',
  ])
})

test('claude.command is a list of at least one string, kept as written, one item or several; not written, the configuration has none, not even its default', () => {
  const command = (lines: string): unknown => valid(`claude:\n${lines}${FEISHU_SECTION}`).config.claude
  assert.deepEqual(command('  command: [claude]\n'), { config_dirs: ['~/.claude'], command: ['claude'] })
  assert.deepEqual(
    command(`  command:\n    - /bin/zsh\n    - -i\n    - -l\n    - -c\n    - 'claude "$@"'\n    - claude\n`),
    { config_dirs: ['~/.claude'], command: ['/bin/zsh', '-i', '-l', '-c', 'claude "$@"', 'claude'] },
    'every item as is, none split',
  )
  for (const text of [
    FEISHU_SECTION,
    `claude:\n  config_dirs: [~/.claude]\n${FEISHU_SECTION}`,
    `claude:\n  command:\n${FEISHU_SECTION}`,
  ])
    assert.equal(Object.hasOwn(valid(text).config.claude, 'command'), false, text)
  assert.equal(Object.hasOwn(defaults().claude, 'command'), false, 'the default is made at run time, by the adapter')
})

test('an empty value counts as not written, for a section, a field and a plugin', () => {
  const text = `security:\nplugins:\n  watch:\nlog:\n  include_content: ~\n${FEISHU_SECTION}`
  assert.deepEqual(valid(text).config, defaultConfig())
})

test('an empty document fails and is not filled with defaults', () => {
  for (const text of ['', '\n', '# only a comment\n', '---\n', '{}\n'])
    assert.deepEqual(problems(text), ['配置文件是空的，没有任何键'], JSON.stringify(text))
})

test('a document that is not a mapping fails, with its line', () => {
  assert.deepEqual(problems('\n- a\n- b\n'), ['第 2 行：顶层应是键值映射'])
  assert.deepEqual(problems('just text\n'), ['第 1 行：顶层应是键值映射'])
})

test('a type error names the path and the line', () => {
  const cases: [string, string[]][] = [
    ['takeover:\n  default_new: yes\n', ['takeover.default_new（第 2 行）：应是 true 或 false']],
    ['takeover:\n  default_new: 1\n', ['takeover.default_new（第 2 行）：应是 true 或 false']],
    ['log:\n  include_content: "true"\n', ['log.include_content（第 2 行）：应是 true 或 false']],
    ['security: []\n', ['security（第 1 行）：应是键值映射']],
    ['takeover: true\n', ['takeover（第 1 行）：应是键值映射']],
    ['security:\n  allowlist: ou_1\n', ['security.allowlist（第 2 行）：应是字符串列表']],
    ['security:\n  allowlist:\n    - ou_1\n    - 2\n', ['security.allowlist[1]（第 4 行）：应是不为空的字符串']],
    ['security:\n  allowlist: [ou_1, ""]\n', ['security.allowlist[1]（第 2 行）：应是不为空的字符串']],
    ['security:\n  allowlist: [[a]]\n', ['security.allowlist[0]（第 2 行）：应是不为空的字符串']],
    ['claude:\n  config_dirs: []\n', ['claude.config_dirs（第 2 行）：至少要有 1 项']],
    ['claude:\n  command: []\n', ['claude.command（第 2 行）：至少要有 1 项']],
    ['claude:\n  command: claude\n', ['claude.command（第 2 行）：应是字符串列表']],
    ['claude:\n  command: [claude, 2]\n', ['claude.command[1]（第 2 行）：应是不为空的字符串']],
    ['claude:\n  command: [[claude]]\n', ['claude.command[0]（第 2 行）：应是不为空的字符串']],
    ['plugins: [watch]\n', ['plugins（第 1 行）：应是插件名到 true 或 false 的映射']],
    ['plugins:\n  watch: off\n', ['plugins.watch（第 2 行）：应是 true 或 false']],
    ['x: &on true\ntakeover:\n  default_new: *on\n', ['takeover.default_new（第 3 行）：应是 true 或 false']],
  ]
  for (const [text, expected] of cases) assert.deepEqual(problems(`${text}${FEISHU_SECTION}`), expected, text)
})

test('every problem is reported, not only the first', () => {
  assert.deepEqual(problems(`takeover:\n  default_new: 1\nlog:\n  include_content: 2\n${FEISHU_SECTION}`), [
    'takeover.default_new（第 2 行）：应是 true 或 false',
    'log.include_content（第 4 行）：应是 true 或 false',
  ])
})

test('YAML that does not parse fails with its line', () => {
  assert.deepEqual(problems('takeover:\n  default_new: a: b\nlog: {}\n'), [
    '第 2 行：YAML 写法有误：Nested mappings are not allowed in compact mappings',
  ])
  assert.deepEqual(problems('log: 1\nlog: 2\n'), ['第 2 行：YAML 写法有误：Map keys must be unique'])
  assert.match(
    problems('log: {}\n---\nlog: {}\n').join(),
    /^第 2 行：YAML 写法有误：Source contains multiple documents/,
  )
})

test('unknown keys are picked out with their place and content, and the rest takes effect', () => {
  const text = [
    'takeover:',
    '  default_new: true',
    '  defualt_new: false',
    'extra:',
    '  granularity: verbose',
    'claude:',
    '  binary: [claude]',
    '',
  ].join('\n')
  const { config, unknown } = valid(`${text}${FEISHU_SECTION}`)
  assert.deepEqual(config, { ...defaultConfig(), takeover: { default_new: true } })
  assert.deepEqual(unknown, [
    { path: 'takeover.defualt_new', line: 3, value: 'false' },
    { path: 'extra', line: 4, value: '{"granularity":"verbose"}' },
    { path: 'claude.binary', line: 7, value: '["claude"]' },
  ])
  assert.deepEqual(unknown.map(placeText), [
    'takeover.defualt_new（第 3 行）',
    'extra（第 4 行）',
    'claude.binary（第 7 行）',
  ])
})

test('an unknown key with an empty value is still unknown, with null as its content', () => {
  assert.deepEqual(valid(`takeover:\nextra:\n${FEISHU_SECTION}`).unknown, [{ path: 'extra', line: 2, value: 'null' }])
})

test('a file of nothing but unknown keys and feishu.app_id validates and takes the defaults', () => {
  const { config, unknown } = valid(`extra:\n  granularity: verbose\nwatch:\n  enabled: false\n${FEISHU_SECTION}`)
  assert.deepEqual(config, defaultConfig())
  assert.deepEqual(
    unknown.map((key) => key.path),
    ['extra', 'watch'],
  )
})

test('an unknown key under a section that has a type error is still reported only once the file validates', () => {
  assert.deepEqual(problems(`takeover:\n  default_new: 1\n  other: 2\n${FEISHU_SECTION}`), [
    'takeover.default_new（第 2 行）：应是 true 或 false',
  ])
})

test('without feishu.app_id the file does not validate: the problem is at the feishu key, or names the path alone', () => {
  const missing = '没有写，这一项必填'
  assert.deepEqual(problems('takeover:\n  default_new: true\n'), [`feishu.app_id：${missing}`], 'no feishu section')
  assert.deepEqual(problems('takeover:\n  default_new: true\nfeishu:\n'), [`feishu.app_id（第 3 行）：${missing}`])
  assert.deepEqual(problems('feishu:\n  app_id:\n'), [`feishu.app_id（第 1 行）：${missing}`], 'an empty value')
  assert.deepEqual(problems('log: {}\nfeishu:\n  appid: cli_0000000000000000\n'), [
    `feishu.app_id（第 2 行）：${missing}`,
  ])
  assert.deepEqual(problems('feishu: cli_0000000000000000\n'), [
    'feishu（第 1 行）：应是键值映射',
    `feishu.app_id（第 1 行）：${missing}`,
  ])
})

test('feishu.app_id is required with the plugin turned off as well', () => {
  assert.deepEqual(problems('plugins:\n  feishu: false\n'), ['feishu.app_id：没有写，这一项必填'])
  const { config } = valid(`plugins:\n  feishu: false\n${FEISHU_SECTION}`)
  assert.equal(pluginEnabled(config, 'feishu'), false)
  assert.equal(config.feishu.app_id, APP_ID)
})

test('feishu.app_id is cli_ and 16 hex digits; anything else does not validate, the problem at its line', () => {
  for (const id of ['cli_0123456789abcdef', 'cli_ABCDEF0123456789', 'cli_aBcDeF0123456789'])
    assert.equal(valid(`feishu:\n  app_id: ${id}\n`).config.feishu.app_id, id)
  assert.equal(valid('feishu:\n  app_id: "cli_0000000000000000"\n').config.feishu.app_id, APP_ID, 'quoted')
  const wrong = 'feishu.app_id（第 2 行）：应是 cli_ 加 16 位十六进制'
  const cases = [
    'abc_0123456789abcdef',
    'cli0123456789abcdef0',
    'cli_0123456789abcde',
    'cli_0123456789abcdef0',
    'cli_0123456789abcdeg',
    ' "cli_0123456789abcdef "',
    'xcli_0123456789abcdef',
    '1234',
    'true',
    '[cli_0123456789abcdef]',
    '{ id: cli_0123456789abcdef }',
  ]
  for (const id of cases)
    assert.deepEqual(problems(`log: {}\nfeishu:\n  app_id: ${id}\n`), [wrong.replace('第 2 行', '第 3 行')], id)
  assert.deepEqual(problems('feishu:\n  app_id: cli_0123456789abcdeg\n'), [wrong])
})

test('a place and a problem read as the status shows them', () => {
  assert.equal(placeText({ path: 'a.b', line: 3 }), 'a.b（第 3 行）')
  assert.equal(placeText({ path: 'a.b', line: undefined }), 'a.b')
  assert.equal(placeText({ path: '', line: 4 }), '第 4 行')
  assert.equal(problemText({ path: '', line: undefined, message: '配置文件不在' }), '配置文件不在')
  assert.equal(problemText({ path: 'x', line: undefined, message: 'm' }), 'x：m')
})

test('security.dirs takes whole paths and those from ~, and says so of any other', () => {
  const dirs = (list: string) => parseConfig(`security:\n  dirs: ${list}\nfeishu:\n  app_id: cli_0123456789abcdef\n`)
  const fine = dirs('[/, "~", ~/work, /srv/a]')
  assert.ok(fine.ok)
  assert.deepEqual(fine.config.security.dirs, ['/', '~', '~/work', '/srv/a'])
  for (const wrong of ['[work]', '[~other/x]', '[/a, ./b]']) {
    const parsed = dirs(wrong)
    assert.ok(!parsed.ok, wrong)
    assert.deepEqual(
      parsed.problems.map(({ path, message }) => [path, message]),
      [['security.dirs', '目录要以 / 或 ~/ 开头']],
    )
  }
})
