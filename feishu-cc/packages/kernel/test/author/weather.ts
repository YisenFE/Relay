import { chat } from '../hosts/chat/host.ts'
import { sections } from './digest-api.ts'

/** Contributes a weather section everywhere and an alerts section only in ops rooms. */
export const weather = (o: { opsRooms: string[] }) =>
  chat.plugin({
    name: 'weather',
    version: '1.0.0',
    taps: (tap) => [tap(sections, (user) => `weather for ${user}: sunny`)],
    room(r) {
      if (o.opsRooms.includes(r.id)) return { taps: (tap) => [tap(sections, () => `ops ${r.id}: 0 alerts`)] }
      return undefined
    },
  })
