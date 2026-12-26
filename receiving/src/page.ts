// Draws the page. Pure: a batch and what was answered so far in, HTML out.
import { type Answers, type Batch, type Evidence, type Item, picturesOf } from './batch.ts'

const escape = (text: string): string =>
  text.replace(/[&<>"']/g, sign => `&#${sign.charCodeAt(0)};`)

/** Where the page finds a picture: its place among all of them, so that no path of this machine is in an address. */
export function pictureNames(batch: Batch): ReadonlyMap<string, string> {
  return new Map([...new Set(batch.items.flatMap(picturesOf))].map((picture, at) => [picture, `picture/${at}`]))
}

export function pageOf(batch: Batch, answers: Answers, nonce: string): string {
  const names = pictureNames(batch)
  const close = batch.items.filter(item => item.closely !== undefined)
  const rest = batch.items.filter(item => item.closely === undefined)
  const section = (title: string, items: readonly Item[]): string =>
    items.length === 0 ? '' : `<section><h2>${title}</h2>${items.map(item => itemOf(item, names)).join('')}</section>`
  const known = JSON.stringify({ answers, items: batch.items.map(({ n }) => n) }).replaceAll('<', '\\u003c')
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>收件页 ${escape(batch.title)}</title><style nonce="${nonce}">${STYLE}</style></head>
<body><main>
<header><h1>${escape(batch.title)}</h1><p>${escape(batch.how)}</p></header>
${section(`先看这 ${close.length} 条`, close)}
${section(close.length === 0 ? `${rest.length} 条` : `另外 ${rest.length} 条，扫一眼`, rest)}
</main>
<div class="bar"><p id="note"></p><button type="button" class="go" id="take"></button></div>
<dialog id="large" aria-label="放大的图"><img alt=""></dialog>
<script type="application/json" id="known">${known}</script>
<script nonce="${nonce}">${SCRIPT}</script>
</body></html>`
}

function itemOf(item: Item, names: ReadonlyMap<string, string>): string {
  const { n, said, now, closely, before, after, how, untried, choices, needs } = item
  const sides = [side('改之前', before, names), side('改之后', after, names)].join('')
  const facts = [how === undefined ? '' : `图怎么来的：${how}`, untried === undefined ? '' : `没试过：${untried}`]
  return `<article data-n="${n}">
<h3><i>${n}</i><span>${escape(said)}</span></h3>
<div class="in"><p>${escape(now)}</p>${closely === undefined ? '' : `<p class="why">${escape(closely)}</p>`}
${sides === '' ? '' : `<div class="sides">${sides}</div>`}
${choices === undefined ? '' : choicesOf(choices, names)}
${facts.filter(fact => fact !== '').map(fact => `<p class="fact">${escape(fact)}</p>`).join('')}
${needs === undefined ? '' : `<label class="needs">${escape(needs)}<input type="text" data-given></label>`}
<div class="act"></div></div></article>`
}

function side(title: string, evidence: Evidence | undefined, names: ReadonlyMap<string, string>): string {
  if (evidence === undefined) return ''
  const pictures = (evidence.pictures ?? []).map(picture => pictureOf(picture, title, names)).join('')
  const terminal = evidence.terminal === undefined ? '' : `<pre>${escape(evidence.terminal)}</pre>`
  return `<figure><figcaption>${title}</figcaption>${pictures}${terminal}</figure>`
}

function pictureOf(picture: string, title: string, names: ReadonlyMap<string, string>): string {
  return `<button type="button" class="picture" aria-label="放大看${title}"><img src="${names.get(picture) ?? ''}" alt="${title}的截图"></button>`
}

function choicesOf(choices: NonNullable<Item['choices']>, names: ReadonlyMap<string, string>): string {
  const all = choices.map(({ name, picture }, at) =>
    `<div class="choice" data-choice="${at}"><button type="button" class="pick" aria-pressed="false">${escape(name)}</button>${pictureOf(picture, escape(name), names)}</div>`)
  return `<div class="choices">${all.join('')}</div>`
}

const STYLE = `
:root{color-scheme:light;--paper:#e8edf3;--sheet:#fff;--ink:#15223a;--mute:#56657d;--line:#c5cfdc;--you:#ffc93c;--you-ink:#3b2b00;--bad:#b23a2a;--ok:#1c7658}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.7 -apple-system,"PingFang SC","Hiragino Sans GB",sans-serif;-webkit-font-smoothing:antialiased}
button,input{font:inherit;color:inherit}button{cursor:pointer}
:focus-visible{outline:3px solid #3f7bff;outline-offset:2px}
p,h1,h2,h3,figure{margin:0}
main{max-width:980px;margin:0 auto;padding:44px 24px 120px}
h1{font-size:30px;line-height:1.3}
header p{color:var(--mute);margin-top:10px;max-width:46em}
section{margin-top:36px}
h2{font-size:19px;margin-bottom:12px}
article{position:relative;background:var(--sheet);border-radius:8px;padding:20px 24px;margin-bottom:12px}
article.back{box-shadow:inset 5px 0 0 var(--bad)}
h3{font-size:17px;line-height:1.55;display:flex;gap:12px;padding-right:84px}
h3 i{font-style:normal;font-weight:400;color:var(--mute);min-width:1.5em}
.in{padding:4px 0 0 calc(1.5em + 14px)}
.in>*+*{margin-top:8px}
.why{border-left:4px solid var(--you);padding-left:10px}
.fact{color:var(--mute);font-size:14px}
.sides,.choices{display:grid;grid-template-columns:1fr 1fr;gap:18px;align-items:start;margin-top:14px}
figcaption{font-size:14px;color:var(--mute);margin-bottom:6px}
figure:last-child:not(:first-child) figcaption{color:var(--ok);font-weight:600}
.picture{display:block;border:0;background:none;padding:0;max-width:100%;cursor:zoom-in}
.picture+.picture{margin-top:10px}
.picture img{display:block;max-width:min(100%,390px);border:1px solid var(--line);border-radius:6px}
pre{margin:0;background:#151b27;color:#d9e0ec;border-radius:6px;padding:12px 14px;font:13px/1.7 ui-monospace,"SF Mono",Menlo,monospace;white-space:pre-wrap}
.act{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:14px}
.act.idle{position:absolute;top:16px;right:20px;margin:0}
.act input,.needs input{flex:1 1 260px;min-width:0;border:1px solid #9fadc0;border-radius:6px;padding:6px 11px;background:#fff}
.needs{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.plain,.pick,.send{border:1px solid #9fadc0;background:#fff;border-radius:6px;padding:5px 14px;font-size:15px}
.plain:hover,.pick:hover{border-color:var(--ink)}
.send{background:var(--ink);border-color:var(--ink);color:#fff}
.quiet{border:0;background:none;padding:5px 4px;color:#1d55c4;font-size:15px}
.pick{margin-bottom:8px}.pick[aria-pressed=true]{background:var(--ink);border-color:var(--ink);color:#fff}
.said{color:var(--bad);font-weight:600;overflow-wrap:anywhere}
.bar{position:fixed;left:0;right:0;bottom:0;background:var(--sheet);border-top:1px solid var(--line);padding:13px 24px;display:flex;justify-content:center;gap:10px 24px;align-items:center;flex-wrap:wrap}
.bar p{color:var(--mute);font-size:15px;flex:0 1 620px}
.bar .lost{color:var(--bad)}
.go{background:var(--you);color:var(--you-ink);border:0;border-radius:8px;padding:10px 24px;font-weight:600;font-size:17px}
dialog{border:0;padding:0;background:none;max-width:96vw;max-height:94vh}
dialog img{display:block;max-width:96vw;max-height:94vh;border-radius:8px;cursor:zoom-out}
dialog::backdrop{background:#0c182fcc}
.done{max-width:34em;margin:18vh auto 0;padding:0 24px}.done p{margin-top:14px;font-size:18px}
textarea{width:100%;height:9em;margin-top:12px;font:14px/1.6 ui-monospace,Menlo,monospace;border:1px solid #9fadc0;border-radius:6px;padding:10px}
@media (max-width:720px){main{padding:28px 14px 150px}article{padding:16px}.in{padding-left:0}.sides,.choices{grid-template-columns:1fr}.bar{padding:12px 14px}}
`

// Plain JavaScript of the browser. No backslashes and no template strings in it: it stands in one.
const SCRIPT = `
const { answers, items } = JSON.parse(document.getElementById('known').textContent)
const state = { returned: { ...answers.returned }, picked: { ...answers.picked }, given: { ...answers.given }, lookedMs: answers.lookedMs }
const make = (tag, name, text) => { const e = document.createElement(tag); if (name) e.className = name; if (text) e.textContent = text; if (tag === 'button') e.type = 'button'; return e }
const note = document.getElementById('note'), take = document.getElementById('take')
const articles = [...document.querySelectorAll('article')]

async function send(way) {
  const reply = await fetch(way, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(state) })
  if (!reply.ok) throw new Error(String(reply.status))
}
let sending = Promise.resolve()
function save() { count(); sending = sending.then(() => send('save')).catch(lost) }

function inWords() {
  const back = Object.entries(state.returned).map(([n, why]) => '第 ' + n + ' 条不对：' + why)
  const given = Object.entries(state.given).map(([n, what]) => '第 ' + n + ' 条填：' + what)
  const picked = Object.entries(state.picked).map(([n, at]) => '第 ' + n + ' 条选第 ' + (at + 1) + ' 个')
  return ['其余都收下。', ...back, ...picked, ...given].join(String.fromCharCode(10))
}
function lost() {
  if (document.querySelector('textarea')) return
  const all = make('textarea'); all.readOnly = true; all.value = inWords(); all.setAttribute('aria-label', '你写的')
  note.className = 'lost'
  note.replaceChildren('没送到，开这一页的会话已经关了。你写的在下面，复制给接手的会话就行。', all)
  take.hidden = true
}

function count() {
  const back = Object.keys(state.returned).length, left = items.length - back
  take.textContent = back === 0 ? '收下 ' + left + ' 条' : left === 0 ? '退回 ' + back + ' 条' : '收下 ' + left + ' 条，退回 ' + back + ' 条'
  note.textContent = back === 0 ? '没细看也能收：以后用着不对，告诉那个会话是第几条，就重开。' : '退回的一起重做，好了只把这几条再给你看。'
}

function draw(article, asking) {
  const n = article.dataset.n, act = article.querySelector('.act'), why = state.returned[n]
  article.classList.toggle('back', why !== undefined)
  act.classList.toggle('idle', why === undefined && !asking)
  if (why !== undefined) {
    const undo = make('button', 'quiet', '不退了')
    undo.onclick = () => { delete state.returned[n]; save(); draw(article) }
    act.replaceChildren(make('span', 'said', '退回：' + why), undo)
  } else if (asking) {
    const input = make('input'), ok = make('button', 'send', '退回这条'), no = make('button', 'quiet', '算了')
    input.type = 'text'; input.placeholder = '哪里不对，一句话'; input.setAttribute('aria-label', '第 ' + n + ' 条哪里不对')
    ok.onclick = () => { const text = input.value.trim(); if (text === '') return input.focus(); state.returned[n] = text; save(); draw(article) }
    input.onkeydown = event => { if (event.key === 'Enter' && !event.isComposing) ok.click(); if (event.key === 'Escape') no.click() }
    no.onclick = () => draw(article)
    act.replaceChildren(input, ok, no); input.focus()
  } else {
    const bad = make('button', 'plain', '不对'); bad.onclick = () => draw(article, true)
    act.replaceChildren(bad)
  }
}

for (const article of articles) {
  const n = article.dataset.n, given = article.querySelector('[data-given]'), choices = [...article.querySelectorAll('.choice')]
  draw(article)
  if (given) { given.value = state.given[n] || ''; given.onchange = () => { const text = given.value.trim(); if (text) state.given[n] = text; else delete state.given[n]; save() } }
  const mark = () => choices.forEach(choice => choice.querySelector('.pick').setAttribute('aria-pressed', String(state.picked[n] === Number(choice.dataset.choice))))
  for (const choice of choices) choice.querySelector('.pick').onclick = () => { state.picked[n] = Number(choice.dataset.choice); save(); mark() }
  mark()
}

const large = document.getElementById('large')
for (const picture of document.querySelectorAll('.picture')) picture.onclick = () => { large.firstElementChild.src = picture.firstElementChild.src; large.showModal() }
large.onclick = () => large.close()

setInterval(() => { if (document.visibilityState === 'visible' && document.hasFocus()) state.lookedMs += 1000 }, 1000)

take.onclick = async () => {
  take.disabled = true
  try {
    await sending
    await send('take')
    const done = make('div', 'done'), back = Object.keys(state.returned).length
    done.append(make('h1', '', back === 0 ? '收下了' : '收下 ' + (items.length - back) + ' 条，退回 ' + back + ' 条'), make('p', '', back === 0 ? '那个会话已经知道了，这一页可以关掉。' : '那个会话已经知道了，会接着重做退回的。这一页可以关掉。'))
    document.body.replaceChildren(done)
  } catch { lost() }
}
count()
`
