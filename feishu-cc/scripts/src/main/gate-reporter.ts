// The gate's node test reporter: node --test --test-reporter=<this file> writes one JSON line per test and suite
// (tests.ts, Recorder). Not named test-*.ts: node would take it for a test and leave it out of coverage.
import { Transform } from 'node:stream'
import { jsonLines, Recorder, type TestEvent } from '../tests.ts'

/** A stream of node's test events in, the records' JSON lines out; file paths relative to `cwd`. */
export function gateReporter(cwd: string): Transform {
  const recorder = new Recorder(cwd)
  return new Transform({
    writableObjectMode: true,
    transform(event: TestEvent, _encoding, done) {
      done(null, jsonLines(recorder.add(event)))
    },
  })
}

export default gateReporter(process.cwd())
