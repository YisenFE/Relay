// The config service's caller (test/config-update.test.ts): it reads no section, so no reload gives it a new object,
// and it reaches `config` through ctx.use inside its `local.endpoint` handlers, as a settings card's button would.
// `/config/update` writes the change the body asks for and answers what update returned, with the configuration in
// effect read right after it, in the same handler; `/config/get` answers the configuration in effect;
// `/config/update-in-transaction` asks the same change inside the core's transaction.

import {
  config,
  type ConfigPatchItem,
  type EndpointRequest,
  type FactoryInput,
  host,
  type Json,
  type PluginModule,
  transaction,
} from '../../../../src/host/contract.ts'
import type { Config } from '../../../../src/host/config-schema.ts'

/** What a test reads of the configuration in effect. */
function shown(c: Config): Json {
  return { allowlist: c.security.allowlist, defaultNew: c.takeover.default_new }
}

/** A value the tests send: a string, a number, a boolean, null or a list of strings; undefined for anything else. */
function value(body: unknown): Json | undefined {
  const found: unknown = Reflect.get(Object(body), 'value')
  if (found === null || typeof found === 'string' || typeof found === 'number' || typeof found === 'boolean')
    return found
  if (Array.isArray(found) && found.every((item) => typeof item === 'string')) return found
  return undefined
}

/** The change the body asks for: `{ path: string[], value? }`; a body with no value removes the key. */
function patch(request: EndpointRequest): ConfigPatchItem[] {
  const path: unknown = Reflect.get(Object(request.body), 'path')
  if (!Array.isArray(path) || !path.every((key) => typeof key === 'string')) throw new TypeError('no path')
  return [{ path, value: value(request.body) }]
}

function createUpdater(_input: FactoryInput<never>) {
  return host.plugin({
    name: 'updater',
    version: '1.0.0',
    deps: [config, transaction],
    'local.endpoint': {
      '/config/update': (request, _release, ctx) => {
        const service = ctx.use(config)
        const result = service.update(patch(request))
        return { result, inEffect: shown(service.get()) }
      },
      '/config/get': (_request, _release, ctx) => shown(ctx.use(config).get()),
      '/config/update-in-transaction': (request, _release, ctx) => {
        const service = ctx.use(config)
        const result = ctx.use(transaction).transaction(() => service.update(patch(request)))
        return { result }
      },
    },
  })
}

export const plugin: PluginModule<never> = { sections: [], factory: createUpdater }
