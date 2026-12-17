# bun-local-lru-cache

A rewrite of [lru-cache](https://github.com/isaacs/node-lru-cache) v11 for current Node.js and Bun.
It has the same API and behavior, in one dependency-free file of about 1,400 lines with types
(lru-cache's is about 3,450). Its hot paths are faster, and a cache that is not full uses much less memory.

A differential test runs random operations on random configurations against lru-cache and checks
that results, status reports, callbacks, order and sizes match.

## Usage

```ts
import { LRUCache } from 'bun-local-lru-cache'

const cache = new LRUCache<string, User>({
  max: 500, // entries
  ttl: 60_000, // ms, optional
})

cache.set('a', user)
cache.get('a') // user, now the most recently used
cache.has('a') // true; does not change recency
cache.peek('a') // user; does not change recency
cache.delete('a')

// Async loading: one fetchMethod call per key at a time, stale values served while refreshing.
const users = new LRUCache<string, User>({
  max: 1_000,
  ttl: 10_000,
  allowStale: true,
  fetchMethod: async (id, stale, { signal }) => (await fetch(`/users/${id}`, { signal })).json(),
})
await users.fetch('42')
```

At least one of `max`, `maxSize` or `ttl` is required. Keys and values can be anything but
`undefined` or `null`; setting `undefined` deletes the key.

## API

The API is lru-cache v11's. See [its README](https://github.com/isaacs/node-lru-cache#readme) for
each option in detail; every option also has a one-line doc comment in the types.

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

`dispose` runs before the entry is fully removed, so it must not change the cache. To set or
delete entries in response, use `disposeAfter`, which runs once the operation is done.

## Differences from lru-cache

- No `diagnostics_channel` metrics or tracing.
- Status objects leave out `op`, `key`, `cache`, `context`, `trace` and `delete`, and have
  `value` only for `set()`.
- No `unsafeExposeInternals`. The exports are `LRUCache`, its `LRUCache.*` types and `Perf`.
- Storage grows as entries are added, doubling up to `max`, instead of being allocated in full
  by the constructor.
- An entry whose TTL starts at time `0` on the `perf` clock expires. lru-cache treats it as having
  no TTL.
- `dump()` gives `ttl: 0` for entries without a TTL. lru-cache can give `ttl: undefined, start: NaN`.
- If `dispose`, `disposeAfter` or `onInsert` throws, the operation still completes, and every
  callback still runs; then the first error is rethrown. In lru-cache a throwing callback can leave
  the cache inconsistent: a wrong `calculatedSize`, or disposed values still in the cache.
- With `ttlAutopurge`, pending timers do not keep a cache alive. Once the program drops the cache, it
  is garbage collected and its timers are cleared. In lru-cache the cache and all its entries stay
  in memory until the last timer fires, up to `ttl` later.
- With `ttlAutopurge`, entries set with `start` or added by `load()` are purged when they expire.
  lru-cache waits a full `ttl` from the time they were added.

## Performance

Apple M5, Node 22.21.1 and Bun 1.4.5, with a cache of 10,000 entries. Each number comes from its
own process (`IMPL=this node bench/index.ts "get hit"`) and is the mean time per operation:
lower is better.

| | Node: lru-cache | Node: this | Bun: lru-cache | Bun: this |
| --- | ---: | ---: | ---: | ---: |
| `get` hit | 18.6 ns | 16.0 ns | 11.6 ns | 6.1 ns |
| `get` hit, string keys | 22.2 ns | 21.8 ns | 18.4 ns | 10.5 ns |
| `get` miss | 5.4 ns | 4.9 ns | 1.2 ns | 1.3 ns |
| `set`, evicting | 61.5 ns | 52.4 ns | 36.7 ns | 26.6 ns |
| `set`, existing key | 26.3 ns | 27.7 ns | 16.2 ns | 13.7 ns |
| 80% `get`, 20% `set` | 18.5 ns | 18.9 ns | 11.2 ns | 8.6 ns |
| `delete` then `set` | 77.1 ns | 72.9 ns | 55.2 ns | 53.0 ns |
| `ttl`: `get` hit | 23.0 ns | 17.5 ns | 14.4 ns | 6.7 ns |
| `ttl`: `set`, evicting | 61.8 ns | 64.4 ns | 45.1 ns | 39.5 ns |
| `maxSize`: `set`, evicting | 59.2 ns | 55.9 ns | 36.4 ns | 28.1 ns |
| `keys()` over all entries | 380 µs | 182 µs | 164 µs | 90 µs |
| `new LRUCache({ max: 100_000 })` | 3.39 ms | 60 ns | 192 µs | 36 ns |

Differences of a few percent are within run-to-run noise.

Memory held by the cache (heap and typed-array buffers):

| | Node: lru-cache | Node: this | Bun: lru-cache | Bun: this |
| --- | ---: | ---: | ---: | ---: |
| Empty, `max: 1_000_000` | 26.7 MB | ~0 | 26.7 MB | ~0 |
| 100,000 entries, `max: 1_000_000` | 30.3 MB | 6.3 MB | 33.4 MB | 9.6 MB |
| 10,000 caches of 10 entries, `max: 100` | 37.9 MB | 17.6 MB | 38.9 MB | 19.2 MB |
| Full, 1,000,000 entries | 54.8 MB | 55.6 MB | 78.9 MB | 82.4 MB |
| Full, 1,000,000 entries with `ttl` | 70.0 MB | 70.9 MB | 94.1 MB | 97.7 MB |

Where it comes from:

- The constructor allocates nothing per entry. Slot arrays start at 16 and double up to `max`.
- A `get()` hit without options is a short path, small enough to inline: one map lookup, one
  expiry compare, one relink.
- Each entry stores its expiry time, so a staleness check is a single compare. The clock is read
  at most once per `ttlResolution`.
- Iterators walk the linked list directly. They track visited entries only if the cache changes
  during the iteration.
- Omitted option objects share one frozen default, and `disposeAfter` uses a flat queue, so these
  paths allocate nothing.

A full cache uses slightly more memory than lru-cache, because the key and value arrays grow by
appending instead of being presized. Presizing very large arrays can push JavaScriptCore into a
slower array mode.

## Runtimes

Bun imports `src/index.ts` directly through the `bun` export condition, with no build step.
Node imports `dist/`, which `npm run build` (and `prepack`) emits. Node 22.18 and later can also
run the TypeScript sources directly, which is how the tests and benchmarks run.

```sh
npm test        # node --test, then bun test
npm run bench   # node, then bun
npm run build
```

## License

[BlueOak-1.0.0](LICENSE.md). Derived from lru-cache by Isaac Z. Schlueter and contributors.
