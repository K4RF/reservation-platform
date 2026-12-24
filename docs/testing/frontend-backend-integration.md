# Frontend / Backend 격리 통합 검증

[관련 이슈 #299](https://github.com/K4RF/reservation-platform/issues/299) ·
[기준 PR #298](https://github.com/K4RF/reservation-platform/pull/298) 병합 커밋 `e7b29e2` ·
[다음 화면 검수](../ui/frontend-guide.md)

UI Audit의 가상 응답과 별개로 **실행한 Vite → 실제 Spring Boot → 격리 DB/Redis/Kafka/Media**를
검증한다. 기존 개발 DB·Volume·Media, 실제 계정·외부 결제는 사용하지 않는다.

## 1. 실행

Java 21, 체크인된 Gradle Wrapper, 로컬 Docker Compose v2(`up --wait`),
[Frontend README](../../frontend/README.md)의 Node.js 및 pnpm 11.19.0이 필요하다.
일반 실행 설정은 [루트 .env_sample](../../.env_sample)과
[Frontend .env.example](../../frontend/.env.example)을 참고한다. 이 검증에는 기존 `.env`를 복사하지 않는다.

저장소 루트에서 다음을 실행한다(Windows는 `./gradlew` 대신 `.\gradlew.bat`).

```sh
cd backend
./gradlew bootJar
cd ../frontend
pnpm install --frozen-lockfile
cd ..
node scripts/integration/run.mjs --hold
```

| 구성 | 전용 연결 |
| --- | --- |
| Browser → Vite | `http://127.0.0.1:15199`, `VITE_API_BASE_URL=/api/v1` |
| Vite → Spring | `API_PROXY_TARGET=http://127.0.0.1:18099`, API와 `/api/v1/media/{mediaId}/content`를 같은 프록시로 보냄 |
| Spring → MySQL 8.4 | `127.0.0.1:53399`, 일회용 `reservation_integration` DB/계정/Volume |
| Spring → Redis 7.4 | `127.0.0.1:56399`, 이 실행 전용 인스턴스(Refresh/캐시/락) |
| Spring → Kafka 4.3.1 | `127.0.0.1:59399`, 이 실행 전용 Broker/Volume(기본 토픽과 그룹 이름을 공유 인프라에 사용하지 않음) |
| Spring → 파일 | `MEDIA_STORAGE_ROOT`는 `.local/integration-…/media`; JAR는 그 실행의 빈 작업 디렉터리에서 시작 |

Windows 예약 포트 등으로 `53399`를 사용할 수 없으면 실행 셸에서
`$env:INTEGRATION_MYSQL_PORT = '54399'`처럼 사용 가능한 포트를 지정한다. 이 값은 격리 MySQL의
loopback 매핑과 격리 Spring JDBC URL에만 적용된다. 실행 후 셸 변수를 지운다.

실행기가 임의의 Compose 프로젝트 이름과 임시 DB 비밀번호, 실행별 JWT 키/issuer를 생성한다.
[전용 Compose 파일](../../infra/integration/compose.yaml)은 개발 Compose와 병합하지 않는다.
Spring에 전달하는 환경은 위 연결로 한정한다. 외부 OAuth는 더미 Client ID/Secret을 써서 **실행하지 않는다**.
실제로 검증할 때에는 별도 Google 테스트 Client의 `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`,
허용된 Backend callback `/login/oauth2/code/google`와
`VITE_OAUTH2_BACKEND_URL`/`OAUTH2_FRONTEND_BASE_URL`이 모두 맞아야 한다. 값은 보고에 포함하지 않는다.

스모크가 테스트 USER 2명과 ADMIN을 가입 API로 준비하고, 이 DB에서 마지막 fixture의 정확한 ID만 ADMIN으로 변경한다.
이메일/비밀번호는 테스트용으로만 사용한다. 로그인 후 ADMIN HTTP로 숙소·객실, 두 정책, 날짜 재고 3건,
날짜별 가격 1건, 합성 PNG(숙소·객실)를 생성한다. 날짜는 숙소 시간대의 오늘에서 30일 이후다.
공개 예약 정책 GET은 없는 숙소의 `404`, 등록 전 본문 없는 `204`, ADMIN 등록·수정 후
각각 저장된 값을 확인한다. `200`과 `204`에는 `Cache-Control: no-store`가 필요하다.
수정값은 익명·USER·ADMIN에서 읽는다. 공개 객실 상세는 사진 업로드 전후로 메타데이터를 유지하며,
목록과 가용 객실은 대표 사진을 유지하되 메타데이터를 포함하지 않는지 확인한다.
예약 생성·변경·취소를 마치면 재고와 최종 저장 상태를 다시 읽는다. Kafka는 활성화해 이 예약의
Outbox 3건이 발행되고 같은 Event ID가 Consumer 원장에 기록됐는지 확인한다.

후속 수동 로그인 검증에는 `--hold` 실행 직전 현재 셸의 `INTEGRATION_FIXTURE_PASSWORD`에
12~72바이트의 **새 임시 비밀번호**를 입력한다. 계정은 `fixture-owner@example.test`(예약 소유자),
`fixture-other@example.test`(다른 회원), `fixture-admin@example.test`(ADMIN)이다.
기본 실행은 계정별 비밀번호를 무작위 생성하며 출력하지 않는다. PowerShell 7에서는 다음처럼 입력할 수 있다.

```powershell
$env:INTEGRATION_FIXTURE_PASSWORD = Read-Host -MaskInput 'Disposable fixture password'
try { node scripts/integration/run.mjs --hold }
finally { Remove-Item Env:INTEGRATION_FIXTURE_PASSWORD -ErrorAction SilentlyContinue }
```

`--hold`가 있으면 스모크 성공 후 브라우저에서 Home, `/accommodations`, 출력된 Detail 경로를 열 수 있다.
Swagger UI는 `http://127.0.0.1:18099/swagger-ui.html`, JSON은 `/v3/api-docs`다.
인증 수명주기 검증을 추가하려면 `--auth`를 지정한다.
[실제 인증 검증](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/testing/frontend-authentication-flow.md#격리된-실제-인증-검증-300)에서 짧은 TTL과 검증 경계를 확인할 수 있다.
검색·예약과 별도 브라우저 일정을 준비하려면 `--booking`을 사용한다.
[격리 검색·예약 검증](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/testing/public-exploration-booking-flow.md#격리-검색예약-검증-301)을 참고한다.
지역 검색은 `--locations`로 격리 데이터와 실제 HTTP를 검증한다. `--booking --hold`와 함께 사용하면
[지역 검색 브라우저 회귀](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/testing/frontend-location-search-regression.md)도 재현할 수 있다.
본인 예약 일정 변경·취소에는 `--management`를 사용한다.
[격리 예약관리 검증](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/testing/frontend-reservation-management-flow.md#격리-예약관리-검증-302)을 참고한다.
ADMIN 권한과 카탈로그·가격·재고·사진 쓰기에는 `--admin`을 사용한다.
[격리 관리자 검증](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/testing/frontend-admin-management-flow.md#격리-관리자-검증-303)을 참고한다.
오래된 예약·가격·앨범 상태와 Redis 락 장애 응답은 `--recovery`로 재현한다.
[실패와 상태 복구 검증](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/testing/frontend-state-recovery.md)을 참고한다.
Enter로 종료한다. `--hold`가 없으면 스모크 직후 종료한다.
실행기는 성공 시 자기 프로세스·Compose 프로젝트·Volume·전용 스크래치만 정리한다.

### 실패 시 복구

- 실패한 쓰기를 재전송하지 않는다. 실행기는 자체 서버를 종료하고 DB·저장소·로컬 로그를 보존한다.
  출력된 **이번 실행의** `reservation-integration-…` 프로젝트와 `.local/integration-…`만 확인한다.
  운영/개발 DB는 조사 대상이 아니다. 응답 불명 시 앨범의 최신 GET 또는 예약 본인 GET, 혹은 격리 DB의
  해당 ID/저장 행으로 결과를 확인한다. 서버가 내려간 상태라면 격리 DB를 읽기 전용으로 점검한다.
- 정리 전 `docker ps -a --filter label=com.docker.compose.project=<실행-프로젝트>`와
  `docker volume ls --filter label=com.docker.compose.project=<실행-프로젝트>`로 대상을 확인한다.
  아래의 `<실행-프로젝트>`는 출력된 전용 이름만 대입한다. `reservation-platform`을 넣지 않는다.

  ```sh
  docker compose --project-name <실행-프로젝트> --env-file .env_sample --file infra/integration/compose.yaml down --volumes
  ```

  이어서 본인 실행의 스크래치 폴더만 제거한다. 비정상 중단으로 포트가 남아 있으면
  새 실행 전 자신이 띄운 Java/Vite 프로세스인지 확인한다. 전역 Docker prune/개발 Compose down은 하지 않는다.
- 스모크 출력은 단계/상태만 기록한다. 요청·응답 Body, 자격 증명, 투숙객 데이터 또는
  가공하지 않은 서버 로그를 PR/이슈나 화면 캡처에 첨부하지 않는다.

## 2. API 대응표

경로는 `/api/v1` 기준이다. 전체 스키마는 실행 서버 OpenAPI, 권한의 최종 경계는
Backend Security 및 Service, 아래 Client명은 `frontend/src/api/`의 파일을 의미한다.

| 영역 | 메서드·경로 / 권한 | 화면·요청·응답 경계 |
| --- | --- | --- |
| 회원·로그인 | 공개 `POST /members`, `POST /auth/login`, `POST /auth/reissue`; Bearer `POST /auth/logout` | `member`, `auth`, `reissue`: 가입 201 + Location/USER. 로그인 200 Bearer pair, 재발급은 Access만, 로그아웃 204와 Redis Refresh 제거(Access 즉시 폐기는 아님). |
| Google | 공개 `GET /auth/oauth2/google/start?state=…`, `POST /auth/oauth2/exchange` | `googleOAuth2`, `auth`: 서버 Redirect와 일회용 코드 교환. Browser의 실제 Provider 왕복은 별도다. |
| 숙소 | 공개 `GET /accommodations`, `GET /accommodations/{id}`, `GET /accommodations/locations/suggestions`; ADMIN 목록 경로 POST·상세 PUT·`/{id}/status` PATCH | `accommodation`, `locationSuggestions`, `adminAccommodation`: 공개 Home/Search는 [자유 입력과 정확 후보](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/testing/frontend-location-search-state.md)를 구분한다. Offset 결과, 편의시설 AND, ID/NAME 정렬. 공개 UI 기본 ACTIVE는 UI 조건이며 Admin은 기존 정확 city/region 및 전체 상태를 조회할 수 있다. |
| 객실 | 공개 `GET /accommodations/{id}/rooms`, `GET …/rooms/available`, `GET /rooms/{roomId}`; ADMIN 목록 POST·객실 PUT·`/status` PATCH | `room`, `adminRoom`: roomId·accommodationId·ACTIVE/capacity 검증. 가용성은 양의 전체 인원, `checkInDate/checkOutDate`, 해당 기간 모든 날짜 재고. 목록/가용 응답은 Offset. |
| 요금 | 공개 `GET /rooms/{id}/prices/{stayDate}`; ADMIN `POST …/prices`, `PUT …/prices/{stayDate}` | `bookingPrice`, `adminDailyPrice`: `DAILY`는 override/양의 ID, `DEFAULT`는 객실 기본가/null ID. 화면 예상 합계와 서버 저장 확정 금액은 별개. |
| 예약 | Bearer `POST/GET /reservations`, `GET/PATCH /reservations/{id}`, `PATCH …/{id}/cancel` | `reservation`, `reservationList`, `reservationDetail`, `reservationChange`, `reservationCancellation`: 생성 201, 본인만 목록·조회·변경·취소(ADMIN도 예외 없음). 생성 ID는 숫자 `reservationId`; 표시용 `reservationNumber`와 다름. 기본 UI는 Offset. Backend cursor 계약은 별도 노출. |
| 정책 | 공개 `GET /accommodations/{id}/booking-policy`, ADMIN `POST/PUT /accommodations/{id}/booking-policy` 및 `/cancellation-policy` | `bookingPolicy`의 공개 GET은 고객 이용 안내와 ADMIN 현재 값에 연결된다. `adminAccommodation`의 생성 201/수정 200은 마지막 쓰기 결과이며 ADMIN은 별도 GET으로 현재 값을 읽는다. 자동 작업 선택·재전송은 없다. 숙소 취소 정책 GET은 없고 예약 화면에는 저장 Snapshot을 표시한다. |
| 재고 | ADMIN `GET/POST /rooms/{id}/inventories`, `PUT …/inventories/{inventoryDate}` | `adminInventory`: Calendar의 `startDate/endDate`는 양쪽 포함. 누락 날짜는 미생성. 총수량과 OPEN/CLOSED만 편집하며 예약/가용 수량·Version은 보내지 않음. |
| 공개 Media | 공개 `GET /media/{mediaId}/content` 및 카탈로그 응답 | `media`, `CatalogImage`, Gallery: 대표 이미지는 순서 첫 장, 목록/가용 최대 1, 상세 최대 20. 미등록 기존 행은 null/[]; 사진 실패가 Room 선택·예약 결과를 바꾸지 않음. 가짜 매물 이미지·Room Bed/Size/View는 채우지 않음. |
| 관리 Media | ADMIN 숙소/객실별 `…/{id}/media`와 하위 작업 | `adminMedia`: 최신 GET의 quoted strong ETag, 모든 쓰기 `If-Match`. POST/콘텐츠 교체는 file + application/json metadata multipart. 오래된 ETag는 409, 새 GET 후 검토. [관리 경로·형식·정리 계약](../architecture/media-management.md). |

- 재고 점유는 `[check-in, check-out)`이다. 첫날 적용가와 전체 숙박일 합계/`nights` Snapshot을 저장하며
  일정 변경은 공유 날짜를 유지하고 새 기간 전체를 다시 가격 계산한다. 취소의
  `cancellationDate`는 숙소 IANA 시간대의 달력 날짜, `cancelledAt`은 UTC Instant다.
  취소 응답의 `estimatedRefundAmount`는 상세에 `refundAmount`로 저장되며 실제 결제 환불이 아니다.
- [ErrorResponse](../api/error-response.md)의 HTTP 상태와 `status`가 맞을 때
  `errors.ts`가 서버 code/message/path/field errors를 사용한다. 400 `bad_request`
  (예: `COMMON_001` 필드, `COMMON_002` 바인딩), 401 `unauthorized`, 403 `forbidden`,
  404 `not_found`, 409 `conflict`, 5xx `server_error`. 요청이 저장됐는지 불명확한 경우에는
  생성/변경/취소/관리 쓰기를 자동 재실행하지 않고 조회로 복구한다. 스모크는 실제 400/401/403/404/409를
  검증하며 5xx를 인위적으로 발생시키지 않는다. 기존 Client 및 lifecycle 테스트가 오류/무재전송을 보완한다.
- 별도 Origin용 Backend CORS 허용 설정은 추가하지 않았다. 프록시와 달리 외부 Origin에서는
  preflight, `Authorization`·`If-Match` 허용, `ETag` 노출을 따로 검증해야 한다.
  현재 경로를 교차 Origin에서 지원한다고 간주하지 않는다.

## 3. 검증 경계

- 자동 스모크는 실제 TCP HTTP/PNG·DB·Redis·Kafka를 검증하지만 브라우저 UI 또는 Google Provider를 대체하지 않는다.
- 기존 `MediaManagementMySqlIntegrationTest`는 테스트컨테이너의 독립 검증이다.
  UI Audit 및 네 Frontend lifecycle suite는 HTTP Fixture/Mock, 원격 CI는 별도 환경이다.
- 이 실행은 기본 개발/운영 구성, 실기기, 외부 인증, 결제, 동시 부하, 시각 최종 승인을 보장하지 않는다.

## 4. 객실 메타데이터·예약 정책 화면 회귀 (#337)

2026-11-23, 기준 `develop` `5133035` (#335·#336 병합), Windows / Codex 인앱 Chromium.
기존 여정과 테스트를 재사용했으며 신규 API, DB 스키마, 의존성, CI 설정은 없다.

| 검증 경계 | 확인한 결과 |
| --- | --- |
| 실제 격리 HTTP | `node scripts/integration/run.mjs --booking --admin --hold` 통과. 관리자 HTTP의 객실 등록, PUT에서 메타데이터 생략·부분 변경·`{}`로 비우기를 새 공개 상세로 확인했다. 별도로 처음부터 입력하지 않은 객실도 메타데이터가 없고, 목록/가용 응답은 메타데이터를 포함하지 않는다. 정책은 두 숙소를 구분해 `200/204/404`, `200/204`의 `no-store`, POST/PUT 직후 익명·ADMIN의 최신값을 검증했다. 사진 대표/교체/삭제, 가용성 및 실제 예약 저장·재고도 기존 스모크가 확인한다. |
| 실제 Browser + 격리 Backend | 동일 실행에서 저장한 객실과 정책을 공개 화면과 관리자 화면에서 대조했다. 관리자 폼에서 객실 설명·침대·전망을 저장한 뒤 전망만 바꿔 나머지 값이 유지되는지 확인했고, 전부 비운 뒤 고객 상세에 관련 행이 없음을 확인했다. 관리자의 예약 정책 PUT 후 새 조회와 고객 이용 안내에 동일한 6박·큰 사전 예약일 값이 표시됐다. 별도 미설정 숙소에서도 일정 입력을 사용할 수 있었다. |
| 자동 Frontend / HTTP Mock | 기존 `AdminManagementFlow`의 관리자 POST/PUT과 고객 상세 모달이 같은 저장값을 읽는지 검증한다. `AdminRoom`·`AdminAccommodation`은 401에서 재발급·쓰기 재실행 없음, 저장을 반영하고 응답만 유실한 모의 상황에서 재조회·검토 전 잠금과 재실행 없음까지 확인한다. 기존 검색 복귀, Media, 가용 객실 선택과 Booking 회귀도 유지했다. 로컬 lint·format:check·typecheck·test(84개 파일, 1,221개)·build 통과. |
| Browser / UI Audit Fixture | 320×568·root 32px(200%)에서 이미지/정책 실패가 객실 정보·일정 입력을 차단하지 않는지 확인했다. 긴 객실 설명은 Sheet 내부에서만 스크롤되며 닫기 버튼이 유지됐다. 관리자 폼의 960자 설명은 문서 가로 넘침 없이 textarea 안에서 스크롤됐다. 합성 실패이며 실제 HTTP 손실이나 저장 실패의 증거는 아니다. |
| 원격 CI | #337을 연결한 PR의 Checks에서 확인한다. Frontend의 lint·format:check·typecheck·test·build와 Backend 시험/빌드는 기존 PR 워크플로를 사용하며, 격리 HTTP/대화형 브라우저는 CI에서 실행하지 않는다. |

### 브라우저 재현과 차이

1. 위 명령을 실행한 뒤 콘솔의 `Browser #337` 행을 따른다. 기본 스모크의 공개 숙소는
   긴 설명을 저장한 객실과 업로드된 합성 PNG를, `--admin`의 별도 숙소는 설정 정책·빈 정책·
   메타데이터 미입력 객실을 제공한다. 관리자 폼은 이 실행의 일회용 계정으로만 연다.
   브라우저 검증을 마치면 Enter로 이 실행의 리소스만 정리한다.
2. 1440×1000 / 390×844 (client 폭 1425 / 375)에서 [승인 시안](../ui/approved-design.md#참조-화면)과
   고객 상세 상단(`scrollY=0`) 및 객실 상세·이용 안내를 비교했다. 시안 도구바를 제외했다.
   제품은 한 장이면 한 장만 보여주고, 사진 없음·실패에서도 정보와 CTA를 유지한다.
   시안의 가상 금액/일정 대신 서버 응답과 일정 선택 상태를 사용한다.
   새 전체 페이지 캡처는 브라우저에서 시간 초과해, 저장소의 시안 전체 자료와
   현재 뷰포트·섹션 스크롤·DOM 치수로 비교했다. 일회성 화면 캡처는 Git에 넣지 않는다.
3. [UI Audit](../../frontend/scripts/ui-audit/README.md)에서 고객 상세에
   `scenario=stress&media=failed&policy=error&textScale=200`을 지정한다.
   320px에서 모바일 CTA가 글자 단위로 줄바뀌어 256px 높이를 사용하던 문제를
   여백 제한과 단어 단위 줄바꿈으로 줄였다(같은 조건에서 137px).
   일정 입력 → Tab에서 포커스된 날짜 버튼 하단은 y=383, CTA 상단은 y=431이었다.
   모달 중 CTA 숨김, 키보드 스크롤, Escape 및 갤러리 트리거에 포커스 복귀도 확인했다.

실제 계정, 운영 DB, 브라우저 자체 확대·실기기 safe-area, 외부 OAuth 및 최종 UI 승인은 미검증이다.
