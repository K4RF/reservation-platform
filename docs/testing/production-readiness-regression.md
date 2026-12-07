# v0.7.0 통합 회귀 검증 (#384)

판정 범위는 합성 데이터와 이 테스트가 소유한 스택이다. [배포 인계 체크리스트](../operations/deployment-handoff.md)는
여기서 검증한 항목과 실제 인프라에서 새로 승인할 항목을 분리한다. 표본은 용량/SLO나 배포 승인이 아니다.

## 검증 경계와 재현 순서

| 단계 | 실행·증거 | 이 시험으로 주장하지 않는 것 |
| --- | --- | --- |
| Migration · 설정 | 전체 Backend `test`의 `SchemaMigrationMySqlTest`(MySQL 8.4 빈 DB·기존 V1/V2/V3→V4·drift/checksum 중단)와 `ProductionConfigurationStartupTest`(실제 운영 ConfigData/시작 가드), #383 schema-managed 기동·정합 복원 | 배포 DB 권한/TLS 또는 운영 데이터 변경. 스키마 검증과 운영 설정 검사는 별개의 결론 |
| 운영 인증 · 예약 · Media | `ProductionApiSecurityIntegrationTest`의 운영 HTTP/CORS/Swagger·관리 차단, 예약 역할·소유권·토큰·Media 테스트, `ReservationRequestIdempotencyHttpTest`의 실제 MySQL/Redis 두 Backend와 응답 유실·커밋 뒤 unlock 실패 | 외부 Google 왕복·실제 ingress/HTTPS/ACL. unlock 오류는 테스트에서 주입한 오류이며 실 Redis 장애 시각을 재현한 것이 아님 |
| 정상 부하 | 아래의 기준/현재 `lifecycle-write` 3개와 날짜 조건 `catalog-search`/`stay-availability` 확대 진단. HTTP, DB, 최초 Kafka 전달 및 Consumer 원장을 독립 판정 | 병렬로 실행한 부하, 운영 steady state, 변경 한 건의 독립 인과 효과 |
| 장애 · 회복 | `lifecycle-broker-down` + 관측으로 PENDING/blocked, 같은 Broker 재기동 및 순서/lag/원장 대조. [MySQL·Redis 장애/경보](observability-fault-verification.md)와 [#381 두 Backend 및 Redis 재기동](redis-kafka-recovery.md)은 별도 선행 관측 | 다중 Broker·볼륨 유실·운영 재가동. 단기 장애에서 경보 Firing까지 가야 정상인 것은 아님 |
| 복원 | `node scripts/integration/run.mjs --backup-restore`로 빈 독립 MySQL과 Media 경로 복원, V4 및 예약·파일·요청키 비교, Kafka 앞/뒤 offset은 읽기 전용 대조 | `production` TLS로 실제 Broker에 연결하거나 복원본에 자동 재생한 것이 아님 |

`backend/`에서 Wrapper로 `bootJar`/`build`, `frontend/`에서 `pnpm test`/`pnpm build`를 실행한다.
기존 `load-test/run.mjs`의 prepare/run/cleanup과 별도 실행 ID를 사용한다. 운영 프로필과 격리 러너를 섞지 않는다.
포트·자격증명·스택의 소유권을 가드로 먼저 확인하며 개발/운영 대상이나 복원본으로 k6를 보내지 않는다.

## 같은 호스트에서 비교하는 조건

- 기준 앱/기존 러너는 `3612bd6`(#378 병합 직후, #379/#380 이전), 현재 앱은 `9415844`(#383 병합 직후).
  #384 변경은 실험 러너·문서에 한정된다. 각 소스의 Wrapper로 `bootJar`를 준비하고 기준선은 별도 로컬 작업 트리를 사용한다.
- 비교 실행: `--seed=347 --stay=2026-12-30 --profile=lifecycle-write --cache=off --room=distributed --outbox-poll=1s --monitoring=on`.
  날짜가 허용 범위 밖이면 모든 비교를 같은 새 날짜에 다시 실시한다. 같은 고정 도착률·실행 창을 사용하고 **한 번에 한 스택**을 측정한다.
  현재 두 번째 실행에서만 `--request-key=on`을 추가한다. 키는 합성 생성 POST에만 붙으며 iteration당 한 생성만 보낸다.
  `request-claims.json`의 집계는 해당 owner/reservation의 활성 DB claim과 실제 생성 성공의 일치 여부다. 재전송이나 원문 키/해시 출력은 하지 않는다.
- `--profile=catalog-search --seed=343` / `--profile=stay-availability --seed=345`는 모두 `--stay=2026-12-30 --cache=off --catalog-size=expanded`.
  HTTP 종료 뒤 기존 격리 SQL 대표 계획을 측정한다. `EXPLAIN ANALYZE`의 특정 iterator 행과 Performance Schema의 문장 누적 조사량은 구분한다.
- Broker 장애: `--seed=380 --stay=2027-01-10 --profile=lifecycle-broker-down --cache=off --monitoring=on`; 성공 뒤 `dashboard-check`와 `cleanup`.
  실행 ID 외 URL·서비스 이름·비밀을 바꾸지 않는다. 모호한 예약 쓰기는 절대 다시 보내지 않는다.

## 기록과 판정 규칙

- `manifest.json`·`seed.json`: 소스/JAR/하네스/이미지 digest, 실행 창, 자원·시드 지문 확인. 기준선과 현재 JAR·하네스는 의도적으로 다르다.
  현재 키 on/off 비교는 앱 JAR과 실제 k6 생성·측정 코드가 같다. 다른 버전 비교를 #380 단독 인과 실험으로 읽지 않는다.
- `summary.json`·`verification.json`·`request-claims.json`: HTTP 통계·201/200·drop/timeout·transport, 예약/일별 재고·가격/취소·DB commit과 멱등 원장.
  `lifecycle-broker.json`·`lifecycle-timings.json`: 같은 예약의 최초 `CREATED → CHANGED → CANCELLED`, lag 0 및 DLT 증가 없음,
  같은 Event ID 중복 canary에도 원장 유지. `PUBLISHED`나 lag 0만으로 순서를 통과시키지 않는다.
- `outbox-poll.json`: 기준 버전은 하나의 잠금 SELECT, 현재는 #380의 비잠금 후보(`head`)와 잠금 선점(`claim`) SELECT를 분리한다.
  현재 유휴 상태에서 `claim=0`은 정상이다. 후보+선점의 합계도 UPDATE, 브로커 대기 및 Consumer 트랜잭션은 제외한다.
  `observations.jsonl`의 SQL Questions·Pool·pending/lag는 경계/표본 주기를 함께 보고, 다른 관측 창의 누적값으로 원인을 단정하지 않는다.
- 순서·DB 정합성 실패, 원래 부하를 제공하지 못한 실행, 복구 불능을 성능 향상 데이터로 사용하지 않는다.
  날짜 조회 반복 비용은 같은 입력·측정 창에서 비교한다. 운영 분포의 반복 tail 증가/Pool 압박 또는 목표 미달이 입증되기 전에는
  신규 인덱스/검색 엔진을 추가하거나 운영 배포 차단을 주장하지 않는다.

## 2026-12-07 생명주기 비교

Windows x64/Node 24.14.0/Java 21, Docker Linux 29.7.2(24 CPU/7.59 GiB), k6 2.0.0.
같은 핵심 이미지·Compose 자원 한도(Backend 2 CPU/1536 MiB, JVM 256–512 MiB, Hikari 10,
MySQL 2 CPU/1536 MiB, Broker 1대/3 파티션), seed 지문 `df932530c3a1…`.
JAR SHA-256 앞자리: 기준 `7e36d7297586`, 현재 `930b01554cf9`. 실행 순서: 기준 → 현재 무키 → 현재 키 → (진단/복원 후) 현재 키 반복.
현재 무키 실행 이후에는 keyed 검증기가 사용하는 UUID 해시 표현만 보완했다(키 없는 실행에는 적용되지 않음).

| 실행 | HTTP n / RPS | 전체 HTTP p95 / p99 (ms) | steady 생성 p50 / p95 (ms) | Outbox 기록→발행 / →소비 p95 (ms) |
| --- | ---: | ---: | ---: | ---: |
| 기준 `bfb2045d20532b079b4d2acd` | 135 / 5.61 | 60.08 / 133.30 | 32.62 / 90.59 | 1,041.50 / 1,049.30 |
| 현재 무키 `8fe655b8f3d9a2bbd51e0c43` | 135 / 5.62 | 27.01 / 34.98 | 21.18 / 25.39 | 3,135.74 / 3,137.16 |
| 현재 키 `ee7a77ce32b04e534c4c4166` | 135 / 5.62 | 208.46 / 288.53 | 139.15 / 288.53 | 3,352.10 / 3,353.11 |
| 키 반복 `67688205076e92a7ecfa6835` | 132 / 5.57 | 30.40 / 37.80 | 22.09 / 26.98 | 3,086.05 / 3,087.28 |

| 실행 | 활성 SELECT 조사 행 / 문장시간 합 | idle 조회 | 표본 최대 pending / lag 합 / Pool 대기 | drain / ACK p95 |
| --- | --- | --- | --- | --- |
| 기준 | 잠금 135행 / 16.90ms (31.89초 창) | 잠금 6회 | 11 / 0 / 0 | 2.865초 / 63.68ms |
| 현재 무키 | 후보 2,726 + 선점 266행 / 13.61ms (28.78초) | 후보 6 / 선점 0회 | 18 / 1 / 0 | 3.788초 / 62.86ms |
| 현재 키 | 후보 3,175 + 선점 263행 / 13.46ms (28.82초) | 후보 6 / 선점 0회 | 18 / 0 / 0 | 2.362초 / 53.22ms |
| 키 반복 | 후보 2,603 + 선점 260행 / 13.61ms (28.45초) | 후보 6 / 선점 0회 | 11 / 0 / 0 | 2.544초 / 51.18ms |

- 첫 세 실행은 각각 45 cycle(7/13/25), DB 신규 예약 45·이벤트/원장 각 135. 키 반복은 도착 경계 1건 차이로
  44 cycle(7/13/24)·이벤트/원장 각 132였다. 네 실행 모두 drop·transport·timeout·DLT 증가 없이 최초 전달 순서 및
  중복 canary를 통과했다. 키 원장은 45/44건이었다. Pool 대기 0과 lag는 **표본**이지 순간 최대치가 아니다.
- 첫 현재 실행 `e77cb7758e0588510ba2a287`는 k6 전에 구식 잠금 쿼리 계측이 실패해 제외했다.
  유휴에는 후보만 조회하고 선점이 생략되는 #380 구조를 반영해 진단만 수정했고, 새 실행에서 검증했다. 업무 쓰기 재실행은 없었다.
- Outbox p95는 약 1초에서 3초대로 증가했다. 이번 부하에서는 한 예약에 3개 변화가 바로 이어진다.
  ACK 자체는 약 53–64ms로, 선행 ACK/커밋 뒤 다음 poll을 기다리는 순서 보장의 대기와 함께 해석해야 한다.
  조사한 행은 증가했지만 SELECT 문장시간 합·대기·drain은 같은 배율로 커지지 않았다. 쿼리 계획과 장기 backlog를 따로 검증할 대상이다.
- 키 사용의 steady 생성 p95는 첫 실행에서 288.53ms였지만, 같은 JAR·하네스·이미지·fixture를 쓴 새 스택에서
  26.98ms(무키 25.39ms)로 첫 tail이 재현되지 않았다(n=24–25). 더 높은 값을 제외하지 않았다.
  경로에 원장 조회·만료 검사·INSERT/flush·완료 UPDATE가 추가되지만 각 SQL이나 쿼리 경합의 지연을 분리해 측정한 것이 아니다.
  이번에는 배포 차단 회귀로 판정하지 않고 더 많은 교차 반복/운영 부하에서 tail과 Pool을 확인한다. 원장 보호를 우회하지 않는다.

## 날짜 검색과 가용 COUNT

- `catalog-search / expanded`: #349 `acdf4afecb2e37c89c7276fd` → 현재 `d6f756a608d982a94d9d9bf4`.
  seed 343, cache off, 같은 상대 날짜/분포·도착률이나 절대 체크인 기준일이 12/29→12/30이라 지문은 다르다.
  HTTP 84→84(1.83 RPS), steady 2박 가용 검색 p95 572.65→569.89ms(n=3씩), COUNT 79→79회 및
  조사 행 25,552,636→22,554,954/누적 SQL 시간 3.174→2.883초였다. 대표 본문·COUNT 모두 재고 테이블 인식은
  4,600행 × 477회로 같았다. 누적 행 수 차이를 인덱스 개선으로 해석하지 않는다.
- `stay-availability / expanded`: #349 `6d667b340332817de81eaaec` → 현재 `ebfcfe58af96c047e840b95c`.
  seed 345·12/30 시작·cache off와 지문 `dc21328a8594…`가 같다. HTTP 58→58(1.71→1.72 RPS), 인기 3박
  steady p95 45.64→65.52ms(n=3씩). COUNT 45→44회, 조사 행 11,199,148→10,924,208(요청당 약 24.9만→24.8만),
  누적 SQL 1.310→1.361초. 대표 COUNT의 재고 full scan은 2,290행 × 120회로 동일했다.
- 두 작은 tail 표본과 누적 스캔만으로 운영 포화나 배포 차단을 입증하지 못했다. 날짜별 분포·`totalElements` 계약을 고정한
  추가 실행에서 반복 latency/rows examined·운영 Pool/CPU 영향이 나타나는지 확인한다. 이번 PR은 조회 계획이나 인덱스를 바꾸지 않는다.

## 실 Broker 장애와 정합성

실행 `fe898cf946e88831326ed6d0`에서 격리 Kafka를 중단한 상태로 HTTP 생성·변경·취소 3건이 완료됐다.
DB 및 관측에 PENDING 3과 차단 2, oldest 약 13.9초, Producer 실패 2회가 잡혔다.
선두만 실패 기록이 있었고 후속 두 건의 시도는 0이었다. 같은 Broker가 복구된 뒤 drain 검증 2.553초,
같은 key의 Partition 0 최초 offset 1/2/3이 `CREATED → CHANGED → CANCELLED`, DLT 증가 없음 및 세 파티션 lag 0이었다.
DB 예약·재고·금액과 Consumer 원장을 다시 대조했다. 해당 장애 표본에서 세 Kafka 관련 경보는 `inactive/ok`였다.
같은 스택의 `dashboard-check`에서 26개 패널·12개 규칙과 외부 알림 비활성화를 확인했다.
표본 하한 미달 또는 cache off 때문에 비어 있는 시계열을 0으로 해석하지 않는다. 선행
[Grafana 상태 전이 시험](observability-fault-verification.md)이나 CI의 PromQL 실패/복구 fixture와 구분한다.

## 독립 DB·Media 복원

최신 JAR로 [#383 복원 절차](../operations/backup-restore.md)를 재실행했다. 두 캡처의 파일/SQL/체크포인트 해시,
별도 MySQL `MANAGED_V4` 및 schema-managed 기동, 복원 직후 빈 Redis→재인증·캐시 재구축,
예약/가격·취소·재고/멱등 원장, Media URL·ETag을 대조했다. 잘린 SQL과 누락 파일은 각각 import/기동 전에 중단했다.
early/late 복원·검증은 39.849/32.581초, 전체 훈련 156.1초(정리 제외)였다. 최신 오프셋/early 원장의 누락 후보 2건과
이전 오프셋/late 원장의 중복 후보 2건을 다시 확인했다. 자동 replay/offset reset/운영 데이터 복원은 없었다.
