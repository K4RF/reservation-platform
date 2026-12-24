# ADR 009 — 커밋된 Outbox 선두 행으로 예약별 최초 전달 순서 보장 (#380)

## 문제와 결정

#347·#365·#366에서 DB의 생성→변경→취소 기록이 브로커 복구 뒤 변경→취소→생성으로
도착했다. Kafka의 동일 키 파티셔닝은 브로커가 **받은 순서**만 보존한다. 실패한 Outbox
행을 남긴 채 동일 예약의 다음 행을 보내서는 안 된다.

순서 키로 기존 Outbox `id` (DB auto-increment)를 사용한다. 예약 생성은 부모와 첫
Outbox 행을 같은 트랜잭션에 삽입한다. 변경·취소는 인증 소유자의 예약 행을 첫 조회에서
`PESSIMISTIC_WRITE`로 잠그고, 상태·가격·재고 검증부터 Outbox INSERT 및 커밋까지 잠금을
유지한다. 따라서 같은 예약의 다음 쓰기는 앞 쓰기가 커밋/롤백하기 전에 이벤트 ID를
할당받지 않는다. 롤백으로 생긴 ID 간격은 정상이다. 기존 재고 `@Version`, 생성 전
Room 분산 락·재시도 및 가격/정책 스냅샷은 유지한다. 예약 행 락은 변경·취소의 동시 실행을
직렬화하되, 다른 예약이 같은 재고와 경합할 때의 낙관 락을 대체하지 않는다.

## 선택·경합·전송

1. `READ_COMMITTED`의 한 **일관 읽기**에서 같은 `(aggregate_type, aggregate_id)`에
   더 낮은 PENDING ID가 없는 선두 후보만 찾는다. 이전 행이 다른 Publisher에 잠겨 있어도
   그 변경이 커밋되기 전에는 여전히 PENDING이다.
2. 후보 ID 안에서만 현재 PENDING 상태를 재검사하고 `FOR UPDATE SKIP LOCKED`로
   쥔다. 잠긴 선두를 건너뛰되 그 후속 행을 대신 가져오지 않는다. 일관 읽기와 현재 읽기를
   분리해 한 문장에서 두 가시성을 섞는 모호성을 피한다. 후보는 batch의 2배까지,
   실제 전송은 batch 한도까지다. 선택 범위가 경쟁 중이면 다음 1초 poll에서 다시 본다.
3. 선두의 계약과 행 메타데이터가 맞고 Kafka ACK를 관측한 경우에만 PUBLISHED로
   바꾼다. 후속은 그 DB 커밋이 보인 **다음 poll**부터 가능하다. 배치 실패는 같은
   예약의 다음 이벤트를 풀지 않지만, 배치의 다른 예약은 계속 시도한다.

대기 순서는 `COALESCE(last_attempt_at, created_at), id`다. 오래된 실패가 매번 첫
자리를 차지하지 않도록 마지막 시도 시각을 반영한다. V4는 가상 컬럼과 poll/선행 검사
인덱스를 추가한다. `created_at`과 event timestamp는 관측값이며 순서 키가 아니다.
따라서 같은 예약의 세 이벤트에는 최소 세 번의 poll이 필요하고, 배치 잠금은 ACK를 기다리는
동안 유지된다. Broker가 불통이면 동기 metadata 대기도 포함되므로 총 poll 시간은 ACK
대기 한도보다 길 수 있다. 실측은 작은 격리 표본이며 처리량/SLO 보장은 아니다.

## 보장 범위와 실패 처리

- 고정 Topic/Partition 수에서 **같은 예약의 최초 전달**만 순서를 보장한다. Producer의
  성공 후 DB rollback, 프로세스 종료, ACK timeout 뒤 늦은 ACK는 중복을 낳을 수 있다.
  timeout의 늦은 ACK가 DB를 변경하지 않으므로, 선두가 다시 ACK되고 커밋되기 전에는
  후속 행이 열리지 않는다. 먼저 수신된 것과 같은 Event ID의 사본은 나중 offset에
  도착할 수도 있다. Consumer의 영속 Event-ID 원장은 기존대로 중복 부작용을 막는다.
  전역 순서, exactly-once, 응답 유실의 정확한 Broker 결과, 외부 부작용 atomicity는 보장하지 않는다.
- 선두 실패는 `invalid_contract`, `ack_timeout`, `interrupted`, `send_error`만 남긴다.
  원문 payload/예외 메시지를 로그나 새 `last_error`에 쓰지 않는다. 실패 선두는 계속
  PENDING이며 poison을 건너뛰거나 자동 replay하지 않는다. 새 `blocked` gauge는
  후속 대기 행 수이지 실패 횟수가 아니다. [운영 대응](../observability/kafka-outbox.md)을 따른다.
- 별도 aggregate sequence/claim lease는 도입하지 않았다. 현재 단일 쓰기 경계에서
  예약 행 락과 기존 ID가 충분하며 DB 락은 프로세스/연결 종료 후 InnoDB가 회수한다.
  독립 writer나 외부 insert를 도입할 때는 새 순서 계약이 필요하다. Kafka key만 유지하거나,
  첫 실패 이후 전체 poll을 멈추는 방식은 각각 순서를 해결하지 못하거나 다른 예약도 막는다.

## 전환과 롤백

1. 모든 구버전 예약 writer와 Publisher를 멈춘 뒤 [스키마 절차](../erd/schema-migration.md)의
   격리 복원본에서 V4와 DB·Broker·Consumer 원장을 대조한다. 구·신 버전 혼용과 무검토
   구 Publisher drain을 피한다.
2. V4는 기존 PENDING/PUBLISHED, ID, Kafka wire schema/key, payload, 시도 횟수와
   Consumer 원장을 고치지 않는다. 오래된 PUBLISHED offset은 복구할 수 없다. PENDING이
   있으면 복원본에서 예약별 근거로 먼저 검토한다. 기존 ID 순서와 이미 발행된 prefix가
   일치한다고 확인한 backlog만 동일 계약으로 drain한다. 일치 여부가 불명확하면 발행을
   중지한 상태로 보존하고 별도 승인된 복구를 결정한다. V4가 역사 순서를 검증하는 것은 아니다.
3. 배포 후 현재 계약과 신규 lifecycle 세 건을 분리 검증한다. 바이너리 롤백이 필요하면
   구 Publisher는 꺼 둔다. 원장 수정, Kafka offset 강제 이동, predecessor를 임의
   PUBLISHED로 표시하거나 행을 삭제해 후속을 통과시키는 방식은 사용하지 않는다.

근거: [MySQL locking reads](https://dev.mysql.com/doc/refman/8.4/en/innodb-locking-reads.html),
[generated columns](https://dev.mysql.com/doc/refman/8.4/en/create-table-generated-columns.html),
[Kafka Producer config](https://kafka.apache.org/41/configuration/producer-configs/).
검증 범위는 [#380 검증 기록](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/testing/outbox-aggregate-ordering.md)에 정리했다.
