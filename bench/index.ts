// Compares this library with lru-cache. JIT state leaks between benchmarks in
// one process, so for exact numbers run one implementation and scenario at a time:
//   IMPL=this node bench/index.ts "get hit"
import { bench, do_not_optimize, group, run, summary } from 'mitata'
import { LRUCache as Original } from 'lru-cache'
import { LRUCache } from '../src/index.ts'

const impls = Object.entries({ 'lru-cache': Original, this: LRUCache }).filter(
  ([name]) => !process.env.IMPL || name === process.env.IMPL,
)
const only = process.argv[2]

const N = 10_000
const OPS = 1 << 16
let seed = 42
const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff
const hot = Uint32Array.from({ length: OPS }, () => Math.floor(rnd() * N))
const wide = Uint32Array.from({ length: OPS }, () => Math.floor(rnd() * N * 4))
const strs = Array.from({ length: N }, (_, i) => 'key:' + i)

const filled = (C: any, o: object = {}, str = false) => {
  const c = new C({ max: N, ...o })
  for (let i = 0; i < N; i++) c.set(str ? strs[i] : i, i)
  return c
}

// name -> (cache class) -> function to benchmark
const scenarios: Record<string, (C: any) => () => unknown> = {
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
  'mixed 80% get / 20% set': C => {
    const c = filled(C)
    let j = 0
    return () => {
      const k = wide[j++ & (OPS - 1)]!
      if ((j & 7) < 6 && c.get(k) !== undefined) return
      c.set(k, k)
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
  'maxSize: set (evicting)': C => {
    const c = filled(C, { maxSize: N * 4, sizeCalculation: (v: number) => (v & 3) + 1 })
    let j = N
    return () => c.set(j++, j)
  },
  'keys() over 10k entries': C => {
    const c = filled(C)
    return () => {
      let n = 0
      for (const k of c.keys()) n += k
      return n
    }
  },
  'new LRUCache({ max: 100_000 })': C => () => do_not_optimize(new C({ max: 100_000 })),
}

for (const [name, make] of Object.entries(scenarios)) {
  if (only && !name.includes(only)) continue
  summary(() => group(name, () => impls.forEach(([label, C]) => bench(label, make(C)))))
}
await run()
