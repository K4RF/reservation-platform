# 관측 지표 카탈로그 (#358–#366)

## 현재 수집

아래는 Micrometer 이름과 Prometheus의 대표 노출 이름이다. 해당 바인더 또는 트래픽이 있어야 시계열이
생성된다. 스크레이프 자체의 세 지표는 백엔드가 아니라 Prometheus가 생성한다.

| Micrometer / 출처 | Prometheus 예 | 유형 / 단위 | 제한된 차원 |
| --- | --- | --- | --- |
| `http.server.requests` | `http_server_requests_seconds_count`, `_sum`, `_max`, `_bucket` | Timer: 요청 수·초·누적 bucket | method, uri, status, outcome, error_code. [#359 계약](http-jvm-metrics.md)에서 관리 트래픽 제외, label 예산과 계산식을 정의한다. |
| `jvm.*` | `jvm_memory_used_bytes`, `jvm_threads_live_threads`, `jvm_gc_pause_seconds_count` | Gauge/Timer: bytes·threads·초 | 바인더가 정한 메모리 풀/영역·GC 분류 |
| `process.*`, `system.*`, `application.*` | `process_uptime_seconds`, `process_start_time_seconds`, `process_cpu_usage`, `system_cpu_usage`, `application_ready_time_seconds` | Gauge/시작 시간: 초, 0–1 비율 | 바인더의 고정값 |
| `hikaricp.*`, `jdbc.connections.*` | `hikaricp_connections_active`, `hikaricp_connections_pending`, `jdbc_connections_max` | Gauge: connection/대기 수. Timer는 초 | 설정된 pool 또는 datasource 이름 |
| `reservation.mysql.*`, `reservation.db.read` | [MySQL/Pool 계약](mysql-hikari.md) | 서버 snapshot gauge, repository Timer 초 | 서버 label 없음. Timer: 3 operation × 2 outcome |
| `reservation.cache.*`, `reservation.creation.*` | [캐시·락·재시도 계약](cache-lock-metrics.md) | 응답 캐시/생성 Counter, Timer 초 | 두 cache, 허용된 outcome/operation/source만 |
| `reservation.outbox.*` | `reservation_outbox_pending`, `reservation_outbox_oldest_age_seconds`, `reservation_outbox_send_seconds_count`, `reservation_outbox_published_rows_total` | DB 공유 Gauge(건/초)와 instance별 ACK Timer·트랜잭션 outcome Counter(행) | Gauge에 추가 라벨 없음, 발행·커밋에는 유한 outcome만 |
| `reservation.consumer.*` | `reservation_consumer_committed_lag`, `reservation_consumer_processing_seconds_count`, `reservation_consumer_ledger_total`, `reservation_consumer_dlt_total` | 그룹/Partition Gauge(레코드), instance별 처리 Timer(초)·원장/재시도/DLT Counter(건) | partition 0–15 또는 유한 outcome. 그룹과 topic은 collector 설정이며 ID는 태그 금지 |
| Boot/Spring Kafka/Kafka client | `spring_kafka_template_seconds_count`, `spring_kafka_listener_seconds_count`, `kafka_producer_record_send_total`, `kafka_consumer_fetch_manager_records_consumed_total`, `kafka_consumer_fetch_manager_records_lag_max` | 기본 Template/Listener Timer, client Counter/Gauge. fetch lag와 committed lag는 다름 | 기존 Bean/client/topic 차원 일부, Spring Kafka의 exception/error 제거. 전송량을 DB 커밋으로 사용하지 않음 |
| Prometheus scrape | `up`, `scrape_duration_seconds`, `scrape_samples_scraped` | Gauge: 0/1·초·sample 수 | `job=reservation`, `instance=backend:9091` |

HTTP mean은 같은 범위의 `rate(_sum[...]) / rate(_count[...])`에서 계산한다. `_max`는 시계열의
percentile이 아니다. DB와 JVM의 기본 meters를 추가 업무 기능/쿼리 성능 검증으로 취급하지 않는다.

## 적용 규칙과 확인 지점

- 코드에는 소문자 점 구분 이름(예: `reservation.<domain>.<operation>`)을 쓰고 catalog에 실제
  노출 이름, source, unit, 집계 시점, label 집합, off/failure 의미를 함께 기록한다.
  Counter는 누적값과 구간 `rate`/ `increase`를 구분한다(Grafana/PromQL에서 reset 고려).
  Gauge는 현재 값, Timer는 초 단위 count/sum/bucket이다. 비율은 0–1, 크기는 bytes를 기본으로 한다.
- label은 검토한 route template, error code, cache name, operation, outcome처럼 유한한 값만
  허용한다. 최대 64개 route template, custom meter당 label 차원 최대 4개/개별 enum 최대 16개,
  조합 상한 64개를 시작 예산으로 제안한다. ID, Correlation ID, raw URL, 검색어, Redis key,
  SQL/바인딩, 예외 메시지, token·개인정보는 금지한다. 예산 초과를 고-cardinality 값으로 대체하지 않는다.
- 범용 histogram은 꺼져 있다. #359 HTTP 및 #361 락 wait/hold에만 고정 경계를 사용하고, HTTP
  비교의 `--http-metrics=base`는 HTTP bucket만 제외한다. `(경계 수 + Inf/count/sum/max) × 라벨 조합`과
  다른 시계열의 여유를 계산한다. target당 상한은 2,000 samples이며 client percentile은 기본 미설정이다.
- disabled는 의도적으로 수집하지 않음, unavailable은 데이터가 없거나 요청/대상 장애, stale은 마지막 성공이
  허용 시간 밖인 상태다. 모두 정상 0과 다르다. 관측 명령은 35초 안의 마지막 성공만 인정한다.
  이후 외부 polling gauge는 bounded 백그라운드 refresh, request timeout, 마지막 성공과 freshness를 별도로 기록한다.
- 계측은 HTTP 응답, DB commit, Kafka ACK, Consumer ledger commit을 같은 성공으로 합치지 않는다.
  수집이 실패해도 기존 Lock/Transaction/Retry 경계, 예외와 interrupt, 쓰기 여부는 바꾸지 않는다.

| 가족 | 수집 위치·비용·조회 예 |
| --- | --- |
| HTTP/JVM/Pool | `ApiRequestObservationConvention`, `ApiRequestMeterHandler`, Boot binders. `sum(rate(http_server_requests_seconds_count{job="reservation"}[5m]))`와 같은 timer의 bucket을 비교한다. 관리 HTTP 제외. |
| MySQL/조회 | `MysqlStatusCollector`, `DbReadMetrics`. 15초 worker에서 두 bounded SQL을 별도 연결로 순차 조회한다. `reservation_mysql_collector_up` 및 last-success 확인 뒤 서버 공유 gauge는 합산하지 않는다. |
| Redis/예약 | `OperationalMeters`, 관측 cache writer·락/트랜잭션 경계. 추가 Redis 명령 없음. `sum(increase(reservation_creation_commit_total{job="reservation"}[5m]))`와 HTTP 결과를 따로 읽는다. 일부 경보 입력만 startup에 0으로 등록하며 cache off는 등록하지 않는다. |
| Outbox/Consumer | `EventMeters`, `CommittedLagCollector`. 15초에 group offset/end offset을 조회하며 scrape I/O 없음. `max by (partition) (reservation_consumer_committed_lag{job="reservation"})`; No Data는 0이 아니고 max가 순서를 증명하지 않는다. |

각 계약 문서에 실제 단위·라벨·freshness·timeout을 적었다. [패널/경보 카탈로그](dashboards-alerts.md)의
PromQL은 이 값의 사용 예이며, 구간 `increase`는 보간값이어서 #366의 정확한 두 scrape 차분과 다르다.

| 이슈 | 소유 범위 |
| --- | --- |
| #359 | [HTTP와 JVM 상세 정의, latency 및 오류 분류](http-jvm-metrics.md) |
| #360 | [MySQL/HikariCP 병목과 풀 지표](mysql-hikari.md) |
| #361 | [Redis cache 및 예약 동시성·lock 지표](cache-lock-metrics.md) |
| #362 | [Kafka/Outbox 지표, 처리 경계와 순서 검증 한계](kafka-outbox.md) |
| #363 | [구조화 로그·Correlation ID와 이벤트 연결 경계](request-logging.md) (metric label로 사용하지 않음) |
| #364 | [Grafana 패널·경보 PromQL·미수집/정상 0·실험 임계값](dashboards-alerts.md) |
| #365–#366 | [장애 증거](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/testing/observability-fault-verification.md) · [통합 검증](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/testing/observability-regression.md) |
