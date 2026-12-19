// Compares this library with lru-cache. JIT state leaks between benchmarks in
// one process, so for exact numbers run one implementation and scenario at a time:
//   IMPL=this node bench/index.ts "get hit"
import { bench, do_not_optimize, group, run, summary } from 'mitata'
import { LRUCache as Original } from 'lru-cache'
import { LRUCache } from '../src/index.ts'

type Opts = { max?: number; ttl?: number; autopurge?: boolean; maxSize?: number; sizeOf?: (v: number) => number }
// each library's constructor, from the same options
const impls = Object.entries({
  'lru-cache': (o: Opts) =>
    new Original<number | string, number>({
      max: o.max!,
      ttl: o.ttl,
      ttlAutopurge: o.autopurge,
      maxSize: o.maxSize,
      sizeCalculation: o.sizeOf,
    }),
  this: (o: Opts) => new LRUCache<number | string, number>(o),
}).filter(([name]) => !process.env.IMPL || name === process.env.IMPL)
type Make = (typeof impls)[number][1]
const only = process.argv[2]

const N = 10_000
const OPS = 1 << 16
let seed = 42
// Math.imul keeps the product exact; a plain * loses the low bits and repeats values
const rnd = () => (seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff
const hot = Uint32Array.from({ length: OPS }, () => Math.floor(rnd() * N))
// 1.25 times as many keys as the cache holds: about 80% of lookups hit
const wide = Uint32Array.from({ length: OPS }, () => Math.floor(rnd() * N * 1.25))
const strs = Array.from({ length: N }, (_, i) => 'key:' + i)

const filled = (C: Make, o: Opts = {}, str = false) => {
  const c = C({ max: N, ...o })
  for (let i = 0; i < N; i++) c.set(str ? strs[i]! : i, i)
  return c
}

// a cache of a million entries, past CPU cache
const M = 1_000_000
const big = (C: Make) => {
  const c = C({ max: M })
  for (let i = 0; i < M; i++) c.set(i, i)
  return c
}
const hotM = Uint32Array.from({ length: OPS }, () => Math.floor(rnd() * M))
const wideM = Uint32Array.from({ length: OPS }, () => Math.floor(rnd() * M * 1.25))

// name -> (cache constructor) -> function to benchmark
const scenarios: Record<string, (C: Make) => () => unknown> = {
  'get hit': C => {
    const c = filled(C)
    let j = 0
    return () => do_not_optimize(c.get(hot[j++ & (OPS - 1)]))
  },
  'get hit (string keys)': C => {
    const c = filled(C, {}, true)
    let j = 0
    return () => do_not_optimize(c.get(strs[hot[j++ & (OPS - 1)]!]))
  },
  'get miss': C => {
    const c = filled(C)
    let j = 0
    return () => do_not_optimize(c.get(N + hot[j++ & (OPS - 1)]!))
  },
  'set (evicting)': C => {
    const c = filled(C)
    let j = N
    return () => c.set(j++, j)
  },
  'set (update)': C => {
    const c = filled(C)
    let j = 0
    return () => c.set(hot[j++ & (OPS - 1)], j)
  },
  'get, set on a miss (80% hits)': C => {
    const c = filled(C)
    let j = 0
    return () => {
      const k = wide[j++ & (OPS - 1)]!
      if (c.get(k) === undefined) c.set(k, k)
    }
  },
  'delete + set': C => {
    const c = filled(C)
    let j = 0
    return () => {
      const k = hot[j++ & (OPS - 1)]!
      c.delete(k)
      c.set(k, k)
    }
  },
  'ttl: get hit': C => {
    const c = filled(C, { ttl: 60_000 })
    let j = 0
    return () => do_not_optimize(c.get(hot[j++ & (OPS - 1)]))
  },
  'ttl: set (evicting)': C => {
    const c = filled(C, { ttl: 60_000 })
    let j = N
    return () => c.set(j++, j)
  },
  'autopurge: set (evicting)': C => {
    const c = filled(C, { ttl: 60_000, autopurge: true })
    let j = N
    return () => c.set(j++, j)
  },
  'autopurge: set (update)': C => {
    const c = filled(C, { ttl: 60_000, autopurge: true })
    let j = 0
    return () => c.set(hot[j++ & (OPS - 1)], j)
  },
  'maxSize: set (evicting)': C => {
    const c = filled(C, { maxSize: N * 4, sizeOf: (v: number) => (v & 3) + 1 })
    let j = N
    return () => c.set(j++, j)
  },
  'keys() over 10k entries': C => {
    const c = filled(C)
    return () => {
      let n = 0
      for (const k of c.keys()) n += k as number
      return n
    }
  },
  'new LRUCache({ max: 100_000 })': C => () => do_not_optimize(C({ max: 100_000 })),
  '1M entries: get hit': C => {
    const c = big(C)
    let j = 0
    return () => do_not_optimize(c.get(hotM[j++ & (OPS - 1)]!))
  },
  '1M entries: get, set on a miss (80% hits)': C => {
    const c = big(C)
    let j = 0
    return () => {
      const k = wideM[j++ & (OPS - 1)]!
      if (c.get(k) === undefined) c.set(k, k)
    }
  },
}

for (const [name, make] of Object.entries(scenarios)) {
  if (only && name !== only) continue
  summary(() => group(name, () => impls.forEach(([label, C]) => bench(label, make(C)))))
}
await run()
