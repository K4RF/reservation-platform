# Redis 캐시와 예약 생성 동시성 지표 (#361)

선행 [HTTP/JVM 지표](http-jvm-metrics.md), [MySQL/Hikari 지표](mysql-hikari.md)와 함께 본다.
기존 캐시 키·TTL, cache-name 단위 로더 락, 트랜잭션 후 무효화, Room 단위 wait 3초/lease 30초,
최대 3회 생성 시도는 유지한다. 지표는 관측 환경에서만 등록하고 새 Redis 호출이나 SQL을 하지 않는다.

## 상세 캐시

대상은 `accommodation-detail`과 `room-detail`의 현재 `@Cacheable(sync=true)` 경로다.
[Spring Data Redis 4.0.6의 Cache Writer](https://github.com/spring-projects/spring-data-redis/blob/4.0.6/src/main/java/org/springframework/data/redis/cache/DefaultRedisCacheWriter.java)는
락 전후 내부 GET을 각각 집계할 수 있고, Boot가 노출하는 기본 cache statistics에는 로더·fallback 의미가 없다.
그러므로 기본 Cache binder를 별도로 켜지 않고, Redis Writer의 기존 동작 주위에서만 계측한다.

| Prometheus 이름 | 라벨 / 의미 |
| --- | --- |
| `reservation_cache_lookup_total` | `cache`, `outcome=hit\|miss\|error`. 서비스 cache lookup당 한 번. 재확인에서 캐시를 얻은 동시 대기자는 hit, 실제 miss로 로더에 진입하면 miss, 캐시 경로 실패 시 error다. 로더 자체의 업무 실패는 cache error가 아니다. |
| `reservation_cache_load_seconds_count/sum/max` | `cache`, `source=miss\|fallback`, `outcome=success\|failure`. 실제 로더 호출 횟수·초(서비스 트랜잭션과 조회/매핑 시간 포함 가능). |
| `reservation_cache_errors_total` | `cache`, `operation=get\|fill\|put\|evict\|clear`. `get`은 로더 전 캐시 실패, `fill`은 로더 진입 후 직렬화·inline SET·캐시 락 해제 등 결합 경로 실패. 어느 Redis 명령이 실패했는지 추정하지 않는다. |
| `reservation_cache_eviction_total` | `cache`, `outcome=attempt\|success\|failure`. 트랜잭션이 예약한 것이 아니라 실제 위임됐을 때 attempt. Redis Writer가 완료한 삭제만 success(이미 키 없음 포함). 실패는 별도 집계. TTL 자연 만료나 진단용 전체 clear는 이 카운터가 아니다. |

성공 조회 비율은 `hit / (hit + miss)`다. `error`는 별도 비율로 확인하고 정상 miss에 섞지 않는다.
0건·시계열 없음·수집 중단을 구분한다. 모든 값은 process-local이고 재시작 시 초기화된다.
Redis INFO의 keyspace stats는 refresh, 토큰/락 등도 포함하므로 detail hit ratio로 쓰지 않는다.

캐시 연결 실패로 원래 Spring 동기 fallback이 DB 로더를 호출하면 `source=fallback`을 기록한다.
로더 뒤 cache fill이 실패하면 Spring 기본 정책처럼 DB 로더가 다시 실행될 수 있어 load 2회/lookup error
1회가 가능하다. 기존 예외 흐름은 유지한다. 캐시가 꺼져 있거나 캐시를 쓰지 않는 Search/Availability/예약
경로는 여기에 포함하지 않는다.

Spring Data Redis 4.0.6에서 async eviction의 future는 공개되지 않는다. 기존 Writer의 삭제 완료 통지로
성공을, 해당 eviction에서 얻은 reactive 연결의 오류 신호로 실패를 기록한다. Writer의 비동기 실행,
락·UNLINK, transaction-aware 프록시와 after-commit 등록을 바꾸지 않는다. 삭제 실패 시 기존 snapshot이
TTL까지 남을 수 있으며 자동 재시도하지 않는다. Redis cache 장애 fallback을 생성 Lock이나 Refresh Token에
확장하지 않는다.

## 예약 생성

| Prometheus 이름 | 라벨 / 의미 |
| --- | --- |
| `reservation_creation_lock_wait_seconds_count/sum/max/bucket` | `outcome=acquired\|timeout\|interrupted\|redis_failure\|failure`. getLock/tryLock까지의 경과 시간과 호출 수. 실패·interrupted도 표본에 포함된다. |
| `reservation_creation_lock_hold_seconds_count/sum/max/bucket` | `outcome=released\|ownership_lost\|redis_failure\|failure`. 획득 후 소유 확인과 unlock 시도 완료까지. lease 만료 등으로 Redis상 실제 보유가 일찍 끝났을 수 있어, Redis lease 길이의 실측값은 아니다. |
| `reservation_creation_transaction_seconds_count/sum/max` | `outcome=returned\|conflict\|rejected\|failure`. 기존 트랜잭션 Service 프록시 호출 하나. 낙관적 충돌은 `conflict`; 최종 예약 수가 아니다. |
| `reservation_creation_retry_total` | `outcome=started\|exhausted`. 두 번째/세 번째 시도의 실제 시작 또는 3회 충돌로 종료. |
| `reservation_creation_commit_total` | 라벨 없음. 정상 요청은 트랜잭션 프록시가 반환한 뒤 1회, 외부 transaction에 참여한 경우에는 afterCommit에서만 기록. |
| `reservation_creation_result_total` | `outcome=committed\|rejected\|system_failure\|committed_with_release_error\|pending_transaction`. 생성 진입 후 결과 1개. 인증/validation처럼 생성 Service까지 도달하지 않은 요청은 제외. |

모든 Timer는 단조 시계를 사용한다. wait 고정 경계는 `5/25/100/250/500/1000/2000/3000 ms`, hold는
`10/50/100/250/500/1000/3000/30000 ms`와 각각 `+Inf`다. `_count`가 모집단(락 획득/해제 결과
counter)을 겸한다. 평균은 `rate(_sum)/rate(_count)`; 분포는 `histogram_quantile(…, sum by (le, outcome) (rate(bucket[…])) )`.
지원하는 cache, outcome, source, operation만 내보낸다. 내부 값/ID·룸 키·예외 메시지는 라벨에 넣지 않는다.
이 범위 최대 약 174 sample이며 #359의 HTTP histogram과 합산해 기존 scrape 예산을 검토한다.

`commit_total`은 예약 수, `result_total`은 애플리케이션 결과다. 둘을 합산하지 않는다. 예를 들어 생성 커밋
후 Redis unlock이 실패하면 기존처럼 503으로 이어질 수 있지만, `commit_total`과
`committed_with_release_error`가 증가하고 `system_failure`는 증가하지 않는다. 반대로 tryLock 실패는
트랜잭션을 시작하지 않는다. ownership이 이미 상실되어 unlock을 생략한 경우 기존처럼 결과를 바꾸지 않고
hold의 별도 outcome에 남긴다. 외부 transaction의 결과가 아직 미확정이면 `pending_transaction`이다.
프록시가 정상 반환하기 전에 실패한 경우 원인에 따라 `system_failure`일 수 있지만, 그것만으로 DB rollback이나
클라이언트 수신 여부를 증명하지 않는다. HTTP 503/transport만 보고 재전송하지 않는다.

## 격리에서 대조하는 방법

- Redis/Testcontainers의 통합 테스트로 동시 miss, TTL, commit/rollback eviction, 장애 fallback을 확인한다.
  실제 로더 호출/SQL과 비교하고, 비동기 삭제가 실패 완료하기 전에는 성공·실패 카운터가 증가하지 않음을 확인한다.
- MySQL/Redis Testcontainers는 실제 커밋/재고/Outbox와 unlock 실패의 조합을 분리해 검증한다.
  Redis Lock 단위 테스트는 3초/30초 인자, timeout, interrupt, ownership, Redis 오류와 registry 장애 시
  반환·기존 예외 보존을 검증한다. 낙관적 충돌 재시도 및 소진은 기존 테스트와 함께 본다.
- [runbook](runbook.md#캐시와-예약-생성-격리-검증)의 cold/warm/outage/lifecycle 및 hot/distributed를
  같은 seed로 서로 다른 전용 DB에서 실행한다. `monitoring.json`은 수집 성공 시각의 **누적** 값만 담으므로
  시드/사전검사/후속 no-load 검증도 포함할 수 있다. 정확한 k6 구간은
  [detail SQL/TTL 진단](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/performance/detail-cache-http-baseline.md) 및
  [create ledger/불변식](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/performance/reservation-creation-http-baseline.md)과 비교한다.
  짧은 실행에서는 scrape 점검 시각과 개별 완료 시각이 다르며, 같은 조합이라도 안 발생한
  시계열이 없다. 배포 시 runtime 카운터에 TRACE parsing을 요구하지 않는다. 격리 runner의 기존
  TRACE는 같은 monotonic 측정 경계를 사용하는 실험 전용이며 결과를 합산하지 않는다.

### cold/warm 대조 기록

동일 JAR, seed 361, 체크인 2027-01-04를 기준으로 두 `detail-reads` 환경을 따로 준비했다.
HTTP는 control 경로를 포함하고, 아래 DB load는 **측정 구간의 상세 SQL** 기준이다.

| 모드 | HTTP | 숙소 상세 DB load / 요청 | 객실 상세 DB load / 요청 |
| --- | ---: | ---: | ---: |
| cold | 59 | 4 / 26 | 4 / 24 |
| warm | 58 | 0 / 25 | 0 / 24 |

양쪽 모두 Prometheus에서 cache별 hit/miss/load 및 락 wait/hold를 수집했다. 종료 scrape는 각 394
sample로 2,000 제한 이내였다. 허용된 label 조합의 크기와 쿼리 추가가 없음을 확인한 작은 실행이며,
배포 최대 자원이나 계측의 순수 latency 비용을 추정하지 않는다.
