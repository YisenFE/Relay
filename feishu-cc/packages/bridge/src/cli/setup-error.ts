// Why `feishu-cc install` or `uninstall` stops: what is wrong, and what the person does about it (spec §3.5).

export class SetupError extends Error {
  readonly fix: string

  constructor(message: string, fix: string) {
    super(message)
    this.name = 'SetupError'
    this.fix = fix
  }
}

/** The message of whatever was thrown. */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Runs `work`, the whole of a command; its exit status. What stops it is printed with what to do, and ends it with 1:
 * every step may be run again, so an error of the system's (a directory that cannot be written) is told the same way.
 */
export async function untilStopped(
  print: (line: string) => void,
  command: string,
  work: () => Promise<number>,
): Promise<number> {
  try {
    return await work()
  } catch (error) {
    const again = `处理好之后重新运行 feishu-cc ${command}，做过的步骤可以重复。`
    print(`✗ ${messageOf(error)}`)
    print(`  → ${error instanceof SetupError ? error.fix : again}`)
    return 1
  }
}
