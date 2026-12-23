# bun-lru-cache

[![npm](https://img.shields.io/npm/v/bun-lru-cache)](https://www.npmjs.com/package/bun-lru-cache)

A fast LRU cache for Bun and Node.js, written in TypeScript with no dependencies. It keeps entries
in exact least-recently-used order, with TTLs, size limits, dispose callbacks and loaders.

English | [한국어](docs/README.ko.md) | [日本語](docs/README.ja.md) | [简体中文](docs/README.zh-CN.md)

> Version 2 has its own, smaller API, built for throughput. Version 1 implements the
> [lru-cache](https://github.com/isaacs/node-lru-cache) v11 API as a drop-in replacement:
> `npm install bun-lru-cache@1`.

## Highlights

The speed and memory figures were measured before 2.1.0; see [Benchmarks](#benchmarks).

- On Bun a `get` hit is 2.3 to 3.2 times as fast as in lru-cache, and a `set` 1.1 to 1.9 times. On
  Node, a `get` hit is 1.1 to 1.5 times as fast and a `set` up to 1.6 times. The one slower case is a `get`
  miss on Bun, by 0.2 ns.
- Large caches stay fast. Past 65,536 entries, hits are applied in batches, and the order stays
  exact. With 1,000,000 entries a `get` hit is 1.5 times as fast as in lru-cache on Node and 2.3
  times on Bun. Against version 1 at that size, a mix of hits and misses runs 1.5 times as fast on Node and 1.7
  times on Bun.
- With `autopurge`, entries that expire close together share one timer. A `set` is 2 to 3.5
  times as fast as in lru-cache, and 100,000 entries take 8.9 MB on Node, where lru-cache takes
  33.0 MB.
- An empty cache allocates no per-entry storage. `new LRUCache({ max: 100_000 })` takes 61 ns on
  Node, where lru-cache takes 3.3 ms.
- One source file of 731 lines, types included.
- Tested against a reference LRU on random operations, and unit tests cover every line.

## What changed

### 2.2.0

- Reading an entry with a TTL takes one key lookup again; 2.1.0 made it two. Compared with 2.1.0, `get`
  takes 11% less time on Node and 17% less on Bun, and `has` 29% and 24% less.
- `keys()`, `values()` and `entries()` make fewer calls per entry. `keys()` takes 21% less time on Node
  and 6% less on Bun, and in a cache with TTLs, 49% and 39% less.
- The API and behavior are the same.

### 2.1.0

- Size limits above `Number.MAX_SAFE_INTEGER` now account for every unit during replacement and eviction.
  Multi-entry caches use an exact integer total internally. A cache with `max: 1` only needs the size of
  its one entry. `calculatedSize` remains a JavaScript number and can round very large totals.
- Setting the first TTL initializes expiry times only through the last slot in use, including gaps left
  by deletions. This saves work when the cache has spare capacity.
- Reads recheck the entry if the clock can change it. Timer failures no longer skip pending disposal
  callbacks, and a stale timer cannot remove a new entry with the same deadline.

## Install

```sh
npm install bun-lru-cache
bun add bun-lru-cache
```

The package holds compiled JavaScript and its type definitions, with no dependencies. It runs on
Node 20 and later and on Bun 1.2 and later.

## Usage

```ts
import { LRUCache } from 'bun-lru-cache'

const cache = new LRUCache<string, User>({ max: 500, ttl: 60_000 })

cache.set('a', user)
cache.set('b', user, 5_000) // a TTL of 5 s for this entry
cache.get('a') // user; 'a' is now the most recently used
cache.has('a') // true; recency is unchanged
cache.peek('a') // user; recency is unchanged
cache.ttlOf('b') // ms left before 'b' expires
cache.delete('a')
```

Load values on a miss. Concurrent `fetch()` calls for one key share a single call.

```ts
const users = new LRUCache<string, User>({
  max: 1_000,
  ttl: 10_000,
  fetchMethod: async (id, signal) => (await fetch(`/users/${id}`, { signal })).json(),
})

await users.fetch('42')
```

Limit by total size instead of entry count, and release what leaves the cache:

```ts
const files = new LRUCache<string, Buffer>({
  maxSize: 64 * 1024 * 1024,
  sizeOf: buf => buf.length,
  dispose: (buf, path, reason) => console.log(`${path} left: ${reason}`),
})
```

## API

| Option | |
| --- | --- |
| `max` | Most entries to keep. `max` or `maxSize` is required. |
| `maxSize` | Most total size of all entries, as `sizeOf` measures them. |
| `sizeOf(value, key)` | Size of an entry, a positive integer. Required with `maxSize`. |
| `ttl` | Time to live in ms for entries set without one. `0` (the default) means none. |
| `autopurge` | Delete entries with timers as they expire, not only once they are read or evicted. |
| `dispose(value, key, reason)` | Called after an entry leaves the cache. `reason` is `'evict'`, `'expire'`, `'delete'` or `'set'` (replaced). |
| `fetchMethod(key, signal)` | Loads missing values for `fetch()`. It may return a promise. |
| `memoMethod(key)` | Computes missing values for `memo()`. |
| `perf` | Clock for TTLs, an object with `now()` in ms, read on every check. The default, `performance`, is read by every `set()`; other checks reuse a reading until a 1 ms timer runs, so during long synchronous work an expired entry can still be read, as in lru-cache. |

| Method | |
| --- | --- |
| `get(key)` | The value, marked most recently used. An expired entry is deleted. |
| `set(key, value, ttl?)` | Add or replace an entry, most recently used. `ttl` overrides the default. Setting `undefined` deletes the key. |
| `peek(key)`, `has(key)` | The value, or whether there is one, without changing recency. |
| `delete(key)` | Delete an entry and abort its pending `fetch()`. Returns `true` if the key was in the cache, even expired. |
| `clear()` | Delete every entry and abort every pending `fetch()`. |
| `fetch(key)` | The cached value, or one loaded with `fetchMethod` and cached. |
| `memo(key)` | The cached value, or one computed with `memoMethod` and cached. |
| `ttlOf(key)` | Milliseconds left: `Infinity` without a TTL, `0` if missing or expired. |
| `keys()`, `values()`, `entries()`, `[Symbol.iterator]` | From most to least recently used, skipping expired entries. |
| `size`, `calculatedSize`, `max`, `maxSize`, `ttl` | Entry count (expired entries count until removed), total size, and the options. |

- The types exclude `undefined` and `null` keys and values. Setting `undefined` deletes the key.
- `dispose` runs once the operation that removed the entry is done, so it may read or change the
  cache. If it throws, the other `dispose` calls still run, and then the first error is rethrown.
  During an autopurge no caller can catch it, so it is an uncaught exception, as in lru-cache.
- A `set()`, `delete()` or `clear()` while a `fetch()` loads that key aborts the load's signal. The
  load's result is still returned to its callers but not cached. Rejections reach every caller and
  cache nothing.
- A loading key is not an entry: it does not count toward `size` and is never evicted.
- While iterating you may `get()` or `delete()` the current entry. Other changes can make the loop
  skip or repeat entries, but it always ends.

## Migrating from lru-cache or version 1

| lru-cache, bun-lru-cache 1.x | bun-lru-cache 2 |
| --- | --- |
| `set(k, v, { ttl })` | `set(k, v, ttl)` |
| `sizeCalculation`, `maxEntrySize` | `sizeOf`; an entry larger than `maxSize` is not stored |
| `ttlAutopurge` | `autopurge` |
| `getRemainingTTL(k)` | `ttlOf(k)`, which gives `0` for an expired entry |
| `fetchMethod(k, stale, { signal, options, context })` | `fetchMethod(k, signal)` |
| `dispose`, `disposeAfter` | `dispose`, which runs after the operation like `disposeAfter` |
| `ttl` alone as the limit | `max` or `maxSize` is required |

Removed: `allowStale` and the other options for stale values and fetches, `updateAgeOnGet`, `updateAgeOnHas`,
`noUpdateTTL`, `noDisposeOnSet`, `onInsert`, `ttlResolution`, per-call option objects and `status`,
`forceFetch`, `info`, `dump`, `load`, `pop`, `find`, `forEach`, `purgeStale` and the reverse
iterators. An expired entry is deleted when read, and `fetch()` then loads it again.

## How it works

A `Map` gives the slot number of each key. Slot `i` of every array below belongs to the same entry.

| Array | Type | Holds | Created |
| --- | --- | --- | --- |
| `keys`, `vals` | `Array` | key and value | always |
| `prev`, `next` | `Uint16Array`, then `Uint32Array` past 65,536 slots | neighbor slots in recency order | always |
| `exp` | `Float64Array` | expiry time | when a TTL is first used |
| `sizes` | `Float64Array` | entry size | with `maxSize` |
| `due`, `pos` | `Float64Array`, and the type of `prev` | purge bucket, and place in its list | with `autopurge` |

- `prev` and `next` form a doubly linked list from the least recently used entry (head) to the
  most recent (tail). Marking an entry as used rewrites a few integers and allocates nothing.
- Up to 65,536 slots, a hit moves its entry to the tail at once. Past that, the list no longer fits
  in CPU cache, and each move waits on reads from memory. Hits are then recorded in a buffer of
  128 and applied in order before anything that reads the order or frees a slot: eviction,
  `delete()` and iteration. A new entry made while hits are pending is recorded too. Moving entries
  in the order of their hits gives the same list as moving each one at once, so the order stays
  exact, and a batch runs as one tight loop in which the CPU can overlap the reads of several moves.
- Storage grows on demand. The arrays start at 16 slots and double up to `max`, so the constructor
  allocates nothing per entry. Deleted slots go on a free list, and a full cache reuses the slot it
  evicts.
- Each entry stores its expiry time. A custom clock can change the cache during a read, so the key is
  looked up again after the clock runs. A reused reading of the default clock needs no second lookup.
- On a cache that has used no TTL, sizes, `dispose` or `fetchMethod`, `set()` takes a short path
  that the JIT can inline. Other features run only after a check of one field.
- Removed entries are queued, and `dispose` runs for each once the operation is done, so a callback
  always sees a consistent cache. Pending fetches live in their own `Map`, so reads never check
  for them.
- With `autopurge`, entries that expire in the same span share a bucket: one timer and a list of
  slots. A span is the largest power of two up to 1% of the TTL, from 1 ms to 1,024 ms. A 60-second
  TTL uses 512 ms spans, and TTLs of 102.4 seconds or more use 1,024 ms spans. lru-cache keeps one timer
  per entry and replaces it on every `set`.
- A slot sits in at most one bucket. An expiry that moves earlier moves the slot to the earlier
  bucket, and a bucket left empty clears its timer. Deleting an entry or pushing its expiry later
  changes nothing: when the bucket runs, it skips the empty slot or lists the entry again.
- Autopurge timers are unref'd, so they never keep the process running, and they reach the cache
  through a `WeakRef`, so they never keep a dropped cache in memory.

## Benchmarks

These figures are from commit `7348acb`, before 2.1.0. In a separate comparison with that commit, 2.2.0
iterates faster and uses no more memory. An evicting `set` with `autopurge` is about 7% slower on Bun, and
most other operations are within measurement noise.

Apple M5, Node 22.21.1, Bun 1.4.5, measured with [mitata](https://github.com/evanwashere/mitata). Each cache
holds 10,000 entries unless the row says otherwise, and each cell is a separate process running
one library and one scenario. Values are the mean time per operation, the lowest of two or three
runs; lower is better. Other work was running on the machine, so differences under 10% can be
noise.

| Operation | Node: lru-cache | Node: this | Bun: lru-cache | Bun: this |
| --- | ---: | ---: | ---: | ---: |
| `get` hit | 19.3 ns | 15.6 ns | 10.5 ns | 3.3 ns |
| `get` hit, string keys | 23.1 ns | 21.8 ns | 17.6 ns | 7.3 ns |
| `get` miss | 10.1 ns | 4.4 ns | 1.1 ns | 1.3 ns |
| `set`, evicting | 52.9 ns | 49.8 ns | 33.0 ns | 24.9 ns |
| `set`, existing key | 26.4 ns | 16.8 ns | 16.4 ns | 8.6 ns |
| `get`, `set` on a miss (80% hits) | 33.2 ns | 29.8 ns | 21.6 ns | 17.3 ns |
| `delete` then `set` | 78.9 ns | 61.5 ns | 53.5 ns | 40.6 ns |
| `get` hit, with `ttl` | 24.3 ns | 17.5 ns | 14.3 ns | 6.1 ns |
| `set` evicting, with `ttl` | 60.4 ns | 59.5 ns | 44.8 ns | 40.5 ns |
| `set` evicting, with `autopurge` | 124.6 ns | 63.2 ns | 118.8 ns | 47.1 ns |
| `set`, existing key, with `autopurge` | 112.5 ns | 36.5 ns | 124.0 ns | 35.3 ns |
| `set` evicting, with `maxSize` | 60.4 ns | 53.9 ns | 36.9 ns | 28.2 ns |
| `keys()` over all entries | 370 µs | 118 µs | 164 µs | 62 µs |
| `new LRUCache({ max: 100_000 })` | 3.30 ms | 61.2 ns | 242 µs | 41.5 ns |
| `get` hit, 1,000,000 entries | 79.1 ns | 54.0 ns | 51.2 ns | 22.3 ns |
| `get`, `set` on a miss, 1,000,000 entries | 57.1 ns | 40.5 ns | 46.6 ns | 19.7 ns |

Memory held by the cache, heap plus typed-array buffers:

| Cache | Node: lru-cache | Node: this | Bun: lru-cache | Bun: this |
| --- | ---: | ---: | ---: | ---: |
| Empty, `max: 1_000_000` | 26.7 MB | ~0 | 26.7 MB | ~0 |
| 100,000 entries, `max: 1_000_000` | 30.3 MB | 6.3 MB | 33.4 MB | 9.6 MB |
| 10,000 caches of 10 entries, `max: 100` | 37.9 MB | 16.4 MB | 38.9 MB | 17.4 MB |
| 1,000,000 entries (full) | 54.8 MB | 55.6 MB | 78.9 MB | 82.4 MB |
| 1,000,000 entries with `ttl` | 70.0 MB | 63.2 MB | 94.1 MB | 90.1 MB |
| 100,000 entries with `ttl` and `autopurge` | 33.0 MB | 8.9 MB | 27.7 MB | 12.3 MB |

A full cache without a TTL uses 1 to 5% more memory than lru-cache, because the key and value
arrays grow by appending instead of being preallocated. Preallocating very large arrays can push
JavaScriptCore, Bun's engine, into a slower array mode.

To reproduce:

```sh
npm run bench                            # every scenario, both libraries, Node then Bun
IMPL=this node bench/index.ts "get hit"  # one library and one scenario, as in the table
```

## Tests

```sh
npm test  # node --test, then bun test
```

- Random operations run on the cache and on a reference LRU, a `Map` kept in recency order, and the
  results, sizes and order are compared. They run on caches below and above 65,536 entries, so
  both the direct and the batched paths are checked.
- Unit tests cover 100% of the lines and 99.64% of the branches in `src/index.ts`.
- Every test runs on both Node and Bun.

## FAQ

### Should I use version 1 or 2?

Version 1 if your code uses the lru-cache API and you want to keep it. Version 2 if you can adopt
its API: it has the same core, is faster on large caches, and its source is 731 lines, where
version 1 has 1,562.

### Is the order still exact when hits are batched?

Yes. A batch moves entries in the order of their hits, and it runs before eviction, `delete()` or
iteration, so every result that depends on the order matches a cache that moves entries at once.
The tests compare both against a reference LRU.

### Do I need Bun?

No. Node 20 and later and Bun 1.2 and later run the same compiled JavaScript.

### How much memory does an entry take?

About 58 bytes on Node for a cache of 1,000,000 numeric entries, and about 66 bytes with a TTL.
`autopurge` adds about 20 bytes per entry, where lru-cache adds 170 to 250 bytes for the timer
each entry gets. A cache that is not full holds memory only for the slots it has grown to. Up to
65,536 slots, slot numbers take 16 bits, which saves 8 bytes per entry.

## License

[BlueOak-1.0.0](LICENSE.md). Derived from lru-cache by Isaac Z. Schlueter and contributors.
