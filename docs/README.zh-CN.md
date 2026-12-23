# bun-lru-cache

[![npm](https://img.shields.io/npm/v/bun-lru-cache)](https://www.npmjs.com/package/bun-lru-cache)

bun-lru-cache 是一个用于 Bun 和 Node.js 的高速 LRU 缓存，用 TypeScript 编写，没有任何依赖。它严格按照
最久未使用的顺序管理条目，支持 TTL、大小限制、dispose 回调和按需加载。

[English](../README.md) | [한국어](README.ko.md) | [日本語](README.ja.md) | 简体中文

> 第 2 版为吞吐量而设计，有自己的、更小的 API。第 1 版的 API 与
> [lru-cache](https://github.com/isaacs/node-lru-cache) v11 相同，只需修改 import 即可替换。需要第 1 版时
> 请运行 `npm install bun-lru-cache@1`。

## 特点

速度和内存数据测自 2.1.0 之前，详见[基准测试](#基准测试)。

- 与 lru-cache 相比，`get` 命中在 Bun 上快 2.3 到 3.2 倍，`set` 快 1.1 到 1.9 倍；在 Node 上，`get` 命中快
  1.1 到 1.5 倍，`set` 最多快 1.6 倍。唯一较慢的情况是 Bun 上的 `get` 未命中，相差 0.2 ns。
- 大缓存同样很快。条目超过 65,536 个后，命中会批量处理，但顺序依然准确。在 1,000,000 个条目时，`get`
  命中在 Node 上比 lru-cache 快 1.5 倍，在 Bun 上快 2.3 倍。在同样规模下与第 1 版相比，命中和未命中混合的负载在
  Node 上快 1.5 倍，在 Bun 上快 1.7 倍。
- 使用 `autopurge` 时，到期时间相近的条目共用一个定时器。`set` 比 lru-cache 快 2 到 3.5 倍；在 Node
  上存放 100,000 个条目时，lru-cache 占用 33.0 MB，本库只占 8.9 MB。
- 空缓存不会为条目预先分配空间。在 Node 上，`new LRUCache({ max: 100_000 })` 只需 61 ns，lru-cache
  需要 3.3 ms。
- 源码只有一个文件，含类型定义共 731 行。
- 用随机操作与参考 LRU 对比结果，单元测试覆盖每一行代码。

## 更新内容

### 2.2.0

- 读取带 TTL 的条目时，键只查找一次；2.1.0 中要查找两次。与 2.1.0 相比，`get` 的耗时在 Node 上减少
  11%，在 Bun 上减少 17%；`has` 分别减少 29% 和 24%。
- `keys()`、`values()` 和 `entries()` 减少了每个条目的函数调用。`keys()` 的耗时在 Node 上减少 21%，在 Bun
  上减少 6%；在带 TTL 的缓存上分别减少 49% 和 39%。
- API 和行为保持不变。

### 2.1.0

- 当 `maxSize` 超过 `Number.MAX_SAFE_INTEGER` 时，替换或淘汰条目也能准确计入 1 个单位的大小变化。
  多条目缓存使用精确的整数计算总大小。`max: 1` 时只需记录单个条目的大小。
  `calculatedSize` 仍返回 JavaScript 的 `number`，因此非常大的总数可能会被舍入。
- 首次设置 TTL 时，只初始化到最后一个用过的槽位，包括删除条目后留下的空位。空余容量越大，省下的初始化工作越多。
- 如果时钟函数在读取过程中改变了条目，缓存在获取时间后会重新检查条目。定时器出错时仍会发送待处理的删除通知。
  旧定时器也不会再删除到期时间相同的新条目。

## 安装

```sh
npm install bun-lru-cache
bun add bun-lru-cache
```

包内只有编译好的 JavaScript 和类型定义，没有任何依赖。可在 Node 20 及以上版本和 Bun 1.2 及以上版本运行。

## 用法

```ts
import { LRUCache } from 'bun-lru-cache'

const cache = new LRUCache<string, User>({ max: 500, ttl: 60_000 })

cache.set('a', user)
cache.set('b', user, 5_000) // 只给这个条目设 5 秒 TTL
cache.get('a') // user；'a' 成为最近使用的条目
cache.has('a') // true；使用顺序不变
cache.peek('a') // user；使用顺序不变
cache.ttlOf('b') // 'b' 到期前剩余的毫秒数
cache.delete('a')
```

缓存中没有的值用 `fetchMethod` 加载。对同一个键同时发起的 `fetch()` 共用一次调用。

```ts
const users = new LRUCache<string, User>({
  max: 1_000,
  ttl: 10_000,
  fetchMethod: async (id, signal) => (await fetch(`/users/${id}`, { signal })).json(),
})

await users.fetch('42')
```

也可以按总大小而不是条目数量来限制，并在值离开缓存时做清理：

```ts
const files = new LRUCache<string, Buffer>({
  maxSize: 64 * 1024 * 1024,
  sizeOf: buf => buf.length,
  dispose: (buf, path, reason) => console.log(`${path} 已移除：${reason}`),
})
```

## API

| 选项 | |
| --- | --- |
| `max` | 最多保存的条目数。`max` 和 `maxSize` 至少要指定一个。 |
| `maxSize` | 所有条目大小之和的上限，大小由 `sizeOf` 计算。 |
| `sizeOf(value, key)` | 以正整数返回条目的大小。使用 `maxSize` 时必须指定。 |
| `ttl` | 未单独指定 TTL 的条目的有效时间（毫秒）。默认值 `0` 表示没有 TTL。 |
| `autopurge` | 条目一到期就用定时器删除，而不是只在读取或淘汰时删除。 |
| `dispose(value, key, reason)` | 条目离开缓存后调用。`reason` 是 `'evict'`、`'expire'`、`'delete'` 或 `'set'`（被新值替换）。 |
| `fetchMethod(key, signal)` | `fetch()` 加载缓存中没有的值时使用，可以返回 Promise。 |
| `memoMethod(key)` | `memo()` 计算缓存中没有的值时使用。 |
| `perf` | TTL 使用的时钟，即带有以毫秒为单位的 `now()` 的对象，每次检查都会读取。默认的 `performance` 在每次 `set()` 时读取，其他检查沿用上次的读数，直到 1 ms 定时器运行；因此在长时间的同步工作中，与 lru-cache 一样可能读到已过期的条目。 |

| 方法 | |
| --- | --- |
| `get(key)` | 返回值，并把条目标记为最近使用。已过期的条目会被删除。 |
| `set(key, value, ttl?)` | 添加或替换条目，并标记为最近使用。传入 `ttl` 时用它代替默认值。设为 `undefined` 会删除该键。 |
| `peek(key)`, `has(key)` | 返回值或是否存在，不改变使用顺序。 |
| `delete(key)` | 删除条目，并中止该键正在进行的 `fetch()`。键存在时返回 `true`，即使已过期。 |
| `clear()` | 删除所有条目，并中止所有正在进行的 `fetch()`。 |
| `fetch(key)` | 返回缓存的值；没有时用 `fetchMethod` 加载、存入缓存后返回。 |
| `memo(key)` | 返回缓存的值；没有时用 `memoMethod` 计算、存入缓存后返回。 |
| `ttlOf(key)` | 到期前剩余的毫秒数。没有 TTL 时为 `Infinity`，条目不存在或已过期时为 `0`。 |
| `keys()`, `values()`, `entries()`, `[Symbol.iterator]` | 从最近使用的条目开始遍历，跳过已过期的条目。 |
| `size`, `calculatedSize`, `max`, `maxSize`, `ttl` | 条目数（已过期的条目在删除前也计入）、总大小，以及各选项的值。 |

- 键和值的类型不接受 `undefined` 和 `null`。设置 `undefined` 会删除该键。
- `dispose` 在移除条目的操作完成之后才运行，因此回调中可以读取或修改缓存。如果回调抛出异常，其余的
  `dispose` 调用仍会全部运行，之后再重新抛出第一个异常。在 autopurge 过程中没有调用方能捕获它，因此与
  lru-cache 一样会成为未捕获的异常。
- 在 `fetch()` 加载某个键期间，对该键调用 `set()`、`delete()` 或 `clear()` 会中止这次加载的 signal。
  加载结果仍会返回给调用方，但不会存入缓存。加载失败时，所有等待的调用都会收到同一个异常，缓存中也不会
  留下任何内容。
- 正在加载的键不是条目：它不计入 `size`，也不会被淘汰。
- 遍历时可以对当前条目调用 `get()` 或 `delete()`。其他修改可能导致跳过或重复某些条目，但遍历一定会结束。

## 从 lru-cache 或第 1 版迁移

| lru-cache、bun-lru-cache 1.x | bun-lru-cache 2 |
| --- | --- |
| `set(k, v, { ttl })` | `set(k, v, ttl)` |
| `sizeCalculation`, `maxEntrySize` | `sizeOf`；大于 `maxSize` 的条目不会存入 |
| `ttlAutopurge` | `autopurge` |
| `getRemainingTTL(k)` | `ttlOf(k)`，对已过期的条目返回 `0` |
| `fetchMethod(k, stale, { signal, options, context })` | `fetchMethod(k, signal)` |
| `dispose`, `disposeAfter` | `dispose`，与 `disposeAfter` 一样在操作完成后运行 |
| 只用 `ttl` 限制大小 | 必须指定 `max` 或 `maxSize` |

已移除：`allowStale` 等与过期值和 fetch 有关的选项、`updateAgeOnGet`、`updateAgeOnHas`、`noUpdateTTL`、
`noDisposeOnSet`、`onInsert`、`ttlResolution`、每次调用传入的选项对象和 `status`、`forceFetch`、`info`、
`dump`、`load`、`pop`、`find`、`forEach`、`purgeStale`，以及反向迭代器。过期的条目在读取时被删除，之后
`fetch()` 会重新加载。

## 实现原理

每个条目占用一个编号的槽位。`Map` 记录每个键对应的槽位号，下列数组的第 `i` 项都属于同一个条目。

| 数组 | 类型 | 内容 | 创建时机 |
| --- | --- | --- | --- |
| `keys`, `vals` | `Array` | 键和值 | 始终 |
| `prev`, `next` | `Uint16Array`，槽位超过 65,536 个后改为 `Uint32Array` | 按使用顺序相邻的槽位 | 始终 |
| `exp` | `Float64Array` | 到期时间 | 第一次使用 TTL 时 |
| `sizes` | `Float64Array` | 条目大小 | 指定 `maxSize` 时 |
| `due`, `pos` | `Float64Array`，以及与 `prev` 相同的类型 | 自动清除的桶，以及在其列表中的位置 | 开启 `autopurge` 时 |

- `prev` 和 `next` 组成一个双向链表，从最久未使用的条目（head）连到最近使用的条目（tail）。把条目标记为
  最近使用只需改写几个整数，不分配内存。
- 槽位不超过 65,536 个时，每次命中都立即把条目移到 tail。超过之后，链表放不进 CPU 缓存，每次移动都要
  等待内存读取。这时会把命中的槽位记录到一个 128 项的缓冲区中，在读取顺序或释放槽位的操作（淘汰、
  `delete()`、遍历）之前，按记录的顺序一次性移动。记录尚未处理时新加入的条目也会被记录。按命中顺序移动的
  结果与每次立即移动的结果相同，所以顺序始终准确。一次性移动在一个紧凑的循环中完成，CPU 可以让多次移动的
  内存读取重叠进行。
- 存储空间按需增长。数组从 16 个槽位开始，翻倍增长到 `max`，所以构造函数不会为条目分配空间。被删除的
  槽位放进空闲列表重复使用；缓存满时直接复用被淘汰条目的槽位。
- 每个条目都保存到期时间。自定义时钟函数可能在读取过程中修改缓存，因此读取时钟后会重新查找键。复用默认时钟的
  上一次读数时，只需查找一次。
- 在从未使用过 TTL、大小限制、`dispose` 和 `fetchMethod` 的缓存上，`set()` 走一条 JIT 可以内联的短路径。
  其他功能只在检查一个字段之后才处理。
- 被移除的条目先放进队列，等操作完成后再逐个调用 `dispose`，因此回调看到的缓存始终处于一致的状态。
  正在进行的 fetch 存放在单独的 `Map` 中，读取路径无需检查它们。
- 使用 `autopurge` 时，在同一区间内到期的条目共用一个桶，桶由一个定时器和一个槽位列表组成。区间长度是
  不超过 TTL 1% 的最大的 2 的幂，并限制在 1 ms 到 1,024 ms 之间。TTL 为 60 秒时区间为 512 ms，达到
  102.4 秒及以上时为 1,024 ms。lru-cache 为每个条目设一个定时器，并在每次 `set` 时重新设置。
- 一个槽位最多只在一个桶中。到期时间提前时，槽位会移到更早的桶，变空的桶会清除它的定时器。删除条目或推迟
  到期时间时什么也不做：桶运行时会跳过空槽位，并把尚未到期的条目重新放入列表。
- 自动清除的定时器调用了 unref，不会阻止进程退出；它们通过 `WeakRef` 访问缓存，因此不会把不再使用的缓存
  留在内存中。

## 基准测试

以下数据测自 2.1.0 之前的提交 `7348acb`。另行与该提交对比时，2.2.0 的遍历更快，内存占用没有增加。在 Bun
上使用 `autopurge` 且触发淘汰的 `set` 约慢 7%，其他操作大多在测量误差范围内。

在 Apple M5、Node 22.21.1、Bun 1.4.5 上用 [mitata](https://github.com/evanwashere/mitata) 测量。除非行内另有说明，
每个缓存存放 10,000 个条目；表中每个单元格都是在单独的进程中运行一个库和一个场景的结果。数值为每次
操作的平均时间，取两到三次运行中的最低值，越低越好。测量时机器上还运行着其他任务，10% 以内的差异可能
只是误差。

| 操作 | Node: lru-cache | Node: 本库 | Bun: lru-cache | Bun: 本库 |
| --- | ---: | ---: | ---: | ---: |
| `get` 命中 | 19.3 ns | 15.6 ns | 10.5 ns | 3.3 ns |
| `get` 命中，字符串键 | 23.1 ns | 21.8 ns | 17.6 ns | 7.3 ns |
| `get` 未命中 | 10.1 ns | 4.4 ns | 1.1 ns | 1.3 ns |
| `set`，触发淘汰 | 52.9 ns | 49.8 ns | 33.0 ns | 24.9 ns |
| `set`，已有的键 | 26.4 ns | 16.8 ns | 16.4 ns | 8.6 ns |
| `get`，未命中时 `set`（命中率 80%） | 33.2 ns | 29.8 ns | 21.6 ns | 17.3 ns |
| `delete` 后 `set` | 78.9 ns | 61.5 ns | 53.5 ns | 40.6 ns |
| `get` 命中，使用 `ttl` | 24.3 ns | 17.5 ns | 14.3 ns | 6.1 ns |
| `set` 触发淘汰，使用 `ttl` | 60.4 ns | 59.5 ns | 44.8 ns | 40.5 ns |
| `set` 触发淘汰，使用 `autopurge` | 124.6 ns | 63.2 ns | 118.8 ns | 47.1 ns |
| `set` 已有的键，使用 `autopurge` | 112.5 ns | 36.5 ns | 124.0 ns | 35.3 ns |
| `set` 触发淘汰，使用 `maxSize` | 60.4 ns | 53.9 ns | 36.9 ns | 28.2 ns |
| 用 `keys()` 遍历全部条目 | 370 µs | 118 µs | 164 µs | 62 µs |
| `new LRUCache({ max: 100_000 })` | 3.30 ms | 61.2 ns | 242 µs | 41.5 ns |
| `get` 命中，1,000,000 个条目 | 79.1 ns | 54.0 ns | 51.2 ns | 22.3 ns |
| `get`，未命中时 `set`，1,000,000 个条目 | 57.1 ns | 40.5 ns | 46.6 ns | 19.7 ns |

缓存占用的内存（堆加上 typed array 缓冲区）：

| 缓存 | Node: lru-cache | Node: 本库 | Bun: lru-cache | Bun: 本库 |
| --- | ---: | ---: | ---: | ---: |
| 空缓存，`max: 1_000_000` | 26.7 MB | ~0 | 26.7 MB | ~0 |
| 100,000 个条目，`max: 1_000_000` | 30.3 MB | 6.3 MB | 33.4 MB | 9.6 MB |
| 10,000 个各含 10 个条目的缓存，`max: 100` | 37.9 MB | 16.4 MB | 38.9 MB | 17.4 MB |
| 1,000,000 个条目（已满） | 54.8 MB | 55.6 MB | 78.9 MB | 82.4 MB |
| 1,000,000 个条目，使用 `ttl` | 70.0 MB | 63.2 MB | 94.1 MB | 90.1 MB |
| 100,000 个条目，使用 `ttl` 和 `autopurge` | 33.0 MB | 8.9 MB | 27.7 MB | 12.3 MB |

不带 TTL 的满缓存比 lru-cache 多占 1% 到 5% 的内存，因为键和值的数组不预先分配，而是追加增长。预先分配
非常大的数组可能让 Bun 的引擎 JavaScriptCore 切换到较慢的数组模式。

复现方法：

```sh
npm run bench                            # 所有场景、两个库，先 Node 后 Bun
IMPL=this node bench/index.ts "get hit"  # 与表格一样，只运行一个库和一个场景
```

## 测试

```sh
npm test  # 先 node --test，再 bun test
```

- 对本缓存和一个参考 LRU（按使用顺序维护的 `Map`）执行同样的随机操作，并比较结果、大小和顺序。条目少于
  和多于 65,536 个的缓存都会测试，因此立即移动和批量移动两条路径都会被检查。
- 单元测试覆盖 `src/index.ts` 中 100% 的代码行和 99.64% 的分支。
- 所有测试都在 Node 和 Bun 上运行。

## 常见问题

### 应该用第 1 版还是第 2 版？

如果想让基于 lru-cache API 的代码保持不变，用第 1 版。如果可以改用第 2 版的 API，就用第 2 版：核心结构
相同，但大缓存上更快，源码也从第 1 版的 1,562 行减少到 731 行。

### 批量处理命中后，顺序还准确吗？

准确。记录的命中按命中顺序处理，并且在淘汰、`delete()` 和遍历之前处理，所以所有取决于顺序的结果都与每次
立即移动的缓存相同。测试会把两条路径都与参考 LRU 对比。

### 一定要用 Bun 吗？

不需要。Node 20 及以上版本和 Bun 1.2 及以上版本运行的是同一份编译后的 JavaScript。

### 每个条目占用多少内存？

在 Node 上存放 1,000,000 个数字条目的缓存中，每个条目约占 58 字节，使用 TTL 时约 66 字节。`autopurge`
每个条目约多占 20 字节，而 lru-cache 为每个条目的定时器多占 170 到 250 字节。未满的缓存只占用已增长到的
槽位的内存。槽位不超过 65,536 个时，槽位号用 16 位存储，每个条目少占 8 字节。

## 许可证

[BlueOak-1.0.0](../LICENSE.md)。基于 Isaac Z. Schlueter 及贡献者的 lru-cache。
