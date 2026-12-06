# #380 예약별 Outbox 순서 검증

이 기록은 [ADR 009](../adr/009-outbox-aggregate-ordering.md)의 격리 검증이다.
구버전에서 역전됐던 offset이나 실제 운영 데이터를 수정하지 않았다.

## 결정적 회귀

- `ReservationOutboxOrderingMySqlTest`: MySQL의 두 Publisher 트랜잭션과 Embedded Kafka를
  함께 사용한다. 선두 ACK가 지연되는 동안 후속은 시도하지 않고 별도 예약은 발행한다.
  ACK timeout 뒤 늦은 ACK가 와도 DB는 PENDING이며, 다음 poll이 다시 ACK해야 한다.
- Broker ACK 후 DB rollback은 테스트 트랜잭션으로 강제한다. 새 Publisher 인스턴스와
  새 Kafka Producer 클라이언트가 같은 DB에서 재개할 때 중복과 최초 offset 순서를
  따로 확인한다. Consumer 영속 원장은 세 이벤트에 하나씩만 저장된다.
  이는 Producer/Publisher 교체 검증이며 JVM 재시작과 같다고 주장하지 않는다.
- poison payload는 `invalid_contract`로 남고 같은 예약의 후속 attempt가 0임을 확인한다.
  별도 예약의 발행은 계속된다. 변경 트랜잭션이 잠근 예약의 취소는 기다린 뒤 새 기간·가격을
  읽는다. Outbox ID 순서와 취소 후 재고 반환을 DB에서 대조한다.
- V3→V4는 기존 PENDING/PUBLISHED의 저장값을 유지하며 새 poll 시각은 가상으로 계산한다.
  신규 DB·기존 baseline·drift 및 DML 전용 앱 validate도 계속 검증한다.

## 실 Broker: 정상·중단을 별도 run으로 검증

빌드한 Boot JAR를 저장소 루트의 [manifest 검증 runner](../../load-test/README.md)에 사용한다.
각 프로필은 별도 run이며 시험 실패 시 HTTP 쓰기를 재전송하지 않는다.

```powershell
$stay = (Get-Date).AddDays(35).ToString('yyyy-MM-dd')
node load-test/run.mjs prepare --confirm=isolated --seed=380 "--stay=$stay" --profile=lifecycle-broker-down --cache=off --monitoring=on
node load-test/run.mjs run <run-id> --confirm=<run-id>
node load-test/run.mjs cleanup <run-id> --confirm=<run-id>
```

정상 비교는 `--profile=lifecycle-write`를 사용한다. HTTP 내역과 DB 예약·재고·가격,
Outbox ID와 Event ID, 실제 Kafka key/partition/offset, 원장과 lag를 대조한다.
중단 중 모니터링이 켜졌다면 pending 3·blocked 2를 확인한다. 복구 뒤 중복은 Event ID로
세고, 첫 offset만 순서를 비교한다. 기존 oldest-pending·lag 경보는 그대로 유지하며
짧은 중단에서 발화하지 않아도 정상이다. 라이브 HA, 운영 처리량·SLO를 증명하지 않는다.

### 실측: Broker 중단·재기동

MySQL 8.4·Kafka 4.3.1의 전용 스택에서 HTTP 생성·변경·취소 3건이 완료됐다.
중단 중 DB와 Prometheus에서 PENDING 3·blocked 2를 확인했다. 일치 표본의 oldest age는
12.38초, 오류 시도는 2건이었다. 복구 뒤 원장 및 offset drain 대조는 2.634초,
pending과 세 파티션 lag는 0, DLT 증가도 0이었다.

| DB Outbox ID | 합성 key | Kafka 최초 partition/offset | 이벤트 |
| --- | --- | --- | --- |
| 5 | 5 | 0/1 | CREATED |
| 6 | 5 | 0/5 | CHANGED |
| 7 | 5 | 0/6 | CANCELLED |

0/2~0/4는 같은 CREATED Event ID의 추가 사본 3건이었다. 최초 전달이 보존되고
Consumer 원장은 이벤트별 1건이었다. 비어 있지 않은 poll의 커밋 6회와 p95 5,016ms는
중단 중 send/metadata 대기를 포함한다. ACK 관측 p95 1,843ms는 성공 3건의 작은
표본이며 운영 latency 비교에 쓰지 않는다.

### 실측: 정상 lifecycle

별도 정상 스택에서 예약 45건의 HTTP 135건/Outbox 135건을 대조했다. 전송 오류와 누락
반복은 0, 최초 전달 불일치·의도적 재전달 전 중복·DLT 증가도 0이었다. 검증용 동일 Event ID를
한 번 재전달한 뒤에도 DB 원장은 그대로였다. backlog·offset 대조의 drain은 2.510초였다.
비어 있지 않은 poll은 25회, poll 커밋 p95는 200.526ms, 관측 ACK p95는 53.698ms였다.
다른 테스트와 겹친 첫 정상 run에서 반복 1건이 누락돼 실패 처리했고, 그 요청을
재전송하지 않고 새 격리 run에서 위 결과를 얻었다.
