# 운영 애플리케이션 이미지 (#424)

이 문서는 [ADR-011](../adr/011-spark-portfolio-release.md)의 Spark 공개 포트폴리오와 별개인
**로컬 컨테이너 후보 검증** 절차다. 현재 공개 Firebase 산출물이나 v1.0.0 태그를 바꾸지 않는다.
전체 동적 서비스의 운영 연결, Cloud Registry 업로드, 배포 및 과금은 후속 승인 사항이다.

## 이미지 계약

| 구분 | Backend | Frontend |
| --- | --- | --- |
| Build | Temurin JDK 21 Noble, 체크인된 Gradle Wrapper 9.5.1 `bootJar` | Node 24.19.0 Bookworm Slim, pnpm 11.19.0 `--frozen-lockfile`, TypeScript/Vite build |
| Runtime | Temurin JRE 21 Noble, `/app/app.jar` 단일 Boot JAR | Nginx stable Alpine, `/srv/reservation` 정적 빌드 산출물 |
| 사용자 / 포트 | `10001:10001` / 8080 | `101:101` / 8080 |
| 자원 제한 | 2 vCPU / 1,536 MiB / 256 PID, JVM `-Xms256m -Xmx512m` | 0.5 vCPU / 128 MiB / 64 PID |
| 파일 쓰기 | `/tmp` 128 MiB, 전용 Media 볼륨 | `/tmp` 64 MiB (Nginx PID 및 요청 임시 파일) |
| Health | HTTP loopback의 공개 숙소 목록 1건 조회 (HTTP/DB 확인, Redis/Kafka 전체 readiness 아님) | `/healthz` (Nginx 자체 응답, Backend 상태와 별개) |

기반 이미지 4종을 태그와 **multi-platform OCI index digest**로 Dockerfile에 고정했다.
Java 빌드 단계는 타깃 아키텍처에서 실행하고 Java 런타임도 동일한 아키텍처를 사용한다.
Frontend 빌드 단계만 `$BUILDPLATFORM`에서 실행해 플랫폼 독립 정적 산출물을 만든다.
운영 골격의 타깃은 ADR-011의 E2 후보와 맞춘 Linux AMD64다. ARM64는 호환성 검증용이며
동일한 보안 검증을 통과하기 전에는 운영 후보로 취급하지 않는다.
릴리스 직전 기반 이미지 갱신과 취약점 재검사는 별도 작업으로 수행한다. 태그나 소스 SHA가
같아도 빌드 provenance, JAR 타임스탬프 및 동적 의존성 해석 때문에 동일 digest를 약속하지 않는다.
Backend는 기존 Gradle 의존성 결정을 재사용하며 별도 Gradle dependency lock을 도입하지 않았다.

빌드 컨텍스트는 Backend/Frontend 개별 디렉터리의 allowlist `.dockerignore`로 제한한다.
개발 `.env`, `.local`, 테스트/fixture, Raw 데이터, 호스트 빌드 결과, 자격증명 및 저장소 이력을
전송하지 않는다. 최종 이미지는 build 단계와 분리해 JAR/정적 산출물만 복사한다.

## 로컬 이미지 빌드 및 Smoke

Git의 변경 없는 후보 커밋에서 루트 기준으로 실행한다. Docker Linux 엔진과 Node, JDK(`jar`),
Docker Compose가 필요하다. 아래 이미지 이름은 로컬 smoke 전용이며 레지스트리 주소가 아니다.

```powershell
$revision = git rev-parse HEAD
$arch = 'amd64' # arm64 후보는 별도 빌드·Smoke 실행
docker build --platform "linux/$arch" --build-arg "REVISION=$revision" -t "reservation-424-backend:$arch" ./backend
docker build --platform "linux/$arch" --build-arg "REVISION=$revision" --build-arg PUBLIC_ORIGIN=https://reservation-smoke.example.org -t "reservation-424-frontend:$arch" ./frontend
node scripts/production/smoke.mjs $arch $revision
```

`PUBLIC_ORIGIN`은 끝 슬래시 없이 정확한 HTTPS Origin이어야 한다. 컨테이너 방식은 `VITE_API_BASE_URL=/api/v1`,
`VITE_OAUTH2_BACKEND_URL=PUBLIC_ORIGIN`으로 동일 Origin을 사용하고, Backend의 두 OAuth Origin도
같은 값으로 설정한다. smoke의 URI는 합성 값이며 Google 계정 로그인에 사용하지 않는다.
`VITE_DEMO_CATALOG_PHOTOS=false`로 고정하며, `CATALOG_CURRENCY` 기본값은 비워 둔다.
모든 표시 가격이 KRW라는 승인된 데이터 계약이 있는 경우에만 `--build-arg CATALOG_CURRENCY=KRW`를 사용한다.
`VITE_*` 및 Docker build args에는 비밀을 전달하지 않는다.

Smoke는 `reservation-424-smoke-<random>` 전용 Compose project에서 새로운 MySQL/Redis/Media
볼륨, 무작위 합성 자격증명과 `isolated` 프로필로만 실행한다. 데이터 네트워크는 내부 전용이고,
Frontend만 임의로 배정된 loopback 포트에 연결한다. 운영 기본 프로필로 설정 없이 실행하면
시작 거부되는지도 별도 검증한다. 테스트는 SPA 직접 진입, 정적 자산과 404, API 프록시의
익명 조회 및 회원 인증, Redis 재발급/로그아웃, OAuth 시작과 provider redirect(미추적),
Media 쓰기 권한, 비루트/read-only/메모리 한도와 JAR 내용물을 확인한다. 종료 시 이 실행의
Compose project와 볼륨만 정리한다. 운영 TLS, 실제 Google OAuth, Kafka 운영 인증·토픽·Outbox,
운영 데이터 복구는 이 smoke의 범위가 아니며 기존 [통합 회귀](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/testing/production-readiness-regression.md)를 대체하지 않는다.
별도 [Container Image CI](../../.github/workflows/container-image-ci.yml)는 AMD64 후보를 빌드하여 같은 smoke를 실행한다.

ARM64를 AMD64 호스트에서 에뮬레이션하면 JVM 및 첫 DB 조회까지 시간이 크게 증가한다.
최초 ARM64 실행은 Tomcat 기동 직전 기본 헬스 시작 유예가 끝나 실패했다. smoke에서만
ARM64의 시작 유예(360초), 전체 대기 및 HTTP 요청 타임아웃을 확대했으며, 이미지의
실제 health 명령과 AMD64 운영/CI 기준은 유지했다. 이는 ARM64의 운영 성능 검증이 아니다.

## 운영 Compose 골격 — 후속 승인 전 실행 금지

[compose.yaml](../../infra/production/compose.yaml)은 앱 두 서비스만 정의한다. MySQL/Redis/Kafka의
TLS/ACL, 외부 데이터 네트워크 및 영속 볼륨 생성은 #425/#426에서 검증한다. `backend` 포트를
게시하지 않고 Frontend는 host loopback에만 게시한다. 외부 HTTPS ingress, 실제 Origin/Host 허용 정책,
HSTS, 남용 제한 및 로그는 [#428 ingress 후보](production-https-oauth.md)에서 격리 검증한다. Nginx는 `/api/`와 Google 시작/콜백 요청을 Backend로
보내며, 다른 SPA 경로는 `index.html` fallback을 사용한다. API 재시도와 개발 Swagger/Actuator 진입은
제공하지 않고 요청 전달 헤더를 제거한다. 프록시 access log는 비활성화한다. 업로드 요청 한도는 11 MiB다.

- [settings.example](../../infra/production/settings.example)은 비밀 없는 배포 도구 입력 예시다.
  별도 파일과 `--env-file`을 명시하여 개발 `.env`를 재사용하지 않는다. `BACKEND_IMAGE`/`FRONTEND_IMAGE`는
  승인된 불변 digest 참조를 사용하고 양쪽 `org.opencontainers.image.revision`을 대조한다.
  Frontend의 `io.reservation.public-origin`과 `io.reservation.catalog-currency`도 승인값과 일치해야 한다.
- 운영 Backend는 `production`, 기본 `validate`, 자동 SQL 초기화 없음으로 실행한다. MySQL 스키마는
  승인된 독립 migration 단계에서 먼저 준비해야 한다. `MYSQL_PASSWORD`, `REDIS_PASSWORD`,
  `KAFKA_KEYSTORE_PASSWORD`, `JWT_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`은
  UID/GID 10001이 읽을 수 있는 별도 보호 config tree 파일로 제공한다. 읽기 전용 Secret/TLS 디렉터리는
  존재해야 하며 Compose가 새 경로를 만들지 않는다. #427부터 Compose는 보호 파일 모드와
  `/run/tls/truststore.jks`의 공개 CA-only JVM truststore를 고정한다.
  상세 파일·권한과 교체 절차는 [운영 Secret 관리](production-secrets.md), 일반 입력은 [운영 프로필 계약](../architecture/production-configuration.md)을 따른다.
- Media 외부 볼륨도 사전에 준비하며 UID/GID 10001의 쓰기 권한과 DB 짝 복원을 먼저 검증한다.
  root filesystem은 읽기 전용, capability는 모두 제거하고 권한 상승을 금지한다. `/tmp`의 파일은
  영속 데이터로 취급하지 않는다. 두 앱의 메모리 한도 합계 1,664 MiB는 관측/DB/Redis/Kafka/OS를
  제외한 구성상 수치이며 실제 트래픽에서 자원 적합성을 다시 측정한다.
- `docker compose --env-file <승인된-설정-파일> -f infra/production/compose.yaml config --quiet`로
  구성을 먼저 검증한다. 이전 정상 SHA, image digest, Origin, 마운트 identity 및 schema 호환성을
  함께 보존한다. 운영 볼륨 또는 DB/Media를 삭제해 이미지 교체를 해결하지 않는다.

관련 공식 문서: [Docker multi-platform](https://docs.docker.com/build/building/multi-platform/),
[Compose 변수 입력](https://docs.docker.com/compose/how-tos/environment-variables/variable-interpolation/),
[Nginx proxy](https://nginx.org/en/docs/http/ngx_http_proxy_module.html).

## 로컬 후보 검증 기록

이미지 빌드 입력 커밋: `31b36c779609db463a10586b3fb603d163f30d58`.
아래는 Docker Desktop의 로컬 `docker image inspect`에서 읽은 OCI index 식별자와 `Size`(bytes)이며,
원격 Registry에 게시한 RepoDigest가 아니다. 같은 커밋의 AMD64/ARM64 JDK로 각각 만든 Backend
Boot JAR의 SHA-256은 `dbd2e8babf8bbc43688f53c7d7dcb26271d84a39ec75249dedce8c25cc35585a`로
서로 일치하고, [v1.0.0 인계](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/operations/v1.0.0-release-handoff.md#릴리스-식별자와-재현)의 JAR 해시와도 일치했다.

| 로컬 태그 | OCI index ID (`sha256:` 생략) | inspect Size |
| --- | --- | ---: |
| `reservation-424-backend:amd64` | `8b953c254ab5ec1cbb363ed6121dffe09c44b58f07e99957f1d249c32fd9ed96` | 205,010,035 |
| `reservation-424-frontend:amd64` | `c2f5719d828c6eed96fd417fda72b3e8c56071e6b442f9a67f3d1129d341782a` | 29,470,772 |
| `reservation-424-backend:arm64` | `b8cda1808759865f454794c67997862d0cfd096badc495ab8ea11f75b59150e7` | 203,382,858 |
| `reservation-424-frontend:arm64` | `716722838f568008c235000ac636dcf3bec54180695df2fc49122a373bc50729` | 29,701,719 |

선행 릴리스의 Boot JAR SHA는 변경하지 않았다. 이미지 SHA는 해당 로컬 빌드에서 생성된 값이며,
실제 배포 후보의 registry digest는 #429의 빌드 provenance 및 승인 후 확정한다.

### 취약점 검사와 플랫폼 선택

Docker Scout CLI는 로그인 요구로 검사하지 못했다. Docker 소켓을 연결하거나 이미지 자체를
업로드하지 않고, `docker save --platform linux/<arch>` 아카이브를 읽기 전용으로 연결한
Trivy 0.77.0(`aquasec/trivy@sha256:6c905f47039ccead7e05e9c452b9a880e02d5a410d7eb6b70fa71fd9f7f54a36`)
`image --input <archive> --scanners vuln --severity HIGH,CRITICAL`로 검사했다.
비교 시점은 동일 취약점 DB `UpdatedAt=2026-12-20T13:09:48.089373296Z`이며 Backend의 OS와
JAR 의존성을 스캔했다. Frontend에는 node_modules가 없으므로 별도 `pnpm audit --prod --audit-level high`도
실행했고 기록된 취약점은 없었다. 이는 모든 보안 위험이 없다는 보장이 아니다.

| 이미지 | 최종 Critical | 최종 High | 결과 |
| --- | ---: | ---: | --- |
| Backend AMD64 | 0 | 0 | `login/passwd` 수정 버전 `1:4.13+dfsg1-4ubuntu3.4` |
| Frontend AMD64 | 0 | 0 | `busybox`, `busybox-binsh`, `ssl_client` 수정 버전 `1.37.0-r35` |
| Backend ARM64 | 0 | 0 | AMD64와 동일한 수정 버전 |
| Frontend ARM64 | 0 | 6 | 두 CVE × BusyBox 3패키지, `1.37.0-r32` |

최초 AMD64 검사에서 Backend High 2건(`CVE-2026-150246`), Frontend High 9건
(`CVE-2026-124747`, `CVE-2026-140044`, `CVE-2026-38754`)을 발견해 배포판 보안 수정 패키지에
버전을 고정하고 다시 빌드했다. ARM64의 Alpine 3.24 공식 CDN과 `dl-2.alpinelinux.org`는
해당 검사 시점에 `r32`만 제공해 `r35` 고정 빌드가 실패했다. ARM64에 실제 제공되는 `r32`로
`CVE-2026-140044`는 해결했으나 `CVE-2026-124747` 및 `CVE-2026-38754`는 남았다. **ARM64
Frontend는 로컬 호환성 검증에만 사용하며 배포 후보에서 제외한다.** 운영 Compose는 Linux AMD64를
명시한다. 후속 검토에서 ARM64 수정을 확인하고 두 아키텍처를 다시 스캔한다. 패키지 고정 버전이
삭제되면 무조건 낮은 버전으로 우회하지 않고 기반 digest·보안 버전을 함께 갱신해 재검증한다.

기존 Backend Gradle `test` 472건(94 suites) 및 `build -x test`, Frontend `pnpm format:check`,
`pnpm lint`, `pnpm test` 1,232건(84 files)이 로컬에서 통과했다. 두 Frontend 빌드에서 기존
Vite 500 kB 청크 경고가 있었으나 빌드는 성공했다. 해당 검증은 운영 TLS, 클라우드 리소스,
공개 트래픽 또는 성능 기준을 증명하지 않는다.

최종 `node scripts/production/smoke.mjs amd64 <후보 SHA>` 및 `arm64 <후보 SHA>` 모두 성공했다.
정상/누락 운영 설정에 대한 네트워크 없는 config check, 실제 격리 헬스·권한·JAR 검사,
SPA 직접 진입·개발 사진 경로 미포함, 공개 조회·401/403, 회원가입/로그인·Redis 토큰 재발급/로그아웃,
Google redirect(외부 왕복 없이 종료), 프로젝트 전용 볼륨과 네트워크 정리를 검증했다.
ARM64는 에뮬레이션 전용 유예 변경 후 성공했으며, 남은 High 취약점 때문에 실행 성공과
운영 배포 적합성을 구분한다. 검사 tar와 Trivy DB 임시 캐시는 제거했고 원본 결과 JSON은
Git 제외 `.local/issue-424-scan-ee93e48/cache/`에만 보존했다.
