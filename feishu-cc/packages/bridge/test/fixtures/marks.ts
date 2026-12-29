// What the `takeover` fixture (takeover-plugins/takeover) was asked to mark, and the trouble the test has it meet.

export const marks: {
  asked: (readonly [rootMessageId: string, marked: boolean])[]
  trouble: Error | undefined
  /** What a marking waits for, when it does. */
  under: Promise<void> | undefined
} = {
  asked: [],
  trouble: undefined,
  under: undefined,
}
