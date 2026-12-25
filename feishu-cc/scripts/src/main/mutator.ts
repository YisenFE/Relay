// mutator for one workspace: node mutator.ts <mutator> <its arguments> runs it in the current directory so that it
// leaves nothing behind (mutator-run.ts), and ends the way it ended. Runs only as a process of its own;
// scripts/test/mutator-run.test.ts starts it.
import { endAs, runMutator } from '../mutator-run.ts'

const [command = '', ...args] = process.argv.slice(2)
endAs(await runMutator(command, args, process.cwd()))
