# bun-lru-cache

A fast, memory-lean LRU cache for Bun and Node.js, written in TypeScript with no dependencies.
It implements the [lru-cache](https://github.com/isaacs/node-lru-cache) v11 API, so existing code
keeps working after you change the import.

English | [한국어](README.ko.md) | [日本語](README.ja.md) | [简体中文](README.zh-CN.md)

- On Bun a `get` hit is 1.7 to 2.1 times as fast as in lru-cache, and on Node up to 1.2 times as
  fast. Two `set` cases on Node are about 6% slower; the benchmarks list every case.
- An empty cache allocates no per-entry storage. `new LRUCache({ max: 100_000 })` takes 60 ns on
  Node, where lru-cache takes 3.3 ms. An empty cache with `max: 1_000_000` holds almost no memory,
  where lru-cache holds 26.7 MB.
- One source file of about 1,400 lines, types included.
- Tested side by side with lru-cache on random operations, and unit tests cover every line.

## Install

```sh
bun add github:junyeongCHOI/bun-lru-cache
npm install github:junyeongCHOI/bun-lru-cache
```

Bun loads the TypeScript source directly. Node 20 and later load the compiled `dist/`, which npm
builds on install.

## Usage

```ts
import { LRUCache } from 'bun-lru-cache'

const cache = new LRUCache<string, User>({ max: 500, ttl: 60_000 })

cache.set('a', user)
cache.get('a') // user; 'a' is now the most recently used
cache.has('a') // true; recency is unchanged
cache.peek('a') // user; recency is unchanged
cache.delete('a')
```

Load values on a miss. Concurrent `fetch()` calls for one key share a single request, and with
`allowStale` the old value is returned while a new one loads.

```ts
const users = new LRUCache<string, User>({
  max: 1_000,
  ttl: 10_000,
  allowStale: true,
  fetchMethod: async (id, stale, { signal }) => (await fetch(`/users/${id}`, { signal })).json(),
})

await users.fetch('42')
```

Limit by total size instead of entry count:

```ts
const files = new LRUCache<string, Buffer>({
  maxSize: 64 * 1024 * 1024,
  sizeCalculation: buf => buf.length,
})
```

At least one of `max`, `maxSize` or `ttl` is required. Keys and values cannot be `undefined` or
`null`; setting `undefined` deletes the key.

## API

The API is the same as lru-cache v11. Its [README](https://github.com/isaacs/node-lru-cache#readme)
describes each option, and every option has a one-line doc comment in the types.

| | |
| --- | --- |
| Limits | `max`, `maxSize`, `maxEntrySize`, `sizeCalculation` |
| Time to live | `ttl`, `ttlResolution`, `ttlAutopurge`, `updateAgeOnGet`, `updateAgeOnHas`, `allowStale`, `noDeleteOnStaleGet`, `noUpdateTTL`, `perf` |
| Callbacks | `dispose`, `disposeAfter`, `noDisposeOnSet`, `onInsert` |
| Loading | `fetchMethod`, `memoMethod`, `noDeleteOnFetchRejection`, `allowStaleOnFetchRejection`, `allowStaleOnFetchAbort`, `ignoreFetchAbort`, `staleFetchTimeout`, `backgroundFetchSize` |
| Methods | `get`, `set`, `has`, `peek`, `delete`, `clear`, `pop`, `fetch`, `forceFetch`, `memo`, `info`, `getRemainingTTL`, `purgeStale`, `dump`, `load`, `find`, `forEach`, `rforEach` |
| Iterators | `entries`, `keys`, `values` (most recent first), `rentries`, `rkeys`, `rvalues`, `[Symbol.iterator]` |
| Properties | `size`, `calculatedSize`, `max`, `maxSize`, and the options |

Most methods take an optional `status` object and fill it in with what happened: hit, miss or
stale, TTL details, sizes, and the state of a fetch.

`dispose` runs while the entry is being removed, so it must not change the cache. To set or delete
entries in response, use `disposeAfter`, which runs once the operation is done.

## Migrating from lru-cache

```diff
- import { LRUCache } from 'lru-cache'
+ import { LRUCache } from 'bun-lru-cache'
```

Differences:

- No `diagnostics_channel` metrics or tracing, and no `unsafeExposeInternals`.
- Status objects leave out `op`, `key`, `cache`, `context`, `trace` and `delete`, and include
  `value` only for `set()`.
- If `dispose`, `disposeAfter` or `onInsert` throws, the operation still finishes and every other
  callback still runs; then the first error is rethrown. In lru-cache the cache can be left
  inconsistent, with a wrong `calculatedSize` or disposed values still stored.
- With `ttlAutopurge`, pending timers do not keep a dropped cache in memory. In lru-cache the cache
  and its entries stay until the last timer fires, up to `ttl` later.
- With `ttlAutopurge`, entries set with `start` or restored by `load()` are purged when they
  expire. lru-cache waits a full `ttl` from the time they were added.
- An entry whose TTL starts at time `0` on the `perf` clock expires; lru-cache treats it as having
  no TTL. `dump()` gives `ttl: 0` for entries without a TTL, where lru-cache can give
  `ttl: undefined, start: NaN`.

## How it works

A `Map` gives the slot number of each key. Slot `i` of every array below belongs to the same entry.

| Array | Type | Holds | Created |
| --- | --- | --- | --- |
| `keys`, `vals` | `Array` | key and value | always |
| `prev`, `next` | `Uint32Array` | neighbor slots in recency order | always |
| `exp`, `ttls` | `Float64Array` | expiry time and TTL | when a TTL is first used |
| `sizes` | `Float64Array` | entry size | with `maxSize` or `maxEntrySize` |
| `timers` | `Array` | purge timer | with `ttlAutopurge` |

- `prev` and `next` form a doubly linked list from the least recently used entry (head) to the
  most recent (tail). Marking an entry as used rewrites a few integers and allocates nothing.
- Storage grows on demand. The arrays start at 16 slots and double up to `max`, so the constructor
  allocates nothing per entry. lru-cache allocates every array at full `max` length.
- Deleted slots go on a free list and are reused. A full cache reuses the slot it evicts.
- Each entry stores its expiry time instead of its start time, so a staleness check is one read
  and one compare. The clock is read at most once per `ttlResolution` (1 ms by default).
- `get()` without options takes a short path that the JIT can inline: one map lookup, one expiry
  compare, one relink. Status reports, stale values and pending fetches are handled elsewhere.
- A pending `fetch()` sits in the value slot as one small object holding the promise, its
  `AbortController` and the stale value. Iterators, `peek()` and `has()` skip it.
- Iterators walk the linked list in place. They track visited entries only if the cache is
  reordered during the loop.
- Calls without an options object share one default object made with `Object.freeze`, and the
  `disposeAfter` queue is a single reused array, so neither allocates.
- `ttlAutopurge` timers are unref'd, so they never keep the process running, and they reach the
  cache through a `WeakRef`. Resetting an entry's age leaves its timer alone: a timer that fires
  early sees the new expiry and re-arms.

A full cache uses 1 to 5% more memory than lru-cache, because the key and value arrays grow by
appending instead of being preallocated. Preallocating very large arrays can push JavaScriptCore,
Bun's engine, into a slower array mode.

## Benchmarks

Apple M5, Node 22.21.1, Bun 1.4.5, measured with [mitata](https://github.com/evanwashere/mitata).
Each cache holds 10,000 entries, and each cell is a separate process running one library and one
scenario. Values are the mean time per operation, the lower of two or more runs; lower is better.

| Operation | Node: lru-cache | Node: this | Bun: lru-cache | Bun: this |
| --- | ---: | ---: | ---: | ---: |
| `get` hit | 19.1 ns | 15.7 ns | 11.0 ns | 6.1 ns |
| `get` hit, string keys | 22.4 ns | 21.7 ns | 17.8 ns | 10.3 ns |
| `get` miss | 5.2 ns | 4.4 ns | 1.1 ns | 1.2 ns |
| `set`, evicting | 58.8 ns | 51.3 ns | 35.9 ns | 25.9 ns |
| `set`, existing key | 25.6 ns | 27.2 ns | 16.1 ns | 13.6 ns |
| 80% `get`, 20% `set` | 18.4 ns | 18.8 ns | 11.1 ns | 8.5 ns |
| `delete` then `set` | 76.3 ns | 70.2 ns | 54.9 ns | 52.8 ns |
| `get` hit, with `ttl` | 20.1 ns | 18.3 ns | 14.1 ns | 6.7 ns |
| `set` evicting, with `ttl` | 60.0 ns | 63.9 ns | 45.3 ns | 38.7 ns |
| `set` evicting, with `maxSize` | 58.1 ns | 55.9 ns | 36.9 ns | 28.4 ns |
| `keys()` over all entries | 374 µs | 181 µs | 162 µs | 93 µs |
| `new LRUCache({ max: 100_000 })` | 3.30 ms | 60 ns | 226 µs | 37 ns |

Differences of a few percent are within run-to-run noise.

Memory held by the cache, heap plus typed-array buffers:

| Cache | Node: lru-cache | Node: this | Bun: lru-cache | Bun: this |
| --- | ---: | ---: | ---: | ---: |
| Empty, `max: 1_000_000` | 26.7 MB | ~0 | 26.7 MB | ~0 |
| 100,000 entries, `max: 1_000_000` | 30.3 MB | 6.3 MB | 33.4 MB | 9.6 MB |
| 10,000 caches of 10 entries, `max: 100` | 37.9 MB | 17.9 MB | 38.9 MB | 19.2 MB |
| 1,000,000 entries (full) | 54.8 MB | 55.6 MB | 78.9 MB | 82.4 MB |
| 1,000,000 entries with `ttl` | 70.0 MB | 70.9 MB | 94.1 MB | 97.7 MB |

To reproduce:

```sh
npm run bench                            # every scenario, both libraries, Node then Bun
IMPL=this node bench/index.ts "get hit"  # one library and one scenario, as in the table
```

## Tests

```sh
npm test  # node --test, then bun test
```

- Two differential tests run the same random operations, with random options, on this library and
  on lru-cache, and compare return values, status objects, callback calls, order and sizes after
  every step. One covers the synchronous API; the other covers `fetch()`, `memo()` and aborts.
- Unit tests cover 100% of the lines and 99.8% of the branches in `src/index.ts`.
- Every test runs on both Node and Bun.

## FAQ

### Is it a drop-in replacement for lru-cache?

For code written against lru-cache v11, yes. The class, options, methods and types have the same
names and behavior. The exceptions are listed under [Migrating from lru-cache](#migrating-from-lru-cache).

### Do I need Bun?

No. It runs on Node 20 and later. On Bun it loads the TypeScript source with no build step.

### When should I keep lru-cache?

When you depend on its `diagnostics_channel` tracing, `unsafeExposeInternals`, or the status
fields listed above.

### How much memory does an entry take?

About 58 bytes on Node for a cache of 1,000,000 numeric entries, and about 74 bytes with a TTL. A
cache that is not full holds memory only for the slots it has grown to.

## License

[BlueOak-1.0.0](LICENSE.md). Derived from lru-cache by Isaac Z. Schlueter and contributors.
