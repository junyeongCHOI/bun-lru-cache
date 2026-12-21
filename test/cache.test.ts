import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LRUCache, type DisposeReason } from '../src/index.ts'

const fill = (c: LRUCache<string, number>, n: number) => {
  for (let i = 0; i < n; i++) c.set(String(i), i)
  return c
}

test('validates options', () => {
  const bad: [object, RegExp][] = [
    [{}, /max or maxSize/],
    [{ max: -1 }, /max/],
    [{ max: 1.5 }, /max/],
    [{ max: 2 ** 32 + 1 }, /max/],
    [{ maxSize: -1 }, /maxSize/],
    [{ maxSize: 10 }, /sizeOf/],
    [{ max: 1, ttl: -1 }, /ttl/],
    [{ max: 1, ttl: NaN }, /ttl/],
    [{ max: 1, ttl: '60000' }, /ttl/],
    [{ max: 1, ttl: null }, /ttl/],
    [{ max: 1, dispose: 1 }, /dispose/],
    [{ max: 1, fetchMethod: 'x' }, /fetchMethod/],
    [{ max: 1, memoMethod: {} }, /memoMethod/],
    [{ max: 1, perf: {} }, /perf/],
  ]
  for (const [o, re] of bad) assert.throws(() => new LRUCache(o as never), re, JSON.stringify(o))
  const c = new LRUCache({ max: 3, ttl: 5 })
  assert.equal(c.max, 3)
  assert.equal(c.maxSize, 0)
  assert.equal(c.ttl, 5)
})

test('get, set, has, peek, delete, clear', () => {
  const c = new LRUCache<string, number>({ max: 3 })
  assert.equal(c.get('a'), undefined)
  assert.equal(c.set('a', 1), c)
  c.set('b', 2)
  assert.equal(c.get('a'), 1)
  assert.equal(c.peek('b'), 2)
  assert.equal(c.has('b'), true)
  assert.equal(c.has('z'), false)
  assert.equal(c.size, 2)
  assert.equal(c.delete('a'), true)
  assert.equal(c.delete('a'), false)
  assert.equal(c.size, 1)
  // setting undefined deletes
  c.set('b', undefined)
  assert.equal(c.has('b'), false)
  c.set('c', 3).set('d', 4)
  c.clear()
  assert.equal(c.size, 0)
  assert.deepEqual([...c], [])
  c.set('e', 5)
  assert.deepEqual([...c], [['e', 5]])
})

test('evicts the least recently used entry; peek and has do not count as use', () => {
  const c = fill(new LRUCache({ max: 3 }), 3)
  c.get('0')
  c.peek('1')
  c.has('1')
  c.set('3', 3)
  assert.deepEqual([...c.keys()], ['3', '0', '2'])
  // replacing a value counts as use
  c.set('2', 20)
  c.set('4', 4)
  assert.deepEqual([...c.keys()], ['4', '2', '3'])
})

test('a cache of one entry', () => {
  const c = new LRUCache<string, number>({ max: 1 })
  c.set('a', 1).set('b', 2)
  assert.deepEqual([...c], [['b', 2]])
  c.get('b')
  c.delete('b')
  c.set('c', 3)
  assert.deepEqual([...c], [['c', 3]])
})

test('grows storage up to max, or without bound under maxSize alone', () => {
  const c = fill(new LRUCache({ max: 100 }), 250)
  assert.equal(c.size, 100)
  assert.deepEqual([...c.keys()].slice(0, 2), ['249', '248'])
  const d = fill(new LRUCache({ maxSize: 1000, sizeOf: () => 1 }), 500)
  assert.equal(d.size, 500)
  assert.equal(d.calculatedSize, 500)
})

// A reference LRU: a Map in recency order, least recent first.
const fuzz = (max: number, keys: number, ops: number, seed: number, every = 251) => {
  const r = (n: number) => ((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) % n)
  const c = new LRUCache<number, number>({ max })
  const ref = new Map<number, number>()
  for (let n = 0; n < ops; n++) {
    const k = r(keys)
    const op = r(20)
    if (op < 9) {
      const want = ref.get(k)
      assert.equal(c.get(k), want)
      if (want !== undefined) ref.delete(k), ref.set(k, want)
    } else if (op < 17) {
      c.set(k, n)
      ref.delete(k)
      ref.set(k, n)
      if (ref.size > max) ref.delete(ref.keys().next().value!)
    } else if (op < 18) assert.equal(c.delete(k), ref.delete(k))
    else if (op < 19) assert.equal(c.peek(k), ref.get(k))
    else assert.equal(c.has(k), ref.has(k))
    assert.equal(c.size, ref.size)
    if (n % every === 0) assert.deepEqual([...c.keys()], [...ref.keys()].reverse())
  }
  assert.deepEqual([...c.entries()], [...ref.entries()].reverse())
}

test('matches a reference LRU on random operations', () => {
  for (let s = 1; s <= 300; s++) fuzz(1 + (s % 40), 2 + (s % 40) * 2, 300, s)
})

test('keeps exact order in large caches, which apply hits in batches', () => {
  // above 2^16 entries, hits are recorded and applied in batches of 128
  fuzz(0x10000 + 7, 0x10000 + 300, 0x30000, 42, 40_000)
  fuzz(70_000, 140_000, 0x40000, 7, 60_000)
})

test('keeps recency order at 2^16 slots, the most that 16-bit links hold', () => {
  for (const max of [0x10000, 0x10001]) {
    const c = new LRUCache<number, number>({ max })
    for (let i = 0; i < max; i++) c.set(i, i)
    c.get(0)
    c.set(max, max)
    assert.equal(c.has(0), true)
    assert.equal(c.has(1), false)
    assert.deepEqual([...c.keys()].slice(0, 3), [max, 0, max - 1])
    assert.equal([...c.keys()].at(-1), 2)
  }
})

test('a new entry made while hits are pending is newer than them', () => {
  const max = 0x10000 + 1
  const c = new LRUCache<number, number>({ max: max + 10 })
  for (let i = 0; i < max; i++) c.set(i, i)
  c.get(5)
  c.get(3)
  c.set(-1, -1)
  c.get(5)
  assert.deepEqual([...c.keys()].slice(0, 4), [5, -1, 3, max - 1])
  // a delete applies the pending hits first
  c.get(7)
  c.delete(3)
  c.set(-2, -2)
  assert.deepEqual([...c.keys()].slice(0, 4), [-2, 7, 5, -1])
})

test('iterates from most to least recently used', () => {
  const c = fill(new LRUCache({ max: 5 }), 4)
  c.get('1')
  assert.deepEqual([...c.keys()], ['1', '3', '2', '0'])
  assert.deepEqual([...c.values()], [1, 3, 2, 0])
  assert.deepEqual([...c.entries()][0], ['1', 1])
  assert.deepEqual([...c], [...c.entries()])
})

test('iteration allows get and delete of the current entry, and always ends', () => {
  for (const max of [10, 0x10001]) {
    const c = new LRUCache<number, number>({ max })
    for (let i = 0; i < 10; i++) c.set(i, i)
    const seen: number[] = []
    for (const k of c.keys()) {
      seen.push(k)
      c.get(k)
      if (k % 2) c.delete(k)
    }
    assert.deepEqual(seen, [9, 8, 7, 6, 5, 4, 3, 2, 1, 0])
    assert.deepEqual([...c.keys()], [0, 2, 4, 6, 8])
    // adding entries while iterating, evicting or not, ends after at most `size` steps
    let n = 0
    for (const k of c.keys()) {
      c.set(100 + k, k)
      n++
    }
    assert.ok(n <= 5)
    const d = new LRUCache<number, number>({ max: 3 })
    d.set(1, 1).set(2, 2).set(3, 3)
    n = 0
    for (const k of d.keys()) d.set(10 + k + n++, k)
    assert.ok(n <= 3)
  }
})

test('maxSize evicts by size', () => {
  const c = new LRUCache<string, string>({ maxSize: 10, sizeOf: v => v.length })
  c.set('a', 'xxxx').set('b', 'xxxx')
  assert.equal(c.calculatedSize, 8)
  c.set('c', 'xxx')
  assert.deepEqual([...c.keys()], ['c', 'b'])
  assert.equal(c.calculatedSize, 7)
  // a larger value for a key evicts others first
  c.set('c', 'xxxxxxxx')
  assert.deepEqual([...c.keys()], ['c'])
  assert.equal(c.calculatedSize, 8)
  // an entry larger than maxSize is not stored, and deletes the old value
  c.set('d', 'x'.repeat(11))
  assert.equal(c.has('d'), false)
  c.set('c', 'x'.repeat(11))
  assert.equal(c.has('c'), false)
  assert.equal(c.calculatedSize, 0)
  // max and maxSize together
  const d = new LRUCache<string, string>({ max: 2, maxSize: 100, sizeOf: v => v.length })
  d.set('a', 'x').set('b', 'x').set('c', 'x')
  assert.deepEqual([...d.keys()], ['c', 'b'])
  assert.equal(d.calculatedSize, 2)
  d.delete('b')
  d.clear()
  assert.equal(d.calculatedSize, 0)
})

test('sizes above the safe integer range keep individual units through eviction and deletion', () => {
  const maxSize = 2 ** 54
  const c = new LRUCache<string, number>({ maxSize, sizeOf: v => v })
  c.set('a', maxSize).set('b', 1)
  assert.deepEqual([...c], [['b', 1]])
  c.set('b', 2 ** 53).set('c', 1)
  c.delete('b')
  assert.equal(c.calculatedSize, 1)
  c.clear()
  c.set('a', 1).set('b', 1).set('b', maxSize)
  assert.deepEqual([...c], [['b', maxSize]])
})

test('a single slot keeps the exact size when replacing a large entry', () => {
  const c = new LRUCache<string, number>({ max: 1, maxSize: Number.MAX_VALUE, sizeOf: v => v })
  c.set('a', Number.MAX_VALUE).set('b', 1)
  assert.deepEqual([...c], [['b', 1]])
  assert.equal(c.calculatedSize, 1)
  c.set('b', Number.MAX_VALUE)
  assert.equal(c.calculatedSize, Number.MAX_VALUE)
  c.delete('b')
  assert.equal(c.calculatedSize, 0)
})

test('sizeOf can grow storage and insert the key being updated', () => {
  const c: LRUCache<number, number> = new LRUCache({
    maxSize: 40,
    sizeOf(v) {
      if (v === 5) for (let i = 0; i < 17; i++) c.set(i, 1)
      return v
    },
  })
  c.set(16, 5)
  assert.equal(c.calculatedSize, 21)
  c.set(17, 40)
  assert.deepEqual([...c], [[17, 40]])
})

test('rejects bad sizes and leaves the cache unchanged', () => {
  for (const size of [0, -1, 1.5, NaN, '1']) {
    const c = new LRUCache<string, number>({ maxSize: 10, sizeOf: () => size as number })
    assert.throws(() => c.set('a', 1), /positive integer/)
    assert.equal(c.size, 0)
  }
  const c = new LRUCache<string, number>({
    maxSize: 10,
    sizeOf: v => {
      if (v < 0) throw new Error('boom')
      return 1
    },
  })
  c.set('a', 1)
  assert.throws(() => c.set('a', -1), /boom/)
  assert.equal(c.get('a'), 1)
})

test('dispose gets the reason, after the cache is updated', () => {
  const log: [string, number, DisposeReason, number][] = []
  const c: LRUCache<string, number> = new LRUCache({
    max: 2,
    dispose: (v, k, r) => log.push([k, v, r, c.size]),
  })
  c.set('a', 1).set('b', 2)
  c.set('a', 1)
  c.set('a', 10)
  c.set('c', 3)
  c.delete('a')
  c.set('d', 4)
  c.clear()
  assert.deepEqual(log, [
    ['a', 1, 'set', 2],
    // evicted: the new entry is in already
    ['b', 2, 'evict', 2],
    ['a', 10, 'delete', 1],
    ['c', 3, 'delete', 0],
    ['d', 4, 'delete', 0],
  ])
})

test('dispose may change the cache', () => {
  const c: LRUCache<string, number> = new LRUCache({
    max: 2,
    dispose: (v, k, r) => {
      if (r === 'evict' && !k.endsWith('!')) c.set(k + '!', v)
      if (k === 'x') c.delete('y')
    },
  })
  c.set('a', 1).set('b', 2).set('c', 3)
  // a was evicted and set as a!, which evicted b, set as b!, which evicted c, set as c!
  assert.deepEqual([...c.keys()], ['c!', 'b!'])
  c.clear()
  c.set('x', 1).set('y', 2)
  c.delete('x')
  assert.equal(c.size, 0)
  // clear ends when dispose sets entries
  const d: LRUCache<number, number> = new LRUCache({ max: 10, dispose: (v, k, r) => r === 'delete' && k < 3 && d.set(k + 100, v) })
  for (let i = 0; i < 5; i++) d.set(i, i)
  d.clear()
  assert.deepEqual([...d.keys()].sort(), [100, 101, 102])
})

test('clear disposes every entry of a large cache, least recently used first', () => {
  const log: number[] = []
  const c = new LRUCache<number, number>({ max: 5000, dispose: v => log.push(v) })
  for (let i = 0; i < 5000; i++) c.set(i, i)
  c.clear()
  assert.equal(log.length, 5000)
  assert.ok(log.every((v, i) => v === i))
  // the queue works as before
  log.length = 0
  c.set(1, 1).set(1, 2)
  c.delete(1)
  assert.deepEqual(log, [1, 2])
})

test('a throwing dispose still completes the operation and the other disposals, then rethrows', () => {
  const log: string[] = []
  const c = new LRUCache<string, number>({
    max: 3,
    dispose: (_v, k) => {
      log.push(k)
      if (k !== 'c') throw new Error(k)
    },
  })
  c.set('a', 1).set('b', 2).set('c', 3)
  assert.throws(() => c.set('d', 4), /^Error: a$/)
  assert.deepEqual([...c.keys()], ['d', 'c', 'b'])
  // least recently used first
  assert.throws(() => c.clear(), /^Error: b$/)
  assert.deepEqual(log, ['a', 'b', 'c', 'd'])
  assert.equal(c.size, 0)
  // later operations dispose normally
  c.set('c', 1)
  c.delete('c')
  assert.deepEqual(log.at(-1), 'c')
})
