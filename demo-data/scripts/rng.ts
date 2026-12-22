/** Seeded randomness, so a plan for (seed, day) is the same every time it is built. */
export function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
export function rng(seed: number | string) {
  let a = typeof seed === 'string' ? hash(seed) : seed;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export const pick = <T,>(r: () => number, arr: T[]): T => arr[Math.floor(r() * arr.length)];
export function weighted<T>(r: () => number, items: T[], weight: (x: T) => number): T {
  const total = items.reduce((n, x) => n + weight(x), 0);
  let at = r() * total;
  for (const x of items) { at -= weight(x); if (at <= 0) return x; }
  return items[items.length - 1];
}
