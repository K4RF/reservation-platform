# 카탈로그 가져오기와 재개 (#398)

현재 명령은 **별도로 프로비저닝한 합성 환경에서만 실행**한다. #396의 정규화 결과와
[#397 사진 권리 계약](catalog-media-attribution.md)을 사용한다. 실제 공급자·사진 권리·배포 Dataset은
[#401](https://github.com/K4RF/reservation-platform/issues/401)과 #402 후속이다. 부팅 시 실행, HTTP import API,
자동 동기화와 삭제는 제공하지 않는다.

## 실행

Java 21, 체크인된 Gradle Wrapper, Node 24 및 로컬 Docker가 필요하다. 저장소 루트에서 실행한다.

```powershell
Push-Location backend
.\gradlew.bat bootJar
Pop-Location
node scripts/integration/run.mjs --catalog-import
```

실행기는 해당 실행에만 속한 DB/Redis/Kafka/Media로 V5 가져오기와 [V6 데모 준비](catalog-demo.md)를 차례로 검증한다. Java `CatalogImportCli`는 loopback
`reservation_integration`, 성공한 V5 이력과 해당 DB에 등록된 실행 토큰을 모두 먼저 확인한다.
개발 `.env`나 공유/운영 DB를 받지 않는다. 검증에 성공하면 잠깐 열리는 loopback Spring context에서
기존 JPA·Redis·Media 계약을 재사용하며, 출판·소비·cleanup 일정은 실행하지 않는다.

## 입력, 계획과 체크포인트

```text
plan <review.json>
apply <review.json> <planHash> [maxSteps]
```

- 리뷰는 `version: 1`, 증가하는 양의 `revision`, `classification: "synthetic"`, `normalizedSha256` 및
  선택 `media` 배열이다. 같은 폴더의 #396 `normalized.json`을 버전, 해시 및 `publishable:false`로 대조한다.
  파일 크기와 처리 항목은 제한된다(실행당 최대 200행).
- Media 항목은 `ownerType`, `ownerKey`(#396 식별 튜플), 원본 `sha256`, #397 ADMIN `metadata`를 명시한다.
  같은 폴더의 `<sha256>.image`만 읽고 바이트·권리·내부 owner ID를 대조한다. 내부 ID가 확정된 소유자만 허용하므로
  신규 소유자에 대한 사진 계획은 카탈로그 커밋 뒤 새 리비전으로 만든다. 원격 다운로드 옵션은 없다.
- `plan`은 읽기 전용으로 계획 해시·Dataset/manifest 해시, `CREATE / UPDATE / SAME / CONFLICT / EXCLUDE` 건수와
  항목별 사유 및 재개 위치를 반환한다. `apply`는 그 계획 해시로 시작하며 이전 리비전, 같은 번호의 다른 파일,
  바뀐 계획, 다른 미완료 실행을 거부한다. 정규화 데이터와 검토 파일은 수정하지 않는다.
- 실행끼리는 동일 MySQL advisory lock으로 직렬화한다. 숙소→객실→Media 순으로 한 행씩 커밋한다.
  카탈로그 행·외부 키·체크포인트는 같은 트랜잭션이다. 실패는 오류 분류와 재개 위치로 남긴다. 종료 0은 완료,
  2는 미완료, 1은 진입/계획 오류다. 미완료는 같은 입력으로 다시 계획한 뒤 재개한다. 완료 재실행은 이전 영수증을 반환한다.

## 보존 정책과 실패 처리

| 대상 | 규칙 |
| --- | --- |
| 식별 | 제공자·종류·외부 ID를 사용한다(숙소: contentId, 객실: contentId/roomId). 기존 ID에 FK로 매핑한다. 이름이나 주소로 레거시 행을 채택하지 않는다. |
| 신규 카탈로그 | 기존 앱 검증을 적용하고, 생성 트랜잭션 안에서 INACTIVE로 둔다. 기존 상세 URL의 접근 제어는 바꾸지 않는다. |
| 기존 카탈로그 | 숙소 이름·설명과 객실 이름만 가져오기가 갱신한다. 지난 적용 이후 관리자 등이 바꾼 값은 충돌 처리한다. 현재 owner를 잠근 뒤 비교한다. 운영 상태·지역·편의시설·기본 가격·정원·설비 등은 생성 이후 관리자가 관리한다. |
| 누락·미확인 | 원본이 누락·제외돼도 삭제/비활성/빈 값 덮어쓰기를 하지 않는다. |
| Media | 기존 strong If-Match, 재인코딩, owner lock과 cleanup intent를 재사용한다. 사진 커밋과 체크포인트는 별개이므로 재개 시 같은 owner·해시·권리 기록과 읽을 수 있는 파일을 대조한다. 모두 맞으면 SAME, 권리 차이 또는 누락 파일은 충돌이다. 교체·파일 공유·삭제는 하지 않는다. |
| Cache 및 예약 | 실제 갱신/사진 저장만 해당 상세 ID에 대해 기존 after-commit eviction을 사용한다. Redis 장애 시 기존 TTL 경계가 유지된다. 예약·정책·재고·날짜별 가격·스냅샷·멱등성·Outbox·원장에는 쓰지 않는다. |

격리 실습은 dry-run, 동시 실행, 중단/재개, 안정 ID, warm Redis, 관리자 충돌, 파일 실패/복구, 소스 누락과
보호된 예약 테이블 체크섬을 대조한다. V4→V5는 기존 행을 보존한다. 운영 전에는 실제 승인 데이터와
동시점 DB/Media 복원을 별도로 검증해야 한다.
