// Going to a session's window in Ghostty, by its scripting interface (1.4 and later).
import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Session } from './sessions.ts'
import { openSessions } from './sessions.ts'

export type Went = 'there' | 'there with the text' | 'there without the text' | 'opened' | 'no window'

const FOCUS = `on run {wantedTty, reply}
  with timeout of 5 seconds
    tell application "Ghostty"
      set found to (every terminal whose tty ends with wantedTty)
      if found is {} then return "none"
      focus (item 1 of found)
      if reply is not "" then input text reply to (item 1 of found)
      return "there"
    end tell
  end timeout
end run`
const OPEN = `on run {shellCommand, folder}
  tell application "Ghostty"
    set c to new surface configuration
    set command of c to shellCommand
    set initial working directory of c to folder
    new window with configuration c
  end tell
end run`

/**
 * Brings the session's window to the front. With `words`, also puts them in its input box and never presses Enter:
 * from outside nobody can tell whether a draft is there already, and Enter would send the two as one.
 */
export async function goTo(session: Session, words = ''): Promise<Went> {
  const tty = await ttyOf(session)
  if (tty !== undefined) {
    // Asked again right before typing: in a dialog, text is an answer.
    const now = openSessions([session.configDir]).find(s => s.pid === session.pid)
    const mayType = words !== '' && now !== undefined && now.id === session.id && (now.status === 'idle' || now.status === 'shell')
    const found = await osascript(FOCUS, tty, mayType ? words : '')
    if (found === 'there') return words === '' ? 'there' : mayType ? 'there with the text' : 'there without the text'
  }
  if (session.jobId === undefined) return 'no window'
  const config = session.configDir === join(homedir(), '.claude') ? '' : `CLAUDE_CONFIG_DIR=${quote(session.configDir)} `
  await osascript(OPEN, `/bin/zsh -lic ${quote(`${config}claude attach ${quote(session.jobId)}`)}`, session.cwd || homedir())
  return 'opened'
}

/** A background session is seen through whichever `claude attach` shows it. */
async function ttyOf(session: Session): Promise<string | undefined> {
  if (session.jobId === undefined) return terminal(await run('ps', ['-o', 'tty=', '-p', String(session.pid)]))
  const lines = (await run('ps', ['-axo', 'tty=,command='])).split('\n')
  return terminal(lines.find(line => /\bclaude\b.*\battach\b/.test(line) && line.includes(session.jobId as string) && !line.startsWith('?'))?.split(/\s+/)[0] ?? '')
}

function terminal(text: string): string | undefined {
  const tty = text.trim()
  return tty === '' || tty.startsWith('?') ? undefined : tty
}

const quote = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`
const osascript = (script: string, ...args: string[]): Promise<string> => run('osascript', ['-e', script, ...args])

function run(file: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 10_000 }, (error, stdout) => (error ? reject(error) : resolve(stdout.trim())))
  })
}
