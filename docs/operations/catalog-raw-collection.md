# 외부 숙소 카탈로그 Raw 수집 준비 (#395)

**수동 `live` 명령은 승인된 계정으로 제한된 Raw 필드만 로컬에 저장한다.**
등록·배포용 Dataset이 아니며 서비스 DB, 예약·재고 및 사진 저장소에 쓰지 않는다.
실제 배포 Dataset 생성·교체는 [#402](https://github.com/K4RF/reservation-platform/issues/402) 범위다.

## 후보 공급자 계약과 보류 기준

[공공데이터포털 KorService2 명세](https://www.data.go.kr/data/15101578/openapi.do?recommendDataYn=Y)의
한국관광공사 국문 API는 인증키가 필요한 후보 공급자다. 공개 명세에 개발 자동 승인/운영 심의,
개발계정 신청 트래픽 1,000 및 운영 증설 신청이 표시되지만, 이것은 이 프로젝트의 승인 또는 확정 할당량이 아니다.
#401에서 승인 계정의 일일 한도·리셋 시각/시간대·초당 한도·사용 중인 다른 클라이언트의 몫을 확인한다.

| 엔드포인트 | 공개 요청 계약 / 이 구현의 경계 |
| --- | --- |
| `searchStay2` | 법정동 시도 `lDongRegnCd`, 페이지와 제목순 정렬. 숙소만 후보로 수집하며 이미지 유무로 목록을 걸러내지 않는다. |
| `detailCommon2` | 명시 `contentId`로 공통정보 조회. 합성 계약에서 반환 ID를 재확인한다. |
| `detailIntro2` / `detailInfo2` | `contentId`와 숙박 `contentTypeId=32`로 소개/반복정보 조회. 공급자의 객실 존재·필수 필드 제공률은 미확인이다. |
| `detailImage2` | `contentId`와 `imageYN=Y`로 이미지 메타데이터·공공누리 표시 조회. 응답 속 URL을 따라가거나 이미지를 받지 않는다. |
| `ldongCode2` / `areaBasedSyncList2` | 법정동 코드/동기화 후보. 코드를 추정하거나 비표출·변경 응답을 삭제 신호로 적용하지 않는다. 이 버전은 두 엔드포인트를 호출하지 않는다. |

공개 요청·Swagger 스키마와 **실제 응답 형식**은 구분한다. 합성 계약의 `response.header.resultCode`,
`response.body.pageNo/numOfRows/totalCount/items.item`, `contentid`, `modifiedtime`, 반복정보
`roomcode`, 이미지 `serialnum/cpyrhtDivCd`는 #401 인증 표본에 맞춰 검토해야 한다. 응답의 수정시각은
원본 문자열(없으면 null)로 남기며 시간대를 추정하지 않는다. 표시명·순번은 ID 대체재가 아니다.

| 출처 | 보존·가공·재배포·표시 결정 |
| --- | --- |
| TourAPI | 데이터 상세 페이지의 이용허락 표시를 개별 사진에 그대로 적용하지 않는다. 각 원본·개별 사진의 저장/가공/재배포와 출처 표시 근거를 별도로 확보한다. [공공누리 3유형](https://www.kogl.or.kr/info/licenseType3.do)은 변경 금지이므로 기존 JPEG/PNG 재인코딩 경로에 넣지 않는다. 1유형 표시도 제3자 권리/용도 조건을 자동 승인하지 않는다. |
| OSM | 위치 보완 후보만. [ODbL/출처 표시](https://www.openstreetmap.org/copyright), 파생 DB 공유 조건 및 [공개 Nominatim 사용 정책](https://operations.osmfoundation.org/policies/nominatim/) 검토 전에는 조회하거나 병합하지 않는다. |
| Wikimedia Commons | [파일별 권리와 표시](https://commons.wikimedia.org/wiki/Commons:Reusing_content_outside_Wikimedia), 변형·동일조건·저작자·원본 페이지와 [API 한도](https://www.mediawiki.org/wiki/Wikimedia_APIs/Rate_limits) 확인 전에는 내려받지 않는다. |

실제 호출 활성화 시 승인된 계정 키는 서버 환경 등 보호된 비밀 주입으로만 받고, **디코딩된 키**를 고정
HTTPS 호출 주소의 `serviceKey`에 한 번 인코딩해야 한다. `probe`와 `live`만 로컬 키를 읽는다.
키가 붙은 요청 URL은 전송에만 사용하고, manifest에는 키 없는 출처 URL만 남긴다. Redirect, 임의 공급자/호스트,
응답 URL을 따라가는 동작은 지원하지 않는다. 외부 연결에서 프록시/수집기까지 URL query를 로깅하지 않도록
운영 경계를 확인한다. 오류 본문·응답 메시지·내부 예외 원문은 출력하거나 저장하지 않는다.

## 인증된 제한 표본 — 2026-12-12

키 문자열만 Git에서 제외되는 `.local/catalog-credentials/tourapi.key`에 둔다. 별도 CI Secret이나
Git 커밋으로 올리지 않는다. 열린 셸의 HTTP 디버그 로깅을 끄고 수동으로 실행한다.

```sh
node scripts/catalog/collect.mjs probe
node scripts/catalog/collect.mjs probe --detail-index=2
```

1회 실행은 서울 목록 두 페이지(페이지당 2개)와 한 숙소의 상세 네 종류까지 **최대 6회** 순차 요청한다.
첫 오류에서 재시도하지 않고 멈춘다. 객실 식별자가 비어 있으면 객실 응답을 거부하고, 독립적인 이미지
메타데이터 확인까지 끝낸 뒤 `partial`(종료 2)을 보고한다. 위치는 표본을 고르기 위한 것이지 객실 ID가 아니다.
집계만 출력하며 키가 포함된 URL·응답 원문·이미지 파일·Raw 체크포인트는 남기지 않는다.

- 실제 목록 2페이지의 숙소 4건은 서로 다른 ID였고, 공통·소개 상세의 ID는 요청과 일치했다.
  응답은 성공 코드 `0000`, 숫자형 페이지 값과 `items.item` 배열을 사용했다. 요청 2행에 단건 응답은
  `numOfRows: 1`, 빈 응답은 `numOfRows: 0`·`items: ""`이었다. 파서는 요청 크기 또는 기대 행 수와
  일치하는 경우만 허용하며, 누락과 중복 검사는 유지한다.
- 두 번째 숙소의 반복정보는 9건을 보고했으나 조회한 2행의 `roomcode`는 비어 있었다. 이름·위치·순서로
  키를 대체하지 않는다. 같은 숙소의 이미지 메타데이터 첫 2행은 `serialnum`과 권리 코드가 있었지만,
  파일 자체나 재배포 허락은 검증하지 않았다. 표본 수치는 지역 전체 제공률이 아니다.
- 인증 성공은 계정의 한도나 파일별 권리 승인과 별개다. 계정의 트래픽 1,000 및 API 이용범위 표기는
  사용자가 확인했다. 파일별 권리를 대신하지 않으며, 공급자의 정확한 리셋 시각은 가정하지 않는다.

## 승인된 라이브 Raw 수집과 재개

```sh
node scripts/catalog/collect.mjs live seoul-pilot --confirm=local-raw --max-requests=3
node scripts/catalog/collect.mjs live seoul-pilot --confirm=local-raw --max-requests=20
```

- 범위는 서울 목록 첫 페이지(최대 숙소 2개), 숙소별 공통·소개·객실·이미지 각 최대 2페이지다.
  잘린 대상은 `truncatedStreams`에 집계하며 `complete`는 이 제한 범위의 완료를 뜻한다. 전수 수집이 아니다.
- `.local/catalog-live/<run-id>/`는 합성 Raw와 분리되어 있고 Git에서 제외된다. 저장하는 Raw는 **허용 필드 투영**이다.
  숙소 이름·주소·법정동 등 텍스트와 객실 근거, 이미지 일련번호·권리 코드만 해당 범위에서 보존한다.
  직접 연락처/별도 URL 필드, 이미지 파일, 전체 공급자 원문, 요청 키는 저장하지 않는다. manifest에는 키 없는 출처 URL,
  시각·버전·ID·페이지 집계, 공급자 응답 해시(`upstreamSha256`)와 저장 파일 해시(`sha256`)를 구분해 기록한다.
- 페이지 원래 건수를 검증한 뒤 `roomcode`가 비어 있는 객실만 `room-identity-missing`으로 제외한다.
  누락 위치는 진단용으로만 남기고 Raw 항목·객실 ID로 사용하지 않는다. 다른 형식 오류, 타 숙소 ID, 중복, 페이지
  건수 불일치는 중단한다. 다음 페이지 선택에는 제외 전 공급자의 페이지 정보와 총건수를 쓴다.
- 실행당 최대 20회, 같은 로컬 작업공간의 모든 실행 ID를 합쳐 최근 24시간 최대 40회, 요청 간 1.25초 이상이다.
  재시도도 예산에 포함되며, HTTP 429/공급자 한도 초과 시 다른 실행 ID에도 대기를 적용한다. `Retry-After`가 없으면
  24시간 보수적으로 멈춘다. 이 로컬 제한은 다른 프로그램·PC의 호출을 집계하지 않는다.
- 3회에서 정상 중단(`2`)한 뒤 같은 ID로 재개한다. 체크포인트·Raw 해시가 일치하는 기존 페이지는 다시 요청하지 않는다.
  실제 검증에서는 최종 11개 페이지 저장, 객실 ID 누락 4행, 기존 3페이지 불변, 완료본 재실행 시 추가 요청 0회를 확인했다.
  파일/예산 원장이 손상됐거나 잠금 소유가 불명확하면 중단한다. 예산 파일을 삭제해 요청 제한을 우회하지 않는다.

## 합성 CLI 실행과 재개

Node 24로 저장소 루트에서 실행한다. 아래 run ID는 예시이므로 새 실행은 쓰지 않은 ID를 지정한다.

```sh
node scripts/catalog/collect.mjs demo catalog-example --max-requests=3
node scripts/catalog/collect.mjs demo catalog-example
```

- 첫 명령은 최대 3번 시도 후 `paused`(종료 2)로 체크포인트를 남긴다. 동일 ID로 재개하면 검증을 통과해
  커밋된 페이지는 다시 요청하지 않는다. `complete`(종료 0)인 실행도 다시 요청하지 않는다.
  오류는 종료 1과 제한된 코드로 확인한다. 합성 CLI에는 실제 Dataset 가져오기나 DB 쓰기 옵션이 없다.
- `.local/catalog-raw/<run-id>/manifest.json`은 체크포인트 겸 보고서다. 공급자·버전·`synthetic` 구분,
  페이지·행·빈 응답·Media 검토 제외 수, 안전한 실패 위치, 수집시각·원본 수정시각, 콘텐츠/행 ID 및
  페이지별 SHA-256을 남긴다. `raw/<sha256>.json`에는 커밋 대상인 합성 응답 바이트만 보존한다.
  `manifest.json`은 이 Raw 아티팩트의 인덱스이며 정규화 Dataset이 아니다. 정규화·가격/재고·Media 파일은
  별도 단계에서 만들어야 하고, Raw 디렉터리에 쓰지 않는다. 합성 아티팩트는
  [정규화 검토](catalog-normalization.md)의 격리 입력으로만 쓰며 실제 Dataset이나 배포에는 쓰지 않는다.
- 수집 범위와 체크포인트 지문이 바뀌거나 Raw가 누락·변경되면 요청하기 전에 중단한다. Raw를 먼저 쓰고
  manifest를 원자적으로 교체한다. 강제 종료로 manifest에 없는 Raw가 남을 수 있으며, 해당 파일은 완료 근거가 아니다.
  같은 실행의 병렬 쓰기는 `run.lock`이 차단한다. 비정상 종료 후에는 실행 프로세스 종료와 경로 소유권을
  확인한 뒤 그 실행의 lock만 처리한다. 자동 복구나 전역 삭제는 하지 않는다.
- 합성 실행의 기본 한도는 **실행 ID당** UTC 일일 100회/요청 간 50ms다. 재시도도 요청 예산에 포함되고,
  시도 직전 체크포인트에 반영한다. 잠시 실패한 요청은 최초 포함 최대 3회(250/500ms Backoff)다.
  `Retry-After` 또는 제공자 한도 응답이면 대기를 저장하고 중단한다. 테스트에서 쓰는 UTC 날짜 경계,
  제한 수와 간격은 공급자 정책이 아니다. 실사용 전에는 계정 단위로 여러 실행과 프로세스가 공유하는
  예산·시간대·대기 장치를 검증해야 한다. 새 run ID로 한도를 우회하지 않는다.
- 페이지 번호·크기·총 건수·기대 행 수·동일 스트림 ID 중복을 대조한다. 오류 응답이나 schema drift는 통과시키지
  않는다. 외부 페이지는 원자적 스냅샷이 아니므로, 건수와 중복 검사만으로 동시 변경 중 누락을 모두 증명할 수
  없다. #401 후 실제 데이터의 안정 정렬·동기화 재조정과 이탈 정책을 결정한다.

## 운영 전 승인·검증

1. #401의 승인된 제한 표본으로 응답 형태, 객실/시설/이미지 필드와 안정 ID를 확인한다. 원문 보존이 허용된
   응답 단위와 보존기간, 수정·재배포·출처 표시, 제3자 권리, quota 및 저장 담당을 문서화한다.
   혼합 권리의 응답은 일부 필드가 자유롭다는 이유로 원문 전체를 저장하지 않는다.
2. 승인된 범위에서만 위 로컬 제한 수집을 실행한다. 배포용 확대 수집과 실제 등록은 별도로 검토한다. 공유 증거는
   키와 권리 제한 원문을 제외한다. 운영 런타임, Vite, Spring, MySQL/Redis/Kafka, 예약/조회 코드에는
   이 수집기가 등록되어 있지 않다. 수집 실패는 기존 카탈로그나 예약의 읽기·쓰기에 영향을 주지 않는다.

로컬 검증: `node --test scripts/catalog/*.test.mjs`. CI의 **Isolated Runner Tests**도 이 suite를 실행한다.
성공·재개·중복/누락·시간 제한·응답 변경·호출 예산·오류 분류는 합성 응답 검증이며, 공급자 실측은 아니다.
