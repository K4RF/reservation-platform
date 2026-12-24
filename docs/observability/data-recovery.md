# Redis·Kafka 영속성 및 복구 정책 (#381)

이 문서는 운영 적용 후보의 기준과 인수 절차다. 개발 Compose, 운영 프로필의 기본값이나
실제 인프라를 바꾸지 않는다. 격리 Redis `volatile`/`aof` 비교와 단일 Kafka Broker의
동일 볼륨 재시작은 HA, 백업 복원, 호스트 손실이나 강제 종료 RPO 검증을 대신하지 않는다.

## Redis: 데이터 역할로 결정

| 역할 | 채택 기준 | 데이터 유실 및 복구 |
| --- | --- | --- |
| 숙소·객실 상세 캐시 | MySQL이 원본이다. 캐시만을 위해 RDB/AOF를 켜지 않는다. | 연결 장애 중 상세는 DB fallback, 돌아온 빈 캐시는 읽기로 재생성한다. DB 부하를 본다. 오래된 캐시를 백업에서 복원하지 않는다. |
| Refresh Token | 기본 복구 정책은 유실 시 재인증이다. 장기 세션 유지가 요구되는 배포에서만 **전용 활성 세션 저장소**에 영속 볼륨+AOF `everysec`를 검토한다. 현재 단일 Redis에 영속성을 켜면 캐시·락도 함께 저장된다. | Redis 장애 중 재발급은 실패하고, 빈 저장소로 복구하면 기존 Refresh는 `401 AUTH_006`이다. 새 로그인으로 다시 발급한다. 정상 서명·만료 범위 내 기존 Access Token은 별개다. 같은 볼륨의 최신 AOF는 Refresh 및 남은 TTL을 보존할 수 있다. **과거 백업의 세션을 복원하면 로그아웃·교체가 되돌아갈 수 있으므로 세션 재인증을 선택**한다. |
| 객실 락 | 일시적 경쟁 완화 수단이다. 락만을 위해 영속화를 켜거나 백업·이전하지 않는다. | 비영속 재시작에서 락이 사라질 수 있다. AOF에서는 원래 절대 만료 시각까지만 남을 수 있고, 재시작이 소유권을 연장하거나 이전하지 않는다. Redis 통신 오류에는 `503 INVENTORY_013`, 획득 대기 초과에는 `409 INVENTORY_012`가 계약이다. |

[Redis 공식 영속성 설명](https://redis.io/docs/latest/operate/oss_and_stack/management/persistence/):
RDB는 시점 스냅샷이라 그 사이 변경을 잃을 수 있고, AOF `everysec`는 보통 손실 폭을 줄이지만
fsync 지연·디스크/볼륨 장애·AOF 재작성 비용과 디스크 여유를 고려해야 한다. 둘 다 백업이나
가용성 대책이 아니다. 영속 세션으로 전환할 때 Redis ACL·TLS·볼륨 읽기 권한·암호화·폐기 정책과
만료를 먼저 점검한다. 키/토큰 원문을 로그·작업 결과·대시보드에 남기지 않는다.

### Redis 운영 절차

1. 예약 쓰기 유입을 막고 **모든 Backend 인스턴스**에서 진행 중 트랜잭션을 drain한다. 확인되지 않은
   커밋은 예약 조회·요청 키 결과·Outbox로 확인하고 쓰기를 재전송하지 않는다. DB가 준비되지 않았으면 중단한다.
2. 복구 대상이 새 Redis인지 이전과 같은 신뢰 가능한 저장소인지 구분한다. 캐시·락에 대해 오래된
   백업을 가져오지 않는다. 잔존 락은 기존 30초 Lease 설정(변경된 경우 실제 설정)으로 만료를 확인한다.
   소유자를 추측해 삭제하거나, 연결 장애 중 DB 락으로 우회하지 않는다.
3. Backend를 재기동하고 공개 상세·소유자 읽기와 인증 재발급을 분리 확인한다. cache error/fallback,
   lock timeout/Redis 오류와 DB commit을 구분한다. fresh GET, 한 날짜의 예약 점유/재고 Version,
   예약 금액·숙박일 Snapshot, Outbox 및 원장을 대조한 뒤 쓰기 유입을 다시 연다.
   JPA Version은 경합 감지의 마지막 방어선이지 Redis 락 복구나 진행 중 작업의 fencing 증명이 아니다.

## Kafka: 저장소 유지와 저장소 유실

- 운영 후보는 Broker의 **KRaft 메타데이터와 전체 로그 디렉터리**를 내구 저장소에서 함께 보전한다.
  이벤트 Topic, DLT, `__consumer_offsets`가 포함된다. 권한 담당자는 Broker 계정과 운영자만 저장소에
  접근할 수 있게 하고, Bootstrap 주소·클러스터/Topic ID·파티션·그룹 ID·ACL을 배포 기록에 남긴다.
  앱의 상시 권한은 Source 발행/구독, 해당 Group, DLT 발행 및 필요한 조회로 한정하고,
  Topic 설정/생성, DLT 조회와 오프셋 변경은 별도 운영 권한으로 분리한다.
  [#377 운영 프로필](../architecture/production-configuration.md)은 앱의 자동 Topic 생성을 끄므로
  배포 담당자가 Source와 DLT를 선생성하고 실제 권한을 검증한다.
- **동일 볼륨 재시작:** 새 Topic 생성이나 offset reset 전에 동일한 ID, 파티션별 시작/끝 및 커밋
  offset, DLT 상태를 대조한다. Producer는 Outbox의 PENDING 선두부터 재시도한다. 후속 이벤트는
  #380의 순서를 따른다. ACK/DB 경계에서 중복은 허용하되 원장 행과 부작용은 중복되지 않아야 한다.
  반복 실패 선두는 동일 예약만 막으므로 순서를 건너뛰지 않는다.
- **볼륨 유실/빈 클러스터:** 이름·파티션 수가 같거나 lag가 0이어도 복구가 아니다. 원래 메시지,
  DLT 및 커밋 offset을 잃는다. `PUBLISHED` Outbox는 자동 재발행하지 않는다. 앱의 `earliest`는
  offset 부재 시 **남아 있는** 로그의 시작이고, 삭제된 로그를 복구하지 않는다. 자동 생성으로
  손실을 가리지 않도록 Backend를 멈추고, 승인된 Kafka 복원본이나 대체 저장소·장애 구간을 확인한다.
  DB/Outbox/원장 시점과 복원된 Topic 및 offset을 대조한다. 근거가 없으면 유실 구간 및 영향 범위를
  명시하고 가동/재처리는 별도 판단으로 남긴다. 앱이 새 클러스터를 초기화해도 유실된 DLT·이력·offset은 돌아오지 않는다.
- 로컬 단일 Broker, RF=1에서 `acks=all`은 복제나 디스크 손실 내구성을 뜻하지 않는다.
  MySQL/Media와 Kafka의 독립 복원 시점이 어긋나면, DB의 Rollback된 원장을 Kafka offset이
  이미 지나쳤거나 복원된 예전 Event가 다시 처리될 수 있다. 단순히 offset을 앞으로 밀거나
  원장을 지워서 일치시켜서는 안 된다.

### 보존과 DLT

[Kafka 4.3 Broker 설정](https://kafka.apache.org/43/generated/kafka_config.html) 기준,
이 저장소의 격리 Compose는 데이터 Topic 보존이나 Group offset 만료를 배포 정책으로 고정하지 않는다.
운영 초기 후보는 Source 최소 **7일**, DLT 최소 **14일**(검토·승인 대응 창), 빈 Group offset 최소 **14일**이다.
이는 적용값/SLA가 아니다. 가동 전 사고 탐지·복구 목표와 실제 데이터 속도로 다시 계산하고, Topic의
`retention.ms`/`retention.bytes`, Broker의 `offsets.retention.minutes`, 디스크 여유와 segment 정리 특성을
함께 확인한다. Topic/Group 삭제는 정상 만료 창과 별개다. 보존 용량과 응답 책임자가 없으면 기간을 약속하지 않는다.

- `processed_reservation_events`와 Outbox는 지금 자동 정리하지 않는다. 원장 보존 하한은
  Source·DLT·승인된 재생 기간과 가장 오래된 사용 가능한 Kafka/MySQL 백업 간격을 모두 덮어야 한다.
  단순 age/상태 기준 삭제, 새 Event ID를 생성하는 재생, 무조건적인 DLT replay는 도입하지 않는다.
- DLT 사고: 보안 권한을 가진 운영자가 원본 Topic·partition·offset, Event ID, 실패 판정과 영향
  범위를 확인한다. PENDING Publisher 실패와, 재시도 후 DLT로 격리된 Consumer 실패를 나눈다.
  DLT 발행 자체가 실패하면 원본 진행을 강제하지 않는다. 복구 후 원장/부작용과 예약별 순서를 검토하기 전
  생산 그룹 offset을 수정하지 않는다. [실패/재시도 계약](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/testing/kafka-failure-scenarios.md) 참조.

## 운영 관측 및 재개 기준

Dashboard의 pending/blocked/oldest를 MySQL과, committed lag/마지막 성공 표본을 Broker와 대조한다.
`lag=0`, `up=1`, 경보 Inactive 어느 하나도 충분하지 않다. 시계열 누락·stale·No Data 및 Backend
재시작으로 카운터가 리셋된 경우를 실제 0과 구분한다. Gray failure 시 지표는 MySQL 행, 최초 전달 순서,
원장, 제한된 correlation ID 기반 JSON 로그와 함께 사용한다. 만료/복구 시간이 alert hold보다 짧으면
경보 발화가 없을 수 있다. [격리 재현과 증거 범위](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/testing/redis-kafka-recovery.md)를 본다.
