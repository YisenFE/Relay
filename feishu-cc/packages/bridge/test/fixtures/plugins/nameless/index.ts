// A fixture whose factory returns an object without a name: the loader does not install it. Its export is not typed as
// a PluginModule, which would not let it compile; the loader checks what it gets either way.

function createNameless() {
  return { version: '1.0.0' }
}

export const plugin = { sections: [], factory: createNameless }
