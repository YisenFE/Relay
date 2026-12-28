// What the `group` fixture reads of a group (group-plugins/group), set by the test, and what it was asked for.

import type { Place, Said } from '../../src/plugins/group/lark.ts'

export const talk: {
  /** What was said, by chat_id or thread_id; a place that is not here cannot be read. */
  said: Map<string, readonly Said[]>
  asked: Place[]
  read: (place: Place) => Promise<readonly Said[]>
} = {
  said: new Map(),
  asked: [],
  read: (place) => {
    talk.asked.push(place)
    const said = talk.said.get('thread' in place ? place.thread : place.chat)
    return said === undefined ? Promise.reject(new Error('no such chat')) : Promise.resolve(said)
  },
}
