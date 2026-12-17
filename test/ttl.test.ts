import { mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { LRUCache } from '../src/index.ts'

// A manual clock; ttlResolution 0 reads it on every check.
const setup = (o: Partial<LRUCache.OptionsBase<string, number, unknown>> = {}) => {
  const perf = { t: 1000, now: () => perf.t }
  const c = new LRUCache<string, number>({ max: 10, ttl: 10, ttlResolution: 0, perf, ...o })
  return { c, perf }
}

test('entries go stale after ttl', () => {
  const { c, perf } = setup()
  c.set('a', 1)
  perf.t += 10
  assert.equal(c.get('a'), 1)
  perf.t += 1
  assert.equal(c.has('a'), false)
  assert.equal(c.peek('a'), undefined)
  assert.equal(c.peek('a', { allowStale: true }), 1)
  assert.equal(c.size, 1)
  assert.equal(c.get('a'), undefined)
  assert.equal(c.size, 0)
})

test('allowStale returns a stale value once', () => {
  const { c, perf } = setup({ allowStale: true })
  c.set('a', 1)
  perf.t += 11
  assert.equal(c.get('a'), 1)
  assert.equal(c.get('a'), undefined)
})

test('noDeleteOnStaleGet keeps stale entries', () => {
  const { c, perf } = setup({ noDeleteOnStaleGet: true })
  c.set('a', 1)
  perf.t += 11
  assert.equal(c.get('a'), undefined)
  assert.equal(c.get('a', { allowStale: true }), 1)
  assert.equal(c.size, 1)
})

test('updateAgeOnGet and updateAgeOnHas reset the age', () => {
  const { c, perf } = setup()
  c.set('a', 1).set('b', 2)
  perf.t += 8
  c.get('a', { updateAgeOnGet: true })
  c.has('b', { updateAgeOnHas: true })
  perf.t += 8
  assert.equal(c.get('a'), 1)
  assert.equal(c.has('b'), true)
  perf.t += 3
  assert.equal(c.get('a'), undefined)
  assert.equal(c.has('b'), false)
})

test('per-entry ttl, noUpdateTTL and getRemainingTTL', () => {
  const { c, perf } = setup({ ttl: 100 })
  c.set('a', 1, { ttl: 5 })
  c.set('b', 1, { ttl: 0 })
  assert.equal(c.getRemainingTTL('a'), 5)
  assert.equal(c.getRemainingTTL('b'), Infinity)
  assert.equal(c.getRemainingTTL('x'), 0)
  perf.t += 3
  c.set('a', 2, { noUpdateTTL: true })
  assert.equal(c.getRemainingTTL('a'), 2)
  c.set('a', 3)
  assert.equal(c.getRemainingTTL('a'), 100)
  c.set('c', 1, { start: perf.t - 99 })
  assert.equal(c.getRemainingTTL('c'), 1)

  // no ttl option: TTL storage starts with the first set() that has one
  const plain = new LRUCache<string, number>({ max: 2, ttlResolution: 0, perf })
  plain.set('a', 1)
  assert.equal(plain.getRemainingTTL('a'), Infinity)
  plain.set('b', 1, { ttl: 10 })
  assert.equal(plain.getRemainingTTL('a'), Infinity)
  assert.equal(plain.getRemainingTTL('b'), 10)
  perf.t += 11
  assert.equal(plain.get('b'), undefined)
  assert.equal(plain.get('a'), 1)

  // ttl is a plain property: a value assigned later applies to later sets
  const late = new LRUCache<string, number>({ max: 2, ttlResolution: 0, perf })
  late.ttl = 10
  late.set('a', 1)
  assert.equal(late.getRemainingTTL('a'), 10)
})

test('TTLs survive storage growth', () => {
  const { c, perf } = setup({ max: 100 })
  for (let i = 0; i < 40; i++) {
    c.set(String(i), i)
    perf.t++
  }
  // slots grew from 16 to 64 while TTLs were tracked
  assert.equal(c.getRemainingTTL('0'), 10 - 40)
  assert.equal(c.getRemainingTTL('39'), 9)
  assert.equal(c.get('35'), 35)
  assert.equal(c.get('25'), undefined)
})

test('a ttl that starts at time 0 expires', () => {
  const { c, perf } = setup()
  perf.t = 0
  c.set('a', 1)
  perf.t = 11
  assert.equal(c.get('a'), undefined)
})

test('purgeStale and iteration skip stale entries', () => {
  const { c, perf } = setup()
  c.set('a', 1).set('b', 2, { ttl: 100 }).set('c', 3)
  perf.t += 11
  assert.deepEqual([...c.keys()], ['b'])
  assert.deepEqual([...c.rvalues()], [2])
  assert.equal(
    c.find(() => true),
    2,
  )
  assert.equal(c.dump().length, 3)
  assert.equal(c.purgeStale(), true)
  assert.equal(c.purgeStale(), false)
  assert.equal(c.size, 1)
})

test('ttlAutopurge deletes entries when they expire', () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const log: unknown[] = []
    const { c, perf } = setup({ ttlAutopurge: true, dispose: (_v, k, r) => log.push([k, r]) })
    const tick = (ms: number) => {
      perf.t += ms
      mock.timers.tick(ms)
    }
    c.set('a', 1).set('b', 2)
    tick(5)
    // b's timer fires early and re-arms itself
    c.get('b', { updateAgeOnGet: true })
    tick(6)
    assert.deepEqual(log, [['a', 'expire']])
    assert.equal(c.size, 1)
    tick(5)
    assert.deepEqual(log, [
      ['a', 'expire'],
      ['b', 'expire'],
    ])
    assert.equal(c.size, 0)

    // delete and clear cancel the timers
    c.set('c', 3).set('d', 4)
    c.delete('c')
    c.clear()
    tick(20)
    assert.equal(log.length, 4)

    // set replaces the timer; ttl 0 removes it
    c.set('e', 5)
    tick(5)
    c.set('e', 6, { ttl: 20 })
    c.set('f', 7)
    c.set('f', 8, { ttl: 0 })
    tick(10)
    assert.equal(c.size, 2)
    tick(11)
    assert.deepEqual(log.slice(4), [
      ['e', 'set'],
      ['f', 'set'],
      ['e', 'expire'],
    ])
    assert.equal(c.get('f'), 8)
    assert.equal(mock.timers.runAll(), undefined)
    assert.equal(c.size, 1)

    // pop and eviction cancel the timer of the entry they remove
    const one = setup({ max: 1, ttlAutopurge: true }).c
    one.set('x', 1)
    const cleared = mock.method(globalThis, 'clearTimeout')
    one.pop()
    one.set('y', 2).set('z', 3)
    assert.equal(cleared.mock.callCount(), 2)
    cleared.mock.restore()
  } finally {
    mock.timers.reset()
  }
})

test('ttlResolution limits clock reads', () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    let reads = 0
    const perf = { now: () => (reads++, 1000) }
    const c = new LRUCache<string, number>({ max: 10, ttl: 100, ttlResolution: 50, perf })
    c.set('a', 1)
    const before = reads
    for (let i = 0; i < 10; i++) c.get('a')
    assert.equal(reads - before, 1)
    mock.timers.tick(50)
    c.get('a')
    assert.equal(reads - before, 2)
  } finally {
    mock.timers.reset()
  }
})

test('ttlAutopurge purges as soon as a reset age expires', () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const { c, perf } = setup({ ttlAutopurge: true })
    const tick = () => {
      perf.t++
      mock.timers.tick(1)
    }
    c.set('a', 1)
    tick()
    // now expires at 1011, exactly when the first timer fires
    c.get('a', { updateAgeOnGet: true })
    while (perf.t < 1011) tick()
    assert.equal(c.size, 1)
    tick()
    assert.equal(c.size, 0)
  } finally {
    mock.timers.reset()
  }
})

test('pending autopurge timers do not keep a dropped cache alive', async () => {
  const bun = (globalThis as { Bun?: { gc: (sync: boolean) => void } }).Bun
  const gc = bun ? () => bun.gc(true) : (setFlagsFromString('--expose-gc'), runInNewContext('gc'))
  const refs = Array.from({ length: 10 }, () => {
    const c = new LRUCache<number, object>({ max: 10, ttl: 3_600_000, ttlAutopurge: true })
    c.set(1, {})
    return new WeakRef(c)
  })
  for (let i = 0; i < 5; i++) {
    gc()
    await new Promise(r => setTimeout(r, 5))
  }
  assert.ok(refs.filter(r => r.deref()).length <= 2)
})
