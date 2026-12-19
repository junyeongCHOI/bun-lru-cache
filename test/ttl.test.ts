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

// Counts calls to a timer global. Bun restores mock.method mocks again after the file ends,
// which would put mock.timers' fake back for the files that follow.
const counter = (name: 'setTimeout' | 'clearTimeout') => {
  const g = globalThis as unknown as Record<string, (...a: unknown[]) => unknown>
  const fn = g[name]!
  const c = { calls: 0, delays: [] as unknown[], restore: () => void (g[name] = fn) }
  g[name] = (...a) => (c.calls++, c.delays.push(a[1]), fn(...a))
  return c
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
    // b's bucket runs before b's new expiry and lists it again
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

    // a deleted entry's slot is skipped; clear cancels the timers
    c.set('c', 3).set('d', 4)
    c.delete('c')
    c.clear()
    tick(20)
    assert.equal(log.length, 4)

    // a later expiry is listed again when the first bucket runs; ttl 0 is skipped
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
  } finally {
    mock.timers.reset()
  }
})

test('ttlAutopurge shares one timer among entries that expire in the same span', () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  const timers = counter('setTimeout')
  const cleared = counter('clearTimeout')
  try {
    const log: string[] = []
    const { c, perf } = setup({ ttl: 60_000, ttlAutopurge: true, dispose: (_v, k, r) => r === 'expire' && log.push(k) })
    const tick = (ms: number) => {
      perf.t += ms
      mock.timers.tick(ms)
    }
    // ttl 60 s has a 512 ms span: expiries 61000 to 61009 all fall in the span ending at 61440
    for (let i = 0; i < 10; i++, tick(1)) c.set(String(i), i)
    assert.equal(timers.calls, 1)

    // an earlier expiry moves the entry to an earlier bucket
    c.set('0', 0, { ttl: 10 })
    c.set('8', 8, { ttl: 10 })
    assert.equal(timers.calls, 2)
    tick(11)
    assert.deepEqual(log, ['0', '8'])

    // a later expiry stays listed until the bucket runs, which lists it again
    c.set('1', 1, { ttl: 120_000 })
    assert.equal(timers.calls, 2)
    tick(61_439 - perf.t)
    assert.equal(c.size, 8)
    tick(1)
    assert.deepEqual(log, ['0', '8', '9', '2', '3', '4', '5', '6', '7'])
    assert.deepEqual([...c.keys()], ['1'])
    assert.equal(timers.calls, 3)

    // a bucket left empty loses its timer
    assert.equal(cleared.calls, 0)
    c.set('1', 1, { ttl: 10 })
    assert.equal(cleared.calls, 1)
    tick(11)
    assert.equal(c.size, 0)

    // spans stop at 1024 ms
    c.set('h', 1, { ttl: 3_600_000 })
    tick(3_600_000)
    assert.equal(c.size, 1)
    tick(1024)
    assert.equal(c.size, 0)

    // a span that already ended gets a delay of 0, not a negative one, which prints a warning
    c.set('p', 1, { ttl: 10, start: perf.t - 100 })
    tick(0)
    assert.equal(c.size, 0)
    assert.ok(timers.delays.every(ms => typeof ms === 'number' && ms >= 0), String(timers.delays))
    assert.equal(mock.timers.runAll(), undefined)
  } finally {
    timers.restore()
    cleared.restore()
    mock.timers.reset()
  }
})

test('ttlAutopurge keeps its listings when storage grows', () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const { c, perf } = setup({ max: 100, ttlAutopurge: true })
    const tick = (ms: number) => {
      perf.t += ms
      mock.timers.tick(ms)
    }
    for (let i = 0; i < 40; i++) c.set(String(i), i)
    c.set('0', 0, { ttl: 5 })
    tick(6)
    assert.equal(c.size, 39)
    assert.equal(c.has('0'), false)
    tick(5)
    assert.equal(c.size, 0)
  } finally {
    mock.timers.reset()
  }
})

test('ttlAutopurge lists 2^16 slots in one bucket', () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const max = 0x10000
    const { c, perf } = setup({ max, ttl: 1000, ttlAutopurge: true })
    for (let i = 0; i < max; i++) c.set(String(i), i)
    // moves the first slot out of the full list, which fills its place with the last one
    c.set('0', 0, { ttl: 5 })
    perf.t += 6
    mock.timers.tick(6)
    assert.equal(c.size, max - 1)
    // spans are 8 ms
    perf.t += 1010
    mock.timers.tick(1010)
    assert.equal(c.size, 0)
  } finally {
    mock.timers.reset()
  }
})

test('ttlAutopurge purges the rest of a bucket when dispose throws', () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const dispose = (v: number) => {
      if (v === 1) throw new Error('boom')
    }
    const { c, perf } = setup({ ttlAutopurge: true, dispose })
    c.set('a', 1).set('b', 2).set('c', 3)
    perf.t += 11
    assert.throws(() => mock.timers.tick(11), /boom/)
    assert.equal(c.size, 0)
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

test('a NaN start never expires', () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  const timers = counter('setTimeout')
  try {
    const { c, perf } = setup({ ttlAutopurge: true })
    c.load([['a', { value: 1, ttl: 10, start: NaN }]])
    c.set('b', 2, { start: NaN })
    assert.equal(timers.calls, 0)
    perf.t += 1e6
    mock.timers.tick(1e6)
    assert.equal(c.get('a'), 1)
    assert.equal(c.getRemainingTTL('b'), Infinity)
    assert.equal(c.info('b')!.ttl, undefined)
  } finally {
    timers.restore()
    mock.timers.reset()
  }
})

test('ttlAutopurge checks expiry against the current time, not the cached clock', () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  const timers = counter('setTimeout')
  try {
    const perf = { t: 1000, now: () => perf.t }
    const c = new LRUCache<string, number>({ max: 10, ttl: 200, ttlResolution: 500, ttlAutopurge: true, perf })
    c.set('a', 1)
    perf.t += 150
    mock.timers.tick(150)
    // caches the clock at 1150 for 500 ms
    c.has('a')
    const n = timers.calls
    perf.t += 60
    mock.timers.tick(60)
    assert.equal(c.size, 0)
    assert.equal(timers.calls, n)
  } finally {
    timers.restore()
    mock.timers.reset()
  }
})

test('ttlAutopurge does not abort a pending fetch when its entry expires', async () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const perf = { t: 1000, now: () => perf.t }
    const settle: { ok: (v: number) => void; fail: (e: Error) => void }[] = []
    const c = new LRUCache<string, number>({
      max: 10,
      ttl: 6400,
      ttlResolution: 0,
      ttlAutopurge: true,
      perf,
      fetchMethod: () => new Promise<number>((ok, fail) => settle.push({ ok, fail })),
    })
    const tick = (ms: number) => {
      perf.t += ms
      mock.timers.tick(ms)
    }
    // spans are 64 ms: expired, and not purged yet
    c.set('a', 1)
    tick(6401)
    assert.equal(c.size, 1)
    const p = c.fetch('a')
    tick(100)
    settle[0]!.ok(2)
    assert.equal(await p, 2)
    assert.equal(c.get('a'), 2)
    tick(6400 + 128)
    assert.equal(c.size, 0)

    // a refresh that fails keeps the stale value, which the next span purges
    c.set('b', 1)
    tick(6401)
    const q = c.fetch('b', { allowStaleOnFetchRejection: true })
    tick(100)
    settle[1]!.fail(new Error('down'))
    assert.equal(await q, 1)
    assert.equal(c.size, 1)
    tick(64)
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
