# bun-lru-cache

bun-lru-cache は Bun と Node.js 向けの LRU キャッシュです。高速でメモリ使用量が少なく、依存パッケージなしの
TypeScript で書かれています。[lru-cache](https://github.com/isaacs/node-lru-cache) v11 と同じ API なので、
import 先を変えるだけで既存のコードがそのまま動きます。

[English](README.md) | [한국어](README.ko.md) | 日本語 | [简体中文](README.zh-CN.md)

- `get` のヒットは lru-cache と比べて Bun で 1.7〜2.1 倍、Node で最大 1.2 倍速くなります。Node の `set` の
  2 つのケースは約 6% 遅く、ベンチマークの表にすべてのケースを載せています。
- 空のキャッシュはエントリ用の領域を確保しません。Node で `new LRUCache({ max: 100_000 })` は 60 ns、
  lru-cache は 3.3 ms かかります。`max: 1_000_000` の空のキャッシュはメモリをほとんど使いませんが、
  lru-cache は 26.7 MB を使います。
- ソースは型定義込みで約 1,400 行のファイル 1 つです。
- ランダムな操作を lru-cache と並べて実行して結果を比較し、単体テストはすべての行を実行します。

## インストール

```sh
bun add github:junyeongCHOI/bun-lru-cache
npm install github:junyeongCHOI/bun-lru-cache
```

Bun は TypeScript のソースを直接読み込みます。Node 20 以降はコンパイル済みの `dist/` を読み込み、
これは npm がインストール時にビルドします。

## 使い方

```ts
import { LRUCache } from 'bun-lru-cache'

const cache = new LRUCache<string, User>({ max: 500, ttl: 60_000 })

cache.set('a', user)
cache.get('a') // user。'a' が最も最近使ったエントリになる
cache.has('a') // true。使用順は変わらない
cache.peek('a') // user。使用順は変わらない
cache.delete('a')
```

キャッシュにない値は `fetchMethod` で読み込みます。同じキーへの同時の `fetch()` は 1 つのリクエストを
共有します。`allowStale` を有効にすると、新しい値を読み込む間は古い値を返します。

```ts
const users = new LRUCache<string, User>({
  max: 1_000,
  ttl: 10_000,
  allowStale: true,
  fetchMethod: async (id, stale, { signal }) => (await fetch(`/users/${id}`, { signal })).json(),
})

await users.fetch('42')
```

エントリ数の代わりに合計サイズで制限することもできます。

```ts
const files = new LRUCache<string, Buffer>({
  maxSize: 64 * 1024 * 1024,
  sizeCalculation: buf => buf.length,
})
```

`max`、`maxSize`、`ttl` のうち少なくとも 1 つが必要です。キーと値に `undefined` と `null` は使えません。
値に `undefined` を設定すると、そのキーは削除されます。

## API

API は lru-cache v11 と同じです。各オプションの詳しい説明は lru-cache の
[README](https://github.com/isaacs/node-lru-cache#readme) にあり、型定義にもオプションごとに 1 行の
説明があります。

| | |
| --- | --- |
| 上限 | `max`, `maxSize`, `maxEntrySize`, `sizeCalculation` |
| 有効期限 (TTL) | `ttl`, `ttlResolution`, `ttlAutopurge`, `updateAgeOnGet`, `updateAgeOnHas`, `allowStale`, `noDeleteOnStaleGet`, `noUpdateTTL`, `perf` |
| コールバック | `dispose`, `disposeAfter`, `noDisposeOnSet`, `onInsert` |
| 値の読み込み | `fetchMethod`, `memoMethod`, `noDeleteOnFetchRejection`, `allowStaleOnFetchRejection`, `allowStaleOnFetchAbort`, `ignoreFetchAbort`, `staleFetchTimeout`, `backgroundFetchSize` |
| メソッド | `get`, `set`, `has`, `peek`, `delete`, `clear`, `pop`, `fetch`, `forceFetch`, `memo`, `info`, `getRemainingTTL`, `purgeStale`, `dump`, `load`, `find`, `forEach`, `rforEach` |
| イテレータ | `entries`, `keys`, `values` (最近使った順), `rentries`, `rkeys`, `rvalues`, `[Symbol.iterator]` |
| プロパティ | `size`, `calculatedSize`, `max`, `maxSize` と各オプション |

ほとんどのメソッドは省略可能な `status` オブジェクトを受け取り、処理の結果を書き込みます。ヒット、ミス、
期限切れ、TTL の情報、サイズ、fetch の状態が入ります。

`dispose` はエントリを削除している途中で呼ばれるため、その中でキャッシュを変更してはいけません。
エントリの削除に合わせてキャッシュを変更するときは、処理の完了後に呼ばれる `disposeAfter` を使います。

## lru-cache からの移行

```diff
- import { LRUCache } from 'lru-cache'
+ import { LRUCache } from 'bun-lru-cache'
```

違いは次のとおりです。

- `diagnostics_channel` によるメトリクスとトレース、`unsafeExposeInternals` はありません。
- `status` オブジェクトには `op`、`key`、`cache`、`context`、`trace`、`delete` がなく、`value` は
  `set()` のときだけ入ります。
- `dispose`、`disposeAfter`、`onInsert` が例外を投げても処理は最後まで進み、ほかのコールバックもすべて
  呼ばれます。そのあと最初の例外を投げ直します。lru-cache ではこのとき `calculatedSize` がずれたり、
  dispose 済みの値がキャッシュに残ったりすることがあります。
- `ttlAutopurge` を使っていても、待機中のタイマーが不要になったキャッシュをメモリに残すことはありません。
  lru-cache では最後のタイマーが動くまで、最大で `ttl` の間、キャッシュとエントリがメモリに残ります。
- `ttlAutopurge` を使うとき、`start` を指定して追加したエントリや `load()` で復元したエントリは期限の
  時刻に削除されます。lru-cache は追加した時点から `ttl` がすべて経過するまで削除しません。
- `perf` の時計で時刻 `0` に TTL が始まったエントリも期限切れになります。lru-cache はこのエントリを
  TTL なしとして扱います。`dump()` は TTL のないエントリに `ttl: 0` を返しますが、lru-cache は
  `ttl: undefined, start: NaN` を返すことがあります。

## 仕組み

エントリはそれぞれ番号付きのスロットに入ります。`Map` がキーからスロット番号を引き、下の配列の `i` 番目は
すべて同じエントリのデータです。

| 配列 | 型 | 内容 | 作成されるとき |
| --- | --- | --- | --- |
| `keys`, `vals` | `Array` | キーと値 | 常に |
| `prev`, `next` | `Uint32Array` | 使用順で前後にあるスロット | 常に |
| `exp`, `ttls` | `Float64Array` | 期限の時刻と TTL | 最初に TTL を使ったとき |
| `sizes` | `Float64Array` | エントリのサイズ | `maxSize` か `maxEntrySize` を指定したとき |
| `timers` | `Array` | 自動削除のタイマー | `ttlAutopurge` を有効にしたとき |

- `prev` と `next` は、最も古く使ったエントリ (head) から最も最近使ったエントリ (tail) までをつなぐ
  双方向リストです。エントリを使用済みにする操作は整数をいくつか書き換えるだけで、メモリを確保しません。
- 領域は必要に応じて増えます。配列は 16 スロットから始まり `max` まで 2 倍ずつ大きくなるため、
  コンストラクタはエントリ用の領域を確保しません。lru-cache はすべての配列を最初から `max` の長さで
  確保します。
- 削除されたスロットは空きリストに入り、再利用されます。満杯のキャッシュは追い出したエントリの
  スロットをそのまま使います。
- エントリごとに開始時刻ではなく期限の時刻を保存するので、期限切れの判定は 1 回の読み込みと 1 回の比較で
  済みます。現在時刻は `ttlResolution` (既定は 1 ms) ごとに最大 1 回だけ読みます。
- オプションなしの `get()` は、JIT がインライン化できる短い経路を通ります。マップの検索、期限の比較、
  リストのつなぎ替えを 1 回ずつ行うだけです。`status` の記録、期限切れの値、進行中の fetch は別の
  メソッドで処理します。
- 進行中の `fetch()` は、値の位置に小さなオブジェクト 1 つとして入ります。このオブジェクトは Promise、
  `AbortController`、古い値を持ち、イテレータ、`peek()`、`has()` からは見えません。
- イテレータはリストをコピーせずにたどります。訪問済みのエントリを記録するのは、ループの途中で
  キャッシュの順序が変わったときだけです。
- オプションオブジェクトを省略した呼び出しは `Object.freeze` した既定オブジェクト 1 つを共有し、
  `disposeAfter` の待ち行列は 1 つの配列を使い回します。どちらもメモリを確保しません。
- `ttlAutopurge` のタイマーはプロセスの終了を妨げないよう unref されており、`WeakRef` を通して
  キャッシュにアクセスします。エントリの寿命を延ばすときはタイマーに触れません。早く動いたタイマーは新しい期限を見て予約し直します。

満杯のキャッシュは lru-cache より 1〜5% 多くメモリを使います。キーと値の配列を事前に確保せず、追加しながら
伸ばすためです。とても大きな配列を事前に確保すると、Bun のエンジンである JavaScriptCore が遅い配列モードに
切り替わることがあります。

## ベンチマーク

Apple M5、Node 22.21.1、Bun 1.4.5 で [mitata](https://github.com/evanwashere/mitata) を使って
測定しました。各キャッシュには 10,000 エントリが入っており、表の各セルは 1 つのライブラリと 1 つの
シナリオを別プロセスで実行した結果です。値は 1 回の操作の平均時間で、2 回以上実行したうちの最小値です。小さいほど速いことを示します。

| 操作 | Node: lru-cache | Node: this | Bun: lru-cache | Bun: this |
| --- | ---: | ---: | ---: | ---: |
| `get` ヒット | 19.1 ns | 15.7 ns | 11.0 ns | 6.1 ns |
| `get` ヒット、文字列キー | 22.4 ns | 21.7 ns | 17.8 ns | 10.3 ns |
| `get` ミス | 5.2 ns | 4.4 ns | 1.1 ns | 1.2 ns |
| `set`、追い出しあり | 58.8 ns | 51.3 ns | 35.9 ns | 25.9 ns |
| `set`、既存のキー | 25.6 ns | 27.2 ns | 16.1 ns | 13.6 ns |
| `get` 80%、`set` 20% | 18.4 ns | 18.8 ns | 11.1 ns | 8.5 ns |
| `delete` のあと `set` | 76.3 ns | 70.2 ns | 54.9 ns | 52.8 ns |
| `get` ヒット、`ttl` あり | 20.1 ns | 18.3 ns | 14.1 ns | 6.7 ns |
| `set` 追い出しあり、`ttl` あり | 60.0 ns | 63.9 ns | 45.3 ns | 38.7 ns |
| `set` 追い出しあり、`maxSize` あり | 58.1 ns | 55.9 ns | 36.9 ns | 28.4 ns |
| 全エントリの `keys()` | 374 µs | 181 µs | 162 µs | 93 µs |
| `new LRUCache({ max: 100_000 })` | 3.30 ms | 60 ns | 226 µs | 37 ns |

数パーセントの差は実行ごとのばらつきの範囲です。

キャッシュが保持するメモリ (ヒープと typed array のバッファの合計) は次のとおりです。

| キャッシュ | Node: lru-cache | Node: this | Bun: lru-cache | Bun: this |
| --- | ---: | ---: | ---: | ---: |
| 空、`max: 1_000_000` | 26.7 MB | ~0 | 26.7 MB | ~0 |
| 100,000 エントリ、`max: 1_000_000` | 30.3 MB | 6.3 MB | 33.4 MB | 9.6 MB |
| 10 エントリのキャッシュ 10,000 個、`max: 100` | 37.9 MB | 17.9 MB | 38.9 MB | 19.2 MB |
| 1,000,000 エントリ (満杯) | 54.8 MB | 55.6 MB | 78.9 MB | 82.4 MB |
| 1,000,000 エントリ、`ttl` あり | 70.0 MB | 70.9 MB | 94.1 MB | 97.7 MB |

再現するには次のコマンドを実行します。

```sh
npm run bench                            # 全シナリオと両ライブラリを Node、Bun の順に実行
IMPL=this node bench/index.ts "get hit"  # 表と同じく 1 ライブラリ、1 シナリオだけを実行
```

## テスト

```sh
npm test  # node --test のあと bun test
```

- 2 つの比較テストが、ランダムなオプションで作ったキャッシュに同じランダムな操作をこのライブラリと
  lru-cache の両方で実行し、各ステップで戻り値、`status` オブジェクト、コールバックの呼び出し、順序、
  サイズを比較します。1 つは同期 API を、もう 1 つは `fetch()`、`memo()`、中断を対象にしています。
- 単体テストは `src/index.ts` の行の 100%、分岐の 99.8% を実行します。
- すべてのテストを Node と Bun の両方で実行します。

## よくある質問

### lru-cache の代わりにそのまま使えますか？

lru-cache v11 向けに書いたコードなら使えます。クラス、オプション、メソッド、型の名前と動作が同じです。
例外は [lru-cache からの移行](#lru-cache-からの移行) にまとめています。

### Bun は必須ですか？

いいえ。Node 20 以降でも動きます。Bun ではビルドなしで TypeScript のソースを直接読み込みます。

### lru-cache のままにしたほうがよいのはどんなときですか？

lru-cache の `diagnostics_channel` によるトレース、`unsafeExposeInternals`、上に挙げた `status` の
フィールドを使っている場合です。

### 1 エントリあたりのメモリはどれくらいですか？

Node で数値のエントリを 1,000,000 個入れたキャッシュでは 1 エントリあたり約 58 バイト、TTL ありで約
74 バイトです。満杯でないキャッシュは、それまでに増えたスロットの分だけメモリを使います。

## ライセンス

[BlueOak-1.0.0](LICENSE.md)。Isaac Z. Schlueter とコントリビューターによる lru-cache をもとにしています。
