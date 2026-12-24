# 운영 API 인증·인가 경계 (#378)

## 접근 정책

| 경로/동작 | 익명 | USER | ADMIN |
| --- | --- | --- | --- |
| 공개 숙소·객실·가용성·정책·가격·Media 콘텐츠 GET | 허용 | 허용 | 허용 |
| 가입·로그인·Refresh 기반 재발급·Google 코드 교환 | 각 요청에 별도 입력/검증 | 동일 | 동일 |
| 예약 생성·본인 목록/상세·일정 변경·취소 | 401 | 본인만 | 본인만 |
| 다른 회원의 예약 조회·변경·취소 | 401 | 403 | 403 |
| 숙소·객실·정책·가격·재고 관리 및 Media 앨범/쓰기 | 401 | 403 | 허용 |
| Swagger/OpenAPI (운영) | 차단 | 차단 | 차단 |
| Actuator/Prometheus (API 포트) | 차단 | 차단 | 차단 |

예약 소유권은 토큰의 Member ID를 사용하며 ADMIN도 다른 소유자의 예약을 관리하지 않는다.
Access 토큰의 서명·발급자·만료 시간(Spring Security 기본 시계 오차 허용 포함)과
`ACCESS` 종류를 검증한다. Refresh는 API Bearer 자격증명이 아니다. Redis의 현재
회원별 값과 일치하는 `REFRESH`만 재발급할 수 있다.
로그아웃은 Redis Refresh를 지우지만 이미 발급된 Access는 **기존 유효기간까지**
쓸 수 있다(기본 30분, [운영 설정](production-configuration.md)에서 조정 가능).

- Access denylist는 모든 요청의 Redis 조회와 장애 결합·정리 비용을 추가한다. 이번에는
  도입하지 않았다. 즉시 회수 요구가 있다면 토큰 정책과 서비스 가용성을 함께 재검토한다.
- Refresh는 재발급 시 회전하지 않는다. 회전은 다중 탭/동시 재발급, 응답 유실 시 재시도,
  재사용 탐지의 원자적 정책이 함께 필요하므로 현행 메모리 기반 클라이언트와 함께 별도 설계한다.
- 가입·로그인·재발급 및 Google 시작/교환의 남용 제한은 **공개 배포 전 ingress에서**
  설정하고 스테이징에서 검증한다. 공유 IP를 고려한 한도, 초과 시 429, 정상 트래픽과
  오탐을 먼저 측정한다. 특히 비밀번호 해싱 요청은 DB/CPU까지 도달하기 전에 제한한다.
  [#428 HTTPS ingress 후보](../operations/production-https-oauth.md)는 직접 연결 IP 기반 제한을 제공한다.
  실제 배포 트래픽 기준은 미확정이며 애플리케이션 내 IP 기반 리미터는 도입하지 않았다.
  클라이언트가 제출한 포워딩 헤더를 제한 키로 사용하지 않는다.

## 브라우저, Google OAuth2 및 프록시

권장 토폴로지는 HTTPS의 공개 프런트엔드에서 API 및 Google 시작/승인/콜백 경로를
신뢰된 프록시로 전달하는 동일 Origin 구성이다. 다른 Origin의 API도 사용할 수 있지만
Backend에서 `OAUTH2_FRONTEND_BASE_URL`과 정확히 일치하는 Origin 하나만 CORS 허용한다.
Origin 없는 서버 간 호출은 CORS 제한과 별개로 동일한 인증/인가를 받는다.

- `/api/v1/**`의 실제/사전 요청은 GET, HEAD, POST, PUT, PATCH, DELETE에 한해
  `Authorization`, `Content-Type`, `If-Match`, `Idempotency-Key`, `X-Correlation-ID`를 허용한다.
  `ETag`, `Location`, `X-Correlation-ID`는 읽을 수 있으며, 쿠키 등 자격증명 CORS 허용은
  응답에 넣지 않는다. 관리 및 Google 리다이렉트는 CORS 대상이 아니다.
- 업무 API는 메모리의 Bearer나 명시적인 JSON 자격증명만 사용한다. 브라우저가 자동으로
  보내는 인증 쿠키나 API Basic 인증이 없으므로 업무 API의 CSRF 토큰은 도입하지 않는다.
  OAuth용 쿠키가 있어도 API 권한은 부여되지 않는다. 관리 Basic의 모든 비-GET은
  기존 체인에서 거부한다. 이후 쿠키 인증 또는 관리 쓰기를 도입하면 CSRF 정책을 재설계한다.
- `OAUTH2_API_ORIGIN`은 경로나 끝 슬래시 없는 공개 HTTPS Origin이다.
  Google의 등록 Redirect URI를 그 값에 `/login/oauth2/code/google`을 붙인 주소와
  정확히 일치시킨다. Frontend의 `VITE_OAUTH2_BACKEND_URL`도 같은 Origin이다.
  Backend는 `Forwarded`, `X-Forwarded-*`를 신뢰하지 않아 콜백 결정에 사용하지 않는다.
- OAuth는 프런트엔드 시작 경로를 먼저 거쳐야 한다. 짧은 OAuth 전용 세션(기본 5분)과
  Google 요청의 별도 state를 사용한다. 운영 쿠키 `__Host-reservation-oauth`는
  Secure·HttpOnly·SameSite=Lax·Path=/이고 Domain이나 URL 세션 추적을 쓰지 않는다.
  Lax는 Google의 최상위 GET 리다이렉트에 필요하다. 다중 인스턴스 운영 전에 같은 로그인
  흐름의 시작/콜백이 동일 세션을 사용하는지 배포 환경에서 확인한다.
- 콜백은 세션을 폐기하고 고정 프런트엔드 주소의 URL fragment에 일회용 코드와 state를
  보낸다. 프런트엔드가 state를 비교하고 코드를 한 번만 교환한다. 운영에서 상태가 없으면
  콜백 본문으로 JWT를 주지 않는다. 로컬의 기존 콜백 디버그 경로는 유지했다.
- 운영 계정은 검증된 Google 이메일을 확인한 후 저장된 Provider/subject로 찾는다.
  **같은 이메일만으로 기존 비밀번호 계정이나 다른 Google subject를 연결하지 않는다.**
  새 USER를 만들 때는 Google이 관리하는 Gmail/Workspace 이메일만 수용한다
  (Workspace는 provider가 `hd`를 제공해야 함). 기존 subject를 이메일 변경으로
  재연결하지 않으며, 기존에 연결됐더라도 ADMIN은 Google 로그인으로 인증하지 않는다.
  기존 운영 데이터 이관 전에는 연결된 계정과 역할을 별도로 검토한다. 인증된 계정 연결 UI는 없다.
  [Google의 이메일 소유권 설명](https://developers.google.com/identity/sign-in/android/backend-auth)을 참고했다.

TLS 종료, HTTP→HTTPS 리다이렉트, HSTS, 신뢰 프록시 및 호스트 allowlist는 ingress 책임이다.
백엔드 API 포트에는 신뢰 ingress 외의 접근을 허용하지 않고, 진입점에서 외부로부터 받은
Forwarded 계열을 제거한다. Spring Security의 프레임 금지·nosniff 및 앱 no-referrer는
API에서 검증했다. HSTS는 공개 HTTPS 경계에서 별도로 확인한다(HTTP 내부 홉 테스트로 증명하지 않음).
프런트엔드 HTML의 CSP 등 정적 호스팅 헤더도 배포 시 별도 확인한다.

## 운영 문서, 관리, 업로드 및 기록

- 개발용 Swagger/OpenAPI는 그대로 유지한다. 운영에서는 Springdoc 문서 생성을
  비활성화하고 API 체인에서도 경로를 차단한다. 운영 진입점에서 문서를 별도 노출하지 않는다.
- 관리 포트는 기본 비활성화다. Opt-in은 별도 loopback 포트, 전용 scraper Basic,
  `GET /actuator/{health,health/liveness,health/readiness,prometheus}`로 제한한다.
  Prometheus·Grafana는 API 공개 프록시에 붙이지 않는다. 격리 runner의 Grafana는
  익명·가입 비활성, 전용 secret file, host port 미게시다. 운영 모니터링 네트워크와
  Grafana 접근 통제는 [운영 설정](production-configuration.md)에 따라 별도 구성한다.
- Media는 공개 읽기와 ADMIN 앨범 쓰기를 분리한다. JPEG/PNG만 업로드하고
  단일 파일 10 MiB, 요청 11 MiB, 8192px/16M 픽셀과 앨범 20장 제한을 둔다.
  실제 파일을 디코딩·재인코딩하고 경로/원본 파일명을 저장 키로 사용하지 않는다.
  관리 변경은 `If-Match` 검증을 거친다. 프록시 제한도 이 계약을 넘기지 않는다.
- 구조화 로그에는 HTTP 메서드·템플릿 경로·상태·검증된 correlation ID 등
  허용 필드만 남긴다. OAuth callback의 쿼리, OAuth 코드/state, 토큰, Cookie,
  Authorization/Location, 이메일·투숙객·파일 내용, 연결 문자열을 프록시·앱 로그에
  남기지 않는다. 운영에서 프록시 access log·에러 수집·HTTP 추적 설정을 함께 점검한다.

## 검증 경계

의존성 버전, 공개 권고와 도달 가능성에 따른 조치는 [의존성 검토 기록](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/testing/production-dependency-review.md)을 참고한다.

서비스 회귀는 `SecurityIntegrationTest`, `ReservationIntegrationTest`,
`TokenLifecycleIntegrationTest`, `OAuth2MemberServiceIntegrationTest`,
`ManagementSecurityIntegrationTest` 및 Media 통합 테스트를 사용한다.
`ProductionApiSecurityIntegrationTest`는 랜덤 loopback 포트의 실제 Tomcat에
운영 보안 정책을 적용하여 허용/차단, 프록시 헤더 비신뢰, 쿠키 속성·실패 후 정리,
Google subject/역할 및 응답 헤더를 검증한다. H2 및 합성 ID를 사용하고 외부
Google 토큰 교환은 하지 않는다. 별도로 `ProductionConfigurationStartupTest`에서
패키지 운영 설정 및 재정의 오류를 확인한다.

실제 Google 왕복은 승인된 테스트 Client/계정과 등록 Redirect URI 없이는 실행하지
않는다. 배포 전 실제 HTTPS/HSTS·프록시·내부 관리망·로그 필터·남용 제한과
테스트 Google 계정으로 왕복을 확인한다. 이 변경은 클라우드나 실제 공급자 설정을 변경하지 않는다.
