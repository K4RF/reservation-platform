# MySQL 스키마 버전 관리 (#376)

기준: MySQL 8.4 / Java 21 / Spring Boot 4.0.10 BOM의 Flyway Core·MySQL 모듈 11.14.1.
Spring 애플리케이션은 Flyway를 자동 실행하지 않는다. 기존 개발 기본값은 `ddl-auto=update`로
남기며, 관리형 환경에서는 사전에 별도 migration 계정으로 작업한 뒤 앱을 `schema-managed`
프로필과 **DML 전용 계정**으로 시작한다. 그 프로필의 Hibernate 동작은 `validate`다.
운영 프로필·권한/비밀 주입의 최종 배포 정책은 #377 이후 범위다.

## 지원하는 시작 상태

| `inspect` 결과 | 다음 행동 | 데이터 변화 |
| --- | --- | --- |
| `EMPTY` | `migrate` → V1~V6 | 비어 있는 사전 생성 스키마에 업무 테이블과 이력 생성 |
| `UNMANAGED_V1`~`UNMANAGED_V5` | 해당 번호의 `baseline-N` → `migrate` | 정확히 일치한 기준선 이후의 SQL만 적용 |
| `UNMANAGED_V6` | `baseline-6` → 확인 | 일치 시 6 기록. 기존 DDL 재실행 없음 |
| `MANAGED_V1`~`MANAGED_V5` | `migrate` | 이력과 현재 구조를 검증한 뒤 남은 버전을 적용 |
| `MANAGED_V6` | `migrate` 또는 `inspect` | 구조와 적용된 버전 SQL의 checksum 확인. 적용할 SQL 없음 |
| 불일치·실패 이력 | **중단** | 자동 baseline/repair/clear 없음 |

V1은 현 엔티티를 실제 MySQL 8.4에서 만든 구조에서 #328 객실 메타데이터 4열과 해당 CHECK만
뺀 18개 업무 테이블이다. V2는 [#328 SQL](mysql-room-metadata-upgrade.sql)을
버전 migration으로 고정했다. V3은 [예약 요청 키 원장](../api/reservation-creation-idempotency.md)을 추가하며
기존 예약을 backfill하지 않는다. V4는 Outbox 선행 검사·poll 인덱스와 가상 컬럼만 추가한다.
기존 PENDING/PUBLISHED를 보존하며, [전환 점검](../adr/009-outbox-aggregate-ordering.md#전환과-롤백) 없이
구·신 Publisher를 혼용하지 않는다. 오래된 실제 DB가 반드시 V1이라는 뜻이 아니다.
V5는 [카탈로그 가져오기](../operations/catalog-import.md)의 외부 ID 매핑, 실행 체크포인트,
격리 scope 확인용 빈 테이블을 추가한다. 기존 숙소·객실·예약을 수정하거나 자동 매핑하지 않는다.
V6은 [카탈로그 데모 준비](../operations/catalog-demo.md)의 계획·데이터셋 출처 원장만 추가한다.
마이그레이션 중 요금·재고·정책 데이터는 추가하지 않는다.
예를 들어 Hibernate `update`만 적용해 CHECK가 없는 DB, 컬럼만 추가된 반쪽 상태, 이전 이름의 FK,
다른 정렬 규칙/enum·인덱스·기본값은 지원하지 않는다. [과거 일회성 SQL](database-schema.md)은
차이를 해석하는 자료이며 Flyway 적용 뒤 다시 실행하는 스크립트가 아니다.

## 실행 순서 — 격리 복원본부터

1. 쓰기 중지 창을 잡고 같은 시점의 MySQL과 Media storage를 보존한다. 앱·Outbox publisher·Media
   cleanup·다른 DDL 작업을 멈춘 상태에서 **별도 복원본**을 검증한다. 동일 DB 서버의 마이그레이션
   프로그램끼리는 schema 단위 MySQL advisory lock으로 직렬화되지만, 앱·다른 관리 도구를 막지는 않는다.
   MySQL 8.4, InnoDB, schema 단일 소유(별도 뷰/trigger/routine/event 없음)를 확인한다.
2. 명시적인 대상과 작업 계정만 프로세스 환경으로 넘긴다. 기본 앱 `.env`, `DB_URL`, JDBC pool은
   쓰지 않는다. 암호는 secret 주입으로 전달하고, URL·명령 인자·문서에 자격증명을 넣지 않는다.
   서버 인증이 필요한 환경은 Connector/J의 검증된 TLS 설정을 사용한다.

   | 변수 | 의미 |
   | --- | --- |
   | `MIGRATION_DB_URL` | `jdbc:mysql://<host>:<port>/<schema>` (TLS 옵션 허용) |
   | `MIGRATION_EXPECTED_SCHEMA` | DBA가 별도로 확인한 정확한 schema 이름 |
   | `MIGRATION_DB_USER`, `MIGRATION_DB_PASSWORD` | migration 전용 계정 |

3. `backend/`에서 `./gradlew schemaMigration --args=inspect`를 실행한다(Windows는
   `.\gradlew.bat`). 연결 서버·catalog가 정확해야 하며, 실패하면 실행 명령을 바꾸며 우회하지 않는다.
   위 표에서 기준선이 필요한 경우에만 정확한 번호의 `--args=baseline-N`을 실행한다.
   이후 `--args=migrate`를 실행하고 `--args=inspect`에서 `MANAGED_V6`를 확인한다.
4. 복원본에서 예약/박별 가격·취소 결과·Media 참조·Outbox/Consumer 원장의 행 및 FK를 대조한다.
   `SPRING_PROFILES_ACTIVE=schema-managed`와 별도 앱 계정으로 실행해 Hibernate 매핑 검증과
   업무 smoke를 수행한다. Spring JPA 설정의 추가 override로 DDL을 다시 켜지 않는다.
   `validate`만으로 CHECK나 인덱스/DDL 구조 또는 Flyway history가 검증되지는 않는다.

## 역할, 버전, 중간 실패

- 전용 migration 계정은 사전 생성된 **대상 DB에 한해서** 구조와 데이터를 읽고(FK 고아 검사 포함),
  V1~V6의 `CREATE`, `ALTER`, `INDEX`, `REFERENCES` 및 `flyway_schema_history` 생성·기록에
  필요한 권한을 받는다. 기본으로 `root`·전역 GRANT·타 schema·일반 업무 데이터 수정/삭제 권한을
  부여하지 않는다. 격리 scope 토큰은 migration과 별도로 일회용 runner만 등록한다.
  명시적 baseline 전 FK anti-join은 테이블을 읽을 수 있으므로 maintenance window와
  백업이 필요하다. 정확한 배포 GRANT/secret 발급·회수는 #377에서 검증한다.
- 앱 계정에는 사용하는 업무 테이블(신규 `reservation_creation_claims` 포함)의
  `SELECT/INSERT/UPDATE/DELETE`만 부여한다. 스키마 DDL,
  history 수정 및 migration 자격증명 공유는 금지한다. DB/사용자 생성과 물리 백업은 DBA 책임이다.
- [`db/migration`](../../backend/src/main/resources/db/migration)의 `V<정수>__설명.sql`은 병합·적용 뒤
  수정하지 않는다. 다음 변경은 새 버전에 추가하고, [서명 목록](../../backend/src/main/resources/db/schema),
  CLI의 알려진 이력 범위 및 해당 MySQL fixture를 함께 확장한다. Flyway의 CRC/checksum과
  baseline marker를 업무 데이터 보존의 증거로 혼동하지 않는다. baseline 이전 버전은 적용 기록이
  아니라 확인된 시작점이며 checksum을 소급 생성하지 않는다.
- CLI는 MySQL `SHOW CREATE TABLE`의 테이블별 SHA-256을 비교한다. 정의의 행 순서와 다음
  `AUTO_INCREMENT` 값만 무시한다. 이름·제약·인덱스 조합·ENUM·nullable/default·engine/collation은
  검증 대상이다. 진단은 정해진 테이블 이름/오류 분류만 출력하며 연결문자열·SQL 원문·행 값은
  출력하지 않는다. 예상 외 객체와 실제 SQL의 차이는 통제된 복원본에서 DBA가 확인한다.
- MySQL DDL은 [암묵적 커밋](https://dev.mysql.com/doc/refman/8.4/en/implicit-commit.html)을 일으킨다.
  후속 문장 실패는 앞의 변경을 롤백하지 않는다. 실패하면 쓰기를 계속 차단하고
  `flyway_schema_history`의 version/type/success/checksum과 해당 테이블 정의를 먼저 대조한다.
  **repair/baseline 재실행/DDL 임의 삭제/volume 초기화는 복구가 아니다.**
  원본은 그대로 보전하고 검증한 백업을 새 DB/Media에 복원하거나, 검토한 forward fix를 별도
  복원본에서 적용해 구조와 데이터, history를 재검증한 뒤 전환한다.

이 작업에서 실제 개발/운영 DB, 기존 Docker 볼륨, AWS 또는 파이프라인 자동 마이그레이션은 실행하지 않았다.

격리 MySQL 8.4 검증은 신규·V1/V2 baseline·부분 적용·drift·고아 FK·체크섬·중간 실패/별도
논리 복원을 포함한다. 신규 설치/앱 검증 테스트는 root를 DB/계정 프로비저닝에만 사용했고,
대상 schema 한정 migration 계정으로 V1~V4를 적용한 뒤 DML 전용 계정으로 앱을 시작했다.
해당 앱 계정의 DDL과 Flyway history 조회는 거절됐다. 이는 배포 GRANT나 실제 데이터 복원 절차의
승인이 아니다.
