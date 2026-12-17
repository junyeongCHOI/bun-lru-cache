# bun-lru-cache

bun-lru-cache 是一个用于 Bun 和 Node.js 的 LRU 缓存，速度快、内存占用少，用 TypeScript 编写，没有任何依赖。
它的 API 与 [lru-cache](https://github.com/isaacs/node-lru-cache) v11 相同，只需修改 import，现有代码即可照常运行。

[English](README.md) | [한국어](README.ko.md) | [日本語](README.ja.md) | 简体中文

- 与 lru-cache 相比，`get` 命中在 Bun 上快 1.7 到 2.1 倍，`set` 快 1.1 到 1.7 倍；在 Node 上，`get` 最多
  快 1.1 倍，`set` 最多快 1.4 倍。只有两种情况略慢，差距不超过 0.4 ns：Node 上用字符串键的 `get` 命中，
  以及 Bun 上的 `get` 未命中。
- 空缓存不会为条目预先分配空间。在 Node 上，`new LRUCache({ max: 100_000 })` 只需 62 ns，lru-cache
  需要 3.3 ms。`max: 1_000_000` 的空缓存几乎不占内存，lru-cache 则占用 26.7 MB。
- 源码只有一个文件，含类型定义约 1,500 行。
- 用随机操作与 lru-cache 并行运行并对比结果，单元测试覆盖每一行代码。

## 安装

```sh
bun add github:junyeongCHOI/bun-lru-cache
npm install github:junyeongCHOI/bun-lru-cache
```

Bun 直接加载 TypeScript 源码。Node 20 及以上版本加载编译后的 `dist/`，由 npm 在安装时构建。

## 用法

```ts
import { LRUCache } from 'bun-lru-cache'

const cache = new LRUCache<string, User>({ max: 500, ttl: 60_000 })

cache.set('a', user)
cache.get('a') // user；'a' 成为最近使用的条目
cache.has('a') // true；不改变使用顺序
cache.peek('a') // user；不改变使用顺序
cache.delete('a')
```

缓存中没有的值由 `fetchMethod` 加载。对同一个键同时发起的 `fetch()` 共用一次请求。开启 `allowStale` 后，
加载新值期间会返回旧值。

```ts
const users = new LRUCache<string, User>({
  max: 1_000,
  ttl: 10_000,
  allowStale: true,
  fetchMethod: async (id, stale, { signal }) => (await fetch(`/users/${id}`, { signal })).json(),
})

await users.fetch('42')
```

也可以按总大小而不是条目数来限制：

```ts
const files = new LRUCache<string, Buffer>({
  maxSize: 64 * 1024 * 1024,
  sizeCalculation: buf => buf.length,
})
```

`max`、`maxSize`、`ttl` 至少需要指定一个。键和值不能是 `undefined` 或 `null`；把值设为 `undefined`
会删除该键。

## API

API 与 lru-cache v11 相同。各选项的详细说明见 lru-cache 的
[README](https://github.com/isaacs/node-lru-cache#readme)，类型定义中每个选项也有一行说明。

| | |
| --- | --- |
| 容量限制 | `max`, `maxSize`, `maxEntrySize`, `sizeCalculation` |
| 过期时间 (TTL) | `ttl`, `ttlResolution`, `ttlAutopurge`, `updateAgeOnGet`, `updateAgeOnHas`, `allowStale`, `noDeleteOnStaleGet`, `noUpdateTTL`, `perf` |
| 回调 | `dispose`, `disposeAfter`, `noDisposeOnSet`, `onInsert` |
| 加载 | `fetchMethod`, `memoMethod`, `noDeleteOnFetchRejection`, `allowStaleOnFetchRejection`, `allowStaleOnFetchAbort`, `ignoreFetchAbort`, `staleFetchTimeout`, `backgroundFetchSize` |
| 方法 | `get`, `set`, `has`, `peek`, `delete`, `clear`, `pop`, `fetch`, `forceFetch`, `memo`, `info`, `getRemainingTTL`, `purgeStale`, `dump`, `load`, `find`, `forEach`, `rforEach` |
| 迭代器 | `entries`, `keys`, `values`（按最近使用排序）, `rentries`, `rkeys`, `rvalues`, `[Symbol.iterator]` |
| 属性 | `size`, `calculatedSize`, `max`, `maxSize` 以及各选项 |

大多数方法接受一个可选的 `status` 对象，并在其中记录操作结果：命中、未命中、是否过期、TTL 信息、大小，
以及 fetch 的状态。

`dispose` 在删除条目的过程中调用，因此不能在其中修改缓存。如果需要在条目被移除时修改缓存，请使用操作完成后
才调用的 `disposeAfter`。

## 从 lru-cache 迁移

```diff
- import { LRUCache } from 'lru-cache'
+ import { LRUCache } from 'bun-lru-cache'
```

不同之处：

- 没有 `diagnostics_channel` 指标和追踪，也没有 `unsafeExposeInternals`。
- `status` 对象中没有 `op`、`key`、`cache`、`context`、`trace`、`delete`，`value` 只在 `set()` 时填写。
- `dispose`、`disposeAfter` 或 `onInsert` 抛出异常时，操作仍会执行完毕，其他回调也都会调用，之后再重新抛出
  第一个异常。lru-cache 在这种情况下可能出现 `calculatedSize` 错误，或已经 dispose 的值仍留在缓存中。
- 使用 `ttlAutopurge` 时，等待中的定时器不会让已丢弃的缓存继续占用内存。lru-cache 中，缓存及其条目会一直
  留在内存里，直到最后一个定时器触发，最长可达 `ttl`。
- 使用 `ttlAutopurge` 时，通过 `start` 写入或由 `load()` 恢复的条目会在到期时删除。lru-cache 则要从写入时
  起再等满一个 `ttl` 才删除。
- 在 `perf` 时钟上从时刻 `0` 开始计算 TTL 的条目同样会过期，lru-cache 把这类条目当作没有 TTL。`dump()`
  对没有 TTL 的条目给出 `ttl: 0`，而 lru-cache 可能给出 `ttl: undefined, start: NaN`。

## 实现原理

每个条目占用一个编号的槽位。`Map` 记录每个键对应的槽位号，下列数组的第 `i` 项都属于同一个条目。

| 数组 | 类型 | 内容 | 创建时机 |
| --- | --- | --- | --- |
| `keys`, `vals` | `Array` | 键和值 | 始终 |
| `prev`, `next` | `Uint32Array` | 按使用顺序相邻的槽位 | 始终 |
| `exp`, `ttls` | `Float64Array` | 到期时间和 TTL | 第一次使用 TTL 时 |
| `sizes` | `Float64Array` | 条目大小 | 指定 `maxSize` 或 `maxEntrySize` 时 |
| `timers` | `Array` | 自动清除的定时器 | 开启 `ttlAutopurge` 时 |

- `prev` 和 `next` 组成一个双向链表，从最久未使用的条目（head）连到最近使用的条目（tail）。把条目标记为
  最近使用只需改写几个整数，不分配内存。
- 存储空间按需增长。数组从 16 个槽位开始，翻倍增长到 `max`，所以构造函数不会为条目分配空间。lru-cache
  则在构造时按 `max` 的长度分配所有数组。
- 删除的槽位放入空闲列表并复用。缓存满时直接复用被淘汰条目的槽位。
- 每个条目保存的是到期时间而不是开始时间，所以判断是否过期只需一次读取和一次比较。当前时间每个
  `ttlResolution`（默认 1 ms）最多读取一次。
- 不带选项的 `get()` 走一条可被 JIT 内联的短路径：一次 Map 查找、一次到期时间比较、一次链表调整。
  `status` 记录、过期值和进行中的 fetch 在另一个方法里处理。缓存不使用大小计算、回调和 `fetchMethod`
  时，不带选项的 `set()` 也走类似的短路径。`fetch()` 和 `memo()` 命中时，在读取其余选项之前就返回值。
- 大小、定时器、回调、进行中的 fetch 等可选功能，都先检查标志再处理。V8 对内联进一个函数的代码量有
  上限，什么都不做的调用也会占用这个额度，结果链表调整这类核心步骤可能无法内联。
- 进行中的 `fetch()` 以一个小对象的形式放在值的位置，其中包含 Promise、`AbortController` 和旧值。
  迭代器、`peek()` 和 `has()` 会跳过它。
- 迭代器直接沿链表遍历，不做复制。只有在遍历过程中缓存顺序发生变化时，才记录已访问的条目。
- 省略选项对象的调用共用一个用 `Object.freeze` 冻结的默认对象，`disposeAfter` 的队列复用同一个数组，
  两者都不分配内存。
- `ttlAutopurge` 的定时器经过 unref，不会阻止进程退出，并通过 `WeakRef` 访问缓存。
  重置条目的存活时间时不会动定时器；定时器提前触发时会读取新的到期时间并重新设置。

已满的缓存比 lru-cache 多占 1% 到 5% 的内存，因为键和值的数组是追加增长的，而不是预先分配。预先分配
非常大的数组可能会让 Bun 的引擎 JavaScriptCore 切换到较慢的数组模式。

## 基准测试

测试环境为 Apple M5、Node 22.21.1、Bun 1.4.5，使用 [mitata](https://github.com/evanwashere/mitata)
测量。每个缓存包含 10,000 个条目，表中每一格都是在独立进程中只运行一个库和一个场景的结果。数值为单次操作的
平均耗时，取两次及以上运行中的最低值，越低越快。

| 操作 | Node: lru-cache | Node: this | Bun: lru-cache | Bun: this |
| --- | ---: | ---: | ---: | ---: |
| `get` 命中 | 17.9 ns | 16.2 ns | 10.8 ns | 6.0 ns |
| `get` 命中，字符串键 | 21.2 ns | 21.6 ns | 17.6 ns | 10.2 ns |
| `get` 未命中 | 5.0 ns | 4.4 ns | 1.1 ns | 1.2 ns |
| `set`，触发淘汰 | 56.2 ns | 47.5 ns | 36.0 ns | 26.4 ns |
| `set`，已有的键 | 25.5 ns | 17.8 ns | 15.3 ns | 9.0 ns |
| 80% `get`，20% `set` | 18.4 ns | 15.1 ns | 11.1 ns | 7.8 ns |
| 先 `delete` 再 `set` | 76.4 ns | 67.5 ns | 54.1 ns | 49.3 ns |
| `get` 命中，使用 `ttl` | 19.5 ns | 17.2 ns | 14.3 ns | 6.7 ns |
| `set` 触发淘汰，使用 `ttl` | 60.4 ns | 55.3 ns | 44.7 ns | 40.5 ns |
| `set` 触发淘汰，使用 `maxSize` | 54.6 ns | 53.2 ns | 36.4 ns | 28.5 ns |
| 遍历全部条目的 `keys()` | 371 µs | 165 µs | 163 µs | 84 µs |
| `new LRUCache({ max: 100_000 })` | 3.29 ms | 62 ns | 235 µs | 36 ns |

几个百分点以内的差异属于多次运行之间的正常波动。

缓存占用的内存（堆与 typed array 缓冲区之和）：

| 缓存 | Node: lru-cache | Node: this | Bun: lru-cache | Bun: this |
| --- | ---: | ---: | ---: | ---: |
| 空缓存，`max: 1_000_000` | 26.7 MB | ~0 | 26.7 MB | ~0 |
| 100,000 个条目，`max: 1_000_000` | 30.3 MB | 6.3 MB | 33.4 MB | 9.6 MB |
| 10,000 个各含 10 个条目的缓存，`max: 100` | 37.9 MB | 17.9 MB | 38.9 MB | 19.2 MB |
| 1,000,000 个条目（已满） | 54.8 MB | 55.6 MB | 78.9 MB | 82.4 MB |
| 1,000,000 个条目，使用 `ttl` | 70.0 MB | 70.9 MB | 94.1 MB | 97.7 MB |

复现方法：

```sh
npm run bench                            # 依次在 Node 和 Bun 上运行所有场景和两个库
IMPL=this node bench/index.ts "get hit"  # 与表格相同，只运行一个库和一个场景
```

## 测试

```sh
npm test  # 先运行 node --test，再运行 bun test
```

- 两个对比测试用随机选项创建缓存，在本库和 lru-cache 上执行相同的随机操作，每一步都比较返回值、`status`
  对象、回调调用、顺序和大小。一个覆盖同步 API，另一个覆盖 `fetch()`、`memo()` 和中止。
- 单元测试覆盖 `src/index.ts` 100% 的代码行和 99.8% 的分支。
- 所有测试都在 Node 和 Bun 上分别运行。

## 常见问题

### 能直接替换 lru-cache 吗？

针对 lru-cache v11 编写的代码可以。类、选项、方法和类型的名称与行为都相同。例外情况见
[从 lru-cache 迁移](#从-lru-cache-迁移)。

### 必须使用 Bun 吗？

不需要。它也能在 Node 20 及以上版本运行。在 Bun 上无需构建，直接加载 TypeScript 源码。

### 什么情况下应该继续用 lru-cache？

依赖 lru-cache 的 `diagnostics_channel` 追踪、`unsafeExposeInternals`，或上面列出的 `status` 字段时。

### 每个条目占用多少内存？

在 Node 上，存放 1,000,000 个数字条目的缓存每个条目约 58 字节，使用 TTL 时约 74 字节。未满的缓存只占用
已经增长出来的槽位所需的内存。

## 许可证

[BlueOak-1.0.0](LICENSE.md)。基于 Isaac Z. Schlueter 及贡献者开发的 lru-cache。
