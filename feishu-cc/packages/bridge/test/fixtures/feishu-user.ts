// What the fixtures share with the tests: the `feishu` service as a plugin that lists it in deps reaches it, through the
// kernel, set by each setup of the user fixture (feishu-user-plugins/user); and the actions the `feishu` fixture's
// latest generation bound (feishu-plugins/feishu), which a test calls outside the kernel, so that no call of the kernel
// holds the generation while it stops.

import type { FeishuService } from '../../src/plugins/feishu/contract.ts'

export const user: { feishu: FeishuService | undefined } = { feishu: undefined }

export const bound: { feishu: FeishuService | undefined } = { feishu: undefined }
