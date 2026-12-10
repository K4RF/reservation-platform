# MySQL·Media 백업과 독립 복원 (#383)

백업의 기준은 **하나의 정지 구간에서 짝지은 MySQL 업무 스키마와 Media 파일**이다.
개발 Compose의 named volume이나 Kafka/Redis 단독 백업은 이 짝을 대신하지 않는다.
아래는 운영 검토 기준 및 격리 훈련 절차다. 실제 운영 백업·전송·복원 자동화는 포함하지 않는다.

## 포함 범위·보존

- MySQL: 회원·예약·숙박일 가격/취소 스냅샷·재고 Version·카탈로그·`media_file_cleanup`,
  `flyway_schema_history`, `reservation_creation_claims`, Outbox와 Consumer 원장,
  V5 카탈로그 외부 ID·체크포인트·scope와 V6 데모 준비 원장을 **같은 스키마**에 보존한다. 운영 scope 토큰은 발급하지 않는다.
  `mysql` 시스템 테이블·계정/GRANT·JWT/OAuth/DB/TLS 자격증명·다른 스키마는 제외한다.
  계정과 권한은 [운영 설정](../architecture/production-configuration.md)대로 재프로비저닝한다.
- Media: [#382 체크섬 절차](../architecture/media-storage-persistence.md)에 따라 live 파일·존재하는 cleanup 대상,
  파일별 SHA-256, DB Media fingerprint와 누락 pending/고아 판단을 보존한다. 검증되지 않은 고아를 공개하지 않는다.
- Kafka/Redis는 별도 복구 경계다. [#381 정책](../observability/data-recovery.md)을 따르고 Kafka의 cluster/topic ID,
  파티션별 log-start/end·group committed offset, DLT 범위, 비교 시각을 독립 기록한다. 같은 이름/lag 0은 일치 증거가 아니다.
  Redis Cache는 새로 채우고, 오래된 Refresh 백업을 가져오는 대신 재로그인한다. 이전 Redis 락을 복구하거나 이전하지 않는다.
- 초기 제안은 검증된 일일 짝 백업 14일 보존, 스키마/저장소 변경 직전 별도 기준점 보존이다. 실제 기간은 개인정보
  정책·데이터량·비용·백업 검증 책임자에 맞춰 승인한다. Kafka Source/DLT/offset 보존과 승인된 복원 시점 간격을 검사한다.
  언제든 재전달할 수 있는 이벤트보다 Consumer 원장을 먼저 만료시키지 않는다. 현재 자동 정리/재생 정책은 추가하지 않는다.
  Kafka 보존 창보다 오래된 DB 백업은 재조회할 수 있는 토픽 이력이 별도로 검증되지 않으면 Consumer 재개에 사용할 수 없다.
- 논리 dump라도 투숙객 정보·권한·계정 정보와 이벤트 내용이 포함되므로 민감 자료다. 저장·전송 암호화, 별도 키 관리,
  쓰기 권한과 복호화·복원 권한 분리, 접근 감사 및 만료 후 승인된 삭제가 필요하다. 문서/로그/PR에는 원문을 올리지 않는다.
  체크섬은 손상 탐지이지 인증이 아니다. manifest는 접근 통제된 변경 불가 저장소나 신뢰된 서명과 함께 관리한다.

## 확보·중단 기준

1. 쓰기 유입(관리 API와 DB 직통 writer 포함)을 막고 in-flight를 drain한다. 캡처 시점 전에 Outbox ACK·DB 커밋,
   Consumer 원장·committed offset, DLT/불명확 결과를 대조한다. drain 실패·만료 offset·범위 불명은 오류/보류로 기록한다.
   모든 Backend, Publisher, Consumer, Media scheduler/수동 cleanup과 DDL을 멈추고 DB·파일·Kafka 비교 시각을 기록한다.
2. 소유권과 정확한 DB/볼륨을 확인하고 InnoDB 스키마 논리 dump와 Media manifest를 같은 정지 구간에 확보한다.
   [MySQL 8.4 `mysqldump`](https://dev.mysql.com/doc/refman/8.4/en/mysqldump.html)의 `--single-transaction`은
   InnoDB 일관 읽기이며 파일·Kafka·DDL과 원자적이지 않다. 이 훈련은 `--skip-add-drop-table --set-gtid-purged=OFF
   --no-tablespaces --skip-triggers`를 사용한다. 업무 스키마 한 개의 논리 복원이며 binlog/PITR나 다른 서버 객체는 범위 밖이다.
3. 캡처 ID/UTC 시각, 스키마 버전·이미지/도구 버전, MySQL·Media 원본 식별자, SQL/Media manifest SHA-256,
   암호화 키 식별자, offset 범위, 검증 결과/책임자와 함께 짝으로 등록한다. 실패한 캡처를 기존 정상 짝 위에 덮어쓰지 않는다.

## 복원·재개

1. 운영/개발 원본과 **별도 서버·프로젝트 및 새 볼륨, 빈 DB**에 복원한다. 승인된 backup ID·비밀번호 전달 경로·신뢰된 manifest를
   먼저 확인하고, 복호화/해시 실패면 SQL 실행 전에 멈춘다. dump의 SQL은 신뢰된 백업만 허용하며 `--force`, 기존 DB 덮기,
   빈 것으로 초기화해 재시도하지 않는다. 실패한 새 대상은 격리하고 원인이 해결된 별도 빈 대상으로 재검증한다.
2. 복원 후 관리형 스키마의 `inspect`로 복원 시점 구조/이력 checksum을 검사하고 `schema-managed` (`ddl-auto=validate`)로 시작한다.
   앱 자동 DDL, schema repair, 이력 초기화는 복원이 아니다. Media inventory와 파일별 해시를 확인한 뒤 읽기 경로만 연다.
   쓰기 유입·Kafka 연결/발행·소비·Media 정리·요청 키 배치 삭제는 검증이 끝나기 전 열지 않는다.
3. 예약 소유자 GET, 박별 가격합·취소 fee/refund, 일별 재고 점유, 카탈로그·Media ID/URL/bytes·ADMIN ETag,
   cleanup intent와 Outbox/원장/flyway 행을 비교한다. 검증된 동일 Redis가 아니라면 기존 Refresh 대신 새 로그인한다.
   복원에 포함된 미만료 요청 키는 기존 결과를 보호하지만, 복원 시점 뒤 키나 만료 키에 대한 `404`는 쓰기 실패 증거가 아니다.
   예약/업무 기록을 확인하고 자동 재제출하지 않는다. 만료를 연장하거나 DB에 키를 유추해 추가하지 않는다.
4. 오프셋/이벤트·DLT 범위와 DB 시점이 합의되고 loss/duplicate 위험의 담당자 승인이 있어야 재개한다. 승인 전엔
   Publisher와 Consumer 모두 차단한다. 재개 창에서는 먼저 관측과 Kafka 연결을 확인하고 Consumer의 일치 및
   PENDING 선두별 ACK·commit/durable ledger를 관측한 뒤 Publisher와 쓰기 유입을 단계적으로 연다.
   Media 정리는 mount identity와 DB/bytes 짝을 다시 확인한 뒤 연다. 순서를 건너뛰거나 강제 offset reset하지 않는다.

### Kafka 오프셋이 맞지 않을 때

[Kafka Consumer의 committed position](https://kafka.apache.org/43/javadoc/org/apache/kafka/clients/consumer/KafkaConsumer.html)은
재개 시 읽을 **다음** 위치다. 동일 토픽의 보존된 레코드 ID와 DB 원장을 비교한다.

| 대조 | 위험과 대응 |
| --- | --- |
| 오프셋이 복원 원장보다 앞섬 | 이미 지나친 레코드 중 원장에 없는 이벤트의 효과가 누락될 수 있다. 예전 DB가 잃은 예약/취소를 이벤트만으로 복원할 수 없다. 올바른 DB/Media 짝이나 승인된 재구축/개별 보정 근거를 찾는다. |
| 오프셋이 복원 원장보다 뒤처짐 | 다시 읽을 범위 중 원장에 있는 ID는 동일 ID에 한해 트랜잭션 내 중복 억제 대상이다. 외부 부작용·유실된 원장·DLT까지 안전하다는 뜻은 아니다. 원장/이벤트/동순서가 입증될 때만 운영자가 별도 진행을 승인한다. |
| 토픽 재생성, log-start 증가, 미기록 offset, 보존 범위 불명 | 대조 불가. 자동 `earliest`/리셋·DLT 재생으로 처리하지 않는다. `PUBLISHED` Outbox도 자동 재발행하지 않는다. |

초기 목표 후보는 일일 백업 기준 **RPO 24시간, RTO 4시간**이다. 최근 검증된 설치본·DS/OS 권한과
Kafka 보존 창이 있고, 암호화 해제·다운로드·업무 검증·승인까지 그 시간 안에 가능할 때만 의미가 있다.
실제 용량·운영 복원·네트워크·PITR는 측정하지 않았으며 SLA/손실 보장이 아니다.

## 재현

Backend Gradle Wrapper로 `bootJar`를 만들고 저장소 루트에서 `node scripts/integration/run.mjs --backup-restore`를
실행한다. 기존 내부 테스트 포트는 여유가 있어야 한다. 로컬 Docker에서 새 프로젝트 3개(원본, early, late)를
순차 사용한다. 재현용 논리 DB 이름은 Media 지문의 구성 요소라 동일하지만 서버 컨테이너·볼륨·자격증명은 별개다.
성공 시 이 실행의 합성 SQL·파일·컨테이너를 제거한다. 실패하면 출력된 이름과 `.local` 경로만 검사/정리하고 범용 prune은 하지 않는다.

### 2026-12-06 격리 실측

| 백업 시점 | 복원 판정 | 캡처 / 새 프로젝트 생성부터 검증 종료 |
| --- | --- | --- |
| 예약 생성 이후 (early) | `CONFIRMED`, 저장 금액 28,000, 일별 예약수 `4/4/0`, PUBLISHED/원장 각 4건. 더 최신 Kafka 오프셋은 원장에 없는 2건을 지나친다. | 5.379초 / 31.781초 |
| 일정 변경·취소 이후 (late) | `CANCELLED`, 저장 금액 24,000, 수수료 7,200·예상 환불 16,800, 일별 예약수 `3/3/0`, PUBLISHED/원장 각 6건. 더 이전 오프셋에서는 이미 원장에 있는 2건이 재전달 후보다. | 4.691초 / 29.165초 |

원본 준비부터 두 복원 확인까지 139.0초(정리 제외). 각 복원본의 `MANAGED_V4` 및 논리 dump SHA-256, Media SHA-256·ID/URL·ADMIN ETag,
복원 요청 키의 동일 기존 예약 `200`과 만료 후 GET `404`(재제출 없음)를 대조했다. Redis는 인증을 다시 받고 조회로 캐시를 채웠다.
late는 교체의 이전 파일과 cleanup intent를 유지했다. 잘린 SQL은 import 전, 누락한 참조 파일은 앱 시작 전에 거부했다.

실제 Kafka Source/DLT의 토픽 ID를 두 시점에 보존·대조했고, DLT는 두 시점 모두 비어 있었다. 실제 Source의 같은 예약
`CREATED → CHANGED → CANCELLED`를 DB ID/offset과 대조했다. offset/원장 교차 비교는 읽기 전용이며 복원본으로 메시지를
전송하거나 group을 리셋하지 않았다. 실제 중복 전달·원장 유지와 Publish ACK/롤백은 별도의 `ReservationOutboxOrderingMySqlTest`
회귀 검증이다. 실제 운영에서 토픽 유실·PITR·백업 전송·암호화 제품 및 side effect 재수행까지 입증한 결과가 아니다.
