// Differential test: random operations on random configs must behave exactly
// as in lru-cache (results, status, callbacks, order, sizes).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LRUCache as Original } from 'lru-cache'
import { LRUCache } from '../src/index.ts'

const RUNS = 400
const OPS = 250

// status fields this library does not report
const IGNORED = new Set(['op', 'key', 'cache', 'value', 'context', 'trace', 'delete'])
const clean = (s?: object) => s && Object.fromEntries(Object.entries(s).filter(([k]) => !IGNORED.has(k)))
// lru-cache dumps entries without a ttl inconsistently: compare only value and size
const norm = (d: [unknown, LRUCache.Entry<unknown>][]) =>
  d.map(([k, e]) => [k, e.ttl ? e : { value: e.value, size: e.size }])
const attempt = (fn: () => unknown) => {
  try {
    return { ok: fn() }
  } catch (e) {
    return { error: String(e) }
  }
}

test('matches lru-cache on random operations', () => {
  const { now } = Date
  const { emitWarning } = process
  Date.now = () => 1_700_000_000_000
  process.emitWarning = () => {} // unbounded-cache warnings
  try {
    for (let seed = 1; seed <= RUNS; seed++) run(seed)
  } finally {
    Date.now = now
    process.emitWarning = emitWarning
  }
})

function run(seed: number) {
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff
  const ri = (n: number) => Math.floor(rnd() * n)
  const chance = (p: number) => rnd() < p

  const cfg: Record<string, unknown> = { ttlResolution: 0 }
  const bound = ri(3)
  if (bound === 0 || chance(0.5)) cfg.max = 1 + ri(12)
  if (bound === 1 || chance(0.3)) {
    cfg.maxSize = 5 + ri(30)
    if (chance(0.5)) cfg.maxEntrySize = 1 + ri(cfg.maxSize as number)
    if (chance(0.7)) cfg.sizeCalculation = (v: number) => (v % 7) + 1
  }
  if (bound === 2 || chance(0.5)) cfg.ttl = 1 + ri(20)
  for (const o of ['allowStale', 'updateAgeOnGet', 'updateAgeOnHas', 'noDeleteOnStaleGet', 'noUpdateTTL', 'noDisposeOnSet']) {
    if (chance(0.25)) cfg[o] = true
  }
  const hooks = ['dispose', 'disposeAfter', 'onInsert'].filter(() => chance(0.5))
  const where = `seed ${seed} ${JSON.stringify(cfg)} ${hooks}`

  const clock = { t: 1000 }
  const make = (C: new (o: any) => any) => {
    const log: unknown[] = []
    const o: Record<string, unknown> = { ...cfg, perf: { now: () => clock.t } }
    for (const h of hooks) o[h] = (...args: unknown[]) => log.push([h, ...args])
    return { log, ...attempt(() => new C(o)) } as { log: unknown[]; ok: any; error?: string }
  }
  const A = make(Original)
  const B = make(LRUCache)
  assert.equal(B.error, A.error, where)
  if (A.error) return

  const keyCount = 1 + ri(16)
  for (let n = 0; n < OPS; n++) {
    const op = ri(22)
    const k = ri(keyCount)
    const v = ri(30)
    if (op === 11) {
      clock.t += ri(8)
      continue
    }
    // every random choice is drawn here, before either cache runs
    let call: (c: any, status?: object) => unknown
    if (op < 4) {
      const o: Record<string, unknown> = {}
      if (chance(0.2)) o.ttl = ri(15)
      if (chance(0.15) && cfg.maxSize) o.size = 1 + ri(12)
      if (chance(0.1)) o.noUpdateTTL = chance(0.5)
      if (chance(0.1)) o.noDisposeOnSet = chance(0.5)
      if (chance(0.05)) o.start = clock.t - ri(10)
      const value = chance(0.03) ? undefined : v
      call = (c, status) => c.set(k, value, { ...o, status }) === c
    } else if (op < 7) {
      const o: Record<string, unknown> = {}
      if (chance(0.2)) o.allowStale = chance(0.5)
      if (chance(0.2)) o.updateAgeOnGet = chance(0.5)
      if (chance(0.2)) o.noDeleteOnStaleGet = chance(0.5)
      call = (c, status) => c.get(k, { ...o, status })
    } else if (op === 7) {
      const allowStale = chance(0.3) || undefined
      call = (c, status) => c.peek(k, { allowStale, status })
    } else if (op === 19) {
      const doit = chance(0.2)
      call = c => doit && c.clear()
    } else if (op === 21) {
      const mode = ri(3)
      call = c => {
        const seen: number[] = []
        for (const key of mode === 0 ? c.keys() : c.rkeys()) {
          seen.push(key)
          if (mode === 0) c.get(key)
          else if (mode === 1 && key % 2) c.delete(key)
          else if (mode === 2 && key % 3 === 0) c.set(key + 100, 1)
          if (seen.length > 100) break
        }
        return seen
      }
    } else {
      call = [
        (c: any, status?: object) => c.has(k, { status }),
        (c: any) => c.delete(k),
        (c: any) => c.pop(),
        null,
        (c: any) => c.purgeStale(),
        (c: any) => [...c.keys()].concat([...c.rkeys()], [...c.values()], [...c.rvalues()], [...c.entries()], [...c.rentries()]),
        (c: any) => {
          const r: unknown[] = []
          c.forEach((v: unknown, k: unknown) => r.push(k, v))
          c.rforEach((v: unknown, k: unknown) => r.push(k, v))
          return r
        },
        (c: any) => norm(c.dump()),
        (c: any) => c.info(k),
        (c: any) => c.getRemainingTTL(k),
        (c: any) => c.load(c.dump()),
        null,
        (c: any, status?: object) => c.find((_: unknown, key: unknown) => key === k, { status }),
      ][op - 8]!
    }
    const withStatus = chance(0.5)
    const sa = withStatus ? {} : undefined
    const sb = withStatus ? {} : undefined
    const ra = attempt(() => call(A.ok, sa))
    const rb = attempt(() => call(B.ok, sb))
    const at = `${where} op ${op} #${n}`
    assert.deepEqual(rb, ra, at)
    assert.deepEqual(clean(sb), clean(sa), at)
    assert.deepEqual(B.log, A.log, at)
    assert.equal(B.ok.size, A.ok.size, at)
    assert.equal(B.ok.calculatedSize, A.ok.calculatedSize, at)
    assert.deepEqual([...B.ok.keys()], [...A.ok.keys()], at)
    A.log.length = B.log.length = 0
  }
}
