/**
 * A fast LRU cache for Node.js and Bun, with TTLs, size limits, dispose callbacks and loaders.
 * @module
 */

export type DisposeReason = 'evict' | 'expire' | 'delete' | 'set'

export interface Options<K, V> {
  /** Most entries to keep. `max` or `maxSize` is required. */
  max?: number
  /** Most total size of all entries, as `sizeOf` measures them. */
  maxSize?: number
  /** Size of an entry, a positive integer. Required with `maxSize`. */
  sizeOf?: (value: V, key: K) => number
  /** Time to live in ms for entries set without one. `0`: none. */
  ttl?: number
  /** Delete entries with timers as they expire, not only once they are read or evicted. */
  autopurge?: boolean
  /** Called after an entry leaves the cache, once the operation that removed it is done. */
  dispose?: (value: V, key: K, reason: DisposeReason) => void
  /** Loads missing values for `fetch()`. */
  fetchMethod?: (key: K, signal: AbortSignal) => V | undefined | PromiseLike<V | undefined>
  /** Computes missing values for `memo()`. */
  memoMethod?: (key: K) => V
  /**
   * Clock for TTLs, read on every check. By default `performance`: `set()` reads it, and other
   * checks reuse a reading until a 1 ms timer runs, which synchronous work delays.
   */
  perf?: { now(): number }
}

type Slots = Uint16Array | Uint32Array
type Timer = ReturnType<typeof setTimeout>
// The timer handle is pending during registration.
type Bucket = [Timer | undefined, number[]]
// p is unset while fetchMethod runs, until it first awaits
type Load<V> = { ac: AbortController; p?: Promise<V | undefined> }

const isCount = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 0

// a function, or not given
const isFn = (f: unknown) => f === undefined || typeof f === 'function'

const unref = <T>(t: T): T => ((t as { unref?: () => void }).unref?.(), t)

// Up to 2^16 slots, slot numbers take 16 bits. Above that, they take 32, and hits are applied in
// batches of HITS.
const SMALL = 0x10000
const HITS = 128
const NO_HITS = new Int32Array(0)

const orphans = new FinalizationRegistry<Map<number, Bucket>>(buckets => {
  for (const b of buckets.values()) if (b[0] !== undefined) clearTimeout(b[0])
})

// Autopurge puts entries that expire in the same span in one bucket with one timer. A span is the
// largest power of two up to ttl / 100, kept within 1 to 1024 ms: purges come at most one span late.
const span = (ttl: number) => {
  const q = ttl / 100
  return q < 2 ? 1 : q >= 1024 ? 1024 : 1 << (31 - Math.clz32(q))
}

/**
 * Entries live in slots: parallel arrays indexed by a slot number, with a doubly linked list
 * (`#prev`/`#next`) from least (`#head`) to most (`#tail`) recently used.
 *
 * Slot arrays start small and double up to `max`. Up to 2^16 slots, a hit moves its entry to the
 * tail at once. Above that, the list no longer fits in CPU cache and each move waits on memory, so
 * hits are recorded and applied in order, in batches, before anything reads the order or frees a
 * slot. Moving entries in the order of their hits gives the same list as moving each at once.
 */
export class LRUCache<K extends {}, V extends {}> {
  readonly max: number
  readonly maxSize: number
  readonly ttl: number
  readonly #limit: number
  readonly #sizeOf?: (value: V, key: K) => number
  readonly #dispose?: (value: V, key: K, reason: DisposeReason) => void
  readonly #fetchMethod?: (key: K, signal: AbortSignal) => V | undefined | PromiseLike<V | undefined>
  readonly #memoMethod?: (key: K) => V
  readonly #perf: { now(): number }
  // the default clock is cached for reads; a custom one is read on every check
  readonly #cached: boolean
  readonly #autopurge: boolean

  #map = new Map<K, number>()
  #keys: (K | undefined)[] = []
  #vals: (V | undefined)[] = []
  #next: Slots
  #prev: Slots
  #head = 0
  #tail = 0
  #size = 0
  #cap: number
  #free: number[] = []
  // hits not yet applied to the list, once there are more than SMALL slots
  #batch = false
  #hits = NO_HITS
  #n = 0
  #sizes?: Float64Array
  #total: number | bigint = 0
  // expiry time per slot (Infinity: none)
  #exp?: Float64Array
  // A clock reading of zero is valid.
  #now?: number
  // autopurge buckets, keyed by the time their span ends
  #buckets?: Map<number, Bucket>
  // per slot: the bucket it is listed in (0: none) and its index there. A slot keeps its listing
  // when its entry is deleted or its expiry moves later; #purge checks what the slot holds.
  #due?: Float64Array
  #pos?: Slots
  // what autopurge timers hold, so they do not keep a dropped cache alive
  #self?: WeakRef<LRUCache<any, any>>
  // removed entries waiting for dispose: flat [value, key, reason] triples in the first #dn
  // places. The array is not shrunk after each flush, so queueing allocates nothing.
  #dq?: unknown[]
  #dn = 0
  #flushing = false
  #loads?: Map<K, Load<V>>
  // no sizes, dispose, fetchMethod or TTLs: set() takes the short path
  #plain: boolean

  constructor(options: Options<K, V>) {
    const { max = 0, maxSize = 0, sizeOf, ttl = 0, autopurge = false, dispose, fetchMethod, memoMethod, perf } = options
    if (!isCount(max) || max > 2 ** 32) throw new TypeError('max must be an integer from 0 to 2^32')
    if (!isCount(maxSize)) throw new TypeError('maxSize must be a non-negative integer')
    if (max === 0 && maxSize === 0) throw new TypeError('max or maxSize is required')
    if (maxSize !== 0 && typeof sizeOf !== 'function') throw new TypeError('maxSize requires a sizeOf function')
    if (!(typeof ttl === 'number' && ttl >= 0)) throw new TypeError('ttl must be a non-negative number')
    if (!isFn(dispose)) throw new TypeError('dispose must be a function')
    if (!isFn(fetchMethod)) throw new TypeError('fetchMethod must be a function')
    if (!isFn(memoMethod)) throw new TypeError('memoMethod must be a function')
    if (perf !== undefined && typeof perf?.now !== 'function') throw new TypeError('perf must have a now() method')

    this.max = max
    this.maxSize = maxSize
    this.ttl = ttl
    this.#limit = max || 2 ** 32
    this.#autopurge = !!autopurge
    this.#perf = perf ?? performance
    this.#cached = !perf
    this.#cap = Math.min(this.#limit, 16)
    this.#next = new Uint16Array(this.#cap)
    this.#prev = new Uint16Array(this.#cap)
    if (maxSize) {
      if (maxSize > Number.MAX_SAFE_INTEGER && this.#limit > 1) this.#total = 0n
      this.#sizeOf = sizeOf
      this.#sizes = new Float64Array(this.#cap)
    }
    if (dispose) {
      this.#dispose = dispose
      this.#dq = []
    }
    if (fetchMethod) {
      this.#fetchMethod = fetchMethod
      this.#loads = new Map()
    }
    this.#memoMethod = memoMethod
    this.#plain = !maxSize && !dispose && !fetchMethod
    if (ttl) this.#initTTL()
  }

  /** Number of entries, including expired ones not yet removed. */
  get size(): number {
    return this.#size
  }

  /** Total size of all entries, with `maxSize`. */
  get calculatedSize(): number {
    return Number(this.#total)
  }

  // Above the safe integer range, even a one-unit eviction must affect the total.
  #sum(delta: number) {
    return typeof this.#total === 'bigint' ? this.#total + BigInt(delta) : this.#total + delta
  }

  // ---- slots ----

  #grow() {
    const cap = Math.min(this.#limit, this.#cap * 2)
    const wide = cap > SMALL
    const grow = <T extends Slots | Float64Array>(a: T): T => {
      const C = wide && a instanceof Uint16Array ? Uint32Array : a.constructor
      const b = new (C as new (n: number) => T)(cap)
      b.set(a)
      return b
    }
    if (wide && !this.#batch) {
      this.#batch = true
      this.#hits = new Int32Array(HITS)
    }
    this.#next = grow(this.#next)
    this.#prev = grow(this.#prev)
    if (this.#sizes) this.#sizes = grow(this.#sizes)
    if (this.#exp) this.#exp = grow(this.#exp)
    if (this.#due) {
      this.#due = grow(this.#due)
      this.#pos = grow(this.#pos!)
    }
    this.#cap = cap
  }

  // Mark slot i most recently used.
  #hit(i: number) {
    if (this.#batch) {
      this.#hits[this.#n] = i
      if (++this.#n === HITS) this.#drain()
    } else if (i !== this.#tail) this.#toTail(i)
  }

  #drain() {
    const h = this.#hits
    for (let j = 0; j < this.#n; j++) {
      const i = h[j]!
      if (i !== this.#tail) this.#toTail(i)
    }
    this.#n = 0
  }

  // i is not the tail
  #toTail(i: number) {
    const n = this.#next[i]!
    if (i === this.#head) this.#head = n
    else {
      const p = this.#prev[i]!
      this.#next[p] = n
      this.#prev[n] = p
    }
    this.#prev[i] = this.#tail
    this.#next[this.#tail] = i
    this.#tail = i
  }

  // A new entry, most recently used. Evicts one if the cache is full.
  #add(k: K, v: V): number {
    let i: number
    if (this.#free.length !== 0) i = this.#free.pop()!
    else if (this.#size === this.#limit) i = this.#evict()
    else {
      if (this.#size === this.#cap) this.#grow()
      i = this.#size
    }
    this.#map.set(k, i)
    this.#keys[i] = k
    this.#vals[i] = v
    if (this.#size++ === 0) this.#head = this.#tail = i
    else {
      this.#prev[i] = this.#tail
      this.#next[this.#tail] = i
      this.#tail = i
      // newer than the pending hits, so it goes after them
      if (this.#n !== 0) this.#hit(i)
    }
    return i
  }

  // Remove the least recently used entry and return its slot, to reuse at once.
  #evict(): number {
    if (this.#n !== 0) this.#drain()
    const h = this.#head
    const k = this.#keys[h]!
    if (this.#dq) this.#queue(this.#vals[h], k, 'evict')
    this.#map.delete(k)
    this.#head = this.#next[h]!
    this.#size--
    if (this.#sizes) this.#total = this.#sum(-this.#sizes[h]!)
    return h
  }

  // k is the key in slot i, passed to save a read
  #remove(i: number, k: K, reason: DisposeReason) {
    if (this.#n !== 0) this.#drain()
    if (this.#dq) this.#queue(this.#vals[i], k, reason)
    this.#map.delete(k)
    this.#keys[i] = this.#vals[i] = undefined
    if (i === this.#head) this.#head = this.#next[i]!
    else if (i === this.#tail) this.#tail = this.#prev[i]!
    else {
      const p = this.#prev[i]!
      const n = this.#next[i]!
      this.#next[p] = n
      this.#prev[n] = p
    }
    this.#size--
    this.#free.push(i)
    if (this.#sizes) this.#total = this.#sum(-this.#sizes[i]!)
  }

  #queue(v: V | undefined, k: K | undefined, reason: DisposeReason) {
    const q = this.#dq!
    const n = this.#dn
    q[n] = v
    q[n + 1] = k
    q[n + 2] = reason
    this.#dn = n + 3
  }

  // Run dispose for the removed entries, after the operation that removed them. Entries removed
  // by a dispose call join the same queue. The first error is rethrown once all have run.
  #flush(err?: [unknown]) {
    if (this.#flushing || this.#dn === 0) {
      if (err) throw err[0]
      return
    }
    this.#flushing = true
    const q = this.#dq!
    for (let j = 0; j < this.#dn; j += 3) {
      try {
        this.#dispose!(q[j] as V, q[j + 1] as K, q[j + 2] as DisposeReason)
      } catch (e) {
        err ??= [e]
      }
      q[j] = q[j + 1] = undefined
    }
    // a queue that held over 1024 entries, as clear() makes, is let go
    if (this.#dn > 3072) q.length = 0
    this.#dn = 0
    this.#flushing = false
    if (err) throw err[0]
  }

  // ---- ttl ----

  #initTTL() {
    this.#plain = false
    this.#exp = new Float64Array(this.#cap).fill(Infinity, 0, this.#keys.length)
    if (this.#autopurge) {
      this.#buckets = new Map()
      this.#due = new Float64Array(this.#cap)
      this.#pos = this.#cap > SMALL ? new Uint32Array(this.#cap) : new Uint16Array(this.#cap)
      this.#self = new WeakRef(this)
      orphans.register(this, this.#buckets)
    }
  }

  // A fresh reading, which reads reuse until a timer clears it. The cached reading lags during
  // synchronous work, so expired entries may live on until it ends, as in lru-cache. Expiry times
  // are counted from fresh readings.
  #time() {
    const n = this.#perf.now()
    if (this.#cached) {
      if (this.#now === undefined) unref(setTimeout(() => (this.#now = undefined), 1))
      this.#now = n
    }
    return n
  }

  // Taking a reading may run a custom clock or a timer hook, which can delete the key, reuse its
  // slot or renew its expiry. A cached reading runs nothing, so the entry needs no second lookup.
  #live(i: number, k: K): boolean | undefined {
    const exp = this.#exp![i]!
    if (exp === Infinity) return true
    const now = this.#now
    if (now !== undefined) return !(exp < now)
    const fresh = this.#time()
    if (this.#map.get(k) !== i) return
    return !(this.#exp![i]! < fresh)
  }

  // now: a fresh reading, unless ttl is 0
  #setTTL(i: number, ttl: number, now: number) {
    if (!this.#exp) this.#initTTL()
    const exp = ttl === 0 ? Infinity : now + ttl
    this.#exp![i] = exp
    if (this.#buckets && exp !== Infinity) {
      const err = this.#arm(i, exp, ttl, now)
      // The write and any eviction have already committed.
      if (err) this.#flush(err)
    }
  }

  // Keep even a thrown undefined until the other timers and disposals are handled.
  #cancelTimer(timer: Timer | undefined): [unknown] | undefined {
    if (timer === undefined) return
    try {
      clearTimeout(timer)
    } catch (e) {
      return [e]
    }
  }

  // List slot i in the bucket whose span holds exp. A slot listed in an earlier bucket stays there.
  // now is a fresh reading and exp is later.
  #arm(i: number, exp: number, ttl: number, now: number): [unknown] | undefined {
    const g = span(ttl)
    // at least g: 0 in #due means unlisted
    const t = Math.floor(Math.max(exp, 0) / g) * g + g
    const due = this.#due!
    const d = due[i]!
    if (d !== 0 && d <= t) return
    const buckets = this.#buckets!
    const pos = this.#pos!
    let cancel: Timer | undefined
    if (d !== 0) {
      // Listed in a later bucket: move the last slot of its list into its place.
      const b = buckets.get(d)!
      const last = b[1].pop()!
      if (b[1].length === 0) {
        cancel = b[0]
        buckets.delete(d)
      } else if (last !== i) {
        b[1][pos[i]!] = last
        pos[last] = pos[i]!
      }
    }
    // Publish the complete listing before timer hooks can reenter the cache.
    due[i] = t
    let b = buckets.get(t)
    const start = b === undefined
    if (!b) buckets.set(t, (b = [undefined, []]))
    pos[i] = b[1].push(i) - 1
    const err = this.#cancelTimer(cancel)
    if (!start || buckets.get(t) !== b) return err
    try {
      // An early timer lists its slots again if the delay was clamped.
      const ms = Math.min(Math.ceil(t - now), 0x7fffffff)
      const timer = setTimeout(LRUCache.#fire, ms, this.#self!, t, b)
      if (buckets.get(t) === b) {
        b[0] = timer
        unref(timer)
      } else clearTimeout(timer)
    } catch (e) {
      // Release only this failed registration so a later write can retry.
      if (buckets.get(t) === b && b[0] === undefined) {
        buckets.delete(t)
        for (const slot of b[1]) this.#due![slot] = 0
      }
      return err ?? [e]
    }
    return err
  }

  // static, so timers hold the WeakRef and not the cache
  static #fire(self: WeakRef<LRUCache<any, any>>, t: number, bucket: Bucket) {
    const c = self.deref()
    if (c) c.#purge(t, bucket)
  }

  // Delete the expired entries of bucket t and list the others again. Every slot is unlisted
  // first, so a dispose callback that sets or deletes cannot change this list.
  #purge(t: number, b: Bucket) {
    // A cancelled timer may still run after the deadline has been reused.
    if (this.#buckets!.get(t) !== b) return
    const s = b[1]
    this.#buckets!.delete(t)
    const due = this.#due!
    for (const i of s) due[i] = 0
    // after the bucket is gone: if the clock throws, its entries expire when read, or are listed
    // again when set
    const now = this.#time()
    let err: [unknown] | undefined
    for (const i of s) {
      if (this.#vals[i] === undefined) continue
      const exp = this.#exp![i]!
      if (exp === Infinity) continue
      if (exp >= now) {
        const failure = this.#arm(i, exp, exp - now, now)
        err ??= failure
      } else this.#remove(i, this.#keys[i]!, 'expire')
    }
    this.#flush(err)
  }

  // ---- read ----

  /** The value, marked most recently used. An expired entry is deleted. */
  get(k: K): V | undefined {
    const i = this.#map.get(k)
    if (i === undefined) return
    if (this.#exp) {
      const live = this.#live(i, k)
      if (live === undefined) return
      if (!live) return this.#expire(i)
    }
    this.#hit(i)
    return this.#vals[i]
  }

  #expire(i: number): undefined {
    this.#remove(i, this.#keys[i]!, 'expire')
    if (this.#dq) this.#flush()
  }

  /** The value, without changing recency. */
  peek(k: K): V | undefined {
    const i = this.#map.get(k)
    if (i === undefined || (this.#exp !== undefined && !this.#live(i, k))) return
    return this.#vals[i]
  }

  /** `true` if the key is cached and not expired. Does not change recency. */
  has(k: K): boolean {
    const i = this.#map.get(k)
    if (i === undefined) return false
    return this.#exp === undefined || this.#live(i, k) === true
  }

  /**
   * Milliseconds left before the entry expires: `Infinity` if it has no TTL, `0` if it is missing
   * or expired.
   */
  ttlOf(k: K): number {
    const i = this.#map.get(k)
    if (i === undefined) return 0
    if (!this.#exp) return Infinity
    const now = this.#now
    if (now !== undefined) return Math.max(this.#exp[i]! - now, 0)
    const fresh = this.#time()
    return this.#map.get(k) === i ? Math.max(this.#exp[i]! - fresh, 0) : 0
  }

  // ---- write ----

  /**
   * Add or replace an entry, most recently used, with a TTL in ms (`0`: none).
   * Setting `undefined` deletes the key.
   */
  set(k: K, v: V | undefined, ttl: number = this.ttl): this {
    if (this.#plain && ttl === 0 && v !== undefined) {
      const i = this.#map.get(k)
      if (i === undefined) this.#add(k, v)
      else {
        this.#hit(i)
        this.#vals[i] = v
      }
      return this
    }
    return this.#set(k, v, ttl)
  }

  #set(k: K, v: V | undefined, ttl: number): this {
    if (v === undefined) {
      this.delete(k)
      return this
    }
    if (ttl !== 0 && !(typeof ttl === 'number' && ttl > 0)) throw new TypeError('ttl must be a non-negative number')
    let size = 0
    if (this.#sizes) {
      size = this.#sizeOf!(v, k)
      if (!(Number.isInteger(size) && size > 0)) throw new TypeError('sizeOf must return a positive integer')
    }
    // callbacks and the clock come first, so one that throws leaves the cache unchanged
    const now = ttl === 0 ? 0 : this.#time()
    if (this.#loads) this.#cancel(k)
    // sizeOf, the clock or an abort listener may have grown the arrays.
    const sizes = this.#sizes
    let i = this.#map.get(k)
    if (sizes && size > this.maxSize) {
      if (i !== undefined) this.#remove(i, k, 'set')
    } else {
      if (i === undefined) {
        if (sizes) this.#fit(size)
        i = this.#add(k, v)
      } else {
        this.#hit(i)
        const old = this.#vals[i]!
        this.#vals[i] = v
        if (sizes) {
          this.#total = this.#sum(-sizes[i]!)
          sizes[i] = 0
          this.#fit(size)
        }
        if (old !== v && this.#dq) this.#queue(old, k, 'set')
      }
      if (sizes) {
        this.#sizes![i] = size
        this.#total = this.#sum(size)
      }
      if (ttl !== 0 || this.#exp) this.#setTTL(i, ttl, now)
    }
    if (this.#dq) this.#flush()
    return this
  }

  // Evict until an entry of this size fits. An entry being replaced counts as size 0 and is most
  // recently used, so it goes last, and only once the others leave room.
  #fit(size: number) {
    while (this.#sum(size) > this.maxSize) {
      const h = this.#evict()
      this.#keys[h] = this.#vals[h] = undefined
      this.#free.push(h)
    }
  }

  /**
   * Delete an entry, and abort its pending `fetch()`. Returns `true` if the key was in the cache,
   * even expired.
   */
  delete(k: K): boolean {
    if (this.#loads) this.#cancel(k)
    const i = this.#map.get(k)
    if (i === undefined) return false
    this.#remove(i, k, 'delete')
    if (this.#dq) this.#flush()
    return true
  }

  /** Delete every entry, and abort every pending `fetch()`. */
  clear(): void {
    if (this.#loads?.size) {
      const loads = [...this.#loads.values()]
      this.#loads.clear()
      for (const l of loads) l.ac.abort()
    }
    if (this.#dq) {
      if (this.#n !== 0) this.#drain()
      for (let i = this.#head, n = this.#size; n !== 0; n--, i = this.#next[i]!) {
        this.#queue(this.#vals[i], this.#keys[i], 'delete')
      }
    }
    this.#n = 0
    this.#map.clear()
    this.#keys.length = this.#vals.length = 0
    this.#free.length = 0
    this.#head = this.#tail = this.#size = 0
    this.#total = typeof this.#total === 'bigint' ? 0n : 0
    let err: [unknown] | undefined
    if (this.#buckets?.size) {
      // A cancellation hook can reuse the same slot and deadline.
      const old = [...this.#buckets.values()]
      this.#buckets.clear()
      for (const [, slots] of old) for (const i of slots) this.#due![i] = 0
      for (const [timer] of old) {
        const failure = this.#cancelTimer(timer)
        err ??= failure
      }
    }
    this.#flush(err)
  }

  // ---- fetch / memo ----

  /**
   * The cached value, or one loaded with `fetchMethod` and cached. Concurrent calls for a key
   * share one load. `set()`, `delete()` or `clear()` during a load aborts its signal, and its
   * result is then returned but not cached.
   */
  async fetch(k: K): Promise<V | undefined> {
    const v = this.get(k)
    if (v !== undefined) return v
    const loads = this.#loads
    if (!loads) throw new TypeError('fetch() requires a fetchMethod')
    let l = loads.get(k)
    if (l === undefined) {
      l = { ac: new AbortController() }
      loads.set(k, l)
      l.p = this.#load(k, l, loads)
    }
    // a fetch() from fetchMethod for its own key comes before p is set
    return l.p ?? Promise.resolve(l).then(l => l.p)
  }

  async #load(k: K, l: Load<V>, loads: Map<K, Load<V>>): Promise<V | undefined> {
    try {
      const v = await this.#fetchMethod!(k, l.ac.signal)
      if (loads.get(k) === l) {
        loads.delete(k)
        if (v !== undefined) this.set(k, v)
      }
      return v
    } catch (e) {
      if (loads.get(k) === l) loads.delete(k)
      throw e
    }
  }

  #cancel(k: K) {
    if (this.#loads!.size === 0) return
    const l = this.#loads!.get(k)
    if (l !== undefined) {
      this.#loads!.delete(k)
      l.ac.abort()
    }
  }

  /** The cached value, or one computed with `memoMethod` and cached. */
  memo(k: K): V {
    const v = this.get(k)
    if (v !== undefined) return v
    if (!this.#memoMethod) throw new TypeError('memo() requires a memoMethod')
    const m = this.#memoMethod(k)
    this.set(k, m)
    return m
  }

  // ---- iteration ----

  // Each walk goes from most to least recently used, skipping expired entries. It reads the next
  // slot before yielding one, so the caller may get or delete the entry it holds. Other changes
  // during the walk may skip or repeat entries, but the walk always ends.

  // The slot to start from, once the pending hits are applied.
  #newest(): number {
    if (this.#n !== 0) this.#drain()
    return this.#tail
  }

  #shown(i: number): boolean {
    return this.#vals[i] !== undefined && (this.#exp === undefined || this.#live(i, this.#keys[i]!) === true)
  }

  /** Entries from most to least recently used. */
  *entries(): Generator<[K, V]> {
    for (let i = this.#newest(), n = this.#size; n !== 0; n--) {
      const s = i
      i = this.#prev[s]!
      if (this.#shown(s)) yield [this.#keys[s]!, this.#vals[s]!]
    }
  }

  *keys(): Generator<K> {
    for (let i = this.#newest(), n = this.#size; n !== 0; n--) {
      const s = i
      i = this.#prev[s]!
      if (this.#shown(s)) yield this.#keys[s]!
    }
  }

  *values(): Generator<V> {
    for (let i = this.#newest(), n = this.#size; n !== 0; n--) {
      const s = i
      i = this.#prev[s]!
      if (this.#shown(s)) yield this.#vals[s]!
    }
  }

  [Symbol.iterator](): Generator<[K, V]> {
    return this.entries()
  }
}
