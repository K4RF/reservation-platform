# Firebase Spark 포트폴리오 (#425)

[#423 사전 점검](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/operations/firebase-hosting-preflight.md)에서 확인한 프로젝트와 기본 Hosting 사이트는 모두 `reservation-platform-portfolio`다. [#432](https://github.com/K4RF/reservation-platform/issues/432)에서 [정적 포트폴리오](https://reservation-platform-portfolio.web.app/)를 처음 공개했다.

## 로컬에서 열기

저장소 루트에서 Node.js 22 이상으로 빌드한다. 아래는 Windows PowerShell 예시이며 Firebase CLI는 #423에서 준비한 버전을 사용한다. 다른 환경에서는 Firebase CLI 16.0.0을 설치해 같은 옵션으로 실행한다.

```powershell
node portfolio/build.mjs
$env:XDG_CONFIG_HOME = Join-Path (Get-Location) '.local\firebase-cli-425-emulator'
& '.local/firebase-cli-423/node_modules/.bin/firebase.cmd' emulators:start --only hosting --project demo-reservation-platform-portfolio --config firebase.json
```

브라우저에서 `http://127.0.0.1:5095/`를 연다. 다른 터미널에서 `node portfolio/verify.mjs`로 HTTP 응답과 산출물 해시를 검사한다. 에뮬레이터는 loopback의 Hosting만 제공하며 `demo-` 프로젝트 ID를 쓴다. 검수 뒤 종료는 Ctrl+C다. [Hosting 에뮬레이터](https://firebase.google.com/docs/emulator-suite/connect_hosting)

#425 배포 계획은 깨끗한 커밋에서 `node portfolio/deployment-plan.mjs`로 새로 빌드하고 대상·설정·파일 hash를 출력한다.
`--expect-manifest <sha256>`으로 기존 릴리스와 대조하며 실제 Hosting 배포를 실행하지 않는다.
공개 사이트를 다시 확인할 때만 `node portfolio/verify.mjs --live`로 승인된 기본 HTTPS 주소의 GET을 검증한다.
[승인 경계 및 배포 인계](gcp-infrastructure.md)

[#428 공개 HTTPS 및 OAuth 경계](production-https-oauth.md)에서는 DNS·기본 HTTPS 및 개인정보/데모 안내를 다시 검증한다.

[#431 공개 관측·무료 한도·복구 Runbook](public-monitoring-recovery.md)에서 읽기 전용 일일 smoke, 현재 Hosting 지표·릴리스 조회 및 격리 복구를 검증한다.
실제 Live release 변경/rollback은 별도 승인 대상이다.

## 공개 구성과 검증

- Home A1의 사진과 Navy & Ivory 팔레트를 사용한다. 검색은 가상 숙소의 여행지와 객실 정원을 비교한다. 상세는 소개·사진·객실 정보와 로컬 시연 가이드를 제공한다. 날짜별 실재고, 요금, 로그인과 예약 폼은 전체 시스템 로컬 시연에 있다.
- `node portfolio/build.mjs`는 명시된 HTML·CSS·JS·WebP만 `portfolio/dist`에 생성한다. `firebase.json`은 탐색과 개별 숙소의 주소만 정적 HTML로 재작성한다. 나머지 경로에서는 사용자용 404를 응답한다. 배포 대상에 개발 앱, API/관리자 경로, 개발/파일럿 데이터, 로컬 OAuth 캐시가 들어가지 않는다. CSP의 `connect-src 'none'`은 브라우저의 백엔드/외부 API 호출을 차단한다. 폼은 같은 사이트의 검색 GET으로만 제출된다. [Firebase Hosting 설정](https://firebase.google.com/docs/hosting/full-config)
- Firebase CLI 16.0.0 에뮬레이터에서 정상 경로 5개, 정적 자산 8개, 404 경로 10개를 검증했다. Browser에서 1440px/390px의 레이아웃, 320px 가로 넘침, 키보드 검색 제출, 결과 없음/초기화, 상세 새로고침과 필터 복귀, 문서의 자산 및 폼 대상을 확인했다.
- 이번 로컬 산출물은 14개 파일, 1,015,175 bytes였다. 이름·내용 기준 SHA-256 manifest는 `c573d4ea24296714e96a00093e31bbb982e5e2ff2ad4607631c7825cafcf93e9`이다. #432에서 승인하는 Git 커밋으로 다시 빌드하고 비교용 해시를 기록한다.

## 첫 공개 기록 (#432)

| 항목 | 결과 |
| --- | --- |
| 공개 시각 | 2026-12-18 00:46 JST (`2026-12-17T15:46:16.532Z`) |
| 프로젝트 및 범위 | `reservation-platform-portfolio` (`1017268158653`)의 기본 Hosting 사이트. #425와 해시가 일치하는 정적 파일 14개만 공개했다. 전체 예약 시스템은 로컬 시연으로 유지한다. |
| 과금 상태 | 배포 전후 Firebase 콘솔 Spark 표시, Cloud Billing `billingEnabled=false` 및 계정 미연결을 확인했다. 배포 직후 Hosting 콘솔의 저장 및 다운로드 사용량은 `데이터 없음`으로 표시됐다. |
| 배포 입력 | `develop` 기반 `abdfea162437a7fd81f75bdbbd2560d650f317e7`의 작업 트리에서 검증한 위 #425 산출물과 Firebase CLI `16.0.0`. 포트폴리오 입력은 공개 시점에 이 작업 트리에서 검증되었으며 해당 Git 커밋에 포함된 상태는 아니었다. |
| Hosting 설정 SHA-256 | `ba6b5b95701d82b9081869f5ae0ba67d74b8a36af02b8958a31919b2a7d87b2a` |
| Live 릴리스 | `1797522376532000` · Hosting 버전 `4e146fa9ce259bc3` (`FINALIZED`) |
| 공개 검증 | HTTP→HTTPS, 정상 경로 5개·정적 자산 8개와 빌드 바이트 일치, API·로그인·관리자 경로 등 404 응답 10개, CSP. 브라우저에서 제주 2명 검색, 상세 새로고침, 필터 복귀, 390px 가로 넘침 없음, GitHub 및 로컬 실행 가이드의 비로그인 접근을 확인했다. |

첫 릴리스 전에는 이전 사이트 버전이 없었다. 이후 교체 전 정상 Live 릴리스를 보존하고, 대상 ID·플랜·결제·사용량·해시가 달라지거나 결제가 필요해지면 배포를 멈춘다. [Hosting 릴리스 관리](https://firebase.google.com/docs/hosting/manage-hosting-resources)

## 이미지 출처

[#430 공개 Dataset 및 권리 원장](production-catalog-dataset.md)으로 기존 스냅샷의 바이트/생성 출처와 적용 범위를 검증한다.

기존 Home A1 WebP 두 크기는 [브랜드 Hero 출처](../../frontend/src/assets/brand/README.md)에 기록된 장식용 자산이다. 나머지 네 사진은 #425에서 내장 ImageGen으로 만든 가상 공간이며, FFmpeg로 구도 변경 없이 1200×800 WebP로 인코딩했다. 공개 자산 및 데이터 검토는 [#430](https://github.com/K4RF/reservation-platform/issues/430)에서 진행한다.

- `portfolio/assets/tide-court.webp` · `exec-c064278f-97df-4cdc-a9c2-da2fa04935fd`

  Use case: photorealistic-natural. Asset: landscape 3:2 lead property photo for a fictional Korean travel portfolio demo. Secluded small contemporary Jeju coastal accommodation, dark volcanic basalt garden walls and minimal ivory lime plaster architecture, native grasses, low long window and sea visible beyond a broad quiet terrace, late-afternoon sun with soft cool shadows. Calm and believable premium architectural editorial photography. Exterior from garden looking toward the property, not a generic resort or an existing identifiable hotel. No people, signage, names, logos, text, collage or UI.

- `portfolio/assets/tide-room.webp` · `exec-bb3e6c23-879f-474a-b69f-e0826b4906b2`

  Use case: photorealistic-natural. Asset: one wide editorial boutique hotel bedroom photograph for a fictional Korean travel portfolio demo. A serene modern coastal suite overlooking the sea, linen bed and soft ivory drapery, smooth bas-relief oak headboard, sliding glass panel opening to a limestone terrace and pale ocean, subtle navy textiles, late-afternoon light. Frame for full-bleed website detail gallery, landscape 3:2. No people, no signage, no text, no logos, no recognizable real world property. Photography, not illustration.

- `portfolio/assets/pine-house.webp` · `exec-05dee33b-49fe-4f65-a52e-ca6e34c47d09`

  Use case: photorealistic-natural. Asset: one landscape 3:2 editorial hotel photograph for a fictional Korean travel portfolio demo. A modest beautifully designed charcoal cedar-and-glass forest lodge in the pine forests near Gangneung, framed by slim pine trees with afternoon light slanting through, warm lamps under a wide eave, quiet gravel path, rich greens, natural wood and restrained hospitality design. Medium-wide with the building readable in a card crop. No people, landmarks, signage, text, logo or collage. Believable design for an invented property.

- `portfolio/assets/courtyard.webp` · `exec-ee868a4e-377a-450e-bcf7-c75381f63a53`

  Use case: photorealistic-natural. Asset: one wide 3:2 editorial hotel photograph for a fictional Korean travel portfolio demo. Intimate modern hanok-inspired guesthouse courtyard in Seoul, private square courtyard with native maple and muted red leaves, black timber roofline, cream lime plaster and glass, restrained Korean architecture, diffuse morning light, welcoming open interior behind glass. Calm warm stone with cool navy shadows. Property entirely fictional, no signage, no logos, no text, no people, no collage. Photorealistic.
