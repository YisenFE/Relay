// Runs tasks one at a time, in the order they were asked for: the instance's registrations and its command runs each
// have a single writer this way, whoever asks (the loop, a hook). A failed task does not stop the ones after it.

function ignore(): undefined {
  return undefined
}

export class Serial {
  private tail: Promise<unknown> = Promise.resolve()

  run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.tail.then(task)
    this.tail = result.then(ignore, ignore)
    return result
  }
}
