# Production Catalog Dataset 승인·초기화 및 Media 이전 (#430)

## 배포 선택과 권리 경계

현재 승인 경로는 Firebase Hosting Spark의 [이미 공개된 가상 숙소 정적 snapshot](firebase-portfolio.md#첫-공개-기록-432)이다.
사용자가 승인했던 **동일 공개 바이트**에 한해 자체 제작 데모를 선택한다. 이번 작업은 그 승인 범위를 넓히거나 새 공개 릴리스를 발행하지 않는다.
동적 Production DB/Media와 실데이터·실제 요금·재고·예약의 전환 승인은 별도다.

| 자료 | 확인 근거 및 이번 결정 |
| --- | --- |
| Nuitée Connect (LiteAPI) | 기존 소유자가 제공자 이메일 사용 승인을 받았다고 보고했으며 #402에서 제한된 로컬 텍스트 1숙소/16객실을 검증했다. 이메일 원문과 공개·보존 기간·변형·재배포 범위는 미확인이다. 공개 [이용 조건](https://liteapi.travel/terms/)은 여행 서비스 제공 목적의 제한된 사용과 데이터 보존/재배포 범위를 구분한다. [호텔 통합 가이드](https://docs.nuitee.com/docs/hotel-integration-guide)는 정적 조회와 배포 목적 데이터베이스 구축을 구분한다. 로컬 `publishable:false` 파일럿/복원본과 해당 숙소의 데모 Media는 공개 입력에서 제외한다. |
| TourAPI KorService2 | [공공데이터포털 상품](https://www.data.go.kr/data/15101578/openapi.do) 및 [카탈로그 명세](https://www.data.go.kr/catalog/15101578/openapi.json)는 일반 이용 범위와 개별 사진의 제한을 별도로 명시한다. 사진의 유형·권리자·정확한 매칭 및 저장/가공/재배포 승인은 확인되지 않았다. [공공누리 표기 기준](https://www.kogl.or.kr/info/license.do)에 따른 출처와 허용 작업을 별개로 확인해야 한다. #395 제한 Raw와 미승인 사진을 제외하고 기존 정규화/Import 가드를 유지한다. |
| 프로젝트 작성 가상 텍스트 | #425에서 생성하고 #432에서 실제 공개한 Tide House, Pine House, Courtyard Stay와 각 1개 가상 객실. 실제 업체 주소·전화·요금·공급자 ID·회원/예약은 없음. |
| 프로젝트 생성 가상 이미지 | 아래 6개 기존 정적 WebP만 현재 승인 범위에 포함한다. 장식용 Hero 2크기는 숙소·객실 Media에 등록하지 않는다. 나머지 4개는 자체 생성한 가상 공간이다. 독점 저작권/범용 라이선스, 실숙소 사진 또는 제3자 보증을 주장하지 않는다. |
| 개발 데모 및 실제 DB/Media | #420의 개발용 실제 공급자 텍스트·예시 이미지와 기존 계정/예약은 운영 동적 배포 입력으로 승인되지 않았다. 이번 작업에서는 접속·수정·삭제·추가 수집을 하지 않는다. |

약관은 2026-12-23 UTC에 공개 사이트에서 다시 대조했다. API 키 발급이나 호출 성공, 공개 페이지의 일반적인 사용 가능성은 프로젝트의 개별 파일/용도 허락을 뜻하지 않는다.
기존 문의 이메일과 계약의 공유 가능한 승인 참조를 계정 소유자가 보관하고, public display/재배포, 저장 기간·삭제, 시뮬레이션 표시, 이미지별 저작자·원본/리사이즈/재인코딩/크롭 허용 및 철회 절차를 명시적으로 대조해야 한다.
이 확인 전에는 새 공급자 수집·공개 및 외부 자료로 만든 동적 Dataset을 사용하지 않는다. 키는 기존 로컬 보호 경로/환경변수만 사용하며 Hosting/Backend 런타임·CI·Git의 필수 입력이 아니다.

## 승인된 정적 Dataset manifest

| 항목 | 값 |
| --- | --- |
| Dataset ID | `reservation-fictional-portfolio-v1` |
| 텍스트 모델 | [`portfolio/catalog-snapshot.mjs`](../../portfolio/catalog-snapshot.mjs), SHA-256 (JSON.stringify) `bc1919ed40ac25722653b20bf20a6bee47d7c6a4ab561a378d531fc408b22792` |
| 권리 원장 | [`portfolio/catalog-rights.json`](../../portfolio/catalog-rights.json): 파일별 생성 ID, 역할·원본 경로·SHA-256, 출처 문구, 승인 릴리스와 보존 정책 |
| 승인 릴리스 | `1797522376532000`, Hosting version `4e146fa9ce259bc3` |
| 정적 manifest | `c573d4ea24296714e96a00093e31bbb982e5e2ff2ad4607631c7825cafcf93e9`, 14 files / 1,015,175 bytes |
| 공개 안내 | `가상 숙소 · AI 생성 이미지 · 실예약을 받지 않는 포트폴리오` |
| 범위 | `existing-static-release-only`, `dynamicPublishable:false`, LiteAPI/TourAPI blocked |

이미지 출처 및 생성 ID는 [기존 공개 출처 기록](firebase-portfolio.md#이미지-출처)과 [Hero 기록](../../frontend/src/assets/brand/README.md)을 그대로 참조한다.
원장이 증명하는 것은 동일 바이트와 현재 프로젝트의 공개 결정이며, 새로운 사용자 승인이나 외부 권리자의 법적 사용 허락이 아니다.
유지 기간은 승인된 현재 공개본과 이전 정상 릴리스 기록 범위에 한정한다. 새 파일/용도/실제 동적 등록·철회 요청은 별도 검토가 필요하다.

`portfolio/build.mjs`는 기존 HTML을 동일한 snapshot에서 생성한다. `inspectApprovedDeploymentPlan`은 정적 경계 검사에 더해 정확한 source WebP 해시,
텍스트 snapshot과 원장, 기존 승인된 전체 static manifest를 검사하고 `catalogRights` 증거(원장 해시 포함)를 릴리스 계획에 넣는다.
변경·불일치·새 공급자/동적 공개 허용 표시, 파일별 대상 바꾸기, 범용 CC 라이선스 주장, 중복/예상 밖 항목은 거절한다.
일반 구조 검사 `inspectDeploymentPlan`은 합성 테스트 전용으로 남겨 승인 증거와 혼동하지 않는다. #429의 릴리스 Artifact도 exact rights 증거를 포함한 계획과 실제 바이트를 대조한다.
새 공개본은 기존 권리 원장의 분류나 해시를 우회한 빌드 입력이 아니라 **새 승인 참조와 권리 검토**를 받아야 한다.

```powershell
# clean commit에서 정적 릴리스 후보 검사 (배포하지 않음)
node portfolio/deployment-plan.mjs --expect-manifest c573d4ea24296714e96a00093e31bbb982e5e2ff2ad4607631c7825cafcf93e9
node --test portfolio/deployment-plan.test.mjs portfolio/rights-audit.test.mjs
node portfolio/verify.mjs --live
```

Live GET은 기존 페이지/자산의 바이트와 CSP, 제한된 검색 form, 실제 인증/예약/관리 경로의 404 및 데모 안내를 검증한다.
외부 실행은 하지 않으며 실제 공급자 자료, 사용자 이메일/연락처, 예약·실제 재고, Raw/DB/Media backup이 정적 asset에 포함되지 않는다.

## 동일 자체 제작 Dataset의 V6 격리 인계 리허설

Java 21, Node 24 및 로컬 Docker가 필요하다. 기존 가드된 integration runner가 loopback 포트와 무작위 Compose namespace,
새 MySQL/Redis 및 별도 Media 경로, V6 schema와 fixture token을 확인한다. 동적 후보는 항상 `synthetic`/`publishable:false`이다.

```powershell
Push-Location backend
.\gradlew.bat bootJar
Pop-Location
node --test scripts/integration/catalog-portfolio-demo.test.mjs
node scripts/integration/run.mjs --catalog-portfolio-demo
```

1. 공개 snapshot의 **세 가상 숙소/세 객실 텍스트**를 synthetic provider 키 `portfolio-fixture-430`으로 투영한다.
   지역 코드는 기존 synthetic 규칙에 맞춘 명시적 데모 입력, 주소는 `가상 숙소 주소 (실제 주소 아님)`, 운영 시각은 15:00/11:00,
   가격은 base 100,000원/일별 90,000원, 일별 수량 2로 정한다. 이는 실제 업체나 공급자의 속성이 아니며 추가 외부 데이터는 없다.
2. 기존 V6 `CatalogImportCli`로 hash-pinned review의 dry-run, 1행 뒤 중단/재개, 완료된 동일 revision의 반복 no-op을 확인한다.
   처음 생성한 여섯 mapping의 ID·해시와 보호된 회원/예약/원장을 대조한다. Import는 비활성 숙소/객실을 유지한다.
3. `CatalogDemoCli`로 Seoul 현지 오늘 기준 180일(종료일 제외)씩 3객실의 누락 요금·재고만 생성한다.
   각 dry-run의 행 수와 최초/반복 no-op을 확인하고 총 540개 일별 요금·540개 재고, 기존 예약 0/판매된 수량 0/정책 생성 0을 검증한다.
4. **실제 공개 이미지의 동적 변형/등록은 미승인**이므로 이 테스트에서는 기존 코드의 작은 합성 색상 PNG 두 개만 ADMIN If-Match 업로드로
   한 가상 숙소와 해당 객실에 연결한다. 동일 파일을 실제 공급자 사진이나 CC 라이선스로 가장하지 않는다. 관리자 source/rightsRecord와 가상 예시 alt,
   공용 API의 원문 권리 기록 비노출·Media 응답 바이트 및 사진 없는 다른 숙소/객실을 확인한다.
   실제 동적 공개 시 표시용 Attribution·변형 권리와 owner별 정식 사진 승인 후 [Media 규칙](catalog-media-attribution.md)을 검토한다.
5. 스택의 writer를 정지한 후 이번 실행만의 fixture token을 백업에서 제외한다. 같은 시점 MySQL SQL dump와 읽기 전용 DB Media inventory,
   기존 [Media 이전 도구](../architecture/media-storage-persistence.md)의 파일별 해시·참조 manifest를 짝으로 봉인한다.
   별도 빈 MySQL/Redis namespace와 새 Media 디렉터리에 복원한다. V6/SQL 해시, DB 파일 참조 fingerprint/저장 바이트, 예약/카탈로그 상태,
   안정 ID·Media 조회·동일 Import 재실행 및 demo 재계획 no-op을 확인한다. 운영 데이터 복원이나 배포 승인이 아니다.

Runner는 자체 Compose/volume 및 임시 SQL/Media/fixture token을 정리한다. Git 제외 `.local/portfolio430-proof-*/verification.json`에는
원문/계정/토큰 대신 Dataset·rights·backup의 해시, 날짜 범위, 집계와 검증 완료 표시만 남긴다.
실제 공급자 원문·기존 계정·예약·개발 볼륨은 건드리지 않는다.

로컬 리허설 결과: 2026-12-23~2027-06-21(종료일 제외), V6, 숙소 3/객실 3, 안정 mapping 6,
가격 540행/재고 540행, Media 2개, 중단 후 재개 성공, 최초 및 복원 후 반복 쓰기 0건을 확인했다.
별도 복원 DB/Media에서 동일 Dataset 및 API 조회를 검증했으며 작업용 Compose와 volume만 정리했다.
이는 격리된 합성 데이터의 결과로 실제 Production DB/Media 적용 기록이 아니다.

## #432 공개/등록 및 보존 승인 인계

- 기존 Spark release와 exact 승인 manifest를 계속 사용한다. 새 공개 전 [#429 릴리스 후보](release-pipeline.md)에서 보호된 권리 계획과 artifact SHA를 검증한다.
  실제 배포/rollback은 승인된 이전 공개 release ID 및 manifest의 정확한 bytes를 기준으로만 수행한다.
- 실제 동적 서비스 전환 요청 시 API 계약과 개별 이미지 권리·가공·공개/보존 기간 및 출처 표시를 다시 확보한다. 불명확한 자료는 제외/보류하거나
  별도 사용자 승인 자체 제작 Dataset으로 선택한다. `publishable:false`나 guard token을 바꾸어 기존 Import를 우회하지 않는다.
- 데이터 담당자는 권리자·승인 참조·Dataset ID/hash·정확한 V6/provenance/필드·사진별 owner/변형·공개 표시와 철회 시점을 기록한다.
  공급자 데이터/원문 백업의 보존 가능 기간과 삭제 정책이 미확인인 경우 소유자에게 확인하고 공개/추가 복제를 중단한다.
  동의 원문과 키는 보호된 로컬 저장, Git/PR에는 공유 가능한 요약과 해시만 남긴다. 기존 데이터는 임의 삭제하지 않는다.
- 실제 승인 환경에서 별도 migration 계정으로 schema 판정·백업 복원을 우선 검증한다. 정확한 importer 규칙과 readable Media volume을 갖춘 별도 V6 사본에
  읽기 전용 계획 → 승인 → 신규/반복 Import → Media/Attribution → 모델에 맞는 모의 재고 → API 및 보존 검증 순으로 수행한다.
  활성화 전 계정/예약/요금/재고/원장/Media의 보존·이전 선택과 변경 대상·복구 담당자·사용자 승인을 확보한다.
- 후보의 중복/참조/해시 불일치, 권리 철회, 모호한 쓰기 또는 데이터 시점 불일치 시 공개/쓰기를 중단하고 [DB+Media 복구](backup-restore.md) 및
  이전 승인 snapshot/backup으로 별도 검토 후 복원한다. 무조건 삭제, 볼륨 초기화, 자동 replay는 하지 않는다.

현재 실제 외부 공개 Dataset, 실제 운영 migration/등록 및 새 공개 릴리스는 미승인/미실행이다. 기존 승인 Spark snapshot의 정합성은 별도로 입증한다.
