# 숙소·객실 카탈로그 정규화와 품질 보고 (#396)

실제 공급자와 필드 매핑은 [#401 표본 검증·인계](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/operations/catalog-source-validation.md)를 참고한다.
명세에서 확인한 필드가 실제 값이나 공개 승인을 보장하지 않으며, 이 정규화 경로는 합성 범위를 유지한다.

완료된 [#395 합성 Raw](catalog-raw-collection.md)를 **오프라인에서 읽어** 정규화 후보와 품질 보고서를 만든다.
모든 결과는 `classification=synthetic`, `publishable=false`다. `valid`는 이번 규칙을 통과했다는 뜻이며,
실제 숙소·판매가·영업 여부·사용권이나 배포 가능성을 보증하지 않는다. 실제 공급자 인증 표본과 권한은
[#401](https://github.com/K4RF/reservation-platform/issues/401)을 기다린다.
기존 DTO·Entity·DB 스키마를 변경하지 않았으므로 Flyway V5는 추가하지 않는다.

## 범위와 지역 표준화

시도 2자리와 시군구 3자리를 연결한 **법정동 계열 시군구 접두 코드**를 사용한다. 아래는 전체 지역 마스터가
아닌 이 버전의 6개 대표 지역 허용 목록이다. 같은 시도의 나머지 시군구, 이전 코드, 행정동 코드,
TourAPI 구 `areaCode`는 자동으로 보정하지 않는다. 코드를 누락하거나 명시 지역과 수집 범위가 충돌하면
보류하고, 형식은 맞지만 목록 밖이면 제외한다. 주소·숙소명·좌표로 지역을 추정하지 않는다.

| 검토 지역 | 허용 시군구 접두 | 제품 `city` | 제품 `region` |
| --- | --- | --- | --- |
| 서울 | 11110, 11680 | 서울특별시 | 종로구, 강남구 |
| 부산 | 26350 | 부산광역시 | 해운대구 |
| 제주 | 50110, 50130 | 제주특별자치도 | 제주시, 서귀포시 |
| 인천 | 28185 | 인천광역시 | 연수구 |
| 강릉 | 51150 | 강원특별자치도 | 강릉시 |
| 경주 | 47130 | 경상북도 | 경주시 |

경계 근거: [행정표준코드 법정동 목록](https://www.code.go.kr/stdcode/regCodeL.do),
[수도권·광역시 시군구 코드 자료](https://www.data.go.kr/data/15134377/fileData.do),
[서울시 자치구 코드](https://data.seoul.go.kr/dataList/OA-15379/S/1/datasetView.do),
[LX 도로대장 강원·제주 코드표](https://krris.lx.or.kr/html/popup/2024_%EB%8F%84%EB%A1%9C%EB%8C%80%EC%9E%A5_%EC%9E%91%EC%84%B1_%EC%A7%80%EC%B9%A8.pdf#page=59),
[국립중앙도서관 경주시 코드](https://www.nl.go.kr/common/jsp/kormarc_2014/down/annex_5.pdf#page=4).
코드 근거 확인과 **TourAPI 실응답의 코드 표현 및 표본 검증**은 별개다.

`country=대한민국`과 `timeZone=Asia/Seoul`은 지원 코드가 확인된 경우에만 부여한다. `city`는
이 Dataset에서 광역 시·도를, `region`은 시·군·구를 나타낸다. 예를 들어 코드가 `11110`인 자료의
명시적 `서울`은 `서울특별시`와 합치하지만, 코드 없이 도시명만 있거나 이름과 코드가 충돌하면 보류한다.
이 도구는 기존 행을 다시 쓰거나 검색의 별칭 사전을 추가하지 않는다.
[자유 검색](../architecture/accommodation-integrated-search.md)의 `destination=서울`은 저장된
`서울특별시`에 부분 일치하지만, 정확 필터나 [자동완성](../architecture/accommodation-location-suggestions.md)이
반환하는 검색 파라미터에는 **저장된 전체 이름**을 쓴다. 여섯 튜플 모두 격리 서버에서 확인한다.

## 필드 계약

| 영역 | 정규화 규칙 |
| --- | --- |
| 숙소 필수 | 목록/공통 상세의 `title`, `addr1` 및 제공된 `addr2`, 공통 상세의 `overview`, 소개의 `checkintime/checkouttime` 후보 필드. 이름 100자, 설명 1,000자, 주소 255자 제한을 확인하고 자르지 않는다. 명시된 단일 24시간제 시각만 받아 초 단위로 표준화한다. 누락·범위·같은 두 시간은 보류한다. 목록/상세가 서로 다른 값을 주면 최신 값을 임의 선택하지 않는다. |
| 객실 필수 | 동일 숙소의 반복정보 `roomcode`, `roomtitle`(100자 이하), `roommaxcount`(정수 1~2,147,483,647) 후보를 쓴다. 표준 1박 가격은 양수 `DECIMAL(12,2)` 및 KRW의 증빙 있는 별도 입력을 요구한다. 시즌최저가를 표준 1박 가격으로 간주하지 않으므로 현재 Raw 어댑터는 가격을 채우지 않는다. 명시된 시뮬레이션 가격은 코어 규칙에서만 별도 상태로 확인한다. |
| 객실 선택 | `roomintro`와 단위 확인을 전제로 한 `roomsize2`를 합성 계약에서만 테스트한다. 실제 공급자 필드/단위는 #401 확인 전 미확정이다. 설명 1,000자, 침대/전망 각 100자, 면적 0.01~9,999.99㎡와 소수 둘째 자리까지 확인한다. 설명이나 이름에서 침대·전망을 추출하거나 다른 단위를 변환하지 않는다. |
| 편의시설 | 근거가 있는 명시적 값만 기존 Enum으로 매핑한다. 숙소는 PARKING/BREAKFAST/POOL/GYM/PET_FRIENDLY, 객실은 WIFI/AIR_CONDITIONER만 지원한다. 범위가 다른 시설은 이동하지 않는다. Raw 공급자 플래그의 의미는 미확정이라 자동으로 채우지 않는다. |
| 출처 검증 | WGS84 좌표 쌍은 문법/범위만 확인한다. 원본 분류와 수정시각은 검토 증거로만 남긴다. 수정시각은 달력 형식 검증 후 원문을 보존하고 시간대를 추정하지 않는다. 각 원본 페이지의 SHA-256·수집시각·키 없는 URL과 일치하는 행 ID를 연결한다. 좌표·분류·수정시각을 제품 DTO에 추가하지 않는다. |

`fieldStates`에서 `missing`(누락·빈 문자열·근거 없음), `explicit-none`(시설 없음이 명시됨),
`unsupported` 또는 `partial-unsupported`(미지원 시설), `invalid`(잘못된 값), `simulated`를 구분한다.
모르는 값을 빈 편의시설 배열, 기본 운영시간, 추정 정원·객실·가격으로 바꾸지 않는다.
검토 JSON의 금액·면적은 반올림하지 않는 정밀도 보존용 문자열이며 바로 등록 API에 넘길 형태가 아니다.

## 식별자와 품질 보고

- 숙소는 `[provider, contentId]`, 객실은 `[provider, contentId, roomcode]` 키를 사용한다.
  객실명 변경은 키를 바꾸지 않는다. ID가 없으면 **이름·목록 위치·해시로 키를 생성하지 않고 보류**한다.
  #395의 현재 TourAPI 후보 계약도 객실 ID 없는 Raw 페이지는 먼저 거절한다.
- 동일 출처 동일 ID가 한 번 더 등장하면 값이 같은 중복과 값이 다른 충돌을 나눠 표시한다.
  둘 다 보류하며 어떤 사본도 자동 선택하지 않는다. 같은 이름만으로 동일 숙소로 간주하지 않는다.
  서로 다른 출처의 같은 지역 코드·주소는 이름이 달라도 수동 비교 후보로 남긴다. 주소가 다르게 표기된
  중복을 전부 발견한다는 보장은 없고, 후보 탐지는 병합·갱신·삭제로 이어지지 않는다.
- 숙소 미확인·충돌 또는 제외는 하위 객실에 전파한다. 품질 보고는 여섯 지역 및 범위 밖/지역 미확인별
  숙소·객실의 `valid/held/excluded` 수와 사유, 충돌 참조를 제공한다. 한 행의 사유는 여러 개일 수 있다.

## 실행과 검증

Node 24에서 저장소 루트 기준, 새 실행 ID를 선택한다.

```sh
node scripts/catalog/collect.mjs demo normalization-raw-demo
node scripts/catalog/normalize.mjs raw normalization-review normalization-raw-demo
node --test scripts/catalog/*.test.mjs
```

최대 8개의 **서로 다른 실행 ID**를 지정할 수 있다. 완료 표시뿐 아니라 Raw manifest, 요청 순서·범위,
페이지/행 메타데이터와 원본 해시를 대조한다. 불완전하거나 손상된 실행은 보고서를 만들기 전에 거절한다.
결과는 별도 `.local/catalog-normalized/<output-id>/`의 정규화 후보, 품질 보고서, 입력·출력 해시를 묶은
manifest다. 같은 출력 ID를 덮어쓰지 않고 Raw 원본은 바꾸지 않는다. 기본 #395 합성 Demo는 필수 사실이
충분하지 않아 숙소 3건, 객실 3건을 모두 보류한다. 값이 충분한 후보와 여섯 지역·충돌·누락·제외는
별도 합성 Fixture로 확인한다. `node scripts/integration/run.mjs --locations`는 임시 환경에서
여섯 지역의 정확 필터·자유 검색·자동완성으로 확인한다. 실제 공유 DB, 매물 수집, Media 수집/저장과 배포는 하지 않는다.
