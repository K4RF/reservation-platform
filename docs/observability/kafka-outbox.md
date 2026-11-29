# Kafka·Outbox 지표 (#362)

API 성공, Kafka ACK, Outbox의 PUBLISHED 커밋, Consumer 원장 커밋, Kafka offset 커밋은 서로 다른 사건이다.
기본 1초 poll, batch 크기, ACK 대기, 재시도, DLT 및 이벤트 계약은 그대로다.

| Prometheus 지표 (timer는 seconds의 count/sum/max) | 해석 |
| --- | --- |
| `reservation_outbox_poll_seconds`, `reservation_outbox_batch_rows` | 완료 상태별 poll 시간(빈 poll 포함), 조회가 반환한 batch 크기의 count/sum/max. commit은 빈 batch나 send 실패도 포함한다. |
| `reservation_outbox_publication_total`, `reservation_outbox_send_seconds` | 행별 발행 attempt/error에는 역직렬화 실패도 포함. send timer의 ack/error는 send 호출부터 제한 시간 내 ACK 관측까지. timeout 후 실제 브로커 수신 여부는 미확정이다. |
| `reservation_outbox_record_to_ack_seconds`, `reservation_outbox_published_rows_total` | 기록 시각→관측 ACK 지연과, PUBLISHED 표시 후 실제 트랜잭션 완료(commit/rollback/unknown) 행 수. ACK 후 rollback이면 다음 poll에서 중복 발행 가능. |
| `reservation_consumer_processing_seconds`, `reservation_consumer_handler_seconds` | 전자는 프록시 호출·원장 충돌 확인을 포함한 processed/duplicate/failure; 후자는 실제 handler 호출만. handler 반환은 커밋이 아니다. |
| `reservation_consumer_ledger_total{outcome="commit"}`, `reservation_consumer_event_age_seconds` | 원장+handler 트랜잭션 afterCommit과, processed/duplicate 판정 시각에서 occurredAt을 뺀 age. processed_at은 insert 전 시각이며 commit timestamp가 아니다. wall clock 간 오차로 음수인 age는 0으로 제한한다. 실행 timer는 monotonic clock을 사용한다. |
| `reservation_consumer_retry_total`, `reservation_consumer_delivery_failure_total`, `reservation_consumer_dlt_total` | backoff에 진입한 retry(완료 횟수 아님), 최초/재전달 실패, DLT attempt/recovered/failure. DLT 실패는 recovery 성공으로 집계하지 않으며 source offset 진행을 허용하지 않는다. |

producer/consumer factory와 KafkaTemplate/listener는 Boot 자동 구성을 사용한다. producer record send,
consumer fetch manager records consumed / records lag max, Spring Kafka template/listener timer만 기본 Kafka
지표 허용 목록에 둔다. native fetch lag는 클라이언트가 fetch한 위치를 사용하므로 아직 커밋하지 않은 처리를
놓칠 수 있다. ACK 및 DB 결과는 native 전송량이나 listener 성공 횟수로 대체할 수 없다.

## Backlog, lag, 실패 시 읽는 법

- 격리 MySQL observer가 15초 간격으로 기존 상태 조회와 순차적으로 별도 연결에서 읽는다.
  status/created_at 인덱스로 PENDING만 최대 10,001행, 서버 실행 900ms, 소켓 1.5초로 제한한다.
  payload 조회와 FOR UPDATE가 없다. `reservation_outbox_pending`은 10,000 초과 시 NaN(절삭된
  10,000을 실제 count로 보이지 않음), `reservation_outbox_oldest_age_seconds`는 빈 backlog일 때만 0이다
  (막 생성된 행은 0에 가까울 수 있다). 공유 DB gauge를 replica끼리 합산하지 않는다.
- `reservation_consumer_committed_lag{partition}`은 구성된 단일 source topic/group에서 committed
  next offset을 먼저, end offset을 다음으로 조회한 차이다(원자적 스냅샷 아님). inactive group이라도
  저장된 offset은 의미가 있다. 커밋이 없는 파티션은 NaN이지 0이 아니다. group/topic DESCRIBE만
  필요한 읽기 전용 Admin 요청으로 offset을 설정하지 않는다. KafkaAdmin 접속 설정을 재사용한다.
  15초 간격, 요청당 2초 한도, 구성 파티션 최대 16(초과 시 수집하지 않음), scrape 경로 I/O 없음.
- 수집 오류·35초 초과 시 해당 값은 unknown. `reservation_outbox_last_success_timestamp_seconds`,
  `reservation_consumer_lag_last_success_timestamp_seconds`로 오래된 표본과 미수집을 구분한다.
  lag 조회 성공은 모든 파티션에 커밋이 있다는 뜻이 아니다. monitoring off에서는 수집하지 않는다.
  공유 group lag 역시 instance끼리 더하지 않는다. 반면 publication/consumer counter는 instance별
  증가량이다. history의 누적 원장 수는 backlog가 아니다.
- 가드된 [lifecycle runner](../performance/reservation-lifecycle-kafka-http-baseline.md)의
  `lifecycle-write` 및 `lifecycle-broker-down`에 `--monitoring=on`을 추가한다. 결과의
  `monitoring.json`과 `verification.json`(drain 시작→pending/lag/원장 대조 완료),
  `lifecycle-broker.json`(합성 sequence/duplicate), 장애 시 `lifecycle-outage.json`을 함께 본다.
  15초 표본이 짧은 피크를 놓칠 수 있어 5분 sampled peak와 실제 DB backlog를 구분한다.
- **drain=0은 순서 보장이 아니다.** #347에서 broker 복구 중 같은 예약의 변경/취소가 생성보다
  먼저 전송되는 경우가 확인됐다. 이번 계측은 reservation ID별 상태나 새 ledger를 만들지 않는다.
  합성 sequence 사후 대조만 수행하며 오류는 그대로 검증 실패다. #365에서 재현 증거를 사용하고
  순서 의존 handler 도입 전 구조 개선은 v0.7.0에서 다룬다. 자동 replay하지 않는다.
