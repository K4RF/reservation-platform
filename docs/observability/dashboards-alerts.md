# Grafana 운영 대시보드와 경보 (#364)

격리 runner의 `--monitoring=on`에서 데이터소스 `reservation-prometheus`, 폴더
**Reservation operations**, 대시보드 `reservation-operations` 및 평가 그룹 `reservation-ops`를
자동으로 구성한다. 관리 포트를 새로 열지 않는다. 검사·실행은 [Runbook](runbook.md#grafana) 참조.
Grafana 관리형 경보만 평가하며 별도의 Prometheus Alertmanager는 없다. 전 시각 mute 정책, 발송할 수 없는
`.invalid` 주소와 Compose의 SMTP off가 적용된다. 상태를 확인할 수 있지만 외부 알림 전송은 구성·검증하지 않았다.

## 패널 해석

패널별 이름·정확한 PromQL·단위·legend·설명과 rule 정의는
[`operations.mjs`](../../infra/observability/operations.mjs)에 함께 있다. 파일 provisioning 산출물은
`node infra/observability/render-operations.mjs`로 다시 생성하고 `--check`로 일치 여부를 확인한다.
출처·전체 Meter 차원은 [지표 카탈로그](metrics-catalog.md)를 기준으로 한다.

| 화면 | 읽는 순서 |
| --- | --- |
| Availability and HTTP | target up → scrape 지연 → RPS·표본 → 기대 409·5xx → p50/p95/p99. HTTP 5xx 비율은 5분 전체 요청이 0이면 N/A. 정상 scrape에서 무트래픽이면 요청 수는 0. |
| JVM and database | JVM heap·thread·GC·CPU와 Hikari pool별 active/max·pending·timeouts를 각각 비교. MySQL 연결/락은 공유 서버 snapshot이며 repository Timer는 SQL 실행 시간과 다르다. |
| Redis and reservation creation | cache hit/(hit+miss)와 fallback을 분리한다. Lock wait histogram, Redis 실패, contention, retry 결과를 확인하고 생성 HTTP 201과 DB commit을 대조한다. |
| Kafka and Transactional Outbox | 현재 pending·가장 오래된 pending과 collector 마지막 성공을 먼저 확인한 뒤 파티션별 committed lag·ACK/DB commit/원장·DLT 순으로 본다. 누적 원장 건수는 backlog가 아니다. |

현재 scrape가 실패한 target은 이전 5분 데이터가 있어도 집계에서 제외한다. 이때 남은 target이 있으면
부분 집계이며 scrape 패널이 먼저다(격리 runner는 서버 하나만 허용). `rate`/`increase`를 instance별로
계산한 다음 합산해 리셋을 처리한다. `increase`는 경계 보간으로 소수가 될 수 있다.
Classic bucket은 `le`별 rate를 합친 뒤 quantile을 계산하고 +Inf 표본 20개 미만이면 N/A다.
버킷이 꺼진 경우 평균이나 인스턴스 p99로 대체하지 않는다. 공식 [PromQL 함수 문서](https://prometheus.io/docs/prometheus/latest/querying/functions/)를 참고한다.
공유 MySQL/Outbox gauge는 replica별로 더하지 않고 유효값의 max를 본다. Kafka lag도 파티션별 max만
보며 커밋 없는 파티션은 비어 있다. 둘 다 HA 집계 규약이 아니다. 조회 시계열이 없거나 NaN이면 끊긴
시계열로 표시한다. Off(실행 옵션/배포 설정), 실패(타깃 up/수집 시각), 정상 0을 함께 보고 구분하며
시계열만으로 의도적인 off인지 판단하지 않는다. Grafana가 HTTP 재전송이나 Kafka replay를 수행하지 않는다.

## 실험 경보

15초마다 scrape하고 10초마다 평가한다(고정 Grafana 이미지의 scheduler 간격). 5분 조건은 reset-aware `increase`와 snapshot에서 계산한 0/1 신호이며 조건을
지속한 시간(`for`)을 별도로 요구한다. 아래 수치는 [#365 장애 비교](https://github.com/K4RF/reservation-platform/issues/365)
진입용 실험값이며 운영 SLO·처리량 한계가 아니다.

| Rule ID (`rp-` prefix) | trigger / for | 근거와 확인 |
| --- | --- | --- |
| scrape | up=0 또는 target 부재 / 30초 | 15초 scrape 두 번 분량. [Scrape](runbook.md#scrape) |
| scrape-budget | scrape >2초 / 1분 | 3초 timeout 이전 여유 1초. [Scrape](runbook.md#scrape) |
| mysql-stale, event-stale | collector 시각 없음 또는 age >35초, target up / 45초 | 각 collector의 freshness 예산과 격리 overlay의 기대 수집 범위. [Collectors](runbook.md#collectors) |
| 5xx, latency | 5xx >5% 또는 p95 >1초 / 1분 | 5분 20요청 최소; latency는 bucket 표본 20개도 필요. 소표본·예상 409에 의한 오탐 억제. [HTTP](runbook.md#http) |
| pool, pool-timeout | 같은 pool active/max >90%, pending >0 / 1분; 5분 ≥1 timeout / 30초 | busy만으로 포화로 판정하지 않는다. timeout은 개별 사용자 영향 가능. [DB](runbook.md#db) |
| cache-lock | 5분 cache errors 및 Redis lock 실패 합 ≥3 / 30초 | 단발성 실패와 반복 실패를 구분. wait timeout만으로 Redis 장애로 판정하지 않는다. [Redis](runbook.md#redis) |
| old-pending | oldest >60초 / 30초 | 격리 drain 검증 50초를 넘긴 backlog에 대응. [Kafka](runbook.md#kafka) |
| committed-lag | 관측 파티션 lag ≥10 / 1분 | 순간 polling 배치와 지속 backlog 구분. 파티션 미관측은 정상 0으로 대체하지 않는다. [Kafka](runbook.md#kafka) |
| dlt | 5분 recovery 또는 recovery failure ≥1 / 30초 | 삽입/복구 실패 모두 조사하되 replay하지 않는다. [Kafka](runbook.md#kafka) |

5xx·latency는 확인된 저트래픽에서 정상이지만, 스크레이프 실패와 충분한 요청이 있는데 histogram이
없을 때(latency)는 No Data다. cache/lock의 부재 카운터는 건강한 target에서 장애 신호만 0으로 취급하고
기능 상태 판단에 쓰지 않는다. collector 미수집 경보는 해당 collector를 켜는 격리 overlay 전용이다.
각 rule은 Grafana의 **No Data**와 **Error** 정책을 유지한다. 질의가 비어 있는 경우와 질의 실행
실패는 구분되며 정상이나 직전 상태를 강제로 사용하지 않는다. datasource 전역 장애 시 여러 규칙이
함께 상태를 알릴 수 있으므로 먼저 scrape와 datasource 상태를 본다.
[Grafana 상태 문서](https://grafana.com/docs/grafana/latest/alerting/fundamentals/alert-rule-evaluation/nodata-and-error-states/).

**검출 한계:** lag=0은 순서가 맞았다는 증거가 아니며, 불확실한 HTTP 응답은 DB 롤백을 뜻하지
않는다. [격리 lifecycle 검증](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/performance/reservation-lifecycle-kafka-http-baseline.md)의
sequence/offset과 [요청/eventId 로그](request-logging.md)를 따로 대조한다.
