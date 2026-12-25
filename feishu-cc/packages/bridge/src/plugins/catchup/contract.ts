// The `catchup` plugin's contract (spec §5.4, §13.2): catchup.completed, the hook it publishes. What has to be sent
// again once Feishu is back, such as the cards of questions still open (spec §13.2 step 5), listens to it.

import { hook } from '@excitedjs/dreamux-kernel'

/** What was sent while the computer was offline has been taken in, all of it (spec §13.2): an observation hook on root. */
export const catchupCompleted = hook.parallel('catchup/completed')
