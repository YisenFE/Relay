// How a test tells the queue that the phone rang in a session's topic, as `render` and `questions` do: through the
// `next-in-line` service as the `shows` fixture (next-in-line-plugins/shows) reaches it, set by each of its setups.

import type { NextInLineService } from '../../src/plugins/next-in-line/contract.ts'

export const shows: { rang: NextInLineService['rang'] | undefined } = { rang: undefined }
