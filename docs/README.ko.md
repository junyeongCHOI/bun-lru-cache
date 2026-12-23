# bun-lru-cache

[![npm](https://img.shields.io/npm/v/bun-lru-cache)](https://www.npmjs.com/package/bun-lru-cache)

bun-lru-cache는 Bun과 Node.js에서 쓰는 빠른 LRU 캐시입니다. 의존성 없이 TypeScript로 작성했습니다.
항목을 가장 오래전에 쓴 순서대로 정확하게 관리하며, TTL, 크기 제한, dispose 콜백, 값 불러오기를
지원합니다.

[English](../README.md) | 한국어 | [日本語](README.ja.md) | [简体中文](README.zh-CN.md)

> 2버전은 처리량을 위해 따로 설계한 더 작은 API를 씁니다. 1버전은
> [lru-cache](https://github.com/isaacs/node-lru-cache) v11과 API가 같아서 import 경로만 바꿔
> 쓸 수 있습니다. 1버전이 필요하면 `npm install bun-lru-cache@1`로 설치합니다.

## 2.1.0 변경 사항

- `maxSize`가 `Number.MAX_SAFE_INTEGER`를 넘어도 항목을 교체하거나 내보낼 때 크기 1의 차이까지 반영합니다.
  여러 항목의 크기는 내부에서 정수로 정확히 더합니다. `max: 1`이면 항목 하나의 크기만 사용합니다.
  `calculatedSize`는 여전히 자바스크립트의 `number`로 반환하므로 아주 큰 합계는 반올림될 수 있습니다.
- 캐시에 처음으로 만료 시간(TTL)을 설정할 때는 삭제로 생긴 빈칸을 포함해 마지막으로 사용한 칸까지만
  만료 정보를 초기화합니다. 여유 공간이 클수록 초기화할 칸이 줄어듭니다.
- 시계 함수가 조회 중에 항목을 바꿀 수 있어 시간을 읽은 뒤 해당 항목을 다시 확인합니다.
  타이머 처리 중 오류가 나도 대기 중인 삭제 알림을 전달합니다. 이전 타이머가 같은 시각에 만료될 새 항목을 지우는 문제도 고쳤습니다.

아래 속도와 메모리 수치는 2.1.0 변경 전인 커밋 `7348acb`에서 측정했습니다.

- Bun에서 `get` 적중은 lru-cache보다 2.3~3.2배, `set`은 1.1~1.9배 빠릅니다. Node에서는 `get` 적중이
  1.1~1.5배, `set`이 최대 1.6배 빠릅니다. 더 느린 경우는 Bun의 `get` 미스 하나뿐이며, 차이는 0.2 ns입니다.
- 큰 캐시에서도 빠릅니다. 항목이 65,536개를 넘으면 조회를 한꺼번에 반영하면서도 순서는 정확하게
  유지합니다. 항목 1,000,000개에서 `get` 적중은 lru-cache보다 Node에서 1.5배, Bun에서 2.3배 빠릅니다.
  같은 크기에서 1버전과 비교하면 적중과 미스가 섞인 부하가 Node에서 1.5배, Bun에서 1.7배 빠릅니다.
- `autopurge`를 쓰면 비슷한 시각에 만료되는 항목들이 타이머 하나를 함께 씁니다. `set`은 lru-cache보다
  2~3.5배 빠르고, Node에서 항목 100,000개를 담으면 lru-cache는 33.0 MB, 이 라이브러리는 8.9 MB를
  씁니다.
- 빈 캐시는 항목을 담을 공간을 미리 할당하지 않습니다. Node에서 `new LRUCache({ max: 100_000 })`는
  61 ns가 걸리고 lru-cache는 3.3 ms가 걸립니다.
- 소스는 타입을 포함해 731줄짜리 파일 하나입니다.
- 무작위 연산 결과를 기준 LRU와 비교하는 테스트가 있고, 단위 테스트는 모든 코드 줄을 실행합니다.

## 설치

```sh
npm install bun-lru-cache
bun add bun-lru-cache
```

패키지에는 컴파일된 JavaScript와 타입 정의만 들어 있고 의존성은 없습니다. Node 20 이상과 Bun 1.2 이상에서
동작합니다.

## 사용법

```ts
import { LRUCache } from 'bun-lru-cache'

const cache = new LRUCache<string, User>({ max: 500, ttl: 60_000 })

cache.set('a', user)
cache.set('b', user, 5_000) // 이 항목에만 TTL 5초
cache.get('a') // user. 'a'가 가장 최근에 쓴 항목이 됩니다
cache.has('a') // true. 사용 순서는 그대로입니다
cache.peek('a') // user. 사용 순서는 그대로입니다
cache.ttlOf('b') // 'b'가 만료되기까지 남은 ms
cache.delete('a')
```

캐시에 없는 값은 `fetchMethod`로 불러옵니다. 같은 키로 동시에 호출한 `fetch()`는 호출 하나를 함께
기다립니다.

```ts
const users = new LRUCache<string, User>({
  max: 1_000,
  ttl: 10_000,
  fetchMethod: async (id, signal) => (await fetch(`/users/${id}`, { signal })).json(),
})

await users.fetch('42')
```

항목 수 대신 전체 크기로 제한하고, 캐시에서 빠지는 값을 정리할 수도 있습니다.

```ts
const files = new LRUCache<string, Buffer>({
  maxSize: 64 * 1024 * 1024,
  sizeOf: buf => buf.length,
  dispose: (buf, path, reason) => console.log(`${path} 제거: ${reason}`),
})
```

## API

| 옵션 | |
| --- | --- |
| `max` | 담을 수 있는 최대 항목 수입니다. `max`와 `maxSize` 중 하나는 꼭 지정해야 합니다. |
| `maxSize` | 모든 항목 크기의 합의 최댓값입니다. 크기는 `sizeOf`로 잽니다. |
| `sizeOf(value, key)` | 항목 크기를 양의 정수로 돌려줍니다. `maxSize`를 쓰면 꼭 지정해야 합니다. |
| `ttl` | TTL 없이 넣은 항목의 유효 시간(ms)입니다. 기본값 `0`은 TTL 없음을 뜻합니다. |
| `autopurge` | 항목을 읽거나 내보낼 때뿐 아니라, 만료되는 즉시 타이머로 지웁니다. |
| `dispose(value, key, reason)` | 항목이 캐시에서 빠진 뒤 호출합니다. `reason`은 `'evict'`, `'expire'`, `'delete'`, `'set'`(다른 값으로 교체) 중 하나입니다. |
| `fetchMethod(key, signal)` | `fetch()`가 캐시에 없는 값을 불러올 때 씁니다. Promise를 돌려줘도 됩니다. |
| `memoMethod(key)` | `memo()`가 캐시에 없는 값을 계산할 때 씁니다. |
| `perf` | TTL에 쓸 시계입니다. ms 단위 `now()`가 있는 객체이며, 확인할 때마다 읽습니다. 기본 시계인 `performance`는 `set()`마다 읽고, 다른 확인은 1 ms 타이머가 돌 때까지 이전 값을 다시 씁니다. 그래서 긴 동기 작업 중에는 lru-cache처럼 만료된 항목을 읽을 수 있습니다. |

| 메서드 | |
| --- | --- |
| `get(key)` | 값을 돌려주고 가장 최근에 쓴 항목으로 표시합니다. 만료된 항목은 지웁니다. |
| `set(key, value, ttl?)` | 항목을 추가하거나 바꾸고 가장 최근에 쓴 항목으로 표시합니다. `ttl`을 주면 기본값 대신 씁니다. `undefined`를 넣으면 키를 지웁니다. |
| `peek(key)`, `has(key)` | 사용 순서를 바꾸지 않고 값이나 값의 유무를 돌려줍니다. |
| `delete(key)` | 항목을 지우고, 그 키로 진행 중인 `fetch()`를 중단합니다. 만료된 항목이라도 키가 있었으면 `true`를 돌려줍니다. |
| `clear()` | 모든 항목을 지우고, 진행 중인 `fetch()`를 모두 중단합니다. |
| `fetch(key)` | 캐시된 값을 돌려줍니다. 없으면 `fetchMethod`로 불러와 캐시에 넣고 돌려줍니다. |
| `memo(key)` | 캐시된 값을 돌려줍니다. 없으면 `memoMethod`로 계산해 캐시에 넣고 돌려줍니다. |
| `ttlOf(key)` | 만료까지 남은 ms입니다. TTL이 없으면 `Infinity`, 없거나 만료된 항목이면 `0`입니다. |
| `keys()`, `values()`, `entries()`, `[Symbol.iterator]` | 가장 최근에 쓴 항목부터 순회하며, 만료된 항목은 건너뜁니다. |
| `size`, `calculatedSize`, `max`, `maxSize`, `ttl` | 항목 수(만료된 항목도 지워지기 전까지 셉니다), 전체 크기, 그리고 옵션 값입니다. |

- 키와 값의 타입은 `undefined`와 `null`을 받지 않습니다. 값으로 `undefined`를 넣으면 키를 지웁니다.
- `dispose`는 항목을 지운 작업이 끝난 뒤 실행되므로, 콜백 안에서 캐시를 읽거나 바꿔도 됩니다.
  콜백이 예외를 던져도 나머지 `dispose` 호출은 모두 실행되고, 그다음 첫 번째 예외를 다시 던집니다.
  autopurge 도중에는 예외를 잡을 호출자가 없으므로, lru-cache와 마찬가지로 처리되지 않은 예외가 됩니다.
- `fetch()`가 어떤 키를 불러오는 동안 그 키에 `set()`, `delete()`, `clear()`를 호출하면, 불러오기의
  signal이 중단됩니다. 불러온 결과는 호출한 쪽에 그대로 돌려주지만 캐시에는 넣지 않습니다. 실패하면
  기다리던 모든 호출이 같은 예외를 받고, 캐시에는 아무것도 남지 않습니다.
- 불러오는 중인 키는 항목이 아닙니다. `size`에 세지 않고, 캐시에서 내보내지도 않습니다.
- 순회하는 도중에는 현재 항목에 `get()`이나 `delete()`를 호출해도 됩니다. 다른 변경을 하면 항목을
  건너뛰거나 두 번 볼 수 있지만, 순회는 반드시 끝납니다.

## lru-cache나 1버전에서 옮기기

| lru-cache, bun-lru-cache 1.x | bun-lru-cache 2 |
| --- | --- |
| `set(k, v, { ttl })` | `set(k, v, ttl)` |
| `sizeCalculation`, `maxEntrySize` | `sizeOf`. `maxSize`보다 큰 항목은 저장하지 않습니다 |
| `ttlAutopurge` | `autopurge` |
| `getRemainingTTL(k)` | `ttlOf(k)`. 만료된 항목이면 `0`을 돌려줍니다 |
| `fetchMethod(k, stale, { signal, options, context })` | `fetchMethod(k, signal)` |
| `dispose`, `disposeAfter` | `dispose`. `disposeAfter`처럼 작업이 끝난 뒤 실행됩니다 |
| `ttl`만으로 크기 제한 | `max`나 `maxSize`를 꼭 지정해야 합니다 |

없어진 기능: `allowStale`을 비롯한 만료 값과 fetch 관련 옵션, `updateAgeOnGet`, `updateAgeOnHas`,
`noUpdateTTL`, `noDisposeOnSet`, `onInsert`, `ttlResolution`, 호출마다 넘기는 옵션 객체와 `status`,
`forceFetch`, `info`, `dump`, `load`, `pop`, `find`, `forEach`, `purgeStale`, 역순 이터레이터입니다.
만료된 항목은 읽을 때 지워지고, 그 뒤 `fetch()`가 값을 다시 불러옵니다.

## 동작 방식

항목마다 번호가 붙은 슬롯 하나를 씁니다. `Map`이 키마다 슬롯 번호를 알려 주고, 아래 배열들의 `i`번
칸은 모두 같은 항목의 데이터입니다.

| 배열 | 타입 | 담는 값 | 만드는 시점 |
| --- | --- | --- | --- |
| `keys`, `vals` | `Array` | 키와 값 | 항상 |
| `prev`, `next` | `Uint16Array`, 슬롯이 65,536개를 넘으면 `Uint32Array` | 사용 순서상 앞뒤 슬롯 | 항상 |
| `exp` | `Float64Array` | 만료 시각 | TTL을 처음 쓸 때 |
| `sizes` | `Float64Array` | 항목 크기 | `maxSize`를 지정했을 때 |
| `due`, `pos` | `Float64Array`, `prev`와 같은 타입 | 자동 삭제 버킷과 그 목록 안의 위치 | `autopurge`를 켰을 때 |

- `prev`와 `next`는 가장 오래전에 쓴 항목(head)부터 가장 최근에 쓴 항목(tail)까지 잇는 양방향
  연결 리스트입니다. 항목을 최근 사용으로 표시할 때는 정수 몇 개만 고치고 메모리는 할당하지 않습니다.
- 슬롯이 65,536개 이하일 때는 조회할 때마다 항목을 바로 tail로 옮깁니다. 그보다 많으면 리스트가 CPU
  캐시에 다 들어가지 않아, 항목을 옮길 때마다 메모리를 읽느라 기다리게 됩니다. 그래서 이때는 조회한
  슬롯을 128칸짜리 버퍼에 기록해 두었다가, 순서를 읽거나 슬롯을 비우는 작업(내보내기, `delete()`,
  순회) 전에 기록한 순서대로 한꺼번에 옮깁니다. 기록이 남아 있는 동안 새로 넣은 항목도 함께
  기록합니다. 조회한 순서대로 옮긴 결과는 매번 바로 옮긴 결과와 같으므로 순서는 정확하게 유지됩니다.
  한꺼번에 옮길 때는 짧은 반복문 하나로 처리하므로, CPU가 여러 이동의 메모리 읽기를 겹쳐 처리할 수
  있습니다.
- 저장 공간은 필요할 때 늘어납니다. 배열은 16칸에서 시작해 `max`까지 두 배씩 커지므로, 생성자는
  항목용 공간을 할당하지 않습니다. 삭제된 슬롯은 빈 슬롯 목록에 넣었다가 다시 쓰고, 캐시가 가득 차면
  내보낸 항목의 슬롯을 그대로 씁니다.
- 항목마다 만료 시각을 저장합니다. 사용자가 지정한 시계 함수는 조회 도중 캐시를 바꿀 수 있습니다.
- TTL, 크기 제한, `dispose`, `fetchMethod`를 한 번도 쓰지 않은 캐시에서는 `set()`이 JIT가 인라인할
  수 있는 짧은 경로를 탑니다. 다른 기능은 필드 하나를 확인한 뒤에만 처리합니다.
- 지운 항목은 대기열에 넣어 두었다가 작업이 끝난 뒤 `dispose`를 호출하므로, 콜백은 항상 일관된 상태의
  캐시를 봅니다. 진행 중인 fetch는 별도의 `Map`에 두므로, 조회 경로에서는 이를 확인하지 않습니다.
- `autopurge`를 쓰면 같은 구간에 만료되는 항목들이 버킷 하나를 함께 씁니다. 버킷은 타이머 하나와
  슬롯 목록으로 이루어집니다. 구간 길이는 TTL의 1% 이하인 가장 큰 2의 거듭제곱이고, 1 ms에서
  1,024 ms 사이로 제한합니다. TTL이 60초면 512 ms 구간을, 102.4초 이상이면 1,024 ms 구간을 씁니다.
  lru-cache는 항목마다 타이머를 하나씩 두고, `set`할 때마다 새로 겁니다.
- 슬롯 하나는 버킷 하나에만 들어갑니다. 만료 시각이 앞당겨지면 슬롯을 앞쪽 버킷으로 옮기고, 비게 된
  버킷의 타이머는 끕니다. 항목을 지우거나 만료 시각이 늦춰질 때는 아무것도 하지 않습니다. 버킷이
  실행될 때 빈 슬롯은 건너뛰고, 아직 만료되지 않은 항목은 다시 목록에 넣습니다.
- 자동 삭제 타이머는 프로세스 종료를 막지 않도록 unref 처리했습니다. 또 `WeakRef`를 거쳐 캐시에
  접근하므로, 더 이상 쓰지 않는 캐시를 메모리에 붙잡아 두지 않습니다.

## 벤치마크

Apple M5, Node 22.21.1, Bun 1.4.5 환경에서 [mitata](https://github.com/evanwashere/mitata)로 측정했습니다. 따로 적지
않은 경우 캐시마다 항목 10,000개를 넣었고, 표의 칸마다 라이브러리 하나와 시나리오 하나를 별도
프로세스에서 실행했습니다. 값은 연산 한 번의 평균 시간으로, 두세 번 실행한 결과 중 가장 낮은 값입니다.
낮을수록 좋습니다. 측정하는 동안 다른 작업이 함께 돌고 있었으므로, 10% 이내의 차이는 오차일 수 있습니다.

| 연산 | Node: lru-cache | Node: 이 라이브러리 | Bun: lru-cache | Bun: 이 라이브러리 |
| --- | ---: | ---: | ---: | ---: |
| `get` 적중 | 19.3 ns | 15.6 ns | 10.5 ns | 3.3 ns |
| `get` 적중, 문자열 키 | 23.1 ns | 21.8 ns | 17.6 ns | 7.3 ns |
| `get` 미스 | 10.1 ns | 4.4 ns | 1.1 ns | 1.3 ns |
| `set`, 내보내기 발생 | 52.9 ns | 49.8 ns | 33.0 ns | 24.9 ns |
| `set`, 기존 키 | 26.4 ns | 16.8 ns | 16.4 ns | 8.6 ns |
| `get` 후 미스면 `set` (적중률 80%) | 33.2 ns | 29.8 ns | 21.6 ns | 17.3 ns |
| `delete` 후 `set` | 78.9 ns | 61.5 ns | 53.5 ns | 40.6 ns |
| `get` 적중, `ttl` 사용 | 24.3 ns | 17.5 ns | 14.3 ns | 6.1 ns |
| `set` 내보내기 발생, `ttl` 사용 | 60.4 ns | 59.5 ns | 44.8 ns | 40.5 ns |
| `set` 내보내기 발생, `autopurge` 사용 | 124.6 ns | 63.2 ns | 118.8 ns | 47.1 ns |
| `set` 기존 키, `autopurge` 사용 | 112.5 ns | 36.5 ns | 124.0 ns | 35.3 ns |
| `set` 내보내기 발생, `maxSize` 사용 | 60.4 ns | 53.9 ns | 36.9 ns | 28.2 ns |
| `keys()`로 전체 순회 | 370 µs | 118 µs | 164 µs | 62 µs |
| `new LRUCache({ max: 100_000 })` | 3.30 ms | 61.2 ns | 242 µs | 41.5 ns |
| `get` 적중, 항목 1,000,000개 | 79.1 ns | 54.0 ns | 51.2 ns | 22.3 ns |
| `get` 후 미스면 `set`, 항목 1,000,000개 | 57.1 ns | 40.5 ns | 46.6 ns | 19.7 ns |

캐시가 차지하는 메모리(힙과 typed array 버퍼의 합)입니다.

| 캐시 | Node: lru-cache | Node: 이 라이브러리 | Bun: lru-cache | Bun: 이 라이브러리 |
| --- | ---: | ---: | ---: | ---: |
| 비어 있음, `max: 1_000_000` | 26.7 MB | ~0 | 26.7 MB | ~0 |
| 항목 100,000개, `max: 1_000_000` | 30.3 MB | 6.3 MB | 33.4 MB | 9.6 MB |
| 항목 10개짜리 캐시 10,000개, `max: 100` | 37.9 MB | 16.4 MB | 38.9 MB | 17.4 MB |
| 항목 1,000,000개(가득 참) | 54.8 MB | 55.6 MB | 78.9 MB | 82.4 MB |
| 항목 1,000,000개, `ttl` 사용 | 70.0 MB | 63.2 MB | 94.1 MB | 90.1 MB |
| 항목 100,000개, `ttl`과 `autopurge` 사용 | 33.0 MB | 8.9 MB | 27.7 MB | 12.3 MB |

TTL 없이 가득 찬 캐시는 lru-cache보다 메모리를 1~5% 더 씁니다. 키와 값 배열을 미리 할당하지 않고 뒤에
덧붙이며 늘리기 때문입니다. 아주 큰 배열을 미리 할당하면 Bun의 엔진인 JavaScriptCore가 더 느린 배열
모드로 바뀔 수 있습니다.

다시 측정하려면 다음 명령을 실행합니다.

```sh
npm run bench                            # 모든 시나리오, 두 라이브러리, Node 다음 Bun
IMPL=this node bench/index.ts "get hit"  # 표처럼 라이브러리 하나와 시나리오 하나만
```

## 테스트

```sh
npm test  # node --test 다음에 bun test
```

- 같은 무작위 연산을 이 캐시와 기준 LRU(사용 순서대로 유지하는 `Map`)에 실행하고, 결과와 크기, 순서를
  비교합니다. 항목이 65,536개보다 적은 캐시와 많은 캐시에서 모두 실행해, 바로 옮기는 경로와 한꺼번에
  옮기는 경로를 함께 확인합니다.
- 단위 테스트는 `src/index.ts`의 코드 줄 100%, 분기 99.64%를 실행합니다.
- 모든 테스트는 Node와 Bun에서 각각 실행합니다.

## 자주 묻는 질문

### 1버전과 2버전 중 무엇을 써야 하나요?

lru-cache API로 작성한 코드를 그대로 두고 싶다면 1버전을 씁니다. 2버전의 API로 옮길 수 있다면
2버전을 씁니다. 핵심 구조는 같지만 큰 캐시에서 더 빠르고, 코드는 1버전의 1,562줄에서 731줄로 줄었습니다.

### 조회를 한꺼번에 반영해도 순서가 정확한가요?

그렇습니다. 기록한 조회는 조회한 순서대로 반영하고, 내보내기, `delete()`, 순회보다 먼저 반영합니다.
그래서 순서에 따라 달라지는 결과는 모두 매번 바로 옮기는 캐시와 같습니다. 테스트에서 두 경로를 모두
기준 LRU와 비교합니다.

### Bun이 꼭 있어야 하나요?

아닙니다. Node 20 이상과 Bun 1.2 이상에서 같은 컴파일된 JavaScript로 동작합니다.

### 항목 하나는 메모리를 얼마나 쓰나요?

Node에서 숫자 항목 1,000,000개를 담은 캐시 기준으로 항목당 약 58바이트, TTL을 쓰면 약 66바이트입니다.
`autopurge`는 항목당 약 20바이트를 더 씁니다. lru-cache는 항목마다 타이머를 두느라 170~250바이트를
더 씁니다. 가득 차지 않은 캐시는 지금까지 늘어난 슬롯만큼만 메모리를 씁니다. 슬롯이 65,536개 이하일
때는 슬롯 번호를 16비트로 저장해 항목당 8바이트를 덜 씁니다.

## 라이선스

[BlueOak-1.0.0](../LICENSE.md). Isaac Z. Schlueter와 기여자들이 만든 lru-cache를 바탕으로 했습니다.
