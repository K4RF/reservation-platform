# 개발 카탈로그 출처 조사와 정리 Dry-run (#394)

이 절차는 **소유권이 확인된 합성 환경 또는 별도의 격리 복원본**에서 검토 자료만 만든다.
공유 개발/운영 DB와 Media에 접속하거나, 상태 변경·삭제·초기화·파일 이동을 실행하지 않는다.
기존 환경에 어떤 행이나 파일이 남았는지는 저장소에서 확인할 수 없다.

## 생성·소비 경로와 보존 범위

| 분류 | 생성 및 소비 경로 | 보존·배포 판단 |
| --- | --- | --- |
| 실제 / 검증됨 | 정상 등록 경로는 ADMIN 숙소·객실 API 및 Media 관리 API다. MySQL 카탈로그와 로컬 Media 바이트를 공개 목록/상세/이미지 조회에서 사용한다. | 등록되었거나 API에서 보인다는 사실만으로 실재성이나 사용 권리가 입증되지는 않는다. 저장소에서 확인된 실제 Dataset이나 자동 Import는 없다. 검증 후 환경·명시 ID·출처·Media 권리 증빙을 연결한다. |
| 개발용 | [개발 Compose](../../docker-compose.yml)는 MySQL named volume, Redis, Kafka만 시작한다. MySQL에 `/docker-entrypoint-initdb.d` seed mount가 없고, 기존 volume 안에 과거 수동 등록 행이 있을 수 있다. Swagger/UI/직접 SQL 등 수동 경로는 가능하지만 실행 이력은 저장소 증거가 아니다. | 소유자와 생성 기록이 맞는 ID만 개발용으로 판정한다. 개발 볼륨을 배포 입력이나 운영 데이터로 재사용하지 않는다. |
| Backend 테스트 | [공통 Fixture 및 전략](../testing/test-fixtures.md), `backend/src/test`의 Fixture·인라인 데이터·테스트 설정. H2 및 격리 MySQL/Redis Testcontainers로 소비한다. | 회귀 검증에 필요하므로 보존한다. Boot JAR의 주 소스/리소스가 아니다. |
| Frontend 테스트 / UI Audit | `frontend/src/test` 및 API 테스트는 Vitest용이다. 별도 [Audit entry와 가상 응답](../../frontend/scripts/ui-audit/README.md)은 로컬 Audit 서버에서 테스트 Fixture를 소비하며 실제 Backend로 쓰지 않는다. | 테스트와 Audit을 보존한다. Vite 기본 `frontend/index.html` → `src/main.tsx`의 배포 entry와 별개다. Audit entry와 테스트 응답을 배포하지 않는다. |
| 프로토타입 / 브랜드 | [설계 프로토타입·스크린샷·컨셉](../ui/prototypes/premium-travel/ASSETS.md)은 리뷰/Audit용이다. 예외적으로 [Home Hero WebP 두 개](../../frontend/src/assets/brand/README.md)는 실제 앱의 장식으로 들어간다. | Hero는 AI로 만든 가상의 구도이며 실제 숙소·권리 검증 데이터가 아니다. 숙소/객실 Media에 업로드하지 않는다. 원본, 객실 컨셉, 프로토타입 응답은 카탈로그 seed가 아니다. |
| 격리 HTTP/복원 테스트 | [통합 실행기](../testing/frontend-backend-integration.md)와 `scripts/integration`은 실행마다 별도 MySQL·Redis·Kafka·Media를 만들고 합성 회원, 숙소·객실·정책·재고/요금·PNG·예약을 준비한다. 일부 시나리오는 그 DB에서만 명시적인 Fixture SQL을 쓴다. | 생성/복원/미디어/장애 회귀에 필요하므로 보존한다. 스크립트, `.local` 결과, 자격증명은 서비스 산출물이 아니다. |
| 격리 부하/관측 | [부하 실행기](../../load-test/README.md)의 `fixture.mjs`, `catalog-seed.mjs`, `stay-seed.mjs`와 관측 Fixture는 전용 내부 Compose 네트워크의 실행 소유 데이터에만 사용한다. | 테스트 준비와 계측용으로 보존한다. 배포 또는 개발 Compose 기동에서 실행하지 않는다. |
| 출처 미확인 | 소유·생성 기록이 없는 DB 행, Media 파일 또는 오래된 수동 입력. DB의 이름·설명·`source`/권리 메모만으로는 출처를 단정할 수 없다. | 확인 전 보존한다. 고아 후보도 공개·연결·삭제하지 않는다. 예약 생성/일정 변경/취소를 재실행하여 출처를 추정하지 않는다. |

Home의 실제 [숙소 카드](../../frontend/src/components/accommodation/HomeCatalog.tsx)는 공개 검색 API의
ACTIVE 결과 중 ID순 최대 2건과 `representativeImage`만 사용한다. 빈 결과/에러를 고정 숙소로 대체하지 않는다.
따라서 **공유 DB에 수동 등록된 ACTIVE 합성 행은 노출될 수 있다**. 이는 정적 Hero나 자동 seed와 별개다.

### 기본 시작과 패키징 확인

- Backend 운영 프로필은 Hibernate `validate`, SQL init `never`다. 추적된 main 리소스에는 `data.sql`/`import.sql`이 없고,
  main 코드에 카탈로그를 등록하는 `ApplicationRunner`/`CommandLineRunner`가 없다. 명시적 Flyway V1~V6은 DDL 및
  기존 데이터의 스키마 이행용이며 합성 카탈로그를 등록하지 않는다. 개발의 `ddl-auto=update`는 row seed가 아니다.
- `bootJar`의 `BOOT-INF/classes`와 Vite production `dist`를 확인한다. Backend에는 배포 설정·migration은 들어가되
  테스트 Fixture·격리 seed는 들어가지 않는다. Frontend에는 앱 JS/CSS와 장식용 Hero WebP가 들어가되 Audit entry,
  합성 숙소/객실 응답이나 프로토타입 원본은 들어가지 않는다. 저장소 전체/개발 볼륨을 호스팅하지 않도록
  [배포 인계](deployment-handoff.md)에서 JAR와 `dist`만 릴리스 입력으로 지정한다. 실제 운영 배포는 검증 범위가 아니다.

## 격리 복원본에서 Dry-run

1. 데이터 담당자가 소유자, 원본 DB/볼륨·환경 및 별도의 복원 서버/볼륨 식별자, 백업 ID와 UTC 기준 시점을 확인한다.
   [DB·Media 짝 백업/복원](backup-restore.md)을 따라 검증된 백업을 새 DB/Media에 복원하고 백업 시점의 V4/V5/V6 스키마와 dump SHA-256,
   [Media 지문·파일 SHA-256](../architecture/media-storage-persistence.md)을 대조한다. 적용 도구가 아닌 이 단계에서
   신뢰된 백업/담당자/아티팩트를 확정한다. 해시는 소유권이나 서명을 대신하지 않는다.
2. Writer, Publisher, Consumer, cleanup을 중지한 격리 복원본의 **SELECT 전용 계정**으로 아래 두 스크립트를 각각 실행한다.
   `mysql --batch --raw --skip-column-names --default-character-set=utf8mb4`의 stdout을 각각 UTF-8 JSONL로 저장한다.
   DB/계정은 확인한 격리 복원본만 지정하고, 접속 비밀은 보호된 설정으로 전달한다. SQL에는 쓰기나 파일 작업이 없으며,
   두 읽기와 dump 검증 사이에 상태가 바뀌면 함께 다시 캡처한다. 운영/개발 공유 DB의 인벤토리 조사는 이 이슈에서 하지 않는다.

   | SQL 입력 | 저장할 결과 |
   | --- | --- |
   | [`scripts/catalog/cleanup-inventory.sql`](../../scripts/catalog/cleanup-inventory.sql) | `catalog.jsonl` — 숙소·객실 소유관계, 정책·편의시설·요금·재고 수, 예약·박별 스냅샷·멱등성·Outbox/원장, Media 소유자 및 키 |
   | [`scripts/media/inventory.sql`](../../scripts/media/inventory.sql) | `db-media.jsonl` — #382 live/pending 지문 |

3. 신뢰된 리뷰 기록에서 `review.json`을 작성한다. 아래 값은 **형식 예시**이며 실제 대상이 아니다. `restoreRef`는
   DB와 Media를 함께 식별하는 별도 운영 기록을 가리킨다. `restoredSqlSha256`은 복원본에서 독립 검산한 값이지
   백업 manifest를 복사하는 값이 아니다. `catalogSha256`은 검증한 시점의 `catalog.jsonl`을
   `cleanup-plan.mjs`의 `catalogDigest`(앞뒤 공백 제거, LF 줄바꿈, UTF-8 SHA-256)로 계산한 값이다.
   아래 `evidence`에는 소유자와 출처를 확인한 비밀 아닌 외부 기록 ID만 넣는다. `provenance`에 없는 행은
   `unknown`으로 판정한다. 이름, `LIKE`, ID 범위, 순번, 테스트 계정과의 유사성으로 대상을 고르지 않는다.

   ```json
   {
     "version": 1,
     "environment": "isolated-restore",
     "owner": "catalog-owner-team",
     "sourceRef": "original-pair-reference",
     "restoreRef": "separate-restore-pair-reference",
     "database": "restored_schema_name",
     "backupId": "approved-backup-id",
     "restoredSqlSha256": "<verified restored dump SHA-256>",
     "checkpointSha256": "<checkpoint SHA-256 from trusted backup.json>",
     "catalogSha256": "<reviewed catalog export SHA-256>",
     "provenance": [
       {"kind": "accommodation", "id": "17", "classification": "development", "evidence": "registration-log-17"},
       {"kind": "room", "id": "101", "classification": "development", "evidence": "registration-log-101"}
     ],
     "targets": [{"kind": "accommodation", "id": "17"}]
   }
   ```

4. 절대 경로로 실행한다(아래 `<…>`는 경로 자리표시자). #383의 `backup.json`과 _같은 짝_의 원본 `media.json`을
   전달한다. 마지막 경로는 #382의 체크섬 검증을 통과한 복원 Media 루트이며 원본 루트가 아니다.

   ```text
   node scripts/catalog/cleanup-plan.mjs --confirm=offline-restore <review.json> <backup.json> <media.json> <catalog.jsonl> <db-media.jsonl> <restored-media-root>
   ```

   도구는 로컬 입력을 읽고 stdout에만 결과를 출력한다. 범위·백업/복원 지문·개수·ID/소유자·Media 키 또는
   복원 파일 불일치 시 오류로 중단한다. 결과의 ID·파일 키·환경 자료도 내부 증거로 관리한다. 원문 dump, 비밀,
   게스트/회원 정보, 예약 키, Outbox payload 또는 결과 파일을 Git/PR에 올리지 않는다.

## 결과 해석과 후속 승인

| 판정 | 근거와 다음 조치 |
| --- | --- |
| `preserve` | 예약 상태와 관계없이 예약이 연결된 숙소/객실과 가격·재고·정책·Media를 보존한다. 박별 행과 취소 스냅샷, 미만료/만료 구분 없는 요청 키, Outbox/Consumer 원장 수를 함께 확인한다. 실제/Fixture/출처 미확인, 이미 비활성, 없는 ID, 자식 출처 혼재, live와 pending 중첩 역시 보존 또는 수동 대조 대상이다. |
| `review-deactivate` | 명시 ID 및 확인된 개발용 출처, 예약 참조 없음, 소유관계 대조 결과가 갖춰졌을 때만 검토한다. 숙소에 적용한다면 하위 객실의 확인된 출처도 필요하다. 삭제가 아니라 비활성화 또는 신규 목록 제외부터 검토한다. 이는 기존 상세 URL의 차단이나 기존 예약의 변경을 뜻하지 않는다. |
| `review-isolate` | 원본 Media manifest에 기록된, 백업 시점에 live/cleanup 참조가 없는 파일이다. #382 정책대로 복원에 포함하지 않는다. 원본 파일은 그대로 두고, 재대조 및 별도 승인 전에는 물리 격리·삭제하지 않는다. pending 파일이 없는 경우는 고아와 구분한다. |

행·파일 수는 대상별 범위라 숙소와 하위 객실을 동시에 지정하면 겹친다. 결과를 합산하지 않는다.
연결 없는 멱등성 claim/Outbox/원장 또는 원본의 알 수 없는 Media 항목이 있으면 자체적으로 연관 대상을
입증할 수 없으므로 모든 비활성화 제안을 보류한다. DB 원장을 Kafka 기록 전체나 전달 성공의 증거로 해석하지 않는다.
실제 반영 전 데이터·운영 담당자가 승인한 환경, 명시 ID, 새로운 백업/복구 지점, 노출 및 예약 유지를 검토해야 한다.
이 문서와 명령 자체는 공유 환경 작업이나 삭제를 승인하지 않는다.

## 재현

```text
node --test scripts/catalog/cleanup-plan.test.mjs scripts/integration/backup-evidence.test.mjs scripts/media/relocate.test.mjs
node scripts/integration/run.mjs --backup-restore
```

두 번째 명령은 Boot JAR와 로컬 Docker로 신규 임시 프로젝트 3개를 사용한다. 기존 #383의 early/late 복원에
합성 예약 연결 ID, 이름이 같은 미확인 ID, 미참조 파일을 넣어 각각 보존·보존·격리 검토로 판정되는지 확인한다.
원본 체크포인트와 복원 카탈로그 export 해시, DB dump SHA-256, Media 검증 및 원본 고아 후보가 그대로인지도 대조한다.
