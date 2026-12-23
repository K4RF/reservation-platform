# 공개 Domain·HTTPS 및 Google OAuth2 (#428)

## 승인된 경로와 공개 범위

| 경로 | 현재 상태 |
| --- | --- |
| Firebase Hosting Spark | [reservation-platform-portfolio.web.app](https://reservation-platform-portfolio.web.app/) 기본 HTTPS 주소, 정적 가상 숙소 탐색만 공개 |
| 전체 동적 시스템 | GCP VM·DNS/인증서·Google Client 등록·공개 승인 전에는 로컬/격리 환경의 배포 후보만 검증 |

별도 도메인 구매, Cloud DNS/Load Balancer, Google Client 등록 및 Firebase 재배포는 수행하지 않는다.
[ADR-011](../adr/011-spark-portfolio-release.md), [#425 GCP 후보](gcp-infrastructure.md)의 승인 경계를 유지한다.

### Spark 공개 검증

저장소 루트에서 기존 승인 해시를 대조하고 공개 사이트를 GET으로만 확인한다.

```powershell
node portfolio/deployment-plan.mjs --expect-manifest c573d4ea24296714e96a00093e31bbb982e5e2ff2ad4607631c7825cafcf93e9
Resolve-DnsName reservation-platform-portfolio.web.app -Type A
node portfolio/verify.mjs --live
```

기본 public DNS와 브라우저/HTTP 클라이언트의 정상 TLS 검증, HTTP→HTTPS 리다이렉트, 직접 진입 및 query 유지,
정적 HTML/JS/CSS/WebP의 byte 단위 일치와 미승인 경로 404를 확인한다. [Firebase Hosting](https://firebase.google.com/docs/hosting)은
기본 주소에 HTTPS를 제공한다. 커스텀 도메인은 [Hosting 연결](https://firebase.google.com/docs/hosting/custom-domain)의 소유권/레코드와 비용 검토 후 별도 승인한다.

현재 Footer는 모든 공개 페이지에서 `가상 숙소 · AI 생성 이미지 · 실예약을 받지 않는 포트폴리오`라고 안내한다.
검색 form은 여행지와 인원만 GET으로 전달하며 개인정보 입력, 로그인/예약/결제 폼, 외부 Script·API 호출을 제공하지 않는다.
CSP `connect-src 'none'` 및 `form-action 'self'`와 기존 한정 rewrite를 유지한다. Hosting 제공자의 접속 기록까지 없다고 주장하지 않는다.
실제 개인정보 수집을 하는 동적 공개 전에는 처리 목적·항목·보관·삭제 및 연락처, Google 데이터 사용 범위를 담은 공개 안내와 동의 화면을 소유자가 검토해야 한다.
사진/출처는 #430 범위에서 별도 확인한다.

## 동적 HTTPS ingress 후보 (미배포)

[#424 앱 Compose](production-containers.md)는 Backend 포트를 게시하지 않고 Frontend를 VM의 `127.0.0.1:18080`에만 게시한다.
[#428 Nginx template](../../infra/production/edge.nginx.conf.template)은 별도 **직접 TCP peer를 받는 Linux 호스트 ingress**로 설계했다.
승인된 단일 IPv4 VM에서 Nginx만 80/443을 듣고 loopback Frontend로 전달한다. Frontend는 `/api/` 및 정확한 Google 승인/콜백을
Backend로 전달하며 SPA의 HTML shell은 직접 진입을 지원한다. shell의 접근 가능성이 예약/관리 API 권한을 의미하지 않는다.
Media 공개 콘텐츠 GET과 ADMIN 업로드 계약, 11 MiB 요청 한도, JWT/예약 소유권을 변경하지 않는다.

| 정책 | 후보 |
| --- | --- |
| Host/SNI | 승인된 정확한 소문자 DNS 하나. 다른 SNI handshake 거절, 다른 HTTP Host 421. HTTPS origin은 기본 443, IP·userinfo·path·query 금지. |
| Plaintext | 공개 GET/HEAD만 고정 HTTPS Origin으로 308; 인증 관련 HTTP 및 쓰기 요청은 400. 인증 query/POST를 반사하거나 재제출하지 않는다. |
| TLS | TLS 1.2/1.3, 승인된 leaf SAN/chain·키, HTTPS 응답의 HSTS 1년(하위 도메인/preload 미설정). 실제 인증서 갱신 후 재검증. |
| Proxy | 전달 헤더 제거, 고정 Host, 자동 upstream retry/redirect 없음. 요청 URI·토큰·Cookie가 담길 수 있는 access log 없음. 오류 로그도 crit 수준으로 제한. |
| 남용 제한 | 직접 TCP peer IP에 대해 로그인·가입·Refresh·OAuth 시작/교환/승인/콜백을 합산하여 30회/분, burst 12, 초과 429 + `Retry-After: 2` + no-store. 일반 탐색/조회는 별도. |
| 내부 경계 | 공개 edge에서 `/healthz`, Actuator/Prometheus/Grafana, Swagger/OpenAPI 및 webjars 차단. Backend/Redis/MySQL/Kafka·관리 포트는 외부 미게시. |

인증 제한 키는 Nginx의 `$binary_remote_addr`이며 전달받은 `X-Forwarded-For`, `Forwarded`, `X-Real-IP`를 신뢰하지 않는다.
정규화된 URI를 사용하고 지원하지 않는 path의 `;`/잔여 `%`를 거절한다. query는 제한 키로 사용하지 않는다.
공유 IP/NAT에서 여러 이용자가 같은 제한을 받으며 분산 공격 방지는 별도 평가 대상이다. 이 숫자는 운영 용량이나 SLO가 아닌 후보이며
실제 사용량으로 오탐/공격/정상 OAuth 왕복을 확인해야 한다. CDN/LB를 앞에 추가하는 경우 이 직접 peer 계약을 재설계한다.
[Nginx limit_req](https://nginx.org/en/docs/http/ngx_http_limit_req_module.html) · [SSL 설정](https://nginx.org/en/docs/http/ngx_http_ssl_module.html)

### 승인된 도메인과 TLS 준비 (실제 적용 전)

1. 소유한 단일 HTTPS DNS 이름(도메인 구매·DNS 변경 별도 승인), VM IP, TLS 인증서 공급 및 갱신 담당자를 확정한다.
   #425는 IPv4 후보이므로 검증되지 않은 AAAA를 추가하지 않는다. 기존 A/AAAA/TXT·TTL과 Hosting 릴리스/Google callback 기록을 보존한다.
2. DNS-01 등 승인된 발급 방법으로 승인 호스트 SAN과 전체 체인, 유효 기간 및 키를 확인한다. 다른 서비스의 CA/키를 재사용하지 않는다.
   만료 자체를 우회하지 않고 `/run/tls/fullchain.pem`, `/run/tls/privkey.pem`을 보호된 경로로 제공한다.
   Nginx master가 키를 읽을 최소 권한(root 관리, 예: 0600)을 유지한다. 재부팅 시 Secret material/디스크 마운트 이후 시작하도록 한다.
3. 별도 설치된 Nginx(동일 모듈 포함)에서 `nginx` worker 계정, `/run/reservation-edge`의 PID/전용 temp 경로 및 권한을 준비한다.
   승인된 Origin/Frontend loopback port로 렌더링하고 보호된 설치 위치에 배치한다. 렌더러는 설정을 출력할 뿐 설치/시작하지 않는다.

   ```bash
   # Replace example hostname with the approved public HTTPS origin.
   node scripts/production/render-edge.mjs https://booking.example.org 18080
   # 검토해 설치한 후보의 문법 검사만 실행
   nginx -t -c /etc/reservation-edge/nginx.conf
   ```

4. 외부 공개 승인 전 DNS/인증서 SAN/만료, 제한·응답·로그·실제 앱 mount 및 same-origin 계약을 staging에서 검증한다.
   `PUBLIC_ORIGIN`, Frontend 빌드의 `VITE_OAUTH2_BACKEND_URL`, `OAUTH2_FRONTEND_BASE_URL`, `OAUTH2_API_ORIGIN`, 인증서·Host가 정확히 일치해야 한다.
5. 인증서 교체 시 승인된 신규 chain/key pair를 별도 버전으로 준비 → expiry/SAN/key 일치와 `nginx -t` → 승인된 reload → 독립 클라이언트 TLS/라우팅 검사.
   이전 유효·미노출 구성만 보존한다. 실제 갱신 자동화/알림은 배포 담당자가 선정하고 승인한다. 임의 CA 추가, 검증 비활성화 금지.

## Google OAuth 운영 등록 — 동적 공개 승인 후 사용자 작업

Spark 기본 주소에서는 Google 로그인을 등록하거나 연결하지 않는다. 동적 도메인이 확정된 후에만 다음 절차를 진행한다.

1. [Google Auth Platform](https://console.cloud.google.com/auth/overview)의 승인된 프로젝트에 소유자로 로그인하여 Branding/앱 홈페이지/개인정보 안내/지원 연락처와 Audience(테스트 계정 또는 승인된 공개 대상)를 검토한다.
2. Web application Client를 생성하고 승인된 도메인·필요한 Origin과 정확한 `https://<approved-domain>/login/oauth2/code/google`을 등록한다.
   wildcard, SPA `/oauth2/callback`, 로컬 개발 주소 또는 다른 소유 도메인으로 대체하지 않는다.
3. ID는 설정, Secret은 [#427 보호 configtree](production-secrets.md)에 직접 등록한다. 채팅·PR·Vite·Git·Proxy 로그에 기록하지 않고 버전 및 담당만 공유한다.
4. 실제 승인 테스트 계정에서 시작 → Google consent/거절 → callback → 일회용 코드 교환 → USER 로그인/예약 소유권 → 로그아웃을 브라우저로 각각 확인한다.
   state 불일치/재사용·취소·미승인 Origin·ADMIN 및 다른 사용자 데이터 접근을 확인한다. Google의 정책/검증이 요구되면 소유자가 먼저 처리한다.

[Google OAuth Web Server](https://developers.google.com/identity/protocols/oauth2/web-server) · [OAuth 정책](https://developers.google.com/identity/protocols/oauth2/policies)

## 격리 검증 및 인계

`node --test scripts/production/render-edge.test.mjs`는 잘못된 Origin/port 및 렌더링 경계를 검사한다.
기존 Container Image CI의 AMD64 smoke는 합성 CA 및 DNS로 새 Nginx 후보를 기존 격리 Frontend의 전용 edge network에 연결한다.
외부 포트를 게시하거나 실제 도메인으로 요청하지 않는다. 실제 TLS handshake, 잘못된 CA/SNI/Host, HTTPS redirect/HSTS, SPA/API/Media 경로,
OAuth provider redirect URI와 실패 callback, 429 및 spoofed forwarding header를 검증한다. Google URL을 추적하지 않는다.
Production API의 CORS/secure cookie/state/USER·ADMIN 권한 회귀는 기존 `ProductionApiSecurityIntegrationTest`에서 확인한다.
실제 Cloud DNS/갱신 및 운영 Google Client/Consent/실계정 OAuth 성공은 이 격리 검증과 구분한다.

### 확인 결과 (2026-12-23 UTC)

| 검증 | 결과 |
| --- | --- |
| 기존 공개 DNS/HTTPS | A 레코드 응답, TLS 1.3 정상 신뢰/hostname 확인, 확인 시점의 leaf 만료 2027-01-25 22:53:04 UTC, HTTP→HTTPS 통과 |
| 승인 정적 산출물 / Live GET / Hosting 에뮬레이터 | SHA-256 manifest 일치, HTML 5개·정적 자산 8개·차단 경로 18개, 데모 안내 및 검색 form 검증 통과 |
| `node --test portfolio/deployment-plan.test.mjs` | 11 통과, Windows에서 symlink 생성 권한 부족으로 1 skip (junction 테스트 통과) |
| `node --test scripts/production/render-edge.test.mjs` | 2 통과 |
| Java 21 Gradle 운영 설정/보안 테스트 | `ProductionApiSecurityIntegrationTest` 및 `ProductionConfigurationStartupTest` 38개 통과 |
| Linux AMD64 Backend/Frontend image build 및 HTTPS 격리 smoke | 정상 TLS/Host·거절·HSTS·SPA/API/OAuth redirect/실패·429 통과 |

이미 공개된 Hosting 릴리스는 바이트 일치로 대조했으며 배포/변경하지 않았다. 위 인증서 만료는 단일 시점 관측이며 갱신을 보장하지 않는다.
