# 장애와 복구 검증 (#365)

이 시험은 개발·운영 인프라의 장애나 자동 failover를 검증하지 않는다. 모든 HTTP/Kafka 트래픽은
[manifest로 소유권을 검증하는 러너](../../load-test/README.md)의 private Compose 네트워크에만 보낸다.
안전하게 연결이 끊겼음을 확인해도 예약/API 쓰기를 재전송하지 않는다. 결과 불명은 fresh GET,
DB/Outbox와 원장 대조 없이 롤백으로 분류하지 않는다.

## 재현 순서 및 한도

1. Backend에서 Gradle Wrapper로 `bootJar`를 만든다. 미래 숙박일, seed 365를 고정하고
   `prepare --confirm=isolated --seed=365 --stay=<date> --profile=smoke --cache=warm --monitoring=on` 후
   새 ID로 `run <id> --confirm=<id>`를 통과시킨다.
2. `fault-check <id> --confirm=<id> --fault=mysql` 또는 `--fault=redis`를 한 번 실행한다.
   원본 JAR/러너, 실행 ID·정확한 컨테이너 ID와 네트워크, 성공한 smoke, 비활성 generator가 필요하다.
   장애 전 SQL·소유자 GET·관측 기준을 남긴다. 한 번에 소유 서비스 하나만 중단하고,
   같은 컨테이너를 다시 시작한다. 시나리오당 한 번만 실행할 수 있고 결과가 불명이어도 재시도하지 않는다.
3. `fault-{mysql,redis}.json`의 응답 코드·correlation, gauge·rule 상태와 DB 불변식을 비교한다.
   MySQL의 HTTP 관측은 42초, Redis의 개별 HTTP 관측은 12초, 부가 Prometheus 관측은 45초,
   Redis 경보 평가 추가 55초, 서비스 health 복구 65초, MySQL collector 회복 추가 50초를 한도로 둔다. 명령의 실패는
   artifact를 남기며 미검증으로 처리한다. Docker 자체 명령도 제한 시간이 있다.
4. Kafka는 별도 ID로 `lifecycle-broker-down --cache=off --monitoring=on`을 실행한다.
   기존 러너의 PENDING 확인(28초), 같은 broker health 복구(40초)와 drain(50초)을 유지한다.
   monitoring을 켜면 broker 재시작 전에 Prometheus의 pending 표본을 추가로 최대 22초 기다린다.
   drain 이후에만 저장 순서와 최초 전달 순서를 각 합성 eventId·key·partition·offset으로 대조한다.
5. [Grafana 상태 시험](../observability/runbook.md#grafana)은 별도 `smoke` 스택의
   `alerts-check <id> --confirm=<id>`로 실행한다. Pending/Firing과 No Data/Error를 분리한다.
   끝난 ID별로 `cleanup <id> --confirm=<id>`를 실행한다. 실패 리소스도 확인 전 자동 제거하지 않는다.

## 사례별 증거 경계

| 장애 | 기대 증거 및 한계 |
| --- | --- |
| MySQL 중단 | Catalog GET 및 소유자 취소 1회에 `500 COMMON_003`. Hikari timeout과 별개 collector의 stale/unknown은 구분한다. 복구 후 동일 예약이 CONFIRMED이고 재고·가격 불변식, Outbox·원장과 행 수에 변경이 없어야 한다. 중단된 DB에서 연결을 빌리지 못하는 실험으로, 실행 중이던 트랜잭션의 rollback 자체를 증명하지 않는다. |
| MySQL pool·rollback | `MysqlStatusCollectorIntegrationTest`의 실제 MySQL/단일 커넥션 풀 시험은 점유→pending→timeout→재획득을 검증한다. `ReservationInventoryRollbackIntegrationTest`는 MySQL에 flush된 재고 변경 이후 예외를 만들어 rollback과 version·night·Outbox 불변을 대조한다. 각각 격리 Testcontainers 증거다. |
| Redis 연결 중단 | 숙소/객실 상세만 `200` DB fallback. Room 생성 락은 `503 INVENTORY_013`으로 실패해 DB commit이 늘지 않는다. 로그인 세션의 Access Token 읽기는 가능하지만 Refresh 재발급은 `500 COMMON_003`. 이 fixture는 비영속 Redis로, 시작 후 이전 Refresh가 `401 AUTH_006`이고 새 로그인·새 Refresh는 정상이다. 이는 운영 데이터 손실/Redis 영속성을 증명하지 않는다. |
| Redis fill·eviction·락 해제 | `RedisCacheFallbackIntegrationTest`, `ObservedRedisDetailCacheTest`가 GET/fill 및 삭제 성패를 나눠 검증한다. `ReservationDistributedLockIntegrationTest`의 강제 unlock 실패는 이미 커밋된 예약과 `INVENTORY_013`을 함께 확인한다. 실 Redis 중단에서 정확히 unlock 순간에 장애를 재현했다고 주장하지 않는다. |
| Kafka | 실 broker 중단→pending/backlog→복구/drain은 Embedded Kafka의 retry·DLT·DLT 발행 실패/offset 정지 및 Consumer 중복 ledger 시험과 별개다. `lag=0`이나 원장 일치로 aggregate ordering 실패를 덮지 않는다. |
| Media | 기존 ADMIN 쓰기 시험은 트랜잭션 롤백과 내구성 intent/삭제 재시도, If-Match를 검증한다. 합성 파일 읽기 시험은 누락·크기 불일치 뒤 원본 파일만 되돌려 같은 ID의 fresh GET을 확인한다. 실제 디스크 장애/파일시스템 전체 read-only와 강제 cleanup은 범위 밖이다. |
| Scrape·재시작 | Grafana의 실제 scrape 경보와 collector last-success, 애플리케이션 재시작을 대조한다. query Error·시계열 No Data·비즈니스 복구는 별도다. 알림 전송과 복구 작업 자동 실행을 연결하지 않는다. |

alert Hold보다 짧은 장애는 상태 또는 datasource 질의만 관측될 수 있다. Alert 평가 시각과
API 응답·실제 업무 커밋/복구 시각을 동일하게 해석하지 않는다. 동일 작업의 식별자는 합성 fixture의
증거에만 남기고 metric label에 추가하지 않는다. 원시 payload/헤더, 토큰·비밀번호·투숙객 정보는
보관하지 않는다.

## 격리 실행 결과

기준 warm smoke에서 HTTP 7건과 SQL 예약·재고·snapshot·Outbox 검증이 통과했다.

- **MySQL 중단:** 중단 상태에서 취소 및 목록 요청이 30.0초/30.1초 후 `500 COMMON_003`을
  반환했다. correlation ID 두 건이 종료 로그와 일치했다. Hikari waiters 최고 3,
  timeout 0→3(Outbox 등 백그라운드 작업 포함)과 별개 MySQL collector up=0/연결 gauge 미수집을
  확인했다. 실제 중단→서비스 health는 약 37초, collector 재수집까지는 약 62초였다.
  collector 및 acquisition timeout 경보의 Pending을 관측했다. active/max 포화 경보는
  발화하지 않았다(연결 생성 불가와 풀 점유 포화는 다름). 같은 예약의 fresh GET은
  CONFIRMED였고 예약·재고·가격·Outbox·원장 SQL 대조가 그대로였다.
- **Redis 중단:** 숙소/객실 상세 200, lookup error/fallback 각 2건, 락 획득 Redis 실패 1건에
  `503 INVENTORY_013`, Refresh `500 COMMON_003`을 확인했다. 재시작 후 예전 토큰
  `401 AUTH_006`, 새 로그인·재발급 200이었다. 세 오류 경로를 JSON correlation과 연결했고
  생성 커밋 카운터는 5에서 그대로였다. 첫 실험에서 기본 Redis 경보가 Inactive로 남아,
  경보 입력 counter의 초기값이 수집되도록 보완했다. cache off에는 cache baseline을 만들지 않는다.
- **재시작·수집 장애:** 실제 backend stop/start에서 scrape Pending→Firing→Normal,
  latency No Data 및 별도의 Prometheus query Error→Normal을 확인했다. backend 재시작 전후
  process-local Outbox poll 누적값은 159→45, Consumer commit 시계열은 7→미수집이었다.
  DB pending은 0으로 돌아왔고, 애플리케이션 재시작 직전에 남겨 둔 PENDING 발행 시험은 별개로
  이 실행에서 수행하지 않았다.

### Kafka: drain 성공, 순서 검증 실패

이 절은 수정 전의 기록이다. #380의 수정과 재검증은
[Outbox 예약별 순서 검증](outbox-aggregate-ordering.md)을 참고한다.

실 broker 중단 중 SQL과 Prometheus에서 pending 3건을 확인했다. 최초 일치 표본의 oldest age는
9.65초였고 당시 producer 오류는 1건이었다. broker 복구 뒤 읽은 누적 send 오류는 4건이었다. 복구 후 SQL의
Outbox·Consumer 원장은 시드 포함 각각 7건, Prometheus ACK·PUBLISHED commit·ledger commit도
각각 7건이었다. 2.581초 drain 대조가 끝난 뒤 pending·세 파티션 lag는 모두 0이고 DLT 증가가 없었다.
짧은 중단 표본에서 oldest·committed lag 경보는 발화하지 않았다.

그럼에도 key `5`의 DB 기록 순서 `CREATED → CHANGED → CANCELLED`가 브로커에서 뒤집혔다.
러너는 `broker_recovery_ordering_failure`로 분류하고 **실패 종료**했다.
`lifecycle-broker.json`에는 합성 eventId 전체와 expected·actual을 남기지만 payload는 남기지 않는다.

| Partition / offset | 최초 전달 | 합성 eventId 앞부분 |
| --- | --- | --- |
| 0 / 1 | CHANGED | `7247d57b` |
| 0 / 2 | CANCELLED | `33079b04` |
| 0 / 3 | CREATED | `251835ef` |

[v0.7.0 운영 복구 범위](https://github.com/K4RF/reservation-platform/milestone/23)로 이관한다.
후속 검증은 send 실패 뒤 같은 aggregate의 다음 이벤트가 먼저 발행되는 조건과 실패 이벤트의
복구 정책을 계약화해야 한다. 현재 감사 로그 stub을 순서 의존 업무 handler로 바꾸거나 재전송을
붙이기 전 별도 설계·검증이 필요하다.
