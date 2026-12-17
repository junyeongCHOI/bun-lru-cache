import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LRUCache } from '../src/index.ts'

const later = (ms = 0) => new Promise(r => setTimeout(r, ms))
type Status = LRUCache.Status<string, number>

test('fetch loads, caches and shares one call per key', async () => {
  let calls = 0
  const c = new LRUCache<string, string, number>({
    max: 10,
    fetchMethod: async (k, _stale, { context }) => {
      calls++
      await later()
      return `${k}:${context}`
    },
  })
  const s: LRUCache.Status<string, string> = {}
  const [a, b] = await Promise.all([c.fetch('a', { context: 1, status: s }), c.fetch('a', { context: 2 })])
  assert.equal(a, 'a:1')
  assert.equal(b, 'a:1')
  assert.equal(calls, 1)
  assert.equal(s.fetch, 'miss')
  assert.equal(s.fetchDispatched, true)
  assert.equal(s.fetchUpdated, true)

  assert.equal(await c.fetch('a', { context: 3 }), 'a:1')
  assert.equal(calls, 1)
  const r: LRUCache.Status<string, string> = {}
  assert.equal(await c.fetch('a', { context: 4, forceRefresh: true, status: r }), 'a:4')
  assert.equal(r.fetch, 'refresh')
  assert.equal(calls, 2)
})

test('fetch without fetchMethod is get', async () => {
  const c = new LRUCache<string, number>({ max: 1 })
  c.set('a', 1)
  const s: Status = {}
  assert.equal(await c.fetch('a', { status: s }), 1)
  assert.equal(s.fetch, 'get')
  assert.equal(await c.fetch('b'), undefined)
})

test('a sync fetchMethod works, and forceFetch rejects on undefined', async () => {
  const c = new LRUCache<string, number>({ max: 2, fetchMethod: k => (k === 'a' ? 1 : undefined) })
  assert.equal(await c.forceFetch('a'), 1)
  assert.equal(c.get('a'), 1)
  await assert.rejects(c.forceFetch('b'), /fetch\(\) returned undefined/)
  assert.equal(c.has('b'), false)
})

test('stale values are served while refreshing', async () => {
  const perf = { t: 1000, now: () => perf.t }
  let n = 0
  const c = new LRUCache<string, number>({
    max: 10,
    ttl: 10,
    ttlResolution: 0,
    perf,
    allowStale: true,
    fetchMethod: async () => (await later(), ++n),
  })
  assert.equal(await c.fetch('a'), 1)
  perf.t += 11
  const s: Status = {}
  assert.equal(await c.fetch('a', { status: s }), 1)
  assert.equal(s.fetch, 'stale')
  assert.equal(s.returnedStale, true)
  // still pending: get() and peek() see the stale value
  const g: Status = {}
  assert.equal(c.get('a', { status: g }), 1)
  assert.equal(g.get, 'stale-fetching')
  assert.equal(c.peek('a', { allowStale: true }), 1)
  await later(5)
  assert.equal(c.get('a'), 2)
})

test('a pending fetch with no stale value is invisible', async () => {
  let resolve!: (v: number) => void
  const c = new LRUCache<string, number>({ max: 10, fetchMethod: () => new Promise<number>(r => (resolve = r)) })
  const p = c.fetch('a')
  const s: Status = {}
  assert.equal(c.get('a', { status: s }), undefined)
  assert.equal(s.get, 'fetching')
  assert.equal(c.has('a'), false)
  assert.equal(c.peek('a'), undefined)
  assert.equal(c.size, 1)
  assert.deepEqual([...c.keys()], [])
  assert.deepEqual(c.dump(), [])
  assert.equal(c.info('a'), undefined)
  resolve(1)
  assert.equal(await p, 1)
  assert.deepEqual([...c.keys()], ['a'])
})

test('fetchMethod can change the options of the set()', async () => {
  const perf = { now: () => 1000 }
  const c = new LRUCache<string, number>({
    max: 10,
    ttlResolution: 0,
    perf,
    fetchMethod: (_k, _s, { options }) => ((options.ttl = 5), 1),
  })
  await c.fetch('a')
  assert.equal(c.getRemainingTTL('a'), 5)
})

test('fetchMethod returning undefined deletes, or keeps the stale value', async () => {
  const perf = { t: 1000, now: () => perf.t }
  let value: number | undefined = 1
  const log: unknown[] = []
  const c = new LRUCache<string, number>({
    max: 10,
    ttl: 10,
    ttlResolution: 0,
    perf,
    fetchMethod: () => value,
    dispose: (v, k, r) => log.push([k, v, r]),
  })
  await c.fetch('a')
  value = undefined
  assert.equal(await c.fetch('b'), undefined)
  assert.equal(c.size, 1)
  perf.t += 11
  assert.equal(await c.fetch('a'), undefined)
  assert.equal(c.peek('a', { allowStale: true }), 1)
  assert.deepEqual(log, [])
})

test('rejections', async () => {
  const perf = { t: 1000, now: () => perf.t }
  const make = (o: Partial<LRUCache.OptionsBase<string, number, unknown>> = {}) =>
    new LRUCache<string, number>({
      max: 10,
      ttl: 10,
      ttlResolution: 0,
      perf,
      fetchMethod: async k => {
        if (k.startsWith('bad')) throw new Error('boom')
        return 1
      },
      ...o,
    })
  const stale = (c: LRUCache<string, number>) => {
    c.set('bad', 0)
    perf.t += 11
  }

  const c = make()
  stale(c)
  const s: Status = {}
  await assert.rejects(c.fetch('bad', { status: s }), /boom/)
  assert.equal(s.fetchRejected, true)
  assert.equal(c.has('bad'), false)
  assert.equal(c.size, 0)

  const keep = make({ noDeleteOnFetchRejection: true })
  stale(keep)
  await assert.rejects(keep.fetch('bad'), /boom/)
  assert.equal(keep.peek('bad', { allowStale: true }), 0)

  const allow = make({ allowStaleOnFetchRejection: true })
  stale(allow)
  assert.equal(await allow.fetch('bad'), 0)
  assert.equal(allow.peek('bad', { allowStale: true }), 0)
})

test('aborting a fetch', async () => {
  const c = new LRUCache<string, number>({
    max: 10,
    fetchMethod: (_k, _s, { signal }) => new Promise(r => signal.addEventListener('abort', () => r(42))),
  })
  const ac = new AbortController()
  const p = c.fetch('a', { signal: ac.signal })
  ac.abort(new Error('stop'))
  await assert.rejects(p, /stop/)
  assert.equal(c.has('a'), false)

  // ignoreFetchAbort keeps the late result
  const late = new LRUCache<string, number>({
    max: 10,
    ignoreFetchAbort: true,
    allowStaleOnFetchAbort: true,
    fetchMethod: async () => (await later(5), 7),
  })
  const ac2 = new AbortController()
  const p2 = late.fetch('a', { signal: ac2.signal })
  ac2.abort()
  assert.equal(await p2, undefined)
  await later(20)
  assert.equal(late.get('a'), 7)
})

test('a refresh that fails after an abort keeps the stale value only if allowed', async () => {
  for (const [o, kept] of [
    [{}, false],
    [{ allowStaleOnFetchRejection: true }, true],
    [{ noDeleteOnFetchRejection: true }, true],
  ] as const) {
    const perf = { t: 1000, now: () => perf.t }
    let reject!: (e: Error) => void
    const c = new LRUCache<string, number>({
      max: 10,
      ttl: 10,
      ttlResolution: 0,
      perf,
      allowStaleOnFetchAbort: true,
      fetchMethod: () => new Promise<number>((_, rej) => (reject = rej)),
      ...o,
    })
    c.set('a', 1)
    perf.t += 11
    const ac = new AbortController()
    const p = c.fetch('a', { signal: ac.signal })
    ac.abort()
    assert.equal(await p, 1)
    reject(new Error('late'))
    await later()
    assert.equal(c.peek('a', { allowStale: true }), kept ? 1 : undefined, JSON.stringify(o))
  }
})

test('evicting, deleting or replacing a pending fetch aborts it', async () => {
  const reasons: string[] = []
  const c = new LRUCache<number, number>({
    max: 1,
    fetchMethod: (_k, _s, { signal }) =>
      new Promise(r =>
        signal.addEventListener('abort', () => {
          reasons.push((signal.reason as Error).message)
          r(undefined)
        }),
      ),
  })
  const evicted = c.fetch(1)
  c.set(2, 2)
  await assert.rejects(evicted, /evicted/)
  const deleted = c.fetch(3)
  c.delete(3)
  await assert.rejects(deleted, /deleted/)
  const replaced = c.fetch(4)
  c.set(4, 4)
  await assert.rejects(replaced, /replaced/)
  assert.equal(c.get(4), 4)
  assert.deepEqual(reasons, ['evicted', 'deleted', 'replaced'])
})

test('a signal aborted before fetch', async () => {
  const seen: boolean[] = []
  const c = new LRUCache<string, number>({
    max: 10,
    fetchMethod: (_k, _s, { signal }) => (seen.push(signal.aborted), 1),
  })
  await assert.rejects(c.fetch('a', { signal: AbortSignal.abort(new Error('early')) }), /early/)
  assert.deepEqual(seen, [true])
  assert.equal(c.has('a'), false)

  // with allowStaleOnFetchAbort the stale value is returned, and a sync result still lands
  const perf = { t: 1000, now: () => perf.t }
  const s = new LRUCache<string, number>({
    max: 10,
    ttl: 10,
    ttlResolution: 0,
    perf,
    allowStaleOnFetchAbort: true,
    fetchMethod: () => 2,
  })
  s.set('a', 1)
  perf.t += 11
  assert.equal(await s.fetch('a', { signal: AbortSignal.abort() }), 1)
  await later()
  assert.equal(s.get('a'), 2)
})

test('staleFetchTimeout serves the stale value, then updates', async () => {
  const perf = { t: 1000, now: () => perf.t }
  let n = 0
  const c = new LRUCache<string, number>({
    max: 10,
    ttl: 10,
    ttlResolution: 0,
    perf,
    staleFetchTimeout: 5,
    fetchMethod: async () => {
      await later(n ? 50 : 0)
      return ++n
    },
  })
  assert.equal(await c.fetch('a'), 1)
  perf.t += 11
  const s: Status = {}
  assert.equal(await c.fetch('a', { status: s }), 1)
  assert.equal(s.fetchTimedOut, true)
  await later(80)
  assert.equal(c.get('a'), 2)

  // an abort after the timeout does not stop the update
  perf.t += 11
  const ac = new AbortController()
  assert.equal(await c.fetch('a', { signal: ac.signal }), 2)
  ac.abort()
  await later(80)
  assert.equal(c.get('a'), 3)
})

test('a dispose error while fetching a missing key does not lose the fetch', async () => {
  const c = new LRUCache<string, number>({
    max: 1,
    dispose: () => {
      throw new Error('dispose')
    },
    fetchMethod: async () => (await later(), 2),
  })
  c.set('a', 1)
  await assert.rejects(c.fetch('b'), /dispose/)
  await later(5)
  assert.equal(c.get('b'), 2)
})

test('memo computes once, and again on forceRefresh', () => {
  let calls = 0
  const c = new LRUCache<string, string, number>({
    max: 10,
    memoMethod: (k, stale, { context }) => (calls++, `${k}:${context}:${stale}`),
  })
  const s: LRUCache.Status<string, string> = {}
  assert.equal(c.memo('a', { context: 1, status: s }), 'a:1:undefined')
  assert.equal(s.memo, 'miss')
  assert.equal(c.memo('a', { context: 2, status: s }), 'a:1:undefined')
  assert.equal(s.memo, 'hit')
  const r: LRUCache.Status<string, string> = {}
  assert.equal(c.memo('a', { context: 3, forceRefresh: true, status: r }), 'a:3:a:1:undefined')
  assert.deepEqual([r.memo, r.forceRefresh], ['miss', true])
  assert.equal(calls, 2)
  assert.throws(() => new LRUCache<string, string>({ max: 1 }).memo('a'), /no memoMethod provided to constructor/)
})
