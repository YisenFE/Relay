// The mod's own lint rules, loaded by an override for packages/mod in the root .oxlintrc.json (oxlint's jsPlugins).
//
// no-hash-private: crapper and mutator see a method or field declared `private x` but not one declared `#x`, so a `#x`
// method would never get a CRAP score or a mutation site. Class members are private by TypeScript's keyword here.

/** The part of an ESTree class member this rule reads. */
interface Member {
  readonly key?: { readonly type: string; readonly name?: string }
}

interface Context {
  report(problem: { readonly node: unknown; readonly message: string }): void
}

const MEMBERS = ['MethodDefinition', 'PropertyDefinition', 'AccessorProperty']

function noHashPrivate(context: Context): Record<string, (node: Member) => void> {
  const report = (node: Member): void => {
    reportHashMember(context, node)
  }
  return Object.fromEntries(MEMBERS.map((type) => [type, report]))
}

function reportHashMember(context: Context, node: Member): void {
  if (node.key?.type !== 'PrivateIdentifier') return
  const name = node.key.name ?? ''
  context.report({
    node: node.key,
    message: `write \`private ${name}\`, not \`#${name}\`: crapper and mutator do not see #-members`,
  })
}

export default {
  meta: { name: 'feishu-cc-mod' },
  rules: { 'no-hash-private': { create: noHashPrivate } },
}
