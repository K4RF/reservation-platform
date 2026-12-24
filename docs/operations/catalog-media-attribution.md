# 외부 카탈로그 사진 검토와 공개 출처 표시 (#397)

현재 실행 범위는 **합성 정규화 결과의 읽기 전용 검토**와 격리 환경의 다운로드·업로드 검증이다.
[#401의 공급자·권리 검토](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/operations/catalog-source-review.md)는 공개 자료 확인이며, 파일별 승인이나 실제 표본 검증은 아니다.
실제 사진 가져오기·배포는 시작하지 않는다. 기존 ADMIN의 수동 앨범 관리와 공개 Media GET은
유지하고, 다운로드나 임의 URL 입력을 받는 앱 API는 추가하지 않았다.

## LiteAPI 실제 텍스트 파일럿의 사진 사전 점검

[숙소 상세 문서](https://docs.nuitee.com/reference/get_data-hotel)는 숙소의 `hotelImages`,
[객실 상세 안내](https://docs.nuitee.com/docs/room-details)는 객실의 `photos`를 설명한다.
URL이 응답에 있거나 표시 예제가 있다는 것으로 다운로드·재인코딩·리사이즈·크롭까지 허용됐다고 판단하지 않는다.
[#402](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/operations/catalog-liteapi-evaluation.md)의 텍스트 사용 승인은 해당 사진 파일의 권리 근거로 사용하지 않는다.

```sh
node scripts/catalog/liteapi-media-preflight.mjs pilot-XXXXXX --confirm=metadata-only
```

- 검증된 로컬 텍스트 파일럿에 대응하는 숙소와 객실 ID 집합을 같은 읽기 전용 LiteAPI 상세와 대조한다.
  URL·식별값·키를 출력하지 않고 CDN에는 연결하지 않는다. 반환된 출처나 권리 필드는 힌트로만 집계한다.
- 실제 표본에서 숙소 사진 힌트 36건과 객실 사진 힌트 64건(객실 16개)을 확인했다. 같은 HTTPS URL 16개가 서로 다른
  소유자에 연결됐고, 표본에서 파일별 저작자/권리 필드는 확인되지 않았다. 이는 관측값이며 고유 바이트 수나 권리 판정이 아니다.
- 명령의 종료 2는 집계 출력 후 파일별 검토 대기이며, 1은 입력 또는 계약 확인 실패다. 실제로 등록 가능한 파일은 0건이고
  다운로드·업로드·공개 출처 표시의 실파일 검증을 하지 않았다.

실제 파일 검증을 재개하려면 최소 한 건의 **정확한 파일 URL 또는 제공자 사진 ID**, **숙소/객실 대상**, **권리자 또는
게시자와 지정된 공개 크레딧/출처**, **저장·공개 표시·재인코딩·리사이즈·크롭의 허용 범위**가 파일 단위로
연결된 증거를 받아야 한다. 공급자 답변이 여러 파일을 덮는다면 허용 대상 목록이나 식별 규칙이 필요하다.
확인 전에는 LiteAPI CDN을 기존 안전 다운로더의 허용 목록에 넣거나, LiteAPI 사진을 기존 공개 라이선스로 분류하지 않는다.

## AI 생성 예시 이미지로 격리 카탈로그 채우기

실제 파일 권리 검증과 별도로, 포트폴리오 데모에는 직접 만든 가상의 숙소 외관과 객실 이미지를 사용할 수 있다.
이번 예시 이미지는 기존 숙소와 무관한 완전 가상 장면이다. 각 이미지 중앙에 `DEMO IMAGE`가 들어 있고,
공개 API의 대체 텍스트에도 **실제 숙소·객실 사진 아님**을 넣는다. ADMIN에는 AI 생성 출처를 보존한다.
기존 공개 Attribution은 승인된 외부 사진의 라이선스 전용이므로 이 이미지에 가짜 외부 라이선스를 붙이지 않는다.

```sh
node scripts/integration/run.mjs --catalog-demo-media=liteapi-backup-XXXXXX
```

이 모드는 승인된 180일 텍스트 백업을 새 격리 MySQL에 복원하며, `.local/catalog-demo-images/demo-stay.png`와
`demo-room.png`만 사용한다. 외관 1장은 숙소 앨범에, 가상 객실 1장은 객실마다 별도의 대표 이미지로 등록한다.
각 앨범의 최신 ETag와 기존 ADMIN multipart를 사용하며, 실패한 쓰기를 자동 재실행하지 않는다.
관리자 원천 표시, 캐시를 거친 공개 상세, 대표 이미지와 실제 파일 응답을 대조한다.

등록한 DB와 저장 파일의 쌍은 `.local/liteapi-generated-media-*/`에 남는다. `database.sql`, `media/`,
`media.json`, `manifest.json`을 함께 유지한다. 성공 시 실행기가 생성한 컨테이너·볼륨은 정리하며, 기존 개발 DB,
숙소 활성 상태, 기본/일일 가격, 재고·예약은 바꾸지 않는다. 임시 ADMIN은 백업 전에 제거한다.
이 산출물과 원본 이미지는 Git에서 제외하고, 실제 LiteAPI 사진 검증·권리·배포 증거로 사용하지 않는다.
실제 격리 실행에서는 숙소 1곳과 객실 16개에 총 17건을 등록했다. 원본은 별개의 이미지 2장이고, 객실 16개의
이미지는 같은 예시 원본에서 각각 별도의 Media ID와 파일로 저장됐다.

## 브라우저에서 데모 카탈로그 확인 (#420)

위와 같은 입력으로 로컬에서만 미리보려면, Boot JAR 빌드와 프론트 의존성 설치 후
저장소 루트에서 다음 명령을 실행한다.

```sh
node scripts/integration/run.mjs --catalog-demo-media=liteapi-backup-XXXXXX --hold
```

실행기가 새 격리 DB에 텍스트를 복원하고 데모 사진을 다시 등록한다. 이 실행의 숙소·객실만
임시로 활성화하고, Vite를 통해 활성 숙소/객실 목록, 대표 이미지, 각 PNG 응답을 확인한다.
터미널에 주소가 뜨면 [로컬 미리보기](http://127.0.0.1:15199/)를 연다. 표본은 숙소 한 곳이며
요금과 재고도 실제 판매 데이터가 아닌 데모 값이다. 예약 날짜는 백업의 데모 재고 범위 안에서 조회한다.

Enter를 누르면 이 실행의 자원만 정리한다. 미리보기는 개발 Compose, 기존 회원·숙소·예약,
기존 DB와 Media 백업에 쓰지 않으며 활성화된 백업도 새로 만들지 않는다.
기존 개발 카탈로그를 전환하는 절차나 운영 배포 승인으로 사용하지 않는다.

## 파일별 승인과 소유자 확인

1. [#396 정규화 결과](catalog-normalization.md)의 숙소 또는 객실 키가 하나만 존재하고 `valid`인지 확인한다.
   같은 이름, 지역, 파일명, 제3자 페이지에 같이 실렸다는 사실만으로 객실과 연결하지 않는다.
   사진이 가리키는 대상을 수동 확인한 기록(`matchRef`)과 정확한 ADMIN 대상 종류/ID를 연결한다.
2. 파일의 원본 URL, 제목, 공개 저작자 표기, 라이선스, 확인 UTC 시각, 용도 조건과 별도 권리 증거(`evidenceRef`)를
   검토한다. 보존·공개·재인코딩·리사이즈·표시 크롭을 **모두** 허용한 것이 확인돼야 한다.
   증거 ID는 권리 자동 검증이나 법적 허가를 뜻하지 않는다. 원문 동의서·연락처는 별도 보호 경로에 남긴다.
3. 승인된 바로 그 바이트의 SHA-256을 기록한다. 제공자 권리 기록·사진 내용·확인한 바이트의 짝이 바뀌면
   새 검토가 필요하다. 사진 없는 대상은 이미지 미제공 상태를 유지한다.

| 출처 | 이번에 준비한 허용 범위 |
| --- | --- |
| TourAPI | [서비스 조건](https://www.data.go.kr/data/15101578/openapi.do?recommendDataYn=Y)과 개별 파일의 [공공누리 1유형](https://www.kogl.or.kr/info/licenseType1.do) 표기·권리를 확인한다. CI/BI 사용이나 제3자 권리를 자동 허용하지 않는다. [공공누리 3유형](https://www.kogl.or.kr/info/licenseType3.do)은 변경 제한으로 현재 재인코딩/크롭 경로에 넣지 않는다. |
| Wikimedia Commons | [파일별 라이선스와 저작자/원본 출처](https://commons.wikimedia.org/wiki/Commons:Reusing_content_outside_Wikimedia)가 검토된 CC BY 4.0만 이 계약에 포함한다. 미확인, ND, NC 및 CC BY-SA는 현재 경로에서 제외한다. BY-SA의 변형물 동일조건 처리 같은 별도 의무를 이번에 검증하지 않았다. |
| 다른 출처 | OSM은 위치 보완 후보이며 사진 권리 근거가 아니다. 숙소 공식 사진도 권한과 해당 파일 조건을 별도로 증명하고 지원 계약을 추가하기 전에는 사용하지 않는다. |

## 오프라인 계획과 다운로드 경계

`node scripts/catalog/media-intake.mjs plan <normalized-id> <review-id>`는
`.local/catalog-normalized/<normalized-id>/{manifest,normalized}.json`과
`.local/catalog-media-reviews/<review-id>.json`을 사용한다. 결과는 stdout에서 합성 행의 준비/제외 사유만 보여 준다.
Raw, normalized 결과, 서비스 DB, 실제 Media 파일과 볼륨은 변경하지 않으며 `live`는 거절한다.
합성 Dataset과 키는 실제 배포나 ADMIN 등록 입력이 아니다.

리뷰 파일은 버전 1, `classification: "synthetic"`, `datasetSha256`(정규화 manifest의 normalizedSha256),
`images` 배열을 사용한다. 각 행에는 다음을 명시한다.

- `assetId`, `owner: { type, id, key }`(기존 대상 종류/ID와 #396 키), `altText`
- `downloadUrl` (원본 바이트), `source` (공개 권리 페이지)
- `rights: { title, author, license, checkedAt, evidenceRef, matchRef, sha256, storageAllowed,
  publishAllowed, reencodeAllowed, resizeAllowed, cropAllowed }`

입력 해시·범위·권리가 맞지 않으면 계획에서 제외한다. 동일 소유자에서 원본 SHA-256 또는 asset ID가 중복되면
임의 선택 없이 보류한다. 서로 다른 소유자가 각각 근거를 갖춘 같은 바이트를 사용하는 경우 공유 저장 키를 만들지 않는다.

다운로더는 별도 스크립트 모듈로만 존재한다. 현재 후보는 TourAPI 이미지 호스트 `tong.visitkorea.or.kr`,
Commons 이미지 호스트 `upload.wikimedia.org` 한정이다. 와일드카드·IP URL·임의 포트·인증 정보·query를
허용하지 않고 기본 TLS 검증을 유지한다. 최대 두 번의 이동마다 URL과 DNS를 재검사하고, 검증한 공인 IPv4로
연결을 고정한다. private/loopback/link-local/예약 범위 및 IPv6는 거절한다. 요청 전체 최대 5초, JPEG/PNG MIME과
헤더/치수, 10MiB·8192px·16M픽셀, 원본 SHA-256을 검사한다. 헤더 검사는 완전 디코딩이 아니다.
실제 연결 허용은 #401 이후 공급자·호스트·[호출량/식별 지침](https://www.mediawiki.org/wiki/Wikimedia_APIs/Rate_limits)
및 egress 정책을 재검토한 다음 별도 작업에서 추가한다.

## 기존 ADMIN 저장과 공개 표시

- 서버는 기존 ADMIN multipart와 강한 If-Match를 사용한다. 승인된 속성만 버전 접두어 `media-credit-v1:`를 붙인
  JSON으로 기존 `rightsRecord`에 보관하고, `source`에는 지원 출처 페이지 URL을 넣는다. 기존 자유 형식 기록은
  그대로 유지하고 공개하지 않는다. 구조화된 레코드는 승인 항목, 소유자 종류/ID 및 업로드한 **재인코딩 전**
  SHA-256이 일치하지 않으면 `MEDIA_009`로 거절된다. 사진 없는 레코드에 크레딧만 덧붙일 수 없다.
- 구조화된 사진은 메타데이터 PUT으로 alt만 수정할 수 있다. 같은 소유자 안에서 구조화된 원본 해시가 이미 있으면
  `MEDIA_010`이다. 다른 소유자는 승인된 각자의 소유자 기록, 별도의 ID·UUID 파일을 사용한다. 레거시 파일이나
  인코딩만 바뀐 동일 픽셀까지 전역 중복 판정하는 계약은 아니다.
- 기존 [파일 수명주기](../architecture/media-management.md)의 decode/재인코딩, 소유자별 최대20장, precommit intent,
  실패 시 정리, 참조 확인 후 삭제, after-commit owner cache eviction을 그대로 사용한다.
  예약·검색·스키마/캐시 prefix를 바꾸지 않는다. 외부 사진을 등록하기 전 모든 읽기 인스턴스가 attribution 필드를
  지원해야 하고, DB/응답을 우회한 파일 복사나 직접 SQL 삽입은 사용하지 않는다.
- 공개 `MediaResponse.attribution`에는 제목·저작자·라이선스·출처 페이지 URL만 내려간다. 내부 증거, 체크섬, 권리
  원문, 저장 키는 전달하지 않는다. 카드는 사진이 로드된 경우에만 짧은 크레딧, 기존 전체/객실 Gallery는 제목·변경 안내,
  원본과 라이선스 링크를 표시한다. 이미지 자체의 URL은 기존 same-origin Media ID를 유지한다. 미제공·로드 실패는 대체
  UI를 보여주고 링크도 숨긴다. Gallery 열기·대표 순서·예약 선택이나 포커스 계약은 바꾸지 않는다.

## 재현과 검증 경계

합성 HTTP 서버로 승인된 이동, 주소 검증, 크기·형식·시간·해시 거절을 검증한다.
`node --test scripts/catalog/media-intake.test.mjs` 및 Backend Media 전용 스위트, Frontend 테스트와 빌드를 실행한다.
저장 실패/DB 실패, 같은 파일을 가진 다른 소유자의 참조 보호, 캐시 갱신은 각각 격리 테스트에서 확인한다.
실제 외부 승인 파일·운영 호출·사용자 최종 UI 검수는 포함하지 않는다.
