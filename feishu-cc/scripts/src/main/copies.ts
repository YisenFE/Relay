// Runs one job of the gate in a process of its own (jobs.ts): node copies.ts <job.json>. Runs only as a process of its
// own; scripts/test/e2e.test.ts covers it.
import { readFileSync, writeFileSync } from 'node:fs'
import { parseJob, runJob } from '../jobs.ts'

const [path = ''] = process.argv.slice(2)
const job = parseJob(readFileSync(path, 'utf8'), path)
writeFileSync(
  job.out,
  await runJob(job, (line) => {
    console.log(line)
  }),
)
