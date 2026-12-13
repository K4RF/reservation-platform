# Nuitée Connect (LiteAPI) 읽기 전용 검증

**판정: 객실 식별 기술 검증 통과 · 실데이터 텍스트 파일럿 검토 가능 · 배포용 Dataset 미생성.**
TourAPI의 제한 표본에서 객실 코드가 비어 있어 별도 공급자를 평가했다. 기존 TourAPI 수집, 합성 정규화·Import,
Flyway V1–V6, 서비스 DB·Media를 변경하지 않았다. 이 검증 결과는 배포 가능한 Dataset이나 권리 증거가 아니다.

## 인증과 표본

- 공급자: Nuitée Connect (구 LiteAPI), `https://api.liteapi.travel/v3.0`의 [`X-API-Key` 인증](https://docs.nuitee.com/reference/authentication).
  샌드박스만 사용했다. [FAQ](https://docs.nuitee.com/docs/faq)는 샌드박스 초당 5회를 안내하고 운영 한도는 계정 대시보드에서
  확인하도록 한다. 정적 데이터에 더 엄격한 제한이 있다는 [통합 가이드](https://docs.nuitee.com/docs/hotel-integration-guide)를
  고려해 이 도구는 순차 최대 4회, 요청 간 약 1.25초 대기, 자동 재시도 없음으로 제한한다. 429에서는 멈춘다.
- 계정이 지정된 키는 보호된 프로세스의 `LITEAPI_API_KEY`로 주입하거나 기존 Git 제외 경로
  `.local/catalog-credentials/liteapi.key`에 값만 한 줄로 둔다. 환경변수가 비어 있거나 잘못되면 로컬 파일로 대체하지
  않는다. Spring, React, 컨테이너, CI에서는 이 키를 요구하지 않는다. Git이나 팀 문서에 키를 넣지 않는다.
- 루트에서 아래 명령을 실행한다. 응답 본문이나 실제 숙소·객실 식별값을 저장·출력하지 않는다. 사진 URL을 방문하지 않고
  요금·예약·결제·운영 API를 호출하지 않는다. 합성 테스트는 키 없이 실행한다.

```sh
node scripts/catalog/liteapi-probe.mjs --confirm=sandbox-read-only
node --test scripts/catalog/liteapi-probe.test.mjs
```

| 검증 | 실제 샌드박스 표본 | 판정 |
| --- | --- | --- |
| 인증 / 한국 숙소 | HTTP 200, [숙소 목록](https://docs.nuitee.com/reference/get_data-hotels)의 `countryCode=KR`, `cityName=Seoul`로 3곳 확인 | Pass |
| 숙소 ID / 상세 | [숙소 상세](https://docs.nuitee.com/reference/get_data-hotel) 1곳의 `data.id`가 목록 `data[].id`와 일치. 이름·주소·서울 응답 확인 | Pass |
| 객실 ID / 소속 | `data.rooms[].id` 16개, 각각 `hotelId`가 조회 숙소와 일치. Rate/Offer ID 미사용 | Pass |
| 객실명 / 정원 | [객실 필드 설명](https://docs.nuitee.com/docs/room-details)의 `roomName`과 양의 정수 `maxOccupancy`가 16개 모두 존재 | Pass |
| 반복 / 중복 | 동일 상세 3회에서 ID·이름·정원 일치, 중복 없음, 관측된 응답 순서도 일치. 순서는 비교 결과일 뿐 식별자가 아님 | Pass |
| 장기 ID 안정성 | 단기 반복 성공과 별개. 공급자 보장, 병합·삭제·교체 시 계약 변경은 확인되지 않음 | Unverified |
| 객실 선택값 | 설명 16, 침대 15, 유효 면적 12, 전망 0, 편의시설 배열 16 | Pass (표본 범위) |
| Media 제공 | 숙소 이미지 배열 및 객실 사진 배열(16개) 관측. 실제 파일·권리·저작자는 검증하지 않음 | Pass (메타데이터만) |

후속 사용이 승인된다면 `liteapi` 공급자 범위의 숙소 키와 `(provider, hotelId, room.id)` 객실 키를 사용한다.
동일 숙소가 다른 공급자에 있어도 이름·주소로 자동 병합하지 않는다.

## 보호된 텍스트 파일럿

프로젝트 소유자가 공급자의 이메일 사용 승인을 받았다고 확인했다. 이메일 원문·계정 정보는 저장소에 보관하지 않는다.
이 작업에서는 허용 범위를 확대해 해석하지 않고 샌드박스의 서울 숙소 1곳 텍스트만 로컬 검토용으로 준비한다. 사진,
공개 배포, 보존기한, 시뮬레이션 가격·재고 병기는 각각 계약 조건과 대조해야 한다. 로컬 실행 결과는 사용 허락서가 아니다.

```sh
node scripts/catalog/liteapi-text-pilot.mjs --confirm=provider-approved-local-text
```

- 같은 숙소를 3회 읽어 객실 관계·ID·이름·정원 일치를 확인한 뒤, Git에서 무시된
  `.local/catalog-liteapi-pilot/pilot-*/`에 `raw.json`, `normalized.json`, `manifest.json`을 만든다.
  Raw는 전체 응답이 아닌 허용 필드 투영이다. 사진 URL, 요금, 재고, 연락처 필드, 운영 안내문은 보존하지 않는다.
  manifest에는 문서화한 API 경로, UTC 수집 시각, 선택 범위와 해시를 기록한다. 쉘에는 집계와 경로만 출력한다.
- 서울 주소에 명시된 단일 구 표기만 매핑한다. `checkinCheckoutTimes.checkin_start/checkout`의 명시적 시각만 24시간제로
  변환하고, 누락·시간 범위·상충은 보류한다. 설명은 정해진 표시 태그만 일반 텍스트로 변환한다.
  불명 마크업, 링크, 길이 초과 또는 필수값 누락이면 보류하며 설명을 임의로 쓰거나 잘라 맞추지 않는다.
- 실제 샌드박스 숙소 1곳과 객실 16개가 검토 가능 상태였다. 객실명·정원·공급자 키는 채택했지만 기본 가격/재고와
  사진은 추가하지 않았다. 두 파일의 해시는 manifest와 대조한다. 기존 합성 Import에서는
  `liteapi-isolated-text-pilot`을 계속 거절한다. 검토 가능은 MySQL 적용이나 배포 가능을 뜻하지 않는다.

## 저장·공개 판단

[샌드박스 FAQ](https://docs.nuitee.com/docs/faq)는 개발·프로토타입 검증을 안내한다.
[Hotel Integration Guide](https://docs.nuitee.com/docs/hotel-integration-guide)는 온라인 여행 서비스의 통합에서 조건에 맞는
정적 숙소 데이터의 로컬 동기화를 설명한다. 이것은 실예약 없이 공개하는 이 프로젝트의 사용 허가나 데이터 라이선스가
아니다. [Connect 서비스 약관 공개 경로](https://www.liteapi.travel/terms/)에서 검색 가능한 약관 문구는 여행 서비스 목적의
제한적 사용과 범위 밖 저장·재배포·타 데이터셋 매핑 제한을 안내한다. 현재 주소는 제품 페이지로 리디렉션되므로 최신 계정별
계약·예외는 확인되지 않았다. [API 요금·이용 정책](https://docs.nuitee.com/reference/api-pricing-usage-costs)의 표준
사용량 조건도 실제 예약을 하지 않는 공개 데모의 사용 권한이나 무과금 보장이 아니다.

| 용도 | 판정 | 이 프로젝트에서의 처리 |
| --- | --- | --- |
| 로컬 샌드박스 개발·API 평가 | ALLOWED | 제한된 읽기 호출과 비식별 집계만 |
| Raw 저장 / 자체 MySQL | RESTRICTED | 소유자가 보고한 허가에 따라 로컬 텍스트 투영만 보존. 전체 원문 저장 및 실제 DB Import는 미실행 |
| 장기 보관 / 계약 종료 뒤 보관 | UNVERIFIED | 보존기한과 종료 시 삭제 의무를 공급자에 확인 |
| 공개 포트폴리오 표시 / 출처 표시 | UNVERIFIED | 공개 데모 범위와 필수 표기 형식에 대한 계정별 근거 필요. 기존 권리 고지를 제거하지 않음 |
| 공개 Dataset 재배포 / 외부 공급자와 매핑 | NOT ALLOWED (별도 허가 없을 때) | 원문·ID 목록·Dataset 공유나 타 데이터 병합 금지 |
| 실가격과 분리한 시뮬레이션 요금 / 재고 | UNVERIFIED | 이 공급자의 실데이터와 함께 표시해도 되는지 별도 확인 |
| 이미지 다운로드 / 재인코딩 / Resize / Crop | UNVERIFIED | URL 관측과 파일별 사용 허락을 구분. 다운로드·재가공·공개 미실행 |

문의할 내용: 실제 예약이 없는 공개 포트폴리오에서 한국 숙소·객실 정적 필드와 공급자 키를 보관·표시할 수 있는지,
발급 환경과 사용 한도, 허용 필드·보존기한·종료 시 삭제, 출처 표시, 시뮬레이션 요금·재고 병기의 허용 여부.
사진은 별도 파일 근거가 없으면 기존 대체 UI를 사용한다. 사진 없는 텍스트 파일럿도 텍스트 허가를 먼저 받아야 한다.

## 잔여 이슈

- [#397](https://github.com/K4RF/reservation-platform/issues/397): 기존 파일별 권리·대상 매칭·출처 계약 유지. 실제 등록은 보류.
- [#402](https://github.com/K4RF/reservation-platform/issues/402): 로컬 텍스트 파일럿 준비. 배포용 Dataset 및 Mock 교체는
  보류. 기존 격리 가드 유지, LiteAPI 파일럿의 별도 입력 경로, 최초·반복 Import·복구, 변경 대상 별도 승인이 필요하다.
- [#400](https://github.com/K4RF/reservation-platform/issues/400): #402의 승인 Dataset과 재현 증거가 들어온 뒤 독립 검증한다.
