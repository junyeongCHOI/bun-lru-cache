import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LRUCache } from '../src/index.ts'

const keys = (c: LRUCache<any, any, any>) => [...c.keys()]
const clock = (t = 1000) => {
  const c = { t, now: () => c.t }
  return c
}

test('validates options', () => {
  const bad = (o: object, msg: RegExp) => assert.throws(() => new LRUCache(o as never), msg)
  bad({}, /At least one of max, maxSize, or ttl is required/)
  bad({ max: -1 }, /max option must be a nonnegative integer/)
  bad({ max: 1.5 }, /max option must be a nonnegative integer/)
  bad({ max: 2 ** 32 + 1 }, /invalid max value/)
  bad({ maxSize: -1 }, /maxSize must be a positive integer/)
  bad({ max: 1, maxEntrySize: 1.5 }, /maxEntrySize must be a positive integer/)
  bad({ maxSize: 5, maxEntrySize: 6 }, /maxEntrySize cannot be larger than maxSize/)
  bad({ max: 1, sizeCalculation: () => 1 }, /cannot set sizeCalculation without setting maxSize/)
  bad({ maxSize: 1, sizeCalculation: 1 }, /sizeCalculation set to non-function/)
  bad({ max: 1, ttl: -1 }, /ttl must be a positive integer/)
  bad({ max: 1, fetchMethod: 1 }, /fetchMethod must be a function/)
  bad({ max: 1, memoMethod: 1 }, /memoMethod must be a function/)
  bad({ max: 1, perf: {} }, /perf option must have a now\(\) method/)
  bad({ max: 1, staleFetchTimeout: 1.5 }, /staleFetchTimeout must be a positive integer/)
  bad({ max: 1, backgroundFetchSize: -1 }, /backgroundFetchSize must be a nonnegative integer/)
})

test('exposes options', () => {
  const perf = clock()
  const [dispose, disposeAfter, onInsert, memoMethod] = [() => {}, () => {}, () => {}, () => 1]
  const c = new LRUCache<string, number>({
    max: 3,
    maxSize: 9,
    sizeCalculation: () => 1,
    dispose,
    disposeAfter,
    onInsert,
    memoMethod,
    perf,
  })
  assert.equal(c.max, 3)
  assert.equal(c.maxSize, 9)
  assert.equal(c.maxEntrySize, 9)
  assert.equal(c.dispose, dispose)
  assert.equal(c.disposeAfter, disposeAfter)
  assert.equal(c.onInsert, onInsert)
  assert.equal(c.memoMethod, memoMethod)
  assert.equal(c.perf, perf)
  assert.equal(c.fetchMethod, undefined)
  assert.equal(c.ttlResolution, 1)
  assert.equal(Object.prototype.toString.call(c), '[object LRUCache]')
  // an invalid ttlResolution falls back to 1
  assert.equal(new LRUCache({ max: 1, ttlResolution: -5 }).ttlResolution, 1)
  assert.equal(new LRUCache({ max: 1, ttlResolution: 0 }).ttlResolution, 0)
})

test('get, set, has, peek, delete, clear', () => {
  const c = new LRUCache<string, number>({ max: 3 })
  assert.equal(c.set('a', 1), c)
  c.set('b', 2).set('c', 3)
  assert.equal(c.size, 3)
  assert.equal(c.get('a'), 1)
  assert.equal(c.get('x'), undefined)
  assert.equal(c.has('b'), true)
  assert.equal(c.has('x'), false)
  assert.equal(c.peek('c'), 3)
  // has() and peek() do not change recency
  assert.deepEqual(keys(c), ['a', 'c', 'b'])
  assert.equal(c.delete('a'), true)
  assert.equal(c.delete('a'), false)
  c.set('b', undefined)
  assert.deepEqual(keys(c), ['c'])
  c.clear()
  assert.equal(c.size, 0)
  assert.equal(c.get('c'), undefined)
  c.set('d', 4)
  assert.deepEqual([...c], [['d', 4]])
})

test('evicts the least recently used entry', () => {
  const c = new LRUCache<number, number>({ max: 3 })
  for (let i = 0; i < 3; i++) c.set(i, i)
  c.get(0)
  c.set(3, 3)
  assert.deepEqual(keys(c), [3, 0, 2])
  assert.equal(c.pop(), 2)
  assert.deepEqual(keys(c), [3, 0])
  c.set(0, 10)
  assert.deepEqual([...c.entries()], [[0, 10], [3, 3]])
  assert.equal(c.pop(), 3)
  assert.equal(c.pop(), 10)
  assert.equal(c.pop(), undefined)
})

test('grows storage up to max, or without bound', () => {
  const c = new LRUCache<number, number>({ max: 100 })
  for (let i = 0; i < 250; i++) c.set(i, i)
  assert.equal(c.size, 100)
  assert.deepEqual([...c.rkeys()], Array.from({ length: 100 }, (_, i) => i + 150))

  const u = new LRUCache<number, number>({ maxSize: 1000, sizeCalculation: () => 1 })
  for (let i = 0; i < 500; i++) u.set(i, i)
  assert.equal(u.size, 500)
  assert.equal(u.calculatedSize, 500)
  assert.equal(u.get(0), 0)
  assert.equal(u.get(499), 499)
})

test('keeps recency order at 2^16 slots, the most that 16-bit links hold', () => {
  for (const max of [0x10000, 0x10001]) {
    const c = new LRUCache<number, number>({ max })
    for (let i = 0; i <= max; i++) c.set(i, i)
    assert.equal(c.size, max)
    assert.equal(c.has(0), false)
    c.get(1)
    c.set(max + 1, 0)
    const k = [...c.rkeys()]
    assert.deepEqual([k[0], k[1], k.at(-2), k.at(-1)], [3, 4, 1, max + 1])
    assert.equal(k.length, max)
  }
})

test('iterates in recency order', () => {
  const c = new LRUCache<number, string>({ max: 5 })
  for (let i = 0; i < 5; i++) c.set(i, String(i))
  assert.deepEqual([...c.keys()], [4, 3, 2, 1, 0])
  assert.deepEqual([...c.rkeys()], [0, 1, 2, 3, 4])
  assert.deepEqual([...c.values()], ['4', '3', '2', '1', '0'])
  assert.deepEqual([...c.rvalues()], ['0', '1', '2', '3', '4'])
  assert.deepEqual([...c.entries()][0], [4, '4'])
  assert.deepEqual([...c.rentries()][0], [0, '0'])
  assert.deepEqual([...c], [...c.entries()])

  const seen: number[] = []
  const thisp = {}
  c.forEach(function (this: unknown, _v, k, self) {
    assert.equal(this, thisp)
    assert.equal(self, c)
    seen.push(k)
  }, thisp)
  c.rforEach((_v, k) => seen.push(k))
  assert.deepEqual(seen, [4, 3, 2, 1, 0, 0, 1, 2, 3, 4])

  // find() returns the value through get(), so it becomes most recent
  assert.equal(
    c.find(v => v === '2'),
    '2',
  )
  assert.equal(keys(c)[0], 2)
  assert.equal(
    c.find(v => v === 'x'),
    undefined,
  )
})

test('iteration visits each entry once while the cache changes', () => {
  const c = new LRUCache<number, number>({ max: 10 })
  for (let i = 0; i < 10; i++) c.set(i, i)

  const got: number[] = []
  for (const k of c.keys()) got.push(k), c.get(k)
  assert.deepEqual(got, [9, 8, 7, 6, 5, 4, 3, 2, 1, 0])
  assert.deepEqual(keys(c), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9])

  const deleted: number[] = []
  for (const k of c.rkeys()) {
    deleted.push(k)
    if (k % 2) c.delete(k)
  }
  assert.deepEqual(deleted, [9, 8, 7, 6, 5, 4, 3, 2, 1, 0])
  assert.deepEqual(keys(c), [0, 2, 4, 6, 8])

  const set: number[] = []
  for (const k of c.keys()) set.push(k), c.set(k + 100, k)
  assert.deepEqual(set, [0, 2, 4, 6, 8])
  assert.equal(c.size, 10)
})

test('maxSize evicts by size', () => {
  const c = new LRUCache<string, string>({ maxSize: 10, sizeCalculation: v => v.length })
  c.set('a', 'xxxx').set('b', 'xxxx')
  assert.equal(c.calculatedSize, 8)
  c.set('c', 'xxx')
  assert.deepEqual(keys(c), ['c', 'b'])
  assert.equal(c.calculatedSize, 7)
  c.set('b', 'x', { size: 5 })
  assert.equal(c.calculatedSize, 8)
  assert.equal(c.info('b')?.size, 5)

  // larger than maxEntrySize (= maxSize): not stored, and an old value is removed
  const s: LRUCache.Status<string, string> = {}
  c.set('big', 'x'.repeat(11), { status: s })
  assert.equal(s.set, 'miss')
  assert.equal(s.maxEntrySizeExceeded, true)
  assert.equal(c.has('big'), false)
  c.set('c', 'x'.repeat(11))
  assert.equal(c.has('c'), false)
  assert.equal(c.calculatedSize, 5)

  // setting the same (mutated) value again recalculates its size
  const arr = [1]
  const a = new LRUCache<string, number[]>({ max: 5, maxEntrySize: 3, sizeCalculation: v => v.length })
  a.set('k', arr)
  arr.push(2, 3)
  a.set('k', arr)
  assert.equal(a.calculatedSize, 3)
  arr.push(4)
  a.set('k', arr)
  assert.equal(a.has('k'), false)
  assert.equal(a.calculatedSize, 0)
})

test('rejects bad sizes', () => {
  const plain = new LRUCache<string, string>({ max: 1 })
  assert.throws(() => plain.set('a', 'b', { size: 1 }), /cannot set size without setting maxSize/)
  const sized = new LRUCache<string, string>({ maxSize: 10 })
  assert.throws(() => sized.set('a', 'b'), /invalid size value/)
  const bad = new LRUCache<string, string>({ maxSize: 10, sizeCalculation: () => 0 })
  assert.throws(() => bad.set('a', 'b'), /sizeCalculation return invalid/)
  assert.throws(() => sized.set('a', 'b', { sizeCalculation: 1 as never }), /sizeCalculation must be a function/)
  assert.equal(sized.size, 0)
})

test('dispose, disposeAfter and onInsert get the reason', () => {
  const log: unknown[] = []
  const c = new LRUCache<string, number>({
    max: 2,
    dispose: (v, k, r) => log.push(['dispose', k, v, r]),
    disposeAfter: (v, k, r) => log.push(['after', k, v, r]),
    onInsert: (v, k, r) => log.push(['insert', k, v, r]),
  })
  c.set('a', 1)
  c.set('a', 1)
  c.set('a', 2)
  c.set('b', 1)
  c.set('c', 1)
  c.delete('b')
  c.set('c', 2, { noDisposeOnSet: true })
  c.clear()
  assert.deepEqual(log, [
    ['insert', 'a', 1, 'add'],
    ['insert', 'a', 1, 'update'],
    ['dispose', 'a', 1, 'set'],
    ['insert', 'a', 2, 'replace'],
    ['after', 'a', 1, 'set'],
    ['insert', 'b', 1, 'add'],
    ['dispose', 'a', 2, 'evict'],
    ['insert', 'c', 1, 'add'],
    ['after', 'a', 2, 'evict'],
    ['dispose', 'b', 1, 'delete'],
    ['after', 'b', 1, 'delete'],
    ['insert', 'c', 2, 'replace'],
    ['dispose', 'c', 2, 'delete'],
    ['after', 'c', 2, 'delete'],
  ])
})

test('disposeAfter may change the cache', () => {
  const after: string[] = []
  const c: LRUCache<string, number> = new LRUCache<string, number>({
    max: 1,
    disposeAfter: (_v, k) => {
      after.push(k)
      if (k === 'a') c.set('c', 3)
    },
  })
  c.set('a', 1)
  c.set('b', 2)
  assert.deepEqual(after, ['a', 'b'])
  assert.deepEqual(keys(c), ['c'])
})

test('status reports what an operation did', () => {
  const perf = clock()
  const c = new LRUCache<string, number>({ max: 2, ttl: 100, ttlResolution: 0, perf })
  const st = (fn: (s: LRUCache.Status<string, number>) => unknown) => {
    const s: LRUCache.Status<string, number> = {}
    fn(s)
    return s
  }
  const ttl = { ttl: 100, start: 1000, now: 1000, remainingTTL: 100 }
  assert.deepEqual(
    st(s => c.set('a', 1, { status: s })),
    { set: 'add', value: 1, ...ttl },
  )
  assert.deepEqual(
    st(s => c.set('a', 2, { status: s })),
    { set: 'replace', value: 2, oldValue: 1, ...ttl },
  )
  assert.deepEqual(
    st(s => c.get('a', { status: s })),
    { get: 'hit', ...ttl },
  )
  assert.deepEqual(
    st(s => c.get('x', { status: s })),
    { get: 'miss' },
  )
  assert.deepEqual(
    st(s => c.has('a', { status: s })),
    { has: 'hit', ...ttl },
  )
  assert.deepEqual(
    st(s => c.peek('x', { status: s })),
    { peek: 'miss' },
  )
  perf.t += 101
  assert.deepEqual(
    st(s => c.peek('a', { status: s })),
    { peek: 'stale' },
  )
  assert.deepEqual(
    st(s => c.get('a', { status: s, allowStale: true })),
    { get: 'stale', returnedStale: true, ttl: 100, start: 1000, now: 1101, remainingTTL: -1 },
  )
  assert.deepEqual(
    st(s => c.set('b', undefined, { status: s })),
    { set: 'deleted' },
  )
})

test('info, dump and load', () => {
  const perf = clock()
  const opts = { max: 5, maxSize: 100, ttl: 1000, ttlResolution: 0, sizeCalculation: () => 2, perf }
  const c = new LRUCache<string, number>(opts)
  c.set('a', 1).set('b', 2, { ttl: 0 }).set('c', 3, { size: 5 })
  perf.t += 100

  const info = c.info('a')!
  assert.equal(info.value, 1)
  assert.equal(info.ttl, 900)
  assert.equal(info.size, 2)
  assert.equal(c.info('x'), undefined)

  const d = c.dump()
  assert.deepEqual(
    d.map(([k, e]) => [k, e.value, e.ttl, e.size]),
    [
      ['a', 1, 1000, 2],
      ['b', 2, 0, 2],
      ['c', 3, 1000, 5],
    ],
  )
  assert.ok(Math.abs(Date.now() - 100 - d[0]![1].start!) <= 2)

  // a cache with another clock picks up the remaining TTL
  const other = new LRUCache<string, number>({ ...opts, perf: clock(50_000) })
  other.load(d)
  assert.deepEqual([...other.entries()], [...c.entries()])
  assert.ok(Math.abs(other.getRemainingTTL('a') - 900) <= 2)
  assert.equal(other.getRemainingTTL('b'), Infinity)
  assert.equal(other.calculatedSize, 9)
})

test('a throwing callback still completes the operation, then rethrows', () => {
  let fail = false
  const disposed: number[] = []
  const c = new LRUCache<number, number>({
    max: 3,
    maxSize: 30,
    sizeCalculation: v => v,
    dispose: v => {
      disposed.push(v)
      if (fail) throw new Error('dispose')
    },
  })
  c.set(1, 1).set(2, 2).set(3, 3)
  fail = true
  assert.throws(() => c.set(4, 4), /dispose/)
  assert.deepEqual(keys(c), [4, 3, 2])
  assert.equal(c.calculatedSize, 9)
  assert.throws(() => c.delete(2), /dispose/)
  assert.equal(c.has(2), false)
  assert.equal(c.calculatedSize, 7)
  // every entry is still disposed
  assert.throws(() => c.clear(), /dispose/)
  assert.equal(c.size, 0)
  assert.equal(c.calculatedSize, 0)
  assert.deepEqual(disposed, [1, 2, 3, 4])

  const perf = clock()
  const ins = new LRUCache<string, number>({
    max: 2,
    ttl: 10,
    ttlResolution: 0,
    perf,
    onInsert: () => {
      throw new Error('insert')
    },
  })
  assert.throws(() => ins.set('a', 1), /insert/)
  assert.equal(ins.getRemainingTTL('a'), 10)

  const after: number[] = []
  const queue = new LRUCache<number, number>({
    max: 3,
    disposeAfter: v => {
      after.push(v)
      throw new Error('after ' + v)
    },
  })
  queue.set(1, 1).set(2, 2)
  assert.throws(() => queue.clear(), /after 1/)
  assert.deepEqual(after, [1, 2])
})

test('purgeStale and load finish before rethrowing', () => {
  const perf = clock()
  let fail = true
  const dispose = () => {
    if (fail) {
      fail = false
      throw new Error('dispose')
    }
  }
  const c = new LRUCache<string, number>({ max: 10, ttl: 10, ttlResolution: 0, perf, dispose })
  c.set('a', 1).set('b', 2).set('c', 3)
  perf.t += 11
  assert.throws(() => c.purgeStale(), /dispose/)
  assert.equal(c.size, 0)
  c.set('a', 1)
  fail = true
  assert.throws(() => c.load([['x', { value: 1 }], ['y', { value: 2 }]]), /dispose/)
  assert.deepEqual(keys(c), ['y', 'x'])
  const onInsert = (v: number) => {
    if (v === 1) throw new Error('insert')
  }
  const ins = new LRUCache<string, number>({ max: 10, onInsert })
  assert.throws(() => ins.load([['x', { value: 1 }], ['y', { value: 2 }]]), /insert/)
  assert.deepEqual(keys(ins), ['y', 'x'])
})

test('clear ends when dispose reads or sets an entry', () => {
  for (const touch of ['get', 'set']) {
    let calls = 0
    const c: LRUCache<number, number> = new LRUCache<number, number>({
      max: 10,
      dispose: (_v, k, r) => {
        calls++
        // moves another entry to the tail while clear walks the list
        if (r === 'delete') touch === 'get' ? c.get((k + 1) % 3) : c.set((k + 1) % 3, (k + 1) % 3)
      },
    })
    c.set(0, 0).set(1, 1).set(2, 2)
    c.clear()
    assert.equal(calls, 3)
    assert.equal(c.size, 0)
  }
})
