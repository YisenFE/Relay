// A plain function, but under vendor/: crapper, mutator and dryer skip the directory by its name.
export function clamp(n: number): number {
  return n > 9 ? 9 : n
}
