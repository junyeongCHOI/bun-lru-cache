// Differential test of fetch(), memo() and aborts against lru-cache: random
// fetches resolve, reject or abort in a random order, and the caches must agree.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LRUCache as Original } from 'lru-cache'
import { LRUCache } from '../src/index.ts'

const RUNS = 150
const OPS = 150

const IGNORED = new Set(['op', 'key', 'cache', 'value', 'context', 'trace', 'delete'])
const clean = (s?: object) => s && Object.fromEntries(Object.entries(s).filter(([k]) => !IGNORED.has(k)))
// lru-cache dumps entries without a ttl inconsistently: compare only value and size
const norm = (d: [unknown, LRUCache.Entry<unknown>][]) =>
  d.map(([k, e]) => [k, e.ttl ? e : { value: e.value, size: e.size }])
const tick = () => new Promise(r => setImmediate(r))
const attempt = (fn: () => unknown) => {
  try {
    return { ok: fn() }
  } catch (e) {
    return { error: String(e) }
  }
}

type World = {
  c: any
  log: unknown[]
  pending: { res: (v: unknown) => void; rej: (e: unknown) => void }[]
  aborts: AbortController[]
}
type Ctx = { mode: string; value?: number; ttl: number }

test('fetch and memo match lru-cache', async () => {
  const { now } = Date
  const { emitWarning } = process
  Date.now = () => 1_700_000_000_000
  process.emitWarning = () => {}
  try {
    for (let i = 1; i <= RUNS; i++) await run(i)
  } finally {
    Date.now = now
    process.emitWarning = emitWarning
  }
})

async function run(id: number) {
  let seed = id
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff
  const ri = (n: number) => Math.floor(rnd() * n)
  const chance = (p: number) => rnd() < p

  const cfg: Record<string, unknown> = { ttlResolution: 0 }
  if (chance(0.7)) cfg.max = 1 + ri(8)
  if (!cfg.max || chance(0.3)) {
    cfg.maxSize = 5 + ri(30)
    cfg.sizeCalculation = (v: number) => (v % 7) + 1
    if (chance(0.3)) cfg.backgroundFetchSize = ri(4)
  }
  if (chance(0.6)) cfg.ttl = 1 + ri(20)
  for (const o of ['allowStale', 'updateAgeOnGet', 'noDeleteOnStaleGet', 'noUpdateTTL', 'noDeleteOnFetchRejection', 'allowStaleOnFetchRejection', 'allowStaleOnFetchAbort', 'ignoreFetchAbort']) {
    if (chance(0.25)) cfg[o] = true
  }
  const hooks = ['dispose', 'disposeAfter', 'onInsert'].filter(() => chance(0.5))
  const where = `run ${id} ${JSON.stringify(cfg)} ${hooks}`

  const clock = { t: 1000 }
  const make = (C: new (o: any) => any): World => {
    const w: World = { c: null, log: [], pending: [], aborts: [] }
    const o: Record<string, unknown> = { ...cfg, perf: { now: () => clock.t } }
    for (const h of hooks) o[h] = (...args: unknown[]) => w.log.push([h, ...args])
    o.fetchMethod = (k: number, stale: unknown, { signal, options, context }: { signal: AbortSignal; options: any; context: Ctx }) => {
      w.log.push(['fetchMethod', k, stale, context.mode])
      if (context.mode === 'sync') return context.value
      if (context.mode === 'throw') throw new Error('thrown')
      if (context.mode === 'reject') return Promise.reject(new Error('rejected'))
      if (context.mode === 'ttl') return (options.ttl = context.ttl), context.value
      return new Promise((res, rej) => {
        w.pending.push({ res, rej })
        if (context.mode === 'on-abort') signal.addEventListener('abort', () => res(context.value))
      })
    }
    o.memoMethod = (k: number, stale: unknown) => (w.log.push(['memoMethod', k, stale]), k + 1)
    w.c = new C(o)
    return w
  }
  const A = make(Original)
  const B = make(LRUCache)

  const keyCount = 1 + ri(5)
  for (let n = 0; n < OPS; n++) {
    const op = ri(16)
    const k = ri(keyCount)
    const v = ri(30)
    if (op === 15) {
      clock.t += ri(8)
      continue
    }
    let call: (w: World, status?: object) => unknown
    if (op < 6) {
      const o: Record<string, unknown> = {}
      for (const f of ['allowStale', 'forceRefresh', 'noDeleteOnFetchRejection', 'allowStaleOnFetchRejection', 'allowStaleOnFetchAbort', 'ignoreFetchAbort']) {
        if (chance(0.15)) o[f] = chance(0.6)
      }
      const modes = ['sync', 'async', 'async', 'on-abort', 'throw', 'reject', 'ttl']
      const context: Ctx = { mode: modes[ri(modes.length)]!, value: chance(0.15) ? undefined : v, ttl: ri(10) }
      const signal = chance(0.4)
      const force = chance(0.1)
      call = (w, status) => {
        const ac = new AbortController()
        if (signal) w.aborts.push(ac)
        const p = (force ? w.c.forceFetch : w.c.fetch).call(w.c, k, { ...o, context, status, signal: signal ? ac.signal : undefined })
        p.then(
          (r: unknown) => w.log.push(['resolved', n, r]),
          (e: unknown) => w.log.push(['rejected', n, String(e)]),
        )
      }
    } else if (op < 9) {
      const j = chance(0.5) ? -1 : ri(1000)
      const how = ri(3)
      call = w => {
        const [p] = w.pending.splice(j < 0 ? j : j % (w.pending.length || 1), 1)
        if (how === 0) p?.rej(new Error('late'))
        else p?.res(how === 1 ? v : undefined)
      }
    } else if (op === 9) {
      // the latest signals are the likeliest to still have a fetch in flight
      call = w => w.aborts.pop()?.abort(new Error('aborted'))
    } else {
      const value = chance(0.05) ? undefined : v
      call = [
        (w: World, status?: object) => w.c.set(k, value, { status }) && 0,
        (w: World, status?: object) => w.c.get(k, { status }),
        (w: World, status?: object) => w.c.memo(k, { status }),
        (w: World) => w.c.delete(k),
        (w: World) => [norm(w.c.dump()), [...w.c.keys()], w.c.pop()],
      ][op - 10]!
    }
    const withStatus = chance(0.5)
    const sa = withStatus ? {} : undefined
    const sb = withStatus ? {} : undefined
    const ra = attempt(() => call(A, sa))
    const rb = attempt(() => call(B, sb))
    await tick()
    await tick()
    const at = `${where} op ${op} #${n}`
    assert.deepEqual(rb, ra, at)
    assert.deepEqual(clean(sb), clean(sa), at)
    assert.deepEqual(B.log, A.log, at)
    assert.equal(B.pending.length, A.pending.length, at)
    assert.equal(B.c.size, A.c.size, at)
    assert.equal(B.c.calculatedSize, A.c.calculatedSize, at)
    assert.deepEqual([...B.c.keys()], [...A.c.keys()], at)
    for (let i = 0; i < keyCount; i++) assert.deepEqual(B.c.peek(i, { allowStale: true }), A.c.peek(i, { allowStale: true }), at)
    A.log.length = B.log.length = 0
  }
  for (const w of [A, B]) for (const p of w.pending) p.res(undefined)
  await tick()
}
