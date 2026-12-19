import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LRUCache } from '../src/index.ts'

test('fetch loads, caches and shares one call per key', async () => {
  let calls = 0
  const c = new LRUCache<string, number>({
    max: 10,
    fetchMethod: async k => {
      calls++
      await null
      return k.length
    },
  })
  const [a, b] = await Promise.all([c.fetch('aa'), c.fetch('aa')])
  assert.equal(a, 2)
  assert.equal(b, 2)
  assert.equal(calls, 1)
  assert.equal(c.get('aa'), 2)
  assert.equal(await c.fetch('aa'), 2)
  assert.equal(calls, 1)
})

test('a fetch() from fetchMethod for its own key shares the load', async () => {
  let calls = 0
  let inner: Promise<number | undefined> | undefined
  const c = new LRUCache<string, number>({
    max: 10,
    fetchMethod: async k => {
      calls++
      inner ??= c.fetch(k)
      await new Promise(r => setTimeout(r, 1))
      return 42
    },
  })
  assert.equal(await c.fetch('a'), 42)
  assert.equal(await inner, 42)
  assert.equal(calls, 1)
})

test('a sync fetchMethod, and one that throws', async () => {
  let calls = 0
  const c = new LRUCache<string, number>({
    max: 10,
    fetchMethod: k => {
      calls++
      if (k === 'bad') throw new Error('bad')
      return 1
    },
  })
  assert.equal(await c.fetch('a'), 1)
  await assert.rejects(c.fetch('bad'), /bad/)
  // no load is left pending
  await assert.rejects(c.fetch('bad'), /bad/)
  assert.equal(calls, 3)
})

test('a rejected load rejects every caller and caches nothing', async () => {
  let fail!: (e: Error) => void
  const c = new LRUCache<string, number>({ max: 10, fetchMethod: () => new Promise((_, r) => (fail = r)) })
  const p = c.fetch('a')
  const q = c.fetch('a')
  fail(new Error('down'))
  await assert.rejects(p, /down/)
  await assert.rejects(q, /down/)
  assert.equal(c.has('a'), false)
})

test('undefined from fetchMethod is returned and not cached', async () => {
  const c = new LRUCache<string, number>({ max: 10, fetchMethod: () => undefined })
  assert.equal(await c.fetch('a'), undefined)
  assert.equal(c.size, 0)
})

test('set, delete or clear during a load aborts it and keeps its result out', async () => {
  const loads: { signal: AbortSignal; ok: (v: number) => void }[] = []
  const c = new LRUCache<string, number>({
    max: 10,
    fetchMethod: (_k, signal) => new Promise(ok => loads.push({ signal, ok })),
  })
  const a = c.fetch('a')
  const b = c.fetch('b')
  const d = c.fetch('d')
  c.set('a', 100)
  c.delete('b')
  assert.deepEqual(
    loads.map(l => l.signal.aborted),
    [true, true, false],
  )
  for (const l of loads) l.ok(1)
  assert.equal(await a, 1)
  assert.equal(await b, 1)
  assert.equal(await d, 1)
  assert.equal(c.get('a'), 100)
  assert.equal(c.has('b'), false)
  assert.equal(c.get('d'), 1)
  // a fetch after an abort starts a new load
  const e1 = c.fetch('e')
  c.delete('e')
  const e2 = c.fetch('e')
  assert.equal(loads.length, 5)
  // clear aborts every pending load
  c.clear()
  assert.equal(loads[4]!.signal.aborted, true)
  loads[3]!.ok(3)
  loads[4]!.ok(4)
  assert.equal(await e1, 3)
  assert.equal(await e2, 4)
  assert.equal(c.size, 0)
})

test('an expired entry loads again, and a pending load is not an entry', async () => {
  const perf = { t: 1000, now: () => perf.t }
  let n = 0
  const c = new LRUCache<string, number>({ max: 1, ttl: 10, perf, fetchMethod: async () => ++n })
  assert.equal(await c.fetch('a'), 1)
  perf.t += 11
  const p = c.fetch('a')
  assert.equal(c.size, 0)
  assert.equal(await p, 2)
  // max 1: loading b does not evict a until b's value lands
  const q = c.fetch('b')
  assert.equal(c.get('a'), 2)
  assert.equal(await q, 3)
  assert.deepEqual([...c.keys()], ['b'])
})

test('fetch and memo without their methods', async () => {
  const c = new LRUCache<string, number>({ max: 10 })
  await assert.rejects(c.fetch('a'), /fetchMethod/)
  c.set('a', 1)
  assert.equal(await c.fetch('a'), 1)
  assert.throws(() => c.memo('b'), /memoMethod/)
  assert.equal(c.memo('a'), 1)
})

test('memo computes once per key', () => {
  let calls = 0
  const c = new LRUCache<string, number>({ max: 10, memoMethod: k => (calls++, k.length) })
  assert.equal(c.memo('abc'), 3)
  assert.equal(c.memo('abc'), 3)
  assert.equal(calls, 1)
})
