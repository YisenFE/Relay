// A fixture that declares a section the configuration does not have: the loader does not load it.

function createBadSections() {
  return { name: 'bad-sections', version: '1.0.0' }
}

export const plugin = { sections: ['no_such_section'], factory: createBadSections }
