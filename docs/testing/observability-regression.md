# 관측 통합 회귀와 운영 인계 (#366)

[아키텍처](../architecture/observability.md) · [지표 카탈로그](../observability/metrics-catalog.md) ·
[운영 Runbook](../observability/runbook.md) · [경보 정의](../observability/dashboards-alerts.md)

## 재현 계약

1. 같은 commit에서 Java 21 Gradle Wrapper로 `bootJar`를 한 번 생성한다.
   Node 24와 local Linux Docker engine(관측 실행 시 6 vCPU/6 GiB 이상)을 사용한다.
2. 다음 표의 행마다 전용 `prepare`로 **새 ID**를 만든다. 공통 인자는
   `--confirm=isolated --seed=366 --stay=<UTC 기준 9~150일 사이 동일 미래 날짜>`다.
   다음 예시는 warm read의 전체 관측이다.

   ```powershell
   $stay = (Get-Date).AddDays(40).ToString('yyyy-MM-dd')
   node load-test/run.mjs prepare --confirm=isolated --seed=366 "--stay=$stay" --profile=read-heavy --cache=warm --room=distributed --monitoring=on --http-metrics=histogram
   # <id>는 prepare가 발급한 정확한 ID로 바꾼다.
   node load-test/run.mjs run <id> --confirm=<id>
   node load-test/run.mjs dashboard-check <id> --confirm=<id>
   node load-test/run.mjs cleanup <id> --confirm=<id>
   ```

3. 비교 대상에서 manifest의 source, JAR·harness SHA-256, seed fingerprint, core Docker image ID,
   profile/cache/room·fixture와 CPU/메모리 예산이 같은지 확인한다. off/on은 서로 동시에 돌리지 않는다.
   초기화·warming·토큰 발급은 측정에서 제외한다. 두 모드의 JSON 로깅 포맷/레벨은 동일하다.
   여기서 off는 모니터링 overlay와 collector가 없는 상태이지 logging off가 아니다.
4. 정상 측정이 아닌 격리 장애에는 [#365의 고정 Fault 명령](observability-fault-verification.md)을 사용한다.
   장애 검증은 정상 비용 표본에 섞지 않는다. FAIL이면 증거를 먼저 확인하고 해당 ID만 cleanup한다.
   수집 실패나 예약 결과 불명을 쓰기 재생으로 해결하지 않는다.

| 프로필 | cache / room | 목적 |
| --- | --- | --- |
| `read-heavy` | warm / distributed | 동일 워크로드의 overlay off vs histogram 포함 전체 관측 on |
| `read-heavy` | cold / distributed | 같은 on/off 대조를 반대 순서로 반복. cold는 8회 폐쇄형이므로 warm과 합산하지 않음 |
| `final-mixed` | warm / distributed | 전체 관측으로 k6·구간 HTTP/커밋·SQL/offset과 eventId 연결 대조 |
| `create-hot`, `create-distributed` | off / hot 또는 distributed | 전체 관측으로 생성 부하의 락·DB commit·Outbox 증거 대조 |
| `smoke` 또는 `lifecycle-broker-down` | 각 전용 프로필 계약 | 기능/경보/복구를 실제 정상 측정에서 분리 |

## 증거 읽기

- `summary.json`: k6 HTTP count/RPS/p50/p95/p99, transport/timeout/drop 및 상태별 결과.
  RPS는 완료 첫 요청–마지막 요청 구간, percentile은 nearest-rank client `http_req_duration`이다.
  connection/TLS/blocked는 별도다. 작은 개인 테스트의 p99는 최댓값에 가까울 수 있다.
- `http-metrics.json`: 새 정상 scrape 두 개 사이 **동일 프로세스** count/sum·bucket 차분,
  k6 / 기대 409 / 분류된 5xx 일치와 DB 신규 예약 대 애플리케이션 commit 일치. initial missing series만
  동일 프로세스의 0부터 계산하며 재시작·불일치는 실패다. `+Inf` 표본과 count를 검증한다.
  실제 scrape 15초 경계는 k6보다 길지만, 업무 setup/control과 인증·관리 probe는 이 창에 넣지 않는다.
  Prometheus bucket 보간은 k6 표본 p99와 정확히 일치하지 않고, 대시보드의 5분 `increase`도
  같은 시각의 누적 차분과 다르다. Security·기대 거절은 `Security` 회귀와 별도로 대조한다.
- `verification.json`, `creation-reconciliation.json`, `lifecycle-broker.json`:
  독립 SQL로 예약 수, 점유 재고, 박별/합계 가격, 취소 결과, Outbox·ledger/offset을 확인한다.
  ACK, PUBLISHED commit, Consumer ledger에 중복/차이가 생길 수 있는 [정확한 경계](../observability/kafka-outbox.md)를
  함께 확인한다. `logging.json`의 연결 개수는 correlation/Event ID 계약을 증명하는 시험이며 커밋 counter가 아니다.
- `observations.jsonl`: JMX before→after CPU/GC·할당량은 drain/검증 시간도 포함한다. heap은 snapshot이며
  cgroup memory/RSS는 아니다. Docker CPU/메모리는 표본이며 peak 보장이나 collector 전용 CPU를 뜻하지 않는다.
  MySQL 누적 SELECT/검사 행은 workload, runner diagnostic, 별도 observer의 영향을 모두 받는다.
  `monitoring.json`의 DB refresh 및 scrape 시간/series 수는 별도의 표본이다.
  `measurement-logs.json`은 k6 시간대의 trimmed stdout/stderr UTF-8 크기/줄 수만 저장한다.
  raw response·로그·토큰·guest·SQL bind·개발 환경값은 PR에 넣지 않는다.

기존 [v0.5.0 정상 성능 기록](../performance/v0.5.0-final-report.md)의 16개 실행·3,020 HTTP·570 Outbox/원장과
90초 hold는 이 결과의 분모가 아니다. 이 이슈 비교에서는 신규 backend thread, TLS 수집 연결,
Prometheus와 Grafana 컨테이너 및 startup 간격이 달라진다. 소량 사례에서 차이가 작거나 반대여도
collector 순수 비용, 성능 저하 없음, 운영 용량·SLO·HA를 단정하지 않는다.

## 실행 결과

### 동일 조건의 읽기 비용 실측

2026-12-01, seed 366, 체크인 2027-01-10. 네 읽기 실행의 source는 모두 `6d16b22`이며 JAR SHA
`64e269db4a56…`, harness `37746b4f3c1e…`, fixture 지문 `3117473c968d…`와 핵심 이미지 ID가 일치했다.
순서는 warm off→on, cold on→off다. 진행 중 작업 트리 차이는 이 문서군의 변경으로, JAR/러너는 그대로였다.

| read-heavy | k6 HTTP / 서버 | k6 RPS | client p50 / p95 / p99 (ms) | 서버 bucket p99 (ms) | 마지막 scrape (samples / ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| warm off | 100 / 미수집 | 8.33 | 4.07 / 12.36 / 21.38 | 미수집 | 미수집 |
| warm on | 100 / 100 | 8.33 | 5.07 / 12.81 / 16.58 | 24.40 | 488 / 58.05 |
| cold off | 32 / 미수집 | 78.62 | 11.29 / 27.99 / 34.09 | 미수집 | 미수집 |
| cold on | 32 / 32 | 67.23 | 9.32 / 24.49 / 151.29 | 202.00 | 486 / 59.57 |

| before→after 표본 | 관찰 창 (초) | JVM CPU (초) / GC (ms) | JVM 할당 / 종료 heap (MiB) | MySQL Questions 증가 | 로그 (줄 / bytes) |
| --- | ---: | ---: | ---: | ---: | ---: |
| warm off | 24.70 | 1.75 / 20 | 119.26 / 83.42 | 639 | 0 / 0 |
| warm on | 51.46 | 2.19 / 8 | 137.25 / 86.72 | 830 | 0 / 0 |
| cold off | 9.64 | 0.89 / 0 | 42.84 / 120.76 | 352 | 0 / 0 |
| cold on | 36.72 | 1.66 / 153 | 56.25 / 93.84 | 513 | 0 / 0 |

네 실행 모두 HTTP 오류·drop·timeout·transport 및 DB 신규 예약·Outbox·원장 증가 0, 최종 lag=0이었다.
관측 on의 scrape 경계 대기로 JVM/SQL 관찰 창이 길어져 SQL 증가분 차이를 collector 쿼리의 순수
비용으로 해석할 수 없다. 마지막 MySQL 상태 SELECT refresh 표본은 warm/cold 10.21/9.57ms였다.
종료 Backend cgroup 메모리는 warm off/on 506.3/530.4MiB, cold off/on 504.1/524.0MiB였다.
on의 종료 Prometheus CPU/메모리 표본은 warm 0.24%/30.38MiB, cold 0.62%/26.77MiB였고 Grafana는
1.13%/266.7MiB, 1.47%/256MiB였다. 이 수치는 해당 collector 전용 thread의 CPU가 아니다.
cold의 RPS는 8회 닫힌 일괄 요청의 완료 구간이며 warm의 지속 제공률과 비교할 수 없다. cold p99 변동을
숨기거나 관측으로 인한 변화라고 단정하지 않는다. 같은 프로필에서도 한 모드당 한 번만 실행했으므로
반복 분산과 순수 비용 확정에는 더 많은 짝지은 실행이 필요하다.

### 전체 관측의 혼합·동시 예약 대조

동일 JAR·harness/날짜·seed로 세 프로필을 새 DB에서 실행했다. 실행 중 추가된 commit에는 문서만
포함됐다. hot/distributed의 시드 지문은 위 read와 같고, mixed는 전용 일별 가격/취소 정책을
넣는 lifecycle fixture이므로 별도 지문(`44b64b8dbad6…`)을 가진다.

| 프로필 | k6 = 서버 HTTP | DB = 지표 생성 commit | 신규 Outbox = 원장 | 종료 scrape (samples / ms) | k6 구간 로그 (줄 / bytes) |
| --- | ---: | ---: | ---: | ---: | ---: |
| final-mixed / warm / distributed | 345 | 20 | 40 | 536 / 54.39 | 165 / 42,082 |
| create-hot / off / hot | 49 | 49 | 49 | 440 / 55.97 | 245 / 68,220 |
| create-distributed / off / distributed | 48 | 48 | 48 | 440 / 58.17 | 240 / 66,818 |

HTTP 측정 창에는 세 실행 모두 5xx·기대 409·drop·timeout·transport가 없었다. 409와 Security의
실제 분류는 통합 테스트 및 mixed의 **측정 밖** 상태/소유권 control에서 별도로 확인했다.
mixed 신규 20건 중 10건씩 일정 변경/취소가 있었으므로 Event는 40건이다. 시드 4건 포함
ACK/PUBLISHED/원장 누적은 mixed 44, hot 53, distributed 52로 SQL과 각각 일치했다.
세 실행에서 SQL 재고·가격·상태 불변식 검증, pending 0/세 파티션 lag 0이 통과했다.

mixed에는 종료 후까지 포함한 로그 대조에서 eventId 40/40이 HTTP correlation이 있는 Outbox
커밋 로그와 HTTP correlation이 없는 Publisher ACK/Consumer 처리에 연결됐다. 브로커 최초
전달 순서도 정상 실행에서는 맞았지만, 복구 순서 보장은 아니다. 별도 `dashboard-check`에서
Grafana datasource를 사용한 26개 패널·12개 경보 질의와 음소거 정책이 확인됐다.
종료 scrape에서 HTTP/JVM/Hikari, 별도 MySQL과 조회 Timer, 캐시·락/commit, Kafka 기본
binding 및 Outbox/Consumer family를 확인했다. 조작하지 않은 오류·재시도 결과는
정상 측정으로 검증하지 않는다. 이 표본의 최대 536은 상한 2,000 내였으나 다른 트래픽의 예산을
증명하지 않는다.

클라이언트 p50/p95/p99는 mixed 4.68/20.67/23.78ms, hot 22.94/52.25/170.49ms,
distributed 24.03/34.96/37.19ms였다. 종료 경계에서 hot에 1회 더 들어갔으며,
작은 표본 차이를 동시성 전략이나 운영 용량의 비교 결론으로 쓰지 않는다.

### 대표 장애와 전체 테스트

- 새 monitored warm smoke의 정상 HTTP 7건 이후, Redis 중단에서 상세 fallback 4건과 Lock
  획득 실패 1건, Refresh 오류를 확인했다. Grafana 경보는 Pending→Firing, 생성 commit은 5→5였다.
  JSON correlation 오류 대조와 복구 후 fresh GET·로그인/재발급이 통과했고 SQL 예약·재고·가격·
  Outbox/원장은 동일했다. 무중단 failover 사례가 아니다.
- 실제 MySQL 중단·복구, Kafka broker-down과 순서 실패는
  [#365의 별도 실행](observability-fault-verification.md) 결과를 인계 자료로 재사용한다. 정상 7회에
  포함하지 않는다. Grafana의 scrape Pending/Firing/복구 및 No Data/Error는
  [경보 시험](../observability/runbook.md#grafana)에서 Redis 경보와 별도로 검증한다.
- Java 21 Wrapper `test --rerun` 410개 통과(실패/건너뜀 0), 이어서 `build -x test` 통과.
  Security/JSON 격리, DB 롤백·pool, Redis cache/Lock, Media 읽기·쓰기/cleanup,
  Kafka transaction·Consumer 재시도/DLT·offset 회귀가 전체 테스트에 포함됐다.
  Node 계약 테스트 51개와 고정 이미지의 PromQL fixture 6개도 통과했다. 원격 검사 링크는
  [PR #375](https://github.com/K4RF/reservation-platform/pull/375)의 Checks에서 확인한다.

## 증거 수준과 v0.7.0 인계

| 항목 | 증거 및 남은 결정 |
| --- | --- |
| 단일 브로커 복구 순서 | [#347 실패](../performance/reservation-lifecycle-kafka-http-baseline.md)와 [#365 offset/eventId 대조](observability-fault-verification.md#kafka-drain-성공-순서-검증-실패)에서 동일 예약의 최초 전달 역전을 기록했다. `lag=0`, 정상 시퀀스 및 Embedded Kafka 성공으로 해결한 것으로 처리하지 않는다. 순서 의존 후처리 전 별도 구조 검증이 필요하다. |
| 운영 보안·정식 migration | 격리 Basic·관리망을 운영 TLS/Secret/Grafana 접근 정책으로 그대로 사용하지 않는다. 운영 프로필, 회전, OAuth/CORS 및 버전 migration 검증은 [v0.7.0](https://github.com/K4RF/reservation-platform/milestone/23) 범위다. 실제 Google 왕복, 외부 알림과 운영 보안 승인은 이번 검증에 없다. |
| Idempotency·Media·백업 | Consumer 원장은 서버 예약 요청 idempotency가 아니다. DB·Media 일관 백업과 복원, 보존/공유 storage, HTTP mutation 결과 불명에 대한 중복 방지 계약은 v0.7.0에서 검증한다. |
| 배포 | v0.7.0의 공식 설명은 Redis/Kafka 장애 복구·데이터 유실·중복 검증을 포함하지만 **ordering 및 다중 broker를 명시하지 않는다**. ordering은 그 복구 범위에 인계할 후속 과제로 남기며 HA/다중 broker를 확정하지 않는다. Docker/AWS/CI-CD/HTTPS와 실제 배포·롤백은 [v1.0.0](https://github.com/K4RF/reservation-platform/milestone/11) 범위다. |

이번 작업에서 마일스톤 상태·설명, Notion, 운영 배포·외부 알림, 분산 tracing 및 자동 replay는 변경하지 않는다.
