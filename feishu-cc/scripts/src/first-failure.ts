// The end of a killed mutant's run at its first failed test (main/first-failure.ts). mutator counts a mutant killed
// once its test command exits non-zero, which node's test runner does when a test failed; what the suite does after
// that cannot change the verdict, but node has no flag to stop there and runs on to the end. Measured on the bridge
// (ticket 47), that rest was most of a killed mutant's run, and a file whose failed test leaves a bridge running never
// ends at all, so the mutant waited out mutator's whole time limit.
//
// So mutator's test command (gate-config.ts, mutatorCommand) names the process ID of its test runner in
// RUNNER_VARIABLE and preloads this into the runner and into every test file process the runner starts. The main
// thread of a test file process of that runner sends the runner SIGTERM as soon as one of its tests ends not passed,
// or as it exits with a status other than 0 (a hook failed, or the file did not load); node runs the preload in each
// worker thread too, whose exit is the thread's, so a thread does nothing. The runner cancels the other files, reports
// and exits 1, and the watchdog ends whatever is left of the group (watchdog.ts). A run whose tests all pass runs as
// before, and one that never reaches the end of a test (an event loop that never turns again) is still ended by
// mutator's limit.
//
// The failure itself reaches the runner too late: the result of a test is sent to the runner after its afterEach
// hooks, and by then the runner is cancelling, so its report names only the files it cancelled (ticket 48: a failed
// test vanished, and the run read `fail 0, cancelled 3`). And mutator shows only the last 20 lines of a failed
// unmutated run, which a list of cancelled files fills. So before sending SIGTERM, the process writes what failed, the
// test's name and error or the file and its exit status, to the file FAILURE_VARIABLE names, synchronously; the test
// command prints it after the runner has ended (after-failure.ts), where those last lines are.
//
// node reports a todo test that fails as not passed, though it fails no run; the mutator step therefore refuses a
// mutator.run that runs a test test.uncounted names (mutator-step.ts).

/** Where mutator's test command names the process ID of its test runner. */
export const RUNNER_VARIABLE = 'FEISHU_CC_TEST_RUNNER'

/** Where mutator's test command names the file that receives the run's first failure. */
export const FAILURE_VARIABLE = 'FEISHU_CC_FIRST_FAILURE'

/** How many lines of a failed test's error the record keeps: it is printed within mutator's last 20 lines. */
const ERROR_LINES = 8

/** A test of this process that has ended, as node's afterEach hook sees it. */
export interface EndedTest {
  readonly passed: boolean
  /** The name with those of the enclosing suites, `suite > test`. */
  readonly fullName: string
  /** Its test file, when node knows it. */
  readonly filePath: string | undefined
  /** What node gives as its error, a failure that holds the test's own error as its cause; none for a suite. */
  readonly error?: unknown
}

/** What the preload sees of the process it runs in. */
export interface TestProcess {
  readonly env: NodeJS.ProcessEnv
  readonly ppid: number
  /** Whether this is the process's main thread: node runs the preloads in each worker thread too. */
  readonly mainThread: boolean
  /** The process's arguments: node, then the test file it runs. */
  readonly argv: readonly string[]
  /** The working directory, which file names in the record are relative to. */
  readonly cwd: string
  /** Calls `listener` after each test of this process. */
  afterEachTest(listener: (test: EndedTest) => void): void
  /** Calls `listener` with the exit status as the process exits. */
  onExit(listener: (code: number) => void): void
  /** Creates `path` holding `text`; throws when it exists, so that the run's first failure is the one recorded. */
  record(path: string, text: string): void
  /** Sends SIGTERM to `pid`. */
  terminate(pid: number): void
}

/**
 * In the main thread of a test file process of the runner RUNNER_VARIABLE names, ends that runner, once, at the first
 * test that does not pass or at an exit other than 0, having recorded which. Elsewhere nothing: in the runner itself,
 * in a process a test starts with the same flags and environment, whose parent is a test file process, and in a worker
 * thread a test starts, whose exit status is the thread's, not the file's.
 */
export function endRunAtFailure(process: TestProcess): void {
  if (!process.mainThread || process.env[RUNNER_VARIABLE] !== String(process.ppid)) return
  const target = process.env[FAILURE_VARIABLE]
  let ended = false
  const end = (what: string): void => {
    if (ended) return
    ended = true
    if (target !== undefined && target !== '') {
      try {
        process.record(target, `${what}\n`)
      } catch {
        // Another test file of the run failed first, or the record cannot be written: the run ends all the same.
      }
    }
    process.terminate(process.ppid)
  }
  process.afterEachTest((test) => {
    if (!test.passed) end(failedTest(test, process.cwd))
  })
  process.onExit((code) => {
    if (code !== 0) end(`${relativeTo(process.cwd, process.argv[1])} exited ${String(code)} before its tests ended`)
  })
}

/** `<file> > <name>`, then the first lines of the test's own error. */
export function failedTest(test: EndedTest, cwd: string): string {
  const error = test.error instanceof Error && test.error.cause !== undefined ? test.error.cause : test.error
  const text = error instanceof Error ? (error.stack ?? `${error.name}: ${error.message}`) : String(error)
  const lines = text.split('\n')
  const kept = lines.slice(0, ERROR_LINES).map((line) => `  ${line}`.trimEnd())
  if (lines.length > ERROR_LINES) kept.push(`  … ${String(lines.length - ERROR_LINES)} more lines`)
  return [`${relativeTo(cwd, test.filePath)} > ${test.fullName}`, ...kept].join('\n')
}

/** `file` relative to `cwd` when it is inside it, else as it is. */
function relativeTo(cwd: string, file: string | undefined): string {
  if (file === undefined) return 'a test file'
  return file.startsWith(`${cwd}/`) ? file.slice(cwd.length + 1) : file
}
