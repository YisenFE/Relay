// POST /hello (protocol rule 12): the bridge answers its own protocol version, whatever the mod's, and the mod refuses a
// version it does not speak. Outside any transaction: it reads and changes nothing (spec §7.2 "事务").

import { type HelloResponse, helloRequest, PROTOCOL_VERSION } from '@feishu-cc/mod/protocol'
import manifest from '../../../package.json' with { type: 'json' }
import type { EndpointRequest } from '../../host/contract.ts'

/** Answers a hello, once its body reads as one. */
export function hello(request: EndpointRequest): HelloResponse {
  helloRequest(request.body, '')
  return { protocol: PROTOCOL_VERSION, bridgeVersion: manifest.version }
}
