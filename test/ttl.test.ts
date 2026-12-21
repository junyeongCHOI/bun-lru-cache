import { mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { LRUCache, type Options } from '../src/index.ts'

// A manual clock. A custom perf is read on every check.
const setup = (o: Partial<Options<string, number>> = {}) => {
  const perf = { t: 1000, now: () => perf.t }
  const c = new LRUCache<string, number>({ max: 10, ttl: 10, perf, ...o })
  const tick = (ms: number) => {
    perf.t += ms
    mock.timers.tick(ms)
  }
  return { c, perf, tick }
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

// Replaces performance.now, the default clock.
const fakeNow = (now: () => number) => {
  const own = Object.getOwnPropertyDescriptor(performance, 'now')
  Object.defineProperty(performance, 'now', { value: now, configurable: true, writable: true })
  return () => (own ? Object.defineProperty(performance, 'now', own) : delete (performance as { now?: unknown }).now)
}

const withTimers = (fn: () => void) => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    fn()
  } finally {
    mock.timers.reset()
  }
}

type TimerGlobals = {
  setTimeout: (fn: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => ReturnType<typeof setTimeout>
  clearTimeout: typeof clearTimeout
}

const withTimerOverride = <K extends keyof TimerGlobals>(
  name: K, wrap: (original: TimerGlobals[K], restore: () => void) => TimerGlobals[K], run: () => void,
) => {
  const timers: TimerGlobals = globalThis
  const original = timers[name]
  const restore = () => { timers[name] = original }
  try {
    timers[name] = wrap(original, restore)
    run()
  } finally {
    restore()
  }
}

test('entries expire after their ttl', () => {
  const log: unknown[] = []
  const { c, perf } = setup({ dispose: (_v, k, r) => log.push([k, r]) })
  c.set('a', 1)
  perf.t += 10
  assert.equal(c.get('a'), 1)
  perf.t += 1
  assert.equal(c.has('a'), false)
  assert.equal(c.peek('a'), undefined)
  assert.deepEqual([...c.keys()], [])
  assert.equal(c.size, 1)
  assert.equal(c.get('a'), undefined)
  assert.equal(c.size, 0)
  assert.deepEqual(log, [['a', 'expire']])
})

test('per-entry ttl, ttl 0 and ttlOf', () => {
  const { c, perf } = setup({ ttl: 100 })
  c.set('a', 1)
  c.set('b', 2, 5)
  c.set('c', 3, 0)
  assert.equal(c.ttlOf('a'), 100)
  assert.equal(c.ttlOf('b'), 5)
  assert.equal(c.ttlOf('c'), Infinity)
  assert.equal(c.ttlOf('z'), 0)
  perf.t += 6
  assert.equal(c.has('b'), false)
  assert.equal(c.ttlOf('b'), 0)
  // set starts the ttl again
  perf.t += 50
  c.set('a', 1)
  assert.equal(c.ttlOf('a'), 100)
  perf.t += 1e9
  assert.equal(c.get('c'), 3)
  assert.throws(() => c.set('d', 4, -1), /ttl/)
  assert.throws(() => c.set('d', 4, NaN), /ttl/)
  assert.throws(() => c.set('d', 4, '5' as unknown as number), /ttl/)
  assert.equal(c.has('d'), false)
})

test('a cache with no default ttl takes per-entry ones', () => {
  const perf = { t: 1000, now: () => perf.t }
  const c = new LRUCache<string, number>({ max: 10, perf })
  c.set('a', 1)
  assert.equal(c.ttlOf('a'), Infinity)
  c.set('b', 2, 10)
  perf.t += 11
  assert.equal(c.get('a'), 1)
  assert.equal(c.get('b'), undefined)
  c.set('a', 1)
  assert.equal(c.ttlOf('a'), Infinity)
})

test('the first TTL preserves untimed entries beyond deleted slots', () => {
  const { c, perf } = setup({ ttl: 0 })
  c.set('a', 1).set('b', 2).set('c', 3)
  c.delete('a')
  c.set('b', 2, 10)
  c.set('d', 4)
  perf.t += 11
  assert.equal(c.get('b'), undefined)
  assert.equal(c.ttlOf('c'), Infinity)
  assert.equal(c.ttlOf('d'), Infinity)
})

test('TTLs survive storage growth', () => {
  const { c, perf } = setup({ max: 100, ttl: 0 })
  for (let i = 0; i < 50; i++) c.set(String(i), i, i + 1)
  perf.t += 25
  assert.equal(c.size, 50)
  assert.equal([...c.keys()].length, 26)
})

test('a clock can delete, replace or renew the entry being read', () => {
  let change: (() => void) | undefined
  const c: LRUCache<string, number> = new LRUCache({
    max: 1, ttl: 1,
    perf: { now() {
      const run = change
      change = undefined
      run?.()
      return run ? 2 : 0
    } },
  })
  c.set('a', 1)
  change = () => c.delete('a')
  assert.equal(c.get('a'), undefined)
  assert.equal(c.size, 0)
  for (const check of [
    () => assert.equal(c.get('a'), undefined),
    () => assert.equal(c.peek('a'), undefined),
    () => assert.equal(c.has('a'), false),
    () => assert.equal(c.ttlOf('a'), 0),
    () => assert.deepEqual([...c], []),
  ]) {
    c.set('a', 1, 10)
    change = () => c.set('b', 2, 0)
    check()
    assert.equal(c.get('b'), 2)
  }
  c.set('a', 1)
  change = () => c.set('a', 3, 0)
  assert.equal(c.get('a'), 3)
  c.set('a', 1)
  change = () => c.set('a', 4, 10)
  assert.equal(c.ttlOf('a'), 8)
})

test('the default clock is read at most once per ms', () => {
  withTimers(() => {
    let reads = 0
    let t = 0
    const restore = fakeNow(() => (reads++, t))
    try {
      const c = new LRUCache<string, number>({ max: 10, ttl: 100 })
      c.set('a', 1)
      for (let i = 0; i < 10; i++) c.get('a')
      assert.equal(reads, 1)
      // set() reads it every time
      c.set('b', 1)
      assert.equal(reads, 2)
      reads = 1
      t += 200
      assert.equal(c.get('a'), 1)
      mock.timers.tick(1)
      assert.equal(c.get('a'), undefined)
      assert.equal(reads, 2)
    } finally {
      restore()
    }
  })
})

test('autopurge deletes entries when they expire', () => {
  withTimers(() => {
    const log: unknown[] = []
    const { c, tick } = setup({ autopurge: true, dispose: (_v, k, r) => log.push([k, r]) })
    c.set('a', 1).set('b', 2)
    tick(5)
    // b's bucket runs before b's new expiry and lists it again
    c.set('b', 2)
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
    c.set('e', 6, 20)
    c.set('f', 7)
    c.set('f', 8, 0)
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
  })
})

test('reentrant timer registration preserves keys with the same or an earlier deadline', () => {
  for (const ttl of [5, 10]) withTimers(() => {
    const { c, tick } = setup({ autopurge: true })
    withTimerOverride('setTimeout', (schedule, restore) => (...args) => {
      restore()
      c.set('a', 2, ttl).set('b', 3, ttl)
      return schedule(...args)
    }, () => c.set('a', 1))
    assert.deepEqual([...c], [['b', 3], ['a', 2]])
    tick(ttl)
    assert.equal(c.size, 2)
    tick(1)
    assert.equal(c.size, 0)
  })
})

test('clearing during unref detaches the timer from a reused deadline', () => {
  const { c, perf } = setup({ autopurge: true })
  const callbacks: (() => void)[] = []
  let cancelled = 0
  withTimerOverride('setTimeout', () => (fn, _ms, ...args) => {
    const first = callbacks.push(() => fn(...args)) === 1
    return { unref() { if (first) c.clear() } } as ReturnType<typeof setTimeout>
  }, () => withTimerOverride('clearTimeout', () => () => { cancelled++ }, () => {
    c.set('a', 1).set('b', 2)
    assert.equal(cancelled, 1)
    perf.t += 11
    callbacks[0]!()
    assert.equal(c.size, 1)
    callbacks[1]!()
    assert.equal(c.size, 0)
  }))
})

test('failed rearming lets other keys expire and the same deadline be retried', () => {
  withTimers(() => {
    const expired: string[] = []
    const { c, tick } = setup({
      autopurge: true,
      dispose: (_v, k, reason) => { if (reason === 'expire') expired.push(k) },
    })
    c.set('a', 1).set('b', 2).set('a', 1, 20)
    const failure = new Error('failed to rearm')
    withTimerOverride('setTimeout', () => () => { throw failure },
      () => assert.throws(() => tick(11), error => error === failure))
    assert.deepEqual(expired, ['b'])
    assert.equal(c.size, 1)
    assert.equal(c.ttlOf('a'), 9)
    c.set('a', 1, 9)
    tick(10)
    assert.deepEqual(expired, ['b', 'a'])
    assert.equal(c.size, 0)
  })
})

test('a failed cancellation still moves a key to an earlier timer', () => {
  for (const shared of [true, false]) withTimers(() => {
    const { c, tick } = setup({ autopurge: true })
    if (shared) c.set('a', 1)
    c.set('b', 2, 20)
    const failure = new Error('failed to cancel')
    withTimerOverride('clearTimeout', cancel => timer => {
      cancel(timer)
      throw failure
    }, () => assert.throws(() => c.set('b', 3), error => error === failure))
    assert.equal(c.peek('b'), 3)
    tick(11)
    assert.equal(c.size, 0)
  })
})

test('clear finishes cancelling and preserves a key added by the failing hook', () => {
  withTimers(() => {
    const events: [string, string][] = []
    const { c, tick } = setup({ autopurge: true, dispose: (_v, k, reason) => { events.push([k, reason]) } })
    c.set('a', 1).set('b', 2, 20)
    const failure = new Error('first cancellation failed')
    let calls = 0
    withTimerOverride('clearTimeout', cancel => timer => {
      cancel(timer)
      if (++calls === 1) {
        c.set('new', 3)
        throw failure
      }
    }, () => assert.throws(() => c.clear(), error => error === failure))
    assert.equal(calls, 2)
    assert.deepEqual(events, [['a', 'delete'], ['b', 'delete']])
    assert.deepEqual([...c], [['new', 3]])
    tick(11)
    assert.deepEqual(events, [['a', 'delete'], ['b', 'delete'], ['new', 'expire']])
    assert.equal(c.size, 0)
  })
})

test('autopurge shares one timer among entries that expire in the same span', () => {
  withTimers(() => {
    // after mock.timers.enable, to count calls to its fakes
    const timers = counter('setTimeout')
    const cleared = counter('clearTimeout')
    try {
      const log: string[] = []
      const { c, perf, tick } = setup({
        ttl: 60_000,
        autopurge: true,
        dispose: (_v, k, r) => r === 'expire' && log.push(k),
      })
      // ttl 60 s has a 512 ms span: expiries 61000 to 61009 all fall in the span ending at 61440
      for (let i = 0; i < 10; i++, tick(1)) c.set(String(i), i)
      assert.equal(timers.calls, 1)

      // an earlier expiry moves the entry to an earlier bucket
      c.set('0', 0, 10)
      c.set('8', 8, 10)
      assert.equal(timers.calls, 2)
      tick(11)
      assert.deepEqual(log, ['0', '8'])

      // a later expiry stays listed until the bucket runs, which lists it again
      c.set('1', 1, 120_000)
      assert.equal(timers.calls, 2)
      tick(61_439 - perf.t)
      assert.equal(c.size, 8)
      tick(1)
      assert.deepEqual(log, ['0', '8', '9', '2', '3', '4', '5', '6', '7'])
      assert.deepEqual([...c.keys()], ['1'])
      assert.equal(timers.calls, 3)

      // a bucket left empty loses its timer
      assert.equal(cleared.calls, 0)
      c.set('1', 1, 10)
      assert.equal(cleared.calls, 1)
      tick(11)
      assert.equal(c.size, 0)

      // spans stop at 1024 ms
      c.set('h', 1, 3_600_000)
      tick(3_600_000)
      assert.equal(c.size, 1)
      tick(1024)
      assert.equal(c.size, 0)
      assert.equal(mock.timers.runAll(), undefined)
    } finally {
      timers.restore()
      cleared.restore()
    }
  })
})

test('set counts the ttl from the time of the set, even after long synchronous work', () => {
  withTimers(() => {
    const timers = counter('setTimeout')
    let t = 1000
    const restore = fakeNow(() => t)
    try {
      const c = new LRUCache<string, number>({ max: 10, ttl: 10, autopurge: true })
      // caches the clock at 1000; a long synchronous task then moves the time far ahead
      c.set('x', 1)
      t = 5000
      c.set('a', 1)
      assert.equal(c.ttlOf('a'), 10)
      // a negative delay would print a warning
      assert.ok(timers.delays.every(ms => typeof ms === 'number' && ms >= 0), String(timers.delays))
      t = 5009
      mock.timers.tick(1)
      assert.equal(c.get('a'), 1)
      assert.equal(c.has('x'), false)
      t = 5011
      mock.timers.tick(10)
      assert.equal(c.size, 0)
    } finally {
      restore()
      timers.restore()
    }
  })
})

test('a clock that throws leaves the cache unchanged', () => {
  withTimers(() => {
    let fail = false
    const perf = { t: 1000, now: () => (fail ? (fail = false, assert.fail('clock')) : perf.t) }
    const log: string[] = []
    const c = new LRUCache<string, number>({ max: 2, ttl: 10, autopurge: true, perf, dispose: (_v, k) => log.push(k) })
    c.set('a', 1, 100).set('b', 2, 100)
    fail = true
    assert.throws(() => c.set('c', 3, 5), /clock/)
    assert.deepEqual([...c.keys()], ['b', 'a'])
    assert.deepEqual(log, [])
    // the slots keep working, in earlier and later buckets
    c.set('a', 1, 5).set('c', 3, 50)
    assert.deepEqual(log, ['b'])
    perf.t += 6
    mock.timers.tick(6)
    assert.deepEqual([...c.keys()], ['c'])
    // a purge whose clock throws leaves its entries to expire when read, or to be listed again
    perf.t += 50
    fail = true
    assert.throws(() => mock.timers.tick(50), /clock/)
    assert.equal(c.size, 1)
    c.set('c', 3, 5)
    perf.t += 6
    mock.timers.tick(6)
    assert.equal(c.size, 0)
  })
})

test('autopurge keeps its listings when storage grows', () => {
  withTimers(() => {
    const { c, tick } = setup({ max: 100, autopurge: true })
    for (let i = 0; i < 40; i++) c.set(String(i), i)
    c.set('0', 0, 5)
    tick(6)
    assert.equal(c.size, 39)
    assert.equal(c.has('0'), false)
    tick(5)
    assert.equal(c.size, 0)
  })
})

test('autopurge lists 2^16 slots in one bucket, and keeps order in batched caches', () => {
  for (const max of [0x10000, 0x10001]) {
    withTimers(() => {
      const { c, tick } = setup({ max, ttl: 1000, autopurge: true })
      for (let i = 0; i < max; i++) c.set(String(i), i)
      // moves the first slot out of the full list, which fills its place with the last one
      c.set('0', 0, 5)
      c.get('1')
      tick(6)
      assert.equal(c.size, max - 1)
      assert.deepEqual([...c.keys()].slice(0, 2), ['1', String(max - 1)])
      // spans are 8 ms
      tick(1010)
      assert.equal(c.size, 0)
    })
  }
})

test('autopurge purges the rest of a bucket when dispose throws', () => {
  withTimers(() => {
    const dispose = (v: number) => {
      if (v === 1) throw new Error('boom')
    }
    const { c, perf } = setup({ autopurge: true, dispose })
    c.set('a', 1).set('b', 2).set('c', 3)
    perf.t += 11
    assert.throws(() => mock.timers.tick(11), /boom/)
    assert.equal(c.size, 0)
  })
})

test('pending autopurge timers do not keep a dropped cache alive', async () => {
  const bun = (globalThis as { Bun?: { gc: (sync: boolean) => void } }).Bun
  const gc = bun ? () => bun.gc(true) : (setFlagsFromString('--expose-gc'), runInNewContext('gc'))
  const refs = Array.from({ length: 10 }, () => {
    const c = new LRUCache<number, object>({ max: 10, ttl: 3_600_000, autopurge: true })
    c.set(1, {})
    return new WeakRef(c)
  })
  for (let i = 0; i < 5; i++) {
    gc()
    await new Promise(r => setTimeout(r, 5))
  }
  assert.ok(refs.filter(r => r.deref()).length <= 2)
})
