// A read the repository's compiler settings type as possibly undefined (noUncheckedIndexedAccess: an array element, a
// find() result, a capture group), where the test or fixture needs the value. `defined(x)` is `x`, and fails the test
// where `x` is undefined. In a passing run nothing changes; where `x` is undefined, the read or call on it would have
// thrown a TypeError, or `undefined` would have gone on into code typed for a value: a test fails sooner, never less.
import { AssertionError } from 'node:assert'

export function defined<T>(value: T | undefined): T {
  if (value === undefined) throw new AssertionError({ message: 'expected a value, got undefined' })
  return value
}
