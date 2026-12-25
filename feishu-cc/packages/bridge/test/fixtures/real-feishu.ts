// What the `feishu` fixture of test/fixtures/feishu-real-plugins/ shares with the tests: the address of the local fake
// Feishu its real shells reach (test/fake-feishu-ws.ts's fakeFeishu), which a test sets before it starts the bridge.
// One per test file, as a module is.

export const realFeishu: { domain: string | undefined } = { domain: undefined }
