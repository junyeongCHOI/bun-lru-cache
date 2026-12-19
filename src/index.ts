/**
 * A fast, memory-lean LRU cache for Node.js and Bun.
 * API-compatible with `lru-cache` v11.
 * @module
 */

export type Perf = { now: () => number }

const defaultPerf: Perf =
  typeof performance === 'object' && typeof performance?.now === 'function' ? performance : Date

const isPosInt = (n: unknown): n is number => Number.isInteger(n) && (n as number) > 0

const unref = <T>(t: T): T => ((t as { unref?: () => void }).unref?.(), t)

// Per-call option, else the cache default. Like a destructuring default: only `undefined` falls back.
const opt = <T>(v: T | undefined, d: T): T => (v === undefined ? d : v)

// Shared default for omitted option bags, so hot paths never allocate one.
const EMPTY = Object.freeze({}) as never

// Slot numbers. Below 2^16 slots they take half the memory, and more of the list stays in CPU cache.
type Slots = Uint16Array | Uint32Array
const slots = (max: number, n: number): Slots => (max && max <= 0x10000 ? new Uint16Array(n) : new Uint32Array(n))

let warned = false

/** A pending `fetchMethod` call, stored in place of the value until it settles. */
class BF<V> {
  /** Settles with the fetched value. */
  p!: Promise<V | undefined>
  /** A caller awaits `p`, so failures must reject it. */
  returned = false
  ac: AbortController
  stale: V | undefined
  constructor(ac: AbortController, stale: V | undefined) {
    this.ac = ac
    this.stale = stale
  }
}

export namespace LRUCache {
  /** A positive integer: the calculated size of an entry. */
  export type Size = number
  /** A positive integer number of milliseconds, or a timestamp. */
  export type Milliseconds = number
  /** A positive integer number of entries. */
  export type Count = number

  /** Why an entry left the cache. */
  export type DisposeReason = 'evict' | 'set' | 'delete' | 'expire' | 'fetch'
  export type Disposer<K, V> = (value: V, key: K, reason: DisposeReason) => void

  /** Why an entry was written: new key, same value, or new value. */
  export type InsertReason = 'add' | 'update' | 'replace'
  export type Inserter<K, V> = (value: V, key: K, reason: InsertReason) => void

  export type SizeCalculator<K, V> = (value: V, key: K) => Size

  /** Third argument of {@link OptionsBase.fetchMethod}. */
  export interface FetcherOptions<K, V, FC = unknown> {
    signal: AbortSignal
    /** Changes made here apply to the `set()` of the fetched value. */
    options: FetcherFetchOptions<K, V, FC>
    context: FC
  }

  /** Pass as the `status` option to see what an operation did. */
  export interface Status<K, V, FC = unknown> {
    set?: 'add' | 'update' | 'replace' | 'miss' | 'deleted'
    has?: 'hit' | 'stale' | 'miss'
    peek?: 'hit' | 'miss' | 'stale'
    get?: 'stale' | 'hit' | 'miss' | 'fetching' | 'stale-fetching'
    memo?: 'hit' | 'miss'
    fetch?: 'get' | 'inflight' | 'miss' | 'hit' | 'stale' | 'refresh'
    ttl?: Milliseconds
    start?: Milliseconds
    now?: Milliseconds
    remainingTTL?: Milliseconds
    entrySize?: Size
    totalCalculatedSize?: Size
    /** The entry was not stored: it is larger than `maxEntrySize`. */
    maxEntrySizeExceeded?: true
    /** The value passed to `set()`. */
    value?: V
    /** The value replaced by `set()`. */
    oldValue?: V
    forceRefresh?: boolean
    fetchDispatched?: true
    fetchUpdated?: true
    fetchError?: Error
    fetchAborted?: true
    fetchAbortIgnored?: true
    /** `staleFetchTimeout` elapsed: the stale value was returned. */
    fetchTimedOut?: true
    fetchResolved?: true
    fetchRejected?: true
    returnedStale?: true
  }

  /** Options seen (and changeable) by {@link OptionsBase.fetchMethod}. */
  export interface FetcherFetchOptions<K, V, FC = unknown>
    extends Pick<
      OptionsBase<K, V, FC>,
      | 'allowStale'
      | 'updateAgeOnGet'
      | 'noDeleteOnStaleGet'
      | 'sizeCalculation'
      | 'ttl'
      | 'noDisposeOnSet'
      | 'noUpdateTTL'
      | 'noDeleteOnFetchRejection'
      | 'allowStaleOnFetchRejection'
      | 'ignoreFetchAbort'
      | 'allowStaleOnFetchAbort'
      | 'staleFetchTimeout'
    > {
    status?: Status<K, V, FC>
    size?: Size
  }

  export interface FetchOptions<K, V, FC> extends FetcherFetchOptions<K, V, FC> {
    /** Fetch even if the cached value is fresh. */
    forceRefresh?: boolean
    /** Passed to `fetchMethod`. Required when `FC` is a concrete type. */
    context?: FC
    /** Aborts the fetch. */
    signal?: AbortSignal
    status?: Status<K, V, FC>
  }
  export interface FetchOptionsWithContext<K, V, FC> extends FetchOptions<K, V, FC> {
    context: FC
  }
  export interface FetchOptionsNoContext<K, V, FC extends undefined | void = undefined>
    extends FetchOptions<K, V, FC> {
    context?: FC
  }

  export interface MemoOptions<K, V, FC = unknown>
    extends Pick<
      OptionsBase<K, V, FC>,
      | 'allowStale'
      | 'updateAgeOnGet'
      | 'noDeleteOnStaleGet'
      | 'sizeCalculation'
      | 'ttl'
      | 'noDisposeOnSet'
      | 'noUpdateTTL'
      | 'noDeleteOnFetchRejection'
      | 'allowStaleOnFetchRejection'
      | 'ignoreFetchAbort'
      | 'allowStaleOnFetchAbort'
    > {
    /** Call `memoMethod` even if the value is cached. */
    forceRefresh?: boolean
    /** Passed to `memoMethod`. Required when `FC` is a concrete type. */
    context?: FC
    status?: Status<K, V, FC>
  }
  export interface MemoOptionsWithContext<K, V, FC> extends MemoOptions<K, V, FC> {
    context: FC
  }
  export interface MemoOptionsNoContext<K, V, FC extends undefined | void = undefined>
    extends MemoOptions<K, V, FC> {
    context?: FC
  }

  /** Third argument of {@link OptionsBase.memoMethod}. */
  export interface MemoizerOptions<K, V, FC = unknown> {
    options: MemoizerMemoOptions<K, V, FC>
    context: FC
  }
  export interface MemoizerMemoOptions<K, V, FC = unknown>
    extends Pick<
      OptionsBase<K, V, FC>,
      | 'allowStale'
      | 'updateAgeOnGet'
      | 'noDeleteOnStaleGet'
      | 'sizeCalculation'
      | 'ttl'
      | 'noDisposeOnSet'
      | 'noUpdateTTL'
    > {
    status?: Status<K, V, FC>
    size?: Size
    start?: Milliseconds
  }

  export interface HasOptions<K, V, FC> extends Pick<OptionsBase<K, V, FC>, 'updateAgeOnHas'> {
    status?: Status<K, V, FC>
  }
  export interface GetOptions<K, V, FC>
    extends Pick<OptionsBase<K, V, FC>, 'allowStale' | 'updateAgeOnGet' | 'noDeleteOnStaleGet'> {
    status?: Status<K, V, FC>
  }
  export interface PeekOptions<K, V, FC> extends Pick<OptionsBase<K, V, FC>, 'allowStale'> {
    status?: Status<K, V, FC>
  }
  export interface SetOptions<K, V, FC>
    extends Pick<OptionsBase<K, V, FC>, 'sizeCalculation' | 'ttl' | 'noDisposeOnSet' | 'noUpdateTTL'> {
    /** Size of this entry; skips `sizeCalculation`. */
    size?: Size
    /** TTL start time, on the clock of the `perf` option. */
    start?: Milliseconds
    status?: Status<K, V, FC>
  }

  export type Fetcher<K, V, FC = unknown> = (
    key: K,
    staleValue: V | undefined,
    options: FetcherOptions<K, V, FC>,
  ) => Promise<V | undefined | void> | V | undefined | void

  export type Memoizer<K, V, FC = unknown> = (
    key: K,
    staleValue: V | undefined,
    options: MemoizerOptions<K, V, FC>,
  ) => V

  /** Constructor options. At least one of `max`, `maxSize` or `ttl` is required. */
  export interface OptionsBase<K, V, FC> {
    /** Most entries to keep. Read-only after construction. */
    max?: Count
    /** Default time to live in ms. `0` means no TTL. */
    ttl?: Milliseconds
    /** Least time in ms between clock reads for staleness checks. @default 1 */
    ttlResolution?: Milliseconds
    /** Delete entries with a timer as soon as they expire. */
    ttlAutopurge?: boolean
    /** `get()` resets the age of the entry. */
    updateAgeOnGet?: boolean
    /** `has()` resets the age of the entry. */
    updateAgeOnHas?: boolean
    /** Return stale values (once, as they are deleted) instead of `undefined`. */
    allowStale?: boolean
    /** Called as an entry leaves the cache, before it is fully removed. Do not change the cache here: use `disposeAfter`. */
    dispose?: Disposer<K, V>
    /** Called after each entry is added or written. */
    onInsert?: Inserter<K, V>
    /** Called after an entry has left the cache and the operation is done. */
    disposeAfter?: Disposer<K, V>
    /** `set()` over an existing key does not dispose of the old value. */
    noDisposeOnSet?: boolean
    /** `set()` over an existing key keeps its TTL. */
    noUpdateTTL?: boolean
    /** Most total size of all entries. Requires `size` or `sizeCalculation`. */
    maxSize?: Size
    /** Size of a pending fetch that has no stale value. @default 1 */
    backgroundFetchSize?: number
    /** Largest size of a single entry. @default maxSize */
    maxEntrySize?: Size
    sizeCalculation?: SizeCalculator<K, V>
    /** Loads values for `fetch()`. */
    fetchMethod?: Fetcher<K, V, FC>
    /** Computes values for `memo()`. */
    memoMethod?: Memoizer<K, V, FC>
    /** A rejected `fetchMethod` does not delete the stale value. */
    noDeleteOnFetchRejection?: boolean
    /** `get()` does not delete stale entries. */
    noDeleteOnStaleGet?: boolean
    /** `fetch()` resolves to the stale value when `fetchMethod` rejects. */
    allowStaleOnFetchRejection?: boolean
    /** `fetch()` resolves to the stale value when aborted. */
    allowStaleOnFetchAbort?: boolean
    /** Keep and cache the `fetchMethod` result even after an abort. */
    ignoreFetchAbort?: boolean
    /** Resolve a refreshing `fetch()` to the stale value after this many ms. */
    staleFetchTimeout?: Milliseconds
    /** Clock for TTLs. @default performance */
    perf?: Perf
  }
  export interface OptionsMaxLimit<K, V, FC> extends OptionsBase<K, V, FC> {
    max: Count
  }
  export interface OptionsTTLLimit<K, V, FC> extends OptionsBase<K, V, FC> {
    ttl: Milliseconds
    ttlAutopurge: boolean
  }
  export interface OptionsSizeLimit<K, V, FC> extends OptionsBase<K, V, FC> {
    maxSize: Size
  }
  export type Options<K, V, FC> =
    | OptionsMaxLimit<K, V, FC>
    | OptionsSizeLimit<K, V, FC>
    | OptionsTTLLimit<K, V, FC>

  /** Entry as used by `dump()`, `load()` and `info()`. */
  export interface Entry<V> {
    value: V
    ttl?: Milliseconds
    size?: Size
    start?: Milliseconds
  }
}

type Status = LRUCache.Status<any, any, any>
type Timer = ReturnType<typeof setTimeout>
// autopurge: one timer, and the slots it checks
type Bucket = [Timer, number[]]

// Clears the pending autopurge timers of a cache that was garbage collected.
const orphans = new FinalizationRegistry<Map<number, Bucket>>(buckets => {
  for (const b of buckets.values()) clearTimeout(b[0])
})

// Autopurge puts entries that expire in the same span in one bucket with one timer. A span is the
// largest power of two up to ttl / 100, kept within 1 to 1024 ms: purges come at most one span late.
const span = (ttl: number) => {
  const q = ttl / 100
  return q < 2 ? 1 : q >= 1024 ? 1024 : 1 << (31 - Math.clz32(q))
}

/**
 * Entries live in slots: parallel arrays indexed by a slot number, with a
 * doubly linked list (`#prev`/`#next`) from least (`#head`) to most (`#tail`)
 * recently used. Slot arrays start small and double up to `max`.
 */
export class LRUCache<K extends {}, V extends {}, FC = unknown> {
  readonly #max: number
  readonly #maxSize: number
  readonly #dispose?: LRUCache.Disposer<K, V>
  readonly #onInsert?: LRUCache.Inserter<K, V>
  readonly #disposeAfter?: LRUCache.Disposer<K, V>
  readonly #fetchMethod?: LRUCache.Fetcher<K, V, FC>
  readonly #memoMethod?: LRUCache.Memoizer<K, V, FC>
  readonly #perf: Perf

  ttl: number
  ttlResolution: number
  ttlAutopurge: boolean
  updateAgeOnGet: boolean
  updateAgeOnHas: boolean
  allowStale: boolean
  noDisposeOnSet: boolean
  noUpdateTTL: boolean
  maxEntrySize: number
  sizeCalculation?: LRUCache.SizeCalculator<K, V>
  noDeleteOnFetchRejection: boolean
  noDeleteOnStaleGet: boolean
  allowStaleOnFetchAbort: boolean
  allowStaleOnFetchRejection: boolean
  ignoreFetchAbort: boolean
  staleFetchTimeout: number
  backgroundFetchSize: number

  #size = 0
  #calculatedSize = 0
  #cap: number
  #map = new Map<K, number>()
  #keys: (K | undefined)[] = []
  #vals: (V | BF<V> | undefined)[] = []
  #next: Slots
  #prev: Slots
  #head = 0
  #tail = 0
  #free: number[] = []
  // bumped on every reorder, so iterators can tell when to track visits
  #moves = 0
  #sizes?: Float64Array
  // expiry time per slot (Infinity: none) and its ttl (0: none)
  #exp?: Float64Array
  #ttls?: Float64Array
  // autopurge buckets, keyed by the time their span ends
  #buckets?: Map<number, Bucket>
  // per slot: the bucket it is listed in (0: none) and its index there. A slot keeps its listing
  // when its entry is deleted or its expiry moves later; #purge checks what the slot holds.
  #due?: Float64Array
  #pos?: Slots
  // what autopurge timers hold, so they do not keep a dropped cache alive
  #self?: WeakRef<LRUCache<any, any, any>>
  #now = 0
  // disposeAfter queue: flat [value, key, reason] triples, read from #dq
  #disposed?: unknown[]
  #dq = 0
  // dispose, onInsert or disposeAfter is set
  #hooks = false
  // no sizes, callbacks or fetchMethod: set() without options takes the short path
  #plain = false
  // first error thrown by a callback, rethrown once the operation is done
  #err?: [unknown]

  constructor(options: LRUCache.Options<K, V, FC> | LRUCache<K, V, FC>) {
    const {
      max = 0,
      ttl,
      ttlResolution = 1,
      ttlAutopurge,
      updateAgeOnGet,
      updateAgeOnHas,
      allowStale,
      dispose,
      onInsert,
      disposeAfter,
      noDisposeOnSet,
      noUpdateTTL,
      maxSize = 0,
      maxEntrySize = 0,
      sizeCalculation,
      fetchMethod,
      memoMethod,
      noDeleteOnFetchRejection,
      noDeleteOnStaleGet,
      allowStaleOnFetchRejection,
      allowStaleOnFetchAbort,
      ignoreFetchAbort,
      staleFetchTimeout,
      backgroundFetchSize = 1,
      perf,
    } = options as LRUCache.OptionsBase<K, V, FC>

    if (backgroundFetchSize !== 0 && !isPosInt(backgroundFetchSize)) {
      throw new TypeError('backgroundFetchSize must be a nonnegative integer')
    }
    if (perf !== undefined && typeof perf?.now !== 'function') {
      throw new TypeError('perf option must have a now() method if specified')
    }
    if (max !== 0 && !isPosInt(max)) throw new TypeError('max option must be a nonnegative integer')
    if (max > 2 ** 32) throw new Error('invalid max value: ' + max)
    if (sizeCalculation) {
      if (!maxSize && !maxEntrySize) {
        throw new TypeError('cannot set sizeCalculation without setting maxSize or maxEntrySize')
      }
      if (typeof sizeCalculation !== 'function') throw new TypeError('sizeCalculation set to non-function')
    }
    if (memoMethod !== undefined && typeof memoMethod !== 'function') {
      throw new TypeError('memoMethod must be a function if defined')
    }
    if (fetchMethod !== undefined && typeof fetchMethod !== 'function') {
      throw new TypeError('fetchMethod must be a function if specified')
    }
    if (staleFetchTimeout && !isPosInt(staleFetchTimeout)) {
      throw new TypeError('staleFetchTimeout must be a positive integer if specified')
    }

    this.#max = max
    this.#maxSize = maxSize
    this.#perf = perf ?? defaultPerf
    this.#memoMethod = memoMethod
    this.#fetchMethod = fetchMethod
    if (typeof dispose === 'function') this.#dispose = dispose
    if (typeof onInsert === 'function') this.#onInsert = onInsert
    if (typeof disposeAfter === 'function') {
      this.#disposeAfter = disposeAfter
      this.#disposed = []
    }
    this.#hooks = !!(this.#dispose || this.#onInsert || this.#disposeAfter)
    this.#cap = max ? Math.min(max, 16) : 16
    this.#next = slots(max, this.#cap)
    this.#prev = slots(max, this.#cap)

    this.backgroundFetchSize = backgroundFetchSize
    this.sizeCalculation = sizeCalculation
    this.noDisposeOnSet = !!noDisposeOnSet
    this.noUpdateTTL = !!noUpdateTTL
    this.noDeleteOnFetchRejection = !!noDeleteOnFetchRejection
    this.allowStaleOnFetchRejection = !!allowStaleOnFetchRejection
    this.allowStaleOnFetchAbort = !!allowStaleOnFetchAbort
    this.ignoreFetchAbort = !!ignoreFetchAbort
    this.staleFetchTimeout = staleFetchTimeout || 0
    this.allowStale = !!allowStale
    this.noDeleteOnStaleGet = !!noDeleteOnStaleGet
    this.updateAgeOnGet = !!updateAgeOnGet
    this.updateAgeOnHas = !!updateAgeOnHas
    this.ttlResolution = isPosInt(ttlResolution) || ttlResolution === 0 ? ttlResolution : 1
    this.ttlAutopurge = !!ttlAutopurge

    this.maxEntrySize = maxEntrySize || maxSize
    if (this.maxEntrySize !== 0) {
      if (maxSize !== 0 && !isPosInt(maxSize)) throw new TypeError('maxSize must be a positive integer if specified')
      if (!isPosInt(this.maxEntrySize)) throw new TypeError('maxEntrySize must be a positive integer if specified')
      if (maxSize !== 0 && this.maxEntrySize > maxSize) throw new TypeError('maxEntrySize cannot be larger than maxSize')
      this.#sizes = new Float64Array(this.#cap)
    }

    this.ttl = ttl || 0
    if (this.ttl) {
      if (!isPosInt(this.ttl)) throw new TypeError('ttl must be a positive integer if specified')
      this.#initTTL()
    }

    this.#plain = !this.#sizes && !this.#hooks && !fetchMethod
    if (max === 0 && this.ttl === 0 && maxSize === 0) {
      throw new TypeError('At least one of max, maxSize, or ttl is required')
    }
    if (!this.ttlAutopurge && !max && !maxSize && !warned) {
      warned = true
      const msg = 'TTL caching without ttlAutopurge, max, or maxSize can result in unbounded memory consumption.'
      const proc = (globalThis as { process?: { emitWarning?: Function } }).process
      if (typeof proc?.emitWarning === 'function') {
        proc.emitWarning(msg, 'UnboundedCacheWarning', 'LRU_CACHE_UNBOUNDED', LRUCache)
      } else console.error(`[LRU_CACHE_UNBOUNDED] UnboundedCacheWarning: ${msg}`)
    }
  }

  /** {@link LRUCache.OptionsBase.max} (read-only) */
  get max(): LRUCache.Count {
    return this.#max
  }
  /** {@link LRUCache.OptionsBase.maxSize} (read-only) */
  get maxSize(): LRUCache.Size {
    return this.#maxSize
  }
  /** Total calculated size of all entries. */
  get calculatedSize(): LRUCache.Size {
    return this.#calculatedSize
  }
  /** Number of entries, including stale ones and pending fetches. */
  get size(): LRUCache.Count {
    return this.#size
  }
  get fetchMethod(): LRUCache.Fetcher<K, V, FC> | undefined {
    return this.#fetchMethod
  }
  get memoMethod(): LRUCache.Memoizer<K, V, FC> | undefined {
    return this.#memoMethod
  }
  get dispose(): LRUCache.Disposer<K, V> | undefined {
    return this.#dispose
  }
  get onInsert(): LRUCache.Inserter<K, V> | undefined {
    return this.#onInsert
  }
  get disposeAfter(): LRUCache.Disposer<K, V> | undefined {
    return this.#disposeAfter
  }
  get perf(): Perf {
    return this.#perf
  }
  get [Symbol.toStringTag]() {
    return 'LRUCache'
  }

  // ---- slots ----

  #grow() {
    const cap = this.#max ? Math.min(this.#max, this.#cap * 2) : this.#cap * 2
    const grow = <T extends Slots | Float64Array>(a: T): T => {
      const b = new (a.constructor as new (n: number) => T)(cap)
      b.set(a)
      return b
    }
    this.#next = grow(this.#next)
    this.#prev = grow(this.#prev)
    if (this.#sizes) this.#sizes = grow(this.#sizes)
    if (this.#ttls) {
      this.#ttls = grow(this.#ttls)
      this.#exp = grow(this.#exp!)
    }
    if (this.#due) {
      this.#due = grow(this.#due)
      this.#pos = grow(this.#pos!)
    }
    this.#cap = cap
  }

  // A slot for a new entry: reuse a freed one, evict the LRU, or take the next.
  #alloc(): number {
    if (this.#size === 0) return this.#tail
    if (this.#free.length !== 0) return this.#free.pop()!
    if (this.#size === this.#max) return this.#evict(false)
    if (this.#size === this.#cap) this.#grow()
    return this.#size
  }

  #moveToTail(i: number) {
    if (i === this.#tail) return
    this.#moves++
    if (i === this.#head) this.#head = this.#next[i]!
    else {
      const p = this.#prev[i]!
      const n = this.#next[i]!
      this.#next[p] = n
      this.#prev[n] = p
    }
    this.#prev[i] = this.#tail
    this.#next[this.#tail] = i
    this.#tail = i
  }

  #valid(i: number) {
    return this.#map.get(this.#keys[i]!) === i
  }

  /**
   * A cursor over slots from most (or with `rev`, least) recently used: each
   * call returns the next slot, or -1 at the end. The caller may get, set or
   * delete between calls; each slot is still visited at most once. Slots are
   * re-validated and visits tracked only once the order has changed.
   * `once: false` skips that tracking, for callers that only delete.
   */
  #walk(rev: boolean, allowStale = this.allowStale, once = true): () => number {
    const moves = this.#moves
    const seen: number[] = []
    let visited: Set<number> | undefined
    let i = -2 // -2: not started, -1: done
    let last = false
    return () => {
      while (i !== -1) {
        if (i === -2) i = this.#size === 0 ? -1 : rev ? this.#head : this.#tail
        else if (!rev) i = i === this.#head ? -1 : this.#prev[i]!
        else if (i !== this.#tail) i = this.#next[i]!
        // the caller moved this entry to the tail: restart, skipping visited
        else i = last || !once ? -1 : this.#head
        const changed = moves !== this.#moves
        if (i === -1 || (changed && !this.#valid(i))) break
        let again = false
        if (once) {
          if (changed && !visited) visited = new Set(seen)
          if (!visited) seen.push(i)
          else if (visited.has(i)) again = true
          else visited.add(i)
        }
        last = i === this.#tail
        if (!again && (allowStale || !this.#isStale(i))) return i
      }
      return (i = -1)
    }
  }

  // The value of a slot, or the stale value behind its pending fetch.
  #value(i: number): V | undefined {
    const v = this.#vals[i]
    return v instanceof BF ? v.stale : v
  }

  // A settled entry: not a pending fetch.
  #settled(i: number) {
    const v = this.#vals[i]
    return v !== undefined && !(v instanceof BF)
  }

  // ---- sizes ----

  #requireSize(k: K, v: V | BF<V>, size: number, calc?: LRUCache.SizeCalculator<K, V>): number {
    if (!this.#sizes) {
      if (size || calc) throw new TypeError('cannot set size without setting maxSize or maxEntrySize on cache')
      return 0
    }
    if (isPosInt(size)) return size
    if (v instanceof BF) return this.backgroundFetchSize
    if (!calc) {
      throw new TypeError(
        'invalid size value (must be positive integer). ' +
          'When maxSize or maxEntrySize is used, sizeCalculation or size must be set.',
      )
    }
    if (typeof calc !== 'function') throw new TypeError('sizeCalculation must be a function')
    size = calc(v, k)
    if (!isPosInt(size)) throw new TypeError('sizeCalculation return invalid (expect positive integer)')
    return size
  }

  // Callers check #sizes first.
  #addSize(i: number, size: number, s?: Status) {
    this.#sizes![i] = size
    if (this.#maxSize) while (this.#calculatedSize > this.#maxSize - size) this.#evict(true)
    this.#calculatedSize += size
    if (s) {
      s.entrySize = size
      s.totalCalculatedSize = this.#calculatedSize
    }
  }

  #removeSize(i: number) {
    const z = this.#sizes!
    this.#calculatedSize -= z[i]!
    z[i] = 0
  }

  // ---- ttl ----

  #initTTL() {
    this.#ttls = new Float64Array(this.#cap)
    this.#exp = new Float64Array(this.#cap).fill(Infinity)
    if (this.ttlAutopurge) {
      this.#buckets = new Map()
      this.#due = new Float64Array(this.#cap)
      this.#pos = slots(this.#max, this.#cap)
      this.#self = new WeakRef(this)
      orphans.register(this, this.#buckets)
    }
  }

  // Current time, read at most once per ttlResolution ms.
  #clock() {
    if (this.#now) return this.#now
    const n = this.#perf.now()
    if (this.ttlResolution > 0) {
      this.#now = n
      unref(setTimeout(() => (this.#now = 0), this.ttlResolution))
    }
    return n
  }

  #isStale(i: number) {
    const e = this.#exp
    return e !== undefined && e[i]! < this.#clock()
  }

  #setTTL(i: number, ttl: number, start = this.#perf.now()) {
    // a NaN start never expires, as in lru-cache
    if (start !== start) ttl = 0
    this.#ttls![i] = ttl
    this.#exp![i] = ttl ? start + ttl : Infinity
    if (this.#buckets && ttl) this.#arm(i, start + ttl, ttl)
  }

  // Age is reset lazily for autopurge: the slot's bucket lists it again when it runs.
  #updateAge(i: number) {
    const t = this.#ttls?.[i]
    if (t) this.#exp![i] = this.#perf.now() + t
  }

  // List slot i in the bucket whose span holds exp. A slot listed in an earlier bucket stays there.
  #arm(i: number, exp: number, ttl: number) {
    const g = span(ttl)
    // at least g: 0 in #due means unlisted, and a start far in the past can make exp negative
    const t = Math.floor(Math.max(exp, 0) / g) * g + g
    const due = this.#due!
    const d = due[i]!
    if (d !== 0 && d <= t) return
    const buckets = this.#buckets!
    const pos = this.#pos!
    if (d !== 0) {
      // Listed in a later bucket: move the last slot of its list into its place.
      const b = buckets.get(d)!
      const last = b[1].pop()!
      if (b[1].length === 0) {
        clearTimeout(b[0])
        buckets.delete(d)
      } else if (last !== i) {
        b[1][pos[i]!] = last
        pos[last] = pos[i]!
      }
    }
    due[i] = t
    let b = buckets.get(t)
    if (b === undefined) {
      // A negative delay prints a warning and one above 2^31-1 fires at once, so both are
      // clamped; a timer that runs early lists its slots again.
      const ms = Math.min(Math.max(Math.ceil(t - this.#perf.now()), 0), 0x7fffffff)
      buckets.set(t, (b = [unref(setTimeout(LRUCache.#fire, ms, this.#self!, t)), []]))
    }
    pos[i] = b[1].push(i) - 1
  }

  // static, so timers hold the WeakRef and not the cache
  static #fire(self: WeakRef<LRUCache<any, any, any>>, t: number) {
    const c = self.deref()
    if (c) c.#purge(t)
  }

  // Delete the expired entries of bucket t and list the others again. Every slot is unlisted
  // first, so a dispose callback that sets or deletes cannot change this list.
  #purge(t: number) {
    const s = this.#buckets!.get(t)![1]
    this.#buckets!.delete(t)
    const due = this.#due!
    for (const i of s) due[i] = 0
    // The cached clock can lag and list expired slots here again, so it is brought up to date.
    const now = this.#perf.now()
    if (this.#now) this.#now = now
    let err: [unknown] | undefined
    for (const i of s) {
      const ttl = this.#ttls![i]!
      const v = this.#vals[i]
      if (v === undefined || !ttl) continue
      const exp = this.#exp![i]!
      if (exp >= now) this.#arm(i, exp, ttl)
      // a pending fetch is not aborted: checked again a span later, after it settles
      else if (v instanceof BF) this.#arm(i, now, ttl)
      else
        try {
          this.#delete(this.#keys[i]!, 'expire')
        } catch (e) {
          err ??= [e]
        }
    }
    if (err) throw err[0]
  }

  #statusTTL(s: Status, i: number) {
    const t = this.#ttls?.[i]
    if (t) {
      const e = this.#exp![i]!
      s.ttl = t
      s.start = e - t
      s.now = this.#clock()
      s.remainingTTL = e - s.now
    }
  }

  /** Milliseconds left in the entry's TTL: `0` if missing, `Infinity` if none. */
  getRemainingTTL(key: K): number {
    const i = this.#map.get(key)
    if (i === undefined) return 0
    return this.#exp ? this.#exp[i]! - this.#clock() : Infinity
  }

  // ---- removal ----

  // Abort a pending fetch, and dispose of the value (or the stale value it shadows).
  #drop(i: number, k: K, reason: LRUCache.DisposeReason) {
    let v = this.#vals[i]
    if (v instanceof BF) {
      v.ac.abort(new Error(reason === 'evict' ? 'evicted' : 'deleted'))
      v = v.stale
    }
    if (v !== undefined && this.#hooks) this.#disposeOf(v, k, reason)
  }

  #disposeOf(v: V, k: K, reason: LRUCache.DisposeReason) {
    if (this.#dispose) this.#call(this.#dispose, v, k, reason)
    this.#disposed?.push(v, k, reason)
  }

  // A callback that throws must not leave the cache half-updated: finish the operation, then rethrow.
  #call<R>(fn: (v: V, k: K, r: R) => void, v: V, k: K, r: R) {
    try {
      fn(v, k, r)
    } catch (e) {
      this.#err ??= [e]
    }
  }

  // End of an operation: run disposeAfter, then rethrow a callback error.
  #done() {
    if (this.#disposed?.length) this.#flush()
    const e = this.#err
    if (e) {
      this.#err = undefined
      throw e[0]
    }
  }

  #flush() {
    const d = this.#disposed!
    while (this.#dq < d.length) {
      const i = this.#dq
      this.#dq += 3
      this.#call(this.#disposeAfter!, d[i] as V, d[i + 1] as K, d[i + 2] as LRUCache.DisposeReason)
    }
    d.length = this.#dq = 0
  }

  #evict(free: boolean): number {
    const h = this.#head
    const k = this.#keys[h]!
    this.#moves++
    // Steps for optional features check a flag first, here and in #delete and #set. V8 inlines
    // only so much code into one function, and calls that would do nothing count against it.
    if (this.#hooks || this.#fetchMethod) this.#drop(h, k, 'evict')
    if (this.#sizes) this.#removeSize(h)
    if (free) {
      this.#keys[h] = this.#vals[h] = undefined
      this.#free.push(h)
    }
    if (this.#size === 1) {
      this.#head = this.#tail = 0
      this.#free.length = 0
    } else this.#head = this.#next[h]!
    this.#map.delete(k)
    this.#size--
    return h
  }

  /** Delete an entry. Returns `true` if it was in the cache. */
  delete(k: K): boolean {
    return this.#delete(k, 'delete')
  }

  #delete(k: K, reason: LRUCache.DisposeReason): boolean {
    const i = this.#map.get(k)
    if (i === undefined) return false
    this.#moves++
    if (this.#size === 1) this.#clear(reason)
    else {
      if (this.#sizes) this.#removeSize(i)
      if (this.#hooks || this.#fetchMethod) this.#drop(i, k, reason)
      this.#map.delete(k)
      this.#keys[i] = this.#vals[i] = undefined
      if (i === this.#tail) this.#tail = this.#prev[i]!
      else if (i === this.#head) this.#head = this.#next[i]!
      else {
        const p = this.#prev[i]!
        const n = this.#next[i]!
        this.#next[p] = n
        this.#prev[n] = p
      }
      this.#size--
      this.#free.push(i)
    }
    if (this.#hooks) this.#done()
    return true
  }

  /** Delete every entry. */
  clear(): void {
    this.#clear('delete')
  }

  #clear(reason: LRUCache.DisposeReason) {
    this.#moves++
    if (this.#dispose || this.#disposed || this.#fetchMethod) {
      for (let n = this.#walk(true, true), i: number; (i = n()) !== -1; ) this.#drop(i, this.#keys[i]!, reason)
    }
    this.#map.clear()
    this.#keys.length = this.#vals.length = 0
    if (this.#buckets) {
      for (const [timer, s] of this.#buckets.values()) {
        clearTimeout(timer)
        for (const i of s) this.#due![i] = 0
      }
      this.#buckets.clear()
    }
    this.#sizes?.fill(0)
    this.#head = this.#tail = this.#size = this.#calculatedSize = 0
    this.#free.length = 0
    if (this.#hooks) this.#done()
  }

  /** Evict the least recently used entry and return its value. */
  pop(): V | undefined {
    try {
      while (this.#size) {
        const v = this.#value(this.#head)
        this.#evict(true)
        if (v !== undefined) return v
      }
    } finally {
      if (this.#hooks) this.#done()
    }
  }

  /** Delete all stale entries. Returns `true` if any were deleted. */
  purgeStale(): boolean {
    let deleted = false
    let err: [unknown] | undefined
    for (let n = this.#walk(true, true, false), i: number; (i = n()) !== -1; ) {
      if (this.#isStale(i)) {
        try {
          this.#delete(this.#keys[i]!, 'expire')
        } catch (e) {
          err ??= [e]
        }
        deleted = true
      }
    }
    if (err) throw err[0]
    return deleted
  }

  // ---- read ----

  /** Return the value and mark it most recently used. */
  get(k: K, o: LRUCache.GetOptions<K, V, FC> = EMPTY): V | undefined {
    const i = this.#map.get(k)
    // fast path, kept small so it inlines: a fresh hit with no status or fetch
    if (i !== undefined && o.status === undefined && this.#fetchMethod === undefined && !this.#isStale(i)) {
      this.#moveToTail(i)
      if (this.#ttls !== undefined && opt(o.updateAgeOnGet, this.updateAgeOnGet)) this.#updateAge(i)
      return this.#vals[i] as V
    }
    return this.#get(k, i, o)
  }

  #get(k: K, i: number | undefined, o: LRUCache.GetOptions<K, V, FC>): V | undefined {
    const s = o.status
    if (i === undefined) {
      if (s) s.get = 'miss'
      return
    }
    const v = this.#vals[i]!
    const f = v instanceof BF ? v : undefined
    if (s) this.#statusTTL(s, i)
    if (this.#isStale(i)) {
      const allowStale = opt(o.allowStale, this.allowStale)
      if (f) {
        if (s) s.get = 'stale-fetching'
        if (!allowStale || f.stale === undefined) return
        if (s) s.returnedStale = true
        return f.stale
      }
      if (!opt(o.noDeleteOnStaleGet, this.noDeleteOnStaleGet)) this.#delete(k, 'expire')
      if (s) s.get = 'stale'
      if (!allowStale) return
      if (s) s.returnedStale = true
      return v as V
    }
    if (s) s.get = f ? 'fetching' : 'hit'
    this.#moveToTail(i)
    if (opt(o.updateAgeOnGet, this.updateAgeOnGet)) this.#updateAge(i)
    return f ? f.stale : (v as V)
  }

  /** Like `get()`, but does not change recency or delete stale entries. */
  peek(k: K, o: LRUCache.PeekOptions<K, V, FC> = EMPTY): V | undefined {
    const s = o.status
    const i = this.#map.get(k)
    if (i === undefined || (!opt(o.allowStale, this.allowStale) && this.#isStale(i))) {
      if (s) s.peek = i === undefined ? 'miss' : 'stale'
      return
    }
    const v = this.#value(i)
    if (s) s.peek = v === undefined ? 'miss' : 'hit'
    return v
  }

  /** `true` if the key is cached and not stale. Does not change recency. */
  has(k: K, o: LRUCache.HasOptions<K, V, FC> = EMPTY): boolean {
    const s = o.status
    const i = this.#map.get(k)
    if (i === undefined) {
      if (s) s.has = 'miss'
      return false
    }
    // only a cache with a fetchMethod holds pending fetches
    if (this.#fetchMethod) {
      const v = this.#vals[i]
      if (v instanceof BF && v.stale === undefined) return false
    }
    const stale = this.#isStale(i)
    if (!stale && opt(o.updateAgeOnHas, this.updateAgeOnHas)) this.#updateAge(i)
    if (s) {
      s.has = stale ? 'stale' : 'hit'
      this.#statusTTL(s, i)
    }
    return !stale
  }

  /** Size, TTL and value of an entry. `ttl` is the time left (negative if stale). */
  info(key: K): LRUCache.Entry<V> | undefined {
    const i = this.#map.get(key)
    if (i === undefined) return
    const value = this.#value(i)
    if (value === undefined) return
    const e: LRUCache.Entry<V> = { value }
    const t = this.#ttls?.[i]
    if (t) {
      e.ttl = this.#exp![i]! - this.#clock()
      e.start = Date.now()
    }
    if (this.#sizes) e.size = this.#sizes[i]
    return e
  }

  // ---- write ----

  /** Add or replace an entry. Setting `undefined` deletes the key. */
  set(k: K, v: V | undefined, o: LRUCache.SetOptions<K, V, FC> = EMPTY): this {
    return o === EMPTY && this.#plain && v !== undefined ? this.#setPlain(k, v) : this.#set(k, v, o)
  }

  // set() without options, on a cache with no sizes, callbacks or fetchMethod
  #setPlain(k: K, v: V): this {
    let i = this.#map.get(k)
    const add = i === undefined
    if (i === undefined) i = this.#add(k, v)
    else {
      this.#moveToTail(i)
      this.#vals[i] = v
    }
    const ttl = this.ttl
    if (ttl !== 0 && !this.#ttls) this.#initTTL()
    if (this.#ttls && (add || !this.noUpdateTTL)) this.#setTTL(i, ttl)
    return this
  }

  // A new entry, most recently used.
  #add(k: K, v: V | BF<V>): number {
    const i = this.#alloc()
    this.#keys[i] = k
    this.#vals[i] = v
    this.#map.set(k, i)
    this.#next[this.#tail] = i
    this.#prev[i] = this.#tail
    this.#tail = i
    this.#size++
    return i
  }

  // bf: the pending fetch this call is for. v === bf stores it; any other v is its result,
  // and bf is then not aborted as replaced.
  #set(k: K, v: V | BF<V> | undefined, o: LRUCache.SetOptions<K, V, FC>, bf?: BF<V>): this {
    const s = o.status
    if (v === undefined) {
      if (s) s.set = 'deleted'
      this.#delete(k, 'delete')
      return this
    }
    const isBF = v === bf
    if (s && !isBF) s.value = v as V
    const calc = opt(o.sizeCalculation, this.sizeCalculation)
    const size = this.#sizes || o.size || calc ? this.#requireSize(k, v, o.size || 0, calc) : 0
    if (this.maxEntrySize && size > this.maxEntrySize) {
      this.#delete(k, 'set')
      if (s) {
        s.set = 'miss'
        s.maxEntrySizeExceeded = true
      }
      return this
    }
    let i = this.#map.get(k)
    let noUpdateTTL = false
    let ins: LRUCache.InsertReason | undefined
    if (i === undefined) {
      i = this.#add(k, v)
      if (this.#sizes) this.#addSize(i, size, s)
      if (s) s.set = 'add'
      if (!isBF) ins = 'add'
    } else {
      noUpdateTTL = opt(o.noUpdateTTL, this.noUpdateTTL)
      this.#moveToTail(i)
      const old = this.#vals[i]!
      if (v !== old) {
        let ov = old as V | undefined
        if (old instanceof BF) {
          if (old !== bf) old.ac.abort(new Error('replaced'))
          ov = old.stale
        }
        if (ov !== undefined && ov !== v && this.#hooks && !opt(o.noDisposeOnSet, this.noDisposeOnSet)) {
          this.#disposeOf(ov, k, 'set')
        }
        if (this.#sizes) {
          this.#removeSize(i)
          this.#addSize(i, size, s)
        }
        this.#vals[i] = v
        if (!isBF) {
          ins = ov === undefined ? 'add' : v !== ov ? 'replace' : 'update'
          if (s) {
            s.set = ins
            if (ov !== undefined) s.oldValue = ov
          }
        }
      } else if (!isBF) {
        // same value, but it may be mutated, so recalculate its size
        if (this.#sizes) {
          this.#removeSize(i)
          this.#addSize(i, size, s)
        }
        ins = 'update'
        if (s) s.set = ins
      }
    }
    const ttl = opt(o.ttl, this.ttl)
    if (ttl !== 0 && !this.#ttls) this.#initTTL()
    if (this.#ttls) {
      if (!noUpdateTTL) this.#setTTL(i, ttl, o.start)
      if (s) this.#statusTTL(s, i)
    }
    if (this.#onInsert && ins) this.#call(this.#onInsert, v as V, k, ins)
    if (this.#hooks) this.#done()
    return this
  }

  // ---- fetch / memo ----

  #backgroundFetch(
    k: K,
    i: number | undefined,
    options: LRUCache.FetchOptions<K, V, FC>,
    context: FC,
  ): BF<V> {
    // fetch() has handled pending fetches: this is a value or nothing
    const v = i === undefined ? undefined : (this.#vals[i] as V)
    const ac = new AbortController()
    const { signal } = options
    // Forward the caller's abort. Both listeners are removed on settle, so a
    // long-lived signal does not retain this closure.
    const onSignalAbort = () => ac.abort(signal!.reason)
    let onAbort: (() => void) | undefined
    const stop = () => {
      signal?.removeEventListener('abort', onSignalAbort)
      if (onAbort) ac.signal.removeEventListener('abort', onAbort)
    }
    if (signal?.aborted) ac.abort(signal.reason)
    else signal?.addEventListener('abort', onSignalAbort)

    const fo: LRUCache.FetcherOptions<K, V, FC> = { signal: ac.signal, options, context }
    const bf = new BF<V>(ac, v)
    let ready = false
    let timedOut = false

    const settle = (v: V | undefined, updateCache = false): V | undefined => {
      if (!ready) {
        // resolved synchronously during an abort, before bf was stored
        queueMicrotask(() => settle(v, updateCache))
        return v
      }
      const s = options.status
      if (timedOut && !updateCache) {
        if (s) (s.fetchTimedOut = true), (s.returnedStale = true)
        return bf.stale
      }
      stop()
      const { aborted } = ac.signal
      const ignoreAbort = options.ignoreFetchAbort && v !== undefined
      const proceed = options.ignoreFetchAbort || !!(options.allowStaleOnFetchAbort && v !== undefined)
      if (s) {
        if (aborted && !updateCache) {
          s.fetchAborted = true
          s.fetchError = ac.signal.reason
          if (ignoreAbort) s.fetchAbortIgnored = true
        } else s.fetchResolved = true
      }
      if (aborted && !ignoreAbort && !updateCache) return fail(ac.signal.reason, proceed)
      const cur = this.#vals[i!]
      if (cur === bf || (cur === undefined && ignoreAbort && updateCache)) {
        if (v !== undefined) {
          if (s) s.fetchUpdated = true
          this.#set(k, v, fo.options, bf)
        } else if (bf.stale !== undefined) this.#vals[i!] = bf.stale
        else this.#delete(k, 'fetch')
      }
      return v
    }

    const reject = (er: unknown) => {
      stop()
      const s = options.status
      if (s) (s.fetchRejected = true), (s.fetchError = er as Error)
      return fail(er, false)
    }

    const fail = (er: unknown, proceed: boolean): V | undefined => {
      const allowStaleAborted = ac.signal.aborted && options.allowStaleOnFetchAbort
      const allowStale = allowStaleAborted || options.allowStaleOnFetchRejection
      if (this.#vals[i!] === bf) {
        // keep the stale value if allowed; with none, keep the entry only
        // while an aborted fetch that we still wait for is pending
        if (
          !(allowStale || options.noDeleteOnFetchRejection) ||
          (bf.stale === undefined && !(proceed && allowStaleAborted))
        ) {
          this.#delete(k, 'fetch')
        } else if (!allowStaleAborted) this.#vals[i!] = bf.stale
      }
      if (allowStale) {
        if (options.status && bf.stale !== undefined) options.status.returnedStale = true
        return bf.stale
      }
      if (bf.returned) throw er
    }

    // fetch() already resolved to the stale value; the late fetch failed
    const lateFail = () => {
      stop()
      if (this.#vals[i!] !== bf) return
      if ((options.noDeleteOnFetchRejection || options.allowStaleOnFetchRejection) && bf.stale !== undefined) {
        this.#vals[i!] = bf.stale
      } else this.#delete(k, 'fetch')
    }

    const run = (res: (v: V | undefined) => void, rej: (e: unknown) => void) => {
      const fmp = this.#fetchMethod!(k, v, fo)
      let timer: Timer | undefined
      const { staleFetchTimeout } = options
      // after a timeout or a stale abort, the late result updates the cache
      const detach = () => {
        res = v => settle(v, true)
        rej = lateFail
      }
      if (staleFetchTimeout && v !== undefined && fmp instanceof Promise) {
        timer = unref(
          setTimeout(() => {
            timedOut = true
            res(undefined)
            detach()
          }, staleFetchTimeout),
        )
      }
      // checked on abort, not now, so fetchMethod can change the options
      const abort = (onAbort = () => {
        stop()
        if (timedOut) return
        if (!options.ignoreFetchAbort || options.allowStaleOnFetchAbort) {
          clearTimeout(timer)
          res(undefined)
          if (options.allowStaleOnFetchAbort) detach()
        }
      })
      ac.signal.addEventListener('abort', abort)
      if (ac.signal.aborted) abort()
      if (fmp instanceof Promise) {
        fmp.then(
          v => (clearTimeout(timer), res(v as V | undefined)),
          er => (clearTimeout(timer), rej(er)),
        )
      } else res(fmp as V | undefined)
    }

    if (options.status) options.status.fetchDispatched = true
    bf.p = new Promise(run).then(settle, reject)
    ready = true
    if (i === undefined) {
      try {
        this.#set(k, bf, { ...options, status: undefined }, bf)
      } finally {
        i = this.#map.get(k)
      }
    } else this.#vals[i] = bf
    return bf
  }

  /**
   * Get the value, or load it with `fetchMethod` if missing or stale.
   * Concurrent fetches of a key share one `fetchMethod` call.
   */
  fetch(
    k: K,
    fetchOptions: unknown extends FC
      ? LRUCache.FetchOptions<K, V, FC>
      : FC extends undefined | void
        ? LRUCache.FetchOptionsNoContext<K, V, FC>
        : LRUCache.FetchOptionsWithContext<K, V, FC>,
  ): Promise<undefined | V>
  fetch(
    k: unknown extends FC ? K : FC extends undefined | void ? K : never,
    fetchOptions?: unknown extends FC
      ? LRUCache.FetchOptions<K, V, FC>
      : FC extends undefined | void
        ? LRUCache.FetchOptionsNoContext<K, V, FC>
        : never,
  ): Promise<undefined | V>
  async fetch(k: K, fetchOptions: LRUCache.FetchOptions<K, V, FC> = EMPTY): Promise<undefined | V> {
    const { status, forceRefresh } = fetchOptions
    if (status && forceRefresh) status.forceRefresh = true
    if (!this.#fetchMethod) {
      if (status) status.fetch = 'get'
      return this.get(k, fetchOptions)
    }
    const i = this.#map.get(k)
    // a fresh hit needs none of the options below
    if (i !== undefined && !forceRefresh && !(this.#vals[i] instanceof BF) && !this.#isStale(i)) {
      if (status) status.fetch = 'hit'
      this.#moveToTail(i)
      if (opt(fetchOptions.updateAgeOnGet, this.updateAgeOnGet)) this.#updateAge(i)
      if (status) this.#statusTTL(status, i)
      return this.#vals[i] as V
    }
    const {
      allowStale = this.allowStale,
      updateAgeOnGet = this.updateAgeOnGet,
      noDeleteOnStaleGet = this.noDeleteOnStaleGet,
      ttl = this.ttl,
      noDisposeOnSet = this.noDisposeOnSet,
      size = 0,
      sizeCalculation = this.sizeCalculation,
      noUpdateTTL = this.noUpdateTTL,
      noDeleteOnFetchRejection = this.noDeleteOnFetchRejection,
      allowStaleOnFetchRejection = this.allowStaleOnFetchRejection,
      ignoreFetchAbort = this.ignoreFetchAbort,
      allowStaleOnFetchAbort = this.allowStaleOnFetchAbort,
      staleFetchTimeout = this.staleFetchTimeout,
      context,
      signal,
    } = fetchOptions
    // fresh object: fetchMethod may change it to alter the set()
    const options = {
      allowStale,
      updateAgeOnGet,
      noDeleteOnStaleGet,
      ttl,
      noDisposeOnSet,
      size,
      sizeCalculation,
      noUpdateTTL,
      noDeleteOnFetchRejection,
      allowStaleOnFetchRejection,
      allowStaleOnFetchAbort,
      ignoreFetchAbort,
      staleFetchTimeout,
      status,
      signal,
    }
    if (i === undefined) {
      if (status) status.fetch = 'miss'
      const p = this.#backgroundFetch(k, i, options, context as FC)
      p.returned = true
      return p.p
    }
    const v = this.#vals[i]!
    if (v instanceof BF) {
      const stale = allowStale && v.stale !== undefined
      if (status) {
        status.fetch = 'inflight'
        if (stale) status.returnedStale = true
      }
      if (stale) return v.stale
      v.returned = true
      return v.p
    }
    const isStale = this.#isStale(i)
    const p = this.#backgroundFetch(k, i, options, context as FC)
    const staleVal = allowStale && p.stale !== undefined
    if (status) {
      status.fetch = isStale ? 'stale' : 'refresh'
      if (staleVal && isStale) status.returnedStale = true
    }
    if (staleVal) return p.stale
    p.returned = true
    return p.p
  }

  /** Like `fetch()`, but rejects instead of resolving to `undefined`. */
  forceFetch(
    k: K,
    fetchOptions: unknown extends FC
      ? LRUCache.FetchOptions<K, V, FC>
      : FC extends undefined | void
        ? LRUCache.FetchOptionsNoContext<K, V, FC>
        : LRUCache.FetchOptionsWithContext<K, V, FC>,
  ): Promise<V>
  forceFetch(
    k: unknown extends FC ? K : FC extends undefined | void ? K : never,
    fetchOptions?: unknown extends FC
      ? LRUCache.FetchOptions<K, V, FC>
      : FC extends undefined | void
        ? LRUCache.FetchOptionsNoContext<K, V, FC>
        : never,
  ): Promise<V>
  async forceFetch(k: K, fetchOptions: LRUCache.FetchOptions<K, V, FC> = {}): Promise<V> {
    const v = await this.fetch(k, fetchOptions as never)
    if (v === undefined) throw new Error('fetch() returned undefined')
    return v
  }

  /** Get the value, or compute and cache it with `memoMethod`. */
  memo(
    k: K,
    memoOptions: unknown extends FC
      ? LRUCache.MemoOptions<K, V, FC>
      : FC extends undefined | void
        ? LRUCache.MemoOptionsNoContext<K, V, FC>
        : LRUCache.MemoOptionsWithContext<K, V, FC>,
  ): V
  memo(
    k: unknown extends FC ? K : FC extends undefined | void ? K : never,
    memoOptions?: unknown extends FC
      ? LRUCache.MemoOptions<K, V, FC>
      : FC extends undefined | void
        ? LRUCache.MemoOptionsNoContext<K, V, FC>
        : never,
  ): V
  memo(k: K, memoOptions: LRUCache.MemoOptions<K, V, FC> = EMPTY): V {
    const memoMethod = this.#memoMethod
    if (!memoMethod) throw new Error('no memoMethod provided to constructor')
    const { status, forceRefresh } = memoOptions
    if (status && forceRefresh) status.forceRefresh = true
    // get() must not see status; without one, the options can go as they are
    const v = this.get(k, status ? { ...memoOptions, status: undefined } : memoOptions)
    const refresh = forceRefresh || v === undefined
    if (status) status.memo = refresh ? 'miss' : 'hit'
    if (!refresh) return v
    const { context, status: _s, forceRefresh: _f, ...options } = memoOptions
    const vv = memoMethod(k, v, { options, context } as LRUCache.MemoizerOptions<K, V, FC>)
    this.#set(k, vv, options)
    return vv
  }

  // ---- iteration ----

  /** `[key, value]` pairs, most recently used first. Skips pending fetches. */
  *entries(): Generator<[K, V], void, unknown> {
    for (let n = this.#walk(false), i: number; (i = n()) !== -1; ) {
      if (this.#settled(i)) yield [this.#keys[i]!, this.#vals[i] as V]
    }
  }
  /** `[key, value]` pairs, least recently used first. */
  *rentries(): Generator<[K, V], void, unknown> {
    for (let n = this.#walk(true), i: number; (i = n()) !== -1; ) {
      if (this.#settled(i)) yield [this.#keys[i]!, this.#vals[i] as V]
    }
  }
  /** Keys, most recently used first. */
  *keys(): Generator<K, void, unknown> {
    for (let n = this.#walk(false), i: number; (i = n()) !== -1; ) if (this.#settled(i)) yield this.#keys[i]!
  }
  /** Keys, least recently used first. */
  *rkeys(): Generator<K, void, unknown> {
    for (let n = this.#walk(true), i: number; (i = n()) !== -1; ) if (this.#settled(i)) yield this.#keys[i]!
  }
  /** Values, most recently used first. */
  *values(): Generator<V, void, unknown> {
    for (let n = this.#walk(false), i: number; (i = n()) !== -1; ) if (this.#settled(i)) yield this.#vals[i] as V
  }
  /** Values, least recently used first. */
  *rvalues(): Generator<V, void, unknown> {
    for (let n = this.#walk(true), i: number; (i = n()) !== -1; ) if (this.#settled(i)) yield this.#vals[i] as V
  }
  [Symbol.iterator](): Generator<[K, V], void, unknown> {
    return this.entries()
  }

  #each(rev: boolean, fn: (v: V, k: K, self: this) => unknown, thisp: unknown) {
    for (let n = this.#walk(rev), i: number; (i = n()) !== -1; ) {
      const v = this.#value(i)
      if (v !== undefined) fn.call(thisp, v, this.#keys[i]!, this)
    }
  }

  /** Call `fn(value, key, cache)` for each fresh entry, most recently used first. */
  forEach(fn: (v: V, k: K, self: LRUCache<K, V, FC>) => unknown, thisp: unknown = this): void {
    this.#each(false, fn, thisp)
  }
  /** Like `forEach()`, least recently used first. */
  rforEach(fn: (v: V, k: K, self: LRUCache<K, V, FC>) => unknown, thisp: unknown = this): void {
    this.#each(true, fn, thisp)
  }

  /** `get()` the first entry for which `fn(value, key, cache)` is truthy. */
  find(fn: (v: V, k: K, self: LRUCache<K, V, FC>) => boolean, getOptions?: LRUCache.GetOptions<K, V, FC>) {
    for (let n = this.#walk(false), i: number; (i = n()) !== -1; ) {
      const v = this.#value(i)
      if (v !== undefined && fn(v, this.#keys[i]!, this)) return this.get(this.#keys[i]!, getOptions)
    }
  }

  // ---- serialization ----

  /**
   * Entries for `load()`, least recently used first, stale ones included.
   * `start` is a `Date.now()` timestamp, portable across processes.
   */
  dump(): [K, LRUCache.Entry<V>][] {
    const arr: [K, LRUCache.Entry<V>][] = []
    for (let n = this.#walk(true, true), i: number; (i = n()) !== -1; ) {
      const value = this.#value(i)
      if (value === undefined) continue
      const e: LRUCache.Entry<V> = { value }
      if (this.#ttls) {
        const t = this.#ttls[i]!
        e.ttl = t
        e.start = Math.floor(Date.now() - (this.#perf.now() - (t ? this.#exp![i]! - t : 0)))
      }
      if (this.#sizes) e.size = this.#sizes[i]
      arr.push([this.#keys[i]!, e])
    }
    return arr
  }

  /** Clear the cache and add the entries of a `dump()`. */
  load(arr: [K, LRUCache.Entry<V>][]): void {
    let err: [unknown] | undefined
    try {
      this.clear()
    } catch (e) {
      err = [e]
    }
    // converts the portable timestamps to this cache's clock
    const off = this.#perf.now() - Date.now()
    for (const [key, e] of arr) {
      try {
        this.#set(key, e.value, { ttl: e.ttl, start: e.start ? e.start + off : e.start, size: e.size })
      } catch (x) {
        err ??= [x]
      }
    }
    if (err) throw err[0]
  }
}
