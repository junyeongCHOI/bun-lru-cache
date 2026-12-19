# bun-lru-cache

[![npm](https://img.shields.io/npm/v/bun-lru-cache)](https://www.npmjs.com/package/bun-lru-cache)

bun-lru-cache는 Bun과 Node.js에서 쓰는 LRU 캐시입니다. 빠르고 메모리를 적게 쓰며, 의존성 없이
TypeScript로 작성했습니다. [lru-cache](https://github.com/isaacs/node-lru-cache) v11과 API가 같아서
import 경로만 바꾸면 기존 코드를 그대로 쓸 수 있습니다.

[English](README.md) | 한국어 | [日本語](README.ja.md) | [简体中文](README.zh-CN.md)

- `get` 적중은 lru-cache보다 Bun에서 1.7~2.1배, `set`은 1.1~1.8배 빠릅니다. Node에서는 `get`이 최대
  1.2배, `set`이 최대 1.3배 빠릅니다. Node의 문자열 키 `get` 적중과 Bun의 `get` 미스는 0.2 ns 이하로
  조금 느립니다.
- `ttlAutopurge`를 쓰면 비슷한 시각에 만료되는 항목들이 타이머 하나를 함께 씁니다. `set`은 lru-cache보다
  2.1~2.8배 빠르고, Node에서 항목 100,000개를 담으면 lru-cache는 33.0 MB, 이 라이브러리는 9.6 MB를
  씁니다.
- 빈 캐시는 항목을 담을 공간을 미리 할당하지 않습니다. Node에서 `new LRUCache({ max: 100_000 })`는
  63 ns가 걸리고 lru-cache는 3.3 ms가 걸립니다. `max: 1_000_000`인 빈 캐시는 메모리를 거의 쓰지
  않지만, lru-cache는 26.7 MB를 씁니다.
- 소스는 타입을 포함해 약 1,500줄짜리 파일 하나입니다.
- 같은 무작위 연산을 lru-cache와 함께 실행해 결과를 비교하는 테스트가 있고, 단위 테스트는 모든 코드
  줄을 실행합니다.

## 설치

```sh
bun add github:junyeongCHOI/bun-lru-cache
npm install github:junyeongCHOI/bun-lru-cache
```

Bun은 TypeScript 소스를 바로 불러옵니다. Node 20 이상은 컴파일된 `dist/`를 불러오며, 이 파일은
npm이 설치할 때 빌드합니다.

## 사용법

```ts
import { LRUCache } from 'bun-lru-cache'

const cache = new LRUCache<string, User>({ max: 500, ttl: 60_000 })

cache.set('a', user)
cache.get('a') // user. 'a'가 가장 최근에 쓴 항목이 됩니다
cache.has('a') // true. 사용 순서는 그대로입니다
cache.peek('a') // user. 사용 순서는 그대로입니다
cache.delete('a')
```

캐시에 없는 값은 `fetchMethod`로 불러옵니다. 같은 키로 동시에 호출한 `fetch()`는 요청 하나를
함께 기다립니다. `allowStale`을 켜면 새 값을 불러오는 동안 이전 값을 돌려줍니다.

```ts
const users = new LRUCache<string, User>({
  max: 1_000,
  ttl: 10_000,
  allowStale: true,
  fetchMethod: async (id, stale, { signal }) => (await fetch(`/users/${id}`, { signal })).json(),
})

await users.fetch('42')
```

항목 수 대신 전체 크기로 제한할 수도 있습니다.

```ts
const files = new LRUCache<string, Buffer>({
  maxSize: 64 * 1024 * 1024,
  sizeCalculation: buf => buf.length,
})
```

`max`, `maxSize`, `ttl` 중 하나 이상을 지정해야 합니다. 키와 값으로 `undefined`나 `null`은 쓸 수
없으며, 값으로 `undefined`를 넣으면 그 키가 삭제됩니다.

## API

API는 lru-cache v11과 같습니다. 옵션별 자세한 설명은 lru-cache의
[README](https://github.com/isaacs/node-lru-cache#readme)에 있고, 타입 정의에도 옵션마다 한 줄
설명이 있습니다.

| | |
| --- | --- |
| 크기 제한 | `max`, `maxSize`, `maxEntrySize`, `sizeCalculation` |
| 유효 기간(TTL) | `ttl`, `ttlResolution`, `ttlAutopurge`, `updateAgeOnGet`, `updateAgeOnHas`, `allowStale`, `noDeleteOnStaleGet`, `noUpdateTTL`, `perf` |
| 콜백 | `dispose`, `disposeAfter`, `noDisposeOnSet`, `onInsert` |
| 값 불러오기 | `fetchMethod`, `memoMethod`, `noDeleteOnFetchRejection`, `allowStaleOnFetchRejection`, `allowStaleOnFetchAbort`, `ignoreFetchAbort`, `staleFetchTimeout`, `backgroundFetchSize` |
| 메서드 | `get`, `set`, `has`, `peek`, `delete`, `clear`, `pop`, `fetch`, `forceFetch`, `memo`, `info`, `getRemainingTTL`, `purgeStale`, `dump`, `load`, `find`, `forEach`, `rforEach` |
| 이터레이터 | `entries`, `keys`, `values`(최근 사용 순), `rentries`, `rkeys`, `rvalues`, `[Symbol.iterator]` |
| 속성 | `size`, `calculatedSize`, `max`, `maxSize`와 각 옵션 |

대부분의 메서드는 `status` 객체를 선택 인자로 받아 실행 결과를 기록합니다. 적중, 미스, 만료 여부와
TTL 정보, 크기, fetch 진행 상태가 들어갑니다.

`dispose`는 항목을 지우는 도중에 실행되므로 그 안에서 캐시를 바꾸면 안 됩니다. 항목이 빠질 때
캐시에 값을 넣거나 지워야 한다면, 작업이 끝난 뒤 실행되는 `disposeAfter`를 사용합니다.

## lru-cache에서 옮기기

```diff
- import { LRUCache } from 'lru-cache'
+ import { LRUCache } from 'bun-lru-cache'
```

차이점은 다음과 같습니다.

- `diagnostics_channel` 지표와 추적 기능, `unsafeExposeInternals`가 없습니다.
- `status` 객체에는 `op`, `key`, `cache`, `context`, `trace`, `delete`가 없고, `value`는 `set()`에서만
  채웁니다.
- `dispose`, `disposeAfter`, `onInsert`가 예외를 던져도 작업은 끝까지 진행되고 다른 콜백도 모두
  실행됩니다. 그다음 첫 번째 예외를 다시 던집니다. lru-cache에서는 이때 `calculatedSize`가
  틀어지거나, 이미 dispose된 값이 캐시에 남을 수 있습니다.
- `ttlAutopurge`를 쓰더라도, 대기 중인 타이머가 버려진 캐시를 메모리에 붙잡아 두지 않습니다.
  lru-cache에서는 마지막 타이머가 실행될 때까지, 최대 `ttl` 동안 캐시와 항목이 메모리에 남습니다.
- `ttlAutopurge`를 쓰면 항목은 만료된 뒤 TTL의 1% 이내에 지워집니다. TTL이 100 ms 미만이면 1 ms
  이내이고, 어떤 경우에도 1,024 ms를 넘지 않습니다. lru-cache는 약 1 ms 뒤에 지웁니다. 만료된 항목을
  읽기로 돌려주는 일은 없지만, 지워지기 전까지는 `size`에 포함되고 `dispose` 호출도 그때까지 미뤄집니다.
- `ttlAutopurge`를 쓸 때 `start`를 지정해 넣거나 `load()`로 복원한 항목은 만료 시각에 지웁니다.
  lru-cache는 항목을 넣은 시점부터 `ttl`이 다 지나야 지웁니다.
- `ttlAutopurge`를 쓸 때 항목이 만료되어도 진행 중인 `fetch()`는 중단하지 않습니다. 새로 받은 값에는
  TTL이 새로 적용되고, fetch가 실패해 오래된 값이 남으면 다음 구간 안에 지웁니다. lru-cache는 항목을
  지우고 fetch를 중단합니다.
- `perf` 시계로 시각 `0`에 TTL이 시작된 항목도 만료됩니다. lru-cache는 이런 항목을 TTL이 없는
  항목으로 처리합니다. `dump()`는 TTL이 없는 항목에 `ttl: 0`을 넣지만, lru-cache는
  `ttl: undefined, start: NaN`을 넣을 수 있습니다.

## 동작 방식

항목마다 번호가 붙은 슬롯 하나를 씁니다. `Map`이 키마다 슬롯 번호를 알려 주고, 아래 배열들의 `i`번
칸은 모두 같은 항목의 데이터입니다.

| 배열 | 타입 | 담는 값 | 만드는 시점 |
| --- | --- | --- | --- |
| `keys`, `vals` | `Array` | 키와 값 | 항상 |
| `prev`, `next` | `Uint16Array` 또는 `Uint32Array` | 사용 순서상 앞뒤 슬롯 | 항상 |
| `exp`, `ttls` | `Float64Array` | 만료 시각과 TTL | TTL을 처음 쓸 때 |
| `sizes` | `Float64Array` | 항목 크기 | `maxSize`나 `maxEntrySize`를 지정했을 때 |
| `due`, `pos` | `Float64Array`, `Uint16Array` 또는 `Uint32Array` | 자동 삭제 버킷과 그 목록 안의 위치 | `ttlAutopurge`를 켰을 때 |

- `prev`와 `next`는 가장 오래전에 쓴 항목(head)부터 가장 최근에 쓴 항목(tail)까지 잇는 양방향
  연결 리스트입니다. 항목을 최근 사용으로 표시할 때는 정수 몇 개만 고치고 메모리는 할당하지 않습니다.
- 저장 공간은 필요할 때 늘어납니다. 배열은 16칸에서 시작해 `max`까지 두 배씩 커지므로, 생성자는
  항목용 공간을 할당하지 않습니다. lru-cache는 모든 배열을 처음부터 `max` 길이로 할당합니다.
- 삭제된 슬롯은 빈 슬롯 목록에 넣었다가 다시 씁니다. 캐시가 가득 차면 내보낸 항목의 슬롯을 그대로
  씁니다.
- 항목마다 시작 시각 대신 만료 시각을 저장하므로, 만료 여부는 값 하나를 읽어 한 번 비교하면 알 수
  있습니다. 현재 시각은 `ttlResolution`(기본 1 ms)마다 최대 한 번 읽습니다.
- 옵션 없이 호출한 `get()`은 JIT가 인라인할 수 있는 짧은 경로를 탑니다. 맵 조회, 만료 시각 비교,
  연결 갱신을 한 번씩 합니다. `status` 기록, 만료된 값, 진행 중인 fetch는 별도 메서드에서 처리합니다.
  크기 계산, 콜백, `fetchMethod`를 쓰지 않는 캐시에서는 옵션 없는 `set()`도 비슷한 짧은 경로를
  탑니다. `fetch()`와 `memo()`는 적중하면 나머지 옵션을 읽기 전에 값을 돌려줍니다.
- 크기, 타이머, 콜백, 진행 중인 fetch처럼 선택적인 기능은 플래그를 먼저 확인한 뒤에만 처리합니다.
  V8은 함수 하나에 인라인하는 코드 양에 한도를 두는데, 아무 일도 하지 않는 호출도 이 한도를
  차지합니다. 그러면 연결 갱신 같은 핵심 단계가 인라인되지 못할 수 있습니다.
- 진행 중인 `fetch()`는 값 자리에 작은 객체 하나로 들어갑니다. 이 객체는 Promise, `AbortController`,
  이전 값을 담고 있으며, 이터레이터와 `peek()`, `has()`는 이 항목을 건너뜁니다.
- 이터레이터는 연결 리스트를 복사하지 않고 따라갑니다. 순회 도중 캐시 순서가 바뀐 경우에만 이미 방문한
  항목을 기록합니다.
- 옵션 객체 없이 호출하면 `Object.freeze`로 고정한 기본 객체 하나를 함께 쓰고, `disposeAfter` 대기열은
  배열 하나를 재사용합니다. 그래서 두 경로 모두 메모리를 할당하지 않습니다.
- `ttlAutopurge`를 쓰면 같은 구간에 만료되는 항목들이 버킷 하나를 함께 씁니다. 버킷은 타이머 하나와
  슬롯 목록으로 이루어집니다. 구간 길이는 TTL의 1% 이하인 가장 큰 2의 거듭제곱이고, 1 ms에서
  1,024 ms 사이로 제한합니다. TTL이 60초면 512 ms 구간을, 102초를 넘으면 1,024 ms 구간을 씁니다.
  lru-cache는 항목마다 타이머를 하나씩 두고, `set`할 때마다 새로 겁니다.
- 슬롯 하나는 버킷 하나에만 들어갑니다. 만료 시각이 앞당겨지면 슬롯을 앞쪽 버킷으로 옮기고, 비게 된
  버킷의 타이머는 끕니다. 항목을 지우거나 만료 시각이 늦춰질 때는 아무것도 하지 않습니다. 버킷이
  실행될 때 빈 슬롯은 건너뛰고, 아직 만료되지 않은 항목은 다시 목록에 넣습니다.
- 자동 삭제 타이머는 프로세스 종료를 막지 않도록 unref 처리했고, `WeakRef`를 거쳐 캐시에 접근합니다.

가득 찬 캐시는 lru-cache보다 메모리를 1~5% 더 씁니다. 키와 값 배열을 미리 할당하지 않고 뒤에
덧붙이며 늘리기 때문입니다. 아주 큰 배열을 미리 할당하면 Bun의 엔진인 JavaScriptCore가 더 느린
배열 모드로 바뀔 수 있습니다.

## 벤치마크

Apple M5, Node 22.21.1, Bun 1.4.5 환경에서 [mitata](https://github.com/evanwashere/mitata)로
측정했습니다. 캐시마다 항목 10,000개를 넣었고, 표의 칸마다 라이브러리 하나와 시나리오 하나를 별도
프로세스로 실행했습니다. 값은 연산 한 번의 평균 시간으로, 세 번 실행해 가장 낮은 값을 적었습니다. 낮을수록 빠릅니다.

| 연산 | Node: lru-cache | Node: this | Bun: lru-cache | Bun: this |
| --- | ---: | ---: | ---: | ---: |
| `get` 적중 | 19.3 ns | 18.0 ns | 10.6 ns | 5.5 ns |
| `get` 적중, 문자열 키 | 23.1 ns | 23.2 ns | 17.6 ns | 10.6 ns |
| `get` 미스 | 9.1 ns | 8.2 ns | 1.1 ns | 1.3 ns |
| `set`, 내보내기 발생 | 52.6 ns | 46.3 ns | 32.7 ns | 25.9 ns |
| `set`, 기존 키 | 25.8 ns | 19.6 ns | 16.3 ns | 9.1 ns |
| `get`, 미스면 `set` (적중률 80%) | 33.2 ns | 33.1 ns | 21.6 ns | 17.9 ns |
| `delete` 후 `set` | 77.6 ns | 64.2 ns | 52.4 ns | 45.5 ns |
| `get` 적중, `ttl` 사용 | 24.2 ns | 19.7 ns | 14.3 ns | 6.9 ns |
| `set` 내보내기 발생, `ttl` 사용 | 61.7 ns | 57.2 ns | 44.5 ns | 41.6 ns |
| `set` 내보내기 발생, `ttlAutopurge` 사용 | 128.7 ns | 61.2 ns | 119.3 ns | 52.4 ns |
| `set`, 기존 키, `ttlAutopurge` 사용 | 107.2 ns | 39.4 ns | 122.6 ns | 43.7 ns |
| `set` 내보내기 발생, `maxSize` 사용 | 58.7 ns | 55.1 ns | 36.5 ns | 28.5 ns |
| 전체 항목 `keys()` 순회 | 373 µs | 176 µs | 164 µs | 89 µs |
| `new LRUCache({ max: 100_000 })` | 3.31 ms | 63 ns | 214 µs | 38 ns |

몇 퍼센트 정도의 차이는 실행할 때마다 생기는 오차 범위 안에 있습니다.

캐시가 차지하는 메모리(힙과 typed array 버퍼 합계)는 다음과 같습니다.

| 캐시 | Node: lru-cache | Node: this | Bun: lru-cache | Bun: this |
| --- | ---: | ---: | ---: | ---: |
| 빈 캐시, `max: 1_000_000` | 26.7 MB | ~0 | 26.7 MB | ~0 |
| 항목 100,000개, `max: 1_000_000` | 30.3 MB | 6.3 MB | 33.4 MB | 9.6 MB |
| 항목 10개짜리 캐시 10,000개, `max: 100` | 37.9 MB | 17.5 MB | 38.9 MB | 18.6 MB |
| 항목 1,000,000개(가득 참) | 54.8 MB | 55.6 MB | 78.9 MB | 82.4 MB |
| 항목 1,000,000개, `ttl` 사용 | 70.0 MB | 70.9 MB | 94.1 MB | 97.7 MB |
| 항목 100,000개, `ttl`과 `ttlAutopurge` 사용 | 33.0 MB | 9.6 MB | 27.7 MB | 13.1 MB |

직접 측정하려면 다음 명령을 실행합니다.

```sh
npm run bench                            # 모든 시나리오와 두 라이브러리를 Node, Bun 순으로 실행
IMPL=this node bench/index.ts "get hit"  # 표처럼 라이브러리 하나, 시나리오 하나만 실행
```

## 테스트

```sh
npm test  # node --test 다음에 bun test
```

- 비교 테스트 두 개가 무작위 옵션으로 만든 캐시에 같은 무작위 연산을 이 라이브러리와 lru-cache에
  똑같이 실행합니다. 단계마다 반환값, `status` 객체, 콜백 호출, 순서, 크기를 비교합니다. 하나는 동기
  API를, 다른 하나는 `fetch()`, `memo()`, 중단 처리를 다룹니다.
- 단위 테스트는 `src/index.ts`의 코드 줄 100%, 분기 99.8%를 실행합니다.
- 모든 테스트는 Node와 Bun에서 각각 실행합니다.

## 자주 묻는 질문

### lru-cache 대신 바로 쓸 수 있나요?

lru-cache v11 기준으로 작성한 코드라면 그렇습니다. 클래스, 옵션, 메서드, 타입의 이름과 동작이
같습니다. 예외는 [lru-cache에서 옮기기](#lru-cache에서-옮기기)에 정리했습니다.

### Bun이 꼭 있어야 하나요?

아닙니다. Node 20 이상에서도 동작합니다. Bun에서는 빌드 없이 TypeScript 소스를 바로 불러옵니다.

### lru-cache를 계속 쓰는 편이 나은 경우는 언제인가요?

lru-cache의 `diagnostics_channel` 추적, `unsafeExposeInternals`, 위에 적은 `status` 필드에 의존할
때입니다.

### 항목 하나는 메모리를 얼마나 쓰나요?

Node에서 숫자 항목 1,000,000개를 담은 캐시 기준으로 항목당 약 58바이트, TTL을 쓰면 약 74바이트입니다.
`ttlAutopurge`는 항목당 약 20바이트를 더 씁니다. lru-cache는 항목마다 타이머를 두느라 170~250바이트를
더 씁니다. 가득 차지 않은 캐시는 지금까지 늘어난 슬롯만큼만 메모리를 씁니다. `max`가 65,536 이하이면
슬롯 번호를 16비트로 저장해 항목당 8바이트를 덜 씁니다.

## 라이선스

[BlueOak-1.0.0](LICENSE.md). Isaac Z. Schlueter와 기여자들이 만든 lru-cache를 바탕으로 했습니다.
