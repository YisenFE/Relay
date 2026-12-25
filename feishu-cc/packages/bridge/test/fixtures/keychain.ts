// The fake keychain the `feishu` fixture plugin reads the App Secret through (test/fixtures/feishu-plugins/feishu/), in
// place of the real shell of src/plugins/feishu/keychain.ts: a test puts secrets in it by App ID, and sees which App IDs
// were read, in order. One per test file, as a module is; each test empties it first.

/** The keychain of the tests: no item but those a test put in. */
export class FakeKeychain {
  /** The App IDs read, in order. */
  readonly reads: string[] = []
  private readonly secrets = new Map<string, string>()

  /** Holds `secret` for the App ID `appId` from now on. */
  put(appId: string, secret: string): void {
    this.secrets.set(appId, secret)
  }

  /** Holds nothing, and forgets the reads. */
  empty(): void {
    this.secrets.clear()
    this.reads.length = 0
  }

  /** The port: the secret of `appId`; without one, it rejects as the real shell does when the keychain has no item. */
  read(appId: string): Promise<string> {
    this.reads.push(appId)
    const secret = this.secrets.get(appId)
    if (secret === undefined) return Promise.reject(new Error(`钥匙串里没有 feishu-cc / ${appId}`))
    return Promise.resolve(secret)
  }
}

export const keychain = new FakeKeychain()
