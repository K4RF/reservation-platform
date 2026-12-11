# 실제 숙소 데이터 공급자와 이용권리 검토 (#401)

검토일: 2026-12-10. [이슈 #401](https://github.com/K4RF/reservation-platform/issues/401).
**TourAPI를 1차 공급자로, 인허가·지자체 자료를 교차 검증용 2차 출처로 선택했다.** 승인된 키로 제한 표본을 조회했고,
실제 배포 Dataset과 사진별 사용 권리는 별도다. 검토 근거는 공식 페이지·공개 Swagger, 공개 사진 권리 페이지와
[인증된 지역별 집계](catalog-source-validation.md#인증-실측과-다음-모집-범위)다. 서비스 DB·Media는 변경하지 않았다.

## 공급자 역할과 권리

| 공급자 / 역할 | 접근과 한도 | 저장·수정·재배포·표시 결정 |
| --- | --- | --- |
| **Primary: 한국관광공사 TourAPI 국문 KorService2.** 숙소 이름·위치와 소개/반복/사진 후보를 연결한다. | [공공데이터포털](https://www.data.go.kr/data/15101578/openapi.do)의 별도 활용 승인과 서비스키가 필요하다. 아래 계정 확인 참조. | 포털의 데이터셋 표기는 사진과 제3자 권리를 일괄 승인하지 않는다. 출처·제공 기관·검토 날짜를 남긴다. 원문/가공값/공개 텍스트와 이미지 각각의 허용 범위를 확인한다. |
| **Secondary: 전국숙박업소표준데이터와 지자체 자료.** 인허가 상태·이름·주소의 독립 교차 검증에만 사용한다. | [행정안전부 표준데이터](https://www.data.go.kr/data/15155657/standard.do) 및 개별 기관이 공지한 파일/인증 API를 사용한다. 파일별 기준 시점, 제공 범위, 이용 조건을 확인한다. | 확인한 표준데이터의 포털 표시는 이용허락 제한 없음이다. 개별 지자체 파일의 표시와 제3자 권리는 별도로 확인한다. 원본 파일이나 불필요한 전화·연락처를 커밋하지 않는다. 검증 근거만 분리 보관하며 라이선스가 요구하는 표시 없이 공개하지 않는다. |
| **보완 후보: 숙소 공식 자료.** 객실 종류·침대·전망·객실별 시설 등은 운영자가 권한을 준 자료를 우선 확인한다. | 예: [공식 객실 목록](https://stay.shilla.net/mapo/accommodation/allRoom.do)의 공개 검색 색인에는 면적·전망·침대 항목이 있다. 페이지의 공개 열람이나 색인은 연동 허가가 아니다. | 운영자와 저작권자의 승인 기록에 대상 숙소/객실, 파일·텍스트, 접근 방식/한도, 저장 기간, 변형, 서비스 재배포, 출처, 철회 절차를 적는다. 승인 전에는 열람·사실 확인 단계에만 두고 복제·스크래핑하지 않는다. |
| **사진 보완 후보: Wikimedia Commons.** 파일별로 소재와 권리 확인에 쓴다. 객실 데이터 원본은 아니다. | 개별 File 페이지로 권리를 확인한다. API 도입 시 [Wikimedia 제한](https://www.mediawiki.org/wiki/Wikimedia_APIs/Rate_limits)을 재확인한다. 검토 시 미식별 10회/분, 정책을 충족하는 User-Agent의 비인증 Client 200회/분 그룹이 안내돼 있다. 식별자·실제 정책·`Retry-After`를 준수한다. | [재사용 안내](https://commons.wikimedia.org/wiki/Commons:Reusing_content_outside_Wikimedia)는 파일별 조건과 별도 권리를 요구한다. CC BY 4.0은 저작자·라이선스 링크·변경 표시 조건을 따르며, 현재 처리 경로는 승인된 `CC_BY_4_0`·`KOGL_1`만 후보로 본다. 다른 버전·SA·PD·출처 충돌은 자동 수용하지 않는다. |
| **보류: OpenStreetMap.** 주소·좌표 대조 후보에 한정한다. | [공개 Nominatim 정책](https://operations.osmfoundation.org/policies/nominatim/): 최대 1회/초, 식별 가능한 앱, 출처 표시. 체계적 POI 수집과 자동완성은 금지된다. 이번 작업에서는 호출하지 않았다. | [ODbL](https://www.openstreetmap.org/copyright)의 출처 표시와 파생 DB 공유 조건을 검토하기 전에는 카탈로그에 병합하지 않는다. 확인된 별도 공급 측 계약이 없으면 주소·운영시간·시설을 OSM 값으로 채우지 않는다. |

영업 상태는 인허가의 관측값이다. 공급자 `showflag`, 행 누락, 지자체 영업 상태 중 어느 것도 현재 판매 여부나
앱의 `ACTIVE/INACTIVE` 변경 근거가 아니다. 시설 총객실 수 또한 객실 유형 수, 최대 투숙객 수, 일별 판매 재고가 아니다.
명칭·주소 비교는 후보 탐색에만 사용하고, 출처가 다른 ID를 자동 병합하지 않는다.

### TourAPI 계정 확인

공식 포털의 비로그인 상세 화면에서 **개발 자동 승인, 운영 심의**, 개발계정 신청 가능 트래픽 **1,000**,
활용 사례 등록 후 운영 트래픽 증설 신청 가능을 확인했다. 사용자는 신청 화면의 트래픽 1,000 및 이용범위 표기를 확인했다.
키 인증과 29회의 제한 실측은 성공했으나 공급자의 정확한 갱신 시각·시간대, 단기 한도 및 증설은 검증하지 않았다.
[#395](catalog-raw-collection.md)와 표본 검토 CLI는 보수적인 로컬 최근 24시간 40회 한도를 공유한다.
다른 사용자/프로세스 사용량까지 보장하지 않으며 실제 확대 전에 별도로 확인한다.
키 값이나 키가 들어간 URL은 채팅·Git·PR·로그에 넣지 않는다.

## KorService2 공식 계약 대조

[공식 상품 페이지](https://www.data.go.kr/data/15101578/openapi.do)의 HTML에 포함된 Swagger 2.0 문서
(`info.version=1.0.0`)에서 확인했다. 표는 스키마의 **필드 존재**를 뜻하며, 실제 행에 값이 있거나 항상 같은 형태라는
뜻은 아니다. 고정 HTTPS 기준 경로는 `apis.data.go.kr/B551011/KorService2/`다. 공통 필수 요청값은
`serviceKey`, `MobileOS`, `MobileApp`이고, JSON은 `_type=json`을 명시한다.

| 엔드포인트 | 필수/선택 입력 | 확인한 응답과 검증 유의점 |
| --- | --- | --- |
| `searchStay2` | `lDongRegnCd` 필수, `lDongSignguCd`·페이지·정렬 선택 | `contentid`, `title`, 주소·좌표·법정동 코드, `modifiedtime`, 대표 이미지 힌트와 `cpyrhtDivCd`. 사진 유무로 모집단을 고르지 않는다. |
| `detailCommon2` | `contentId` 필수 | `contentid`, `overview`, 주소·좌표·법정동 코드, `modifiedtime`, 대표 이미지 힌트. 목록과 ID·위치가 충돌하면 보류한다. |
| `detailIntro2` | `contentId`, `contentTypeId=32` | `checkintime`, `checkouttime`, `parkinglodging`, `subfacility` 등 숙소 단위 후보. 빈 필드, 시각 범위 및 시설 자유문은 그대로 확정값으로 쓰지 않는다. |
| `detailInfo2` | `contentId`, `contentTypeId=32` | `roomcode`, `roomtitle`, `roommaxcount`, `roomintro`, `roomsize2`, 객실 시설 속성, `roomimg1`~`roomimg5`/개별 alt·권리 코드. 명세에서 전용 침대 구성·전망 필드는 확인되지 않는다. |
| `detailImage2` | `contentId` 필수, `imageYN` 선택 | `contentid`, `serialnum`, `imgname`, 원본/축소 이미지 URL, `cpyrhtDivCd`. 숙소 이미지 후보이며 특정 객실 사진임을 증명하지 않는다. |
| `ldongCode2`, `areaBasedSyncList2` | 법정동 목록/범위 및 동기화 검색 조건 선택 | 코드/명칭, 동기화의 `modifiedtime`, `oldContentid`, `showflag`. 집계·이전 키 관계 확인 후보일 뿐 삭제나 신규 ID 채택 신호가 아니다. |

**실제 연결 전 차이 확인:** Swagger의 `items.item`은 객체로 기술되며 페이지 숫자 필드는 `number`로 기술된다.
[#395의 2026-12-12 제한 표본](catalog-raw-collection.md#인증된-제한-표본--2026-12-12)은 배열·빈 문자열과
숫자형 페이지 값을 관측했다. 파서는 `contentid` 일치, 객실/이미지 식별자 형식,
응답 수정시각 형식, 행 수·중복을 검사한다. 문서만으로 실제 와이어 형식, 빈/단건 표현, 허용 ID 범위, 시간대,
리스트 정렬의 일관성·페이지 사이 변경을 확정할 수 없다. 수정시각은 누락될 수 있고 객실·사진의 독립 수정시각은
확인되지 않았다. 정식 연결 전에 제한 표본의 자료형·누락·변화를 확인하고 문서와 다른 값을 임의 보정하지 않는다.

## 사진 권리 표본: 공개 메타데이터만 확인

| 검토한 근거 | 표시 및 판정 |
| --- | --- |
| TourAPI 사진 안내 및 [공공누리 1유형](https://www.kogl.or.kr/info/licenseType1.do)·[3유형](https://www.kogl.or.kr/info/licenseType3.do) | 1유형은 출처 조건으로 공유·변경이 가능하지만 개별 권리와 공급자 특기 사항(예: CI/BI 용도 제한), 피사체·상표·제3자 권리를 확인한다. 3유형은 표시 의무와 변경 금지가 있다. #397 파이프라인은 업로드 시 재인코딩하고 화면에서 크롭할 수 있으므로, 별도 허락/별도 검증된 경로 없이 이 유형을 넣지 않는다. |
| [Commons 파일 2009년 표본](https://commons.wikimedia.org/w/index.php?title=File:The_Shilla_Seoul_(2009).jpg&oldid=971041376) | 공개 페이지에는 저작자와 CC BY 4.0이 있으나 그 페이지의 EXIF 표시에는 다른 버전(2.0 KR)이 나타난다. [원 게시물](https://data.si.re.kr/photo/04X02001db5000)과 [원 기관 이용 안내](https://data.si.re.kr/node/65064)는 개별 표지와 지정된 크레딧을 확인하도록 한다. 동일 파일·권리의 적용 근거와 최신성, 정확한 대상 매핑을 추가 확인하기 전 **보류**한다. 서로 다른 표시가 곧 권리 침해라는 뜻은 아니다. |
| [같은 숙소의 별개 Commons 파일](https://commons.wikimedia.org/w/index.php?title=File:The_Shilla_Seoul_-_panoramio.jpg&oldid=1131261749) | 파일 페이지는 CC BY 3.0을 표시한다. 같은 숙소·같은 저장소라는 이유로 4.0으로 바꾸지 않는다. 현재 #397 지원 버전에 없는 유형이므로 **이 가져오기 경로에서 제외**한다. |

이번 표본은 페이지의 권리 정보만 읽었고 사진을 다운로드·리사이즈·업로드하지 않았다. 향후 승인된 파일만
원본 해시, 정확한 숙소/객실 연결, 출처 페이지, 저작자, 라이선스 및 변경 표시를 검토해
[#397 파일별 권리 계약](catalog-media-attribution.md)으로 넘긴다. Swagger 설명에 출처가 권장으로 표현돼도
출처 표시 의무의 면제 근거로 해석하지 않는다. 권리 원문·내부 계약은 비공개로 관리한다.

[제한 표본 결과와 파이프라인 인계](catalog-source-validation.md)에서 지역별 관측 수, ID 누락, 사진 유형,
재현 절차 및 보류/제외 기준을 확인할 수 있다. 제한 표본에 없는 데이터는 전체 모집단의 결측으로 간주하지 않는다.
