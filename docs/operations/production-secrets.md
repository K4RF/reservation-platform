# 운영 Secret 관리 및 Runtime Configuration (#427)

[운영 프로필](../architecture/production-configuration.md), [#424 운영 이미지](production-containers.md),
[#425 GCP 후보](gcp-infrastructure.md), [#426 데이터 서비스](production-data-infrastructure.md)의 연결 계약을 재사용한다.
현재 승인된 Firebase Hosting Spark 정적 공개에는 DB·Redis·Kafka·JWT·Google 로그인·서버 API 비밀이 필요 없다.
Cloud Secret Manager/KMS/IAM 생성, 실제 운영 CA 발급, 운영 OAuth Client 등록 및 비용은 승인 전 실행하지 않는다.

## 입력과 소유자

입력 이름은 `backend/src/main/resources/application-production.yaml`, `application.yaml`, `observability.yaml`와
`ProductionConfigurationCheck`를 기준으로 한다. [값 없는 앱 입력 예시](../architecture/production-settings.example) 및
[`infra/production/settings.example`](../../infra/production/settings.example)는 비밀 원문이 아닌 배포 설정이다.

| 책임 | 일반 설정 | 보호되는 파일/값 |
| --- | --- | --- |
| DBA | `DB_URL` (`sslMode=VERIFY_IDENTITY`), `MYSQL_USER` (업무 DML) | runtime `MYSQL_PASSWORD`; 별도 `MIGRATION_DB_URL`, `MIGRATION_DB_USER`, `MIGRATION_DB_PASSWORD`, `MIGRATION_EXPECTED_SCHEMA`는 migration 작업에만 제공 |
| Redis 운영 | `REDIS_HOST`, `REDIS_PORT`, `REDIS_USERNAME` | runtime `REDIS_PASSWORD`; 서버/ops ACL 비밀은 별도 저장 |
| Kafka 운영 | `RESERVATION_KAFKA_ENABLED=true`, `RESERVATION_KAFKA_OUTBOX_ENABLED=true`, `KAFKA_BOOTSTRAP_SERVERS`, `KAFKA_KEYSTORE_LOCATION=file:/run/tls/reservation-kafka.p12` | runtime `KAFKA_KEYSTORE_PASSWORD`, TLS `reservation-kafka.p12`; broker/admin 키와 별도 |
| 인증 운영 | `JWT_ISSUER` (기본 `reservation-platform`), `JWT_ACCESS_TOKEN_EXPIRATION=30m`, `JWT_REFRESH_TOKEN_EXPIRATION=14d` | runtime `JWT_SECRET` (표준 Base64, 최소 32 random bytes) |
| Google 계정 소유자 | `GOOGLE_CLIENT_ID`, `OAUTH2_FRONTEND_BASE_URL`, `OAUTH2_API_ORIGIN` | runtime `GOOGLE_CLIENT_SECRET`; Client ID도 configtree에 포함 가능하지만 공개 식별자임 |
| 플랫폼 | `SPRING_PROFILES_ACTIVE=production`, `RESERVATION_PRODUCTION_PROTECTED_FILES=true`, `MEDIA_STORAGE_ROOT=/var/lib/reservation/media` | TLS 공개 CA-only `truststore.jks`; Media는 별도 영속 volume |
| 관측 운영 | `RESERVATION_OBSERVABILITY_ENABLED=false` 기본, 선택 `RESERVATION_OBSERVABILITY_PORT`, `RESERVATION_SCRAPE_PASSWORD_FILE` | 별도 `scrape-password`, Grafana `GF_SECURITY_ADMIN_PASSWORD__FILE`은 Grafana에만 주입 |

예약 idempotency claim 정리, Outbox 기본 활성/1s poll/50 batch/5s publish timeout, Consumer group 및 retry는 기존 구현값을 유지한다.
Kafka를 의도적으로 끈 격리 실행에서는 Kafka와 Outbox를 함께 끄고 Kafka 키/비밀번호 파일을 모두 제외한다.
Broker 장애를 이유로 이벤트 저장을 끄거나 운영 JWT·Redis TTL/cleanup을 임의로 수정하지 않는다.

## 보호 파일 후보 — Linux 단일 호스트

별도 유료 서비스 없이 승인된 암호화 데이터 디스크의 보호된 버전 디렉터리를 사용한다.
실제 호스트의 `findmnt`/디스크 ID/암호화와 부팅 순서를 검증한 뒤 저장한다. 저장소, 개발 `.env`, GitHub Actions 공개 환경 변수,
Terraform state/plan, Image layer, Vite 설정, shell history, Issue/PR, 화면 캡처에 비밀을 기록하지 않는다.

`/secure/reservation/<approved-version>/`는 예시이며 실제 설치 위치는 배포 담당자가 선정한다.

| 디렉터리 | 파일 | mount 및 권한 |
| --- | --- | --- |
| `runtime` | `MYSQL_PASSWORD`, `REDIS_PASSWORD`, `JWT_SECRET`, `GOOGLE_CLIENT_SECRET`, (Kafka 사용 시) `KAFKA_KEYSTORE_PASSWORD`, 선택 `GOOGLE_CLIENT_ID` | `/run/secrets/reservation`, root:10001, dir `0550`, regular file `0440`, read-only |
| `tls` | `truststore.jks`, (Kafka 사용 시) `reservation-kafka.p12` | `/run/tls`, 동일 권한/RO; CA 개인 키·서버 키·관리 PKCS12 미포함 |
| `scrape` | `scrape-password` | 별도 `/run/secrets/observability`, 동일 권한/RO; opt-in 시에만 앱에 연결 |
| `migration` | `MIGRATION_DB_PASSWORD` 및 승인된 CA 공개 truststore | 별도 migration 작업(동일 UID를 쓰더라도 mount 공유 금지), 해당 실행 역할만 읽기 허용 |
| `management` | DB 관리·Redis ops·Kafka admin·Grafana 관리 비밀 | 각 관리 역할 전용 경로/UID/GID; runtime mount 금지 |

shipped [Backend Compose](../../infra/production/compose.yaml)는 strict 보호 파일 모드를 켜고 JVM truststore를 고정한다.
실제 런타임 UID/GID `10001:10001`에서 검사하며 파일 목록, 일반 파일/소유자/권한, 읽기 전용 마운트, 필수 값,
중복 자격증명, 직접 환경/커맨드라인 덮어쓰기, 알려진 Hikari 및 Kafka 비밀 재정의를 거절한다.
파일 이름은 allowlist이며 symlink/하위 디렉터리/메타데이터 파일은 허용하지 않는다. 버전 정보는 mount 외부에 보관한다.
다른 배포 수단이 기존 직접 환경변수 방식을 채택하면 보호 파일 모드를 강제하지 않는 대신 동등한 주입/노출 검증과 승인이 필요하다.

`truststore.jks`는 승인된 **공개** CA 인증서만 포함하며, 공개 JKS 무결성 확인에 관례적인 `changeit`을 사용한다.
사설 CA 외에 실제 외부 Google HTTPS를 위한 승인된 공용 CA 체인도 검증한다. 개인 키가 든 PKCS12의 비밀번호는 반드시 별도 보호 파일로 주입한다.
CA 유효 기간 및 private key PKCS12의 leaf 유효 기간을 검사하지만, 실제 서버 hostname/SAN/chain, mTLS principal, ACL은 접속 검증이 별도 필요하다.

### 생성 및 등록 예시 (운영 승인 후에만)

새로운 비어 있는 버전별 경로를 보호된 호스트에서 준비하고 root 관리자로 수행한다. 원문을 터미널 출력하지 않는다.
예시는 기존 버전 덮어쓰기가 아닌 새 버전 입력이며 실제 DB/Redis 역할 생성과 새 비밀번호 활성화는 DBA/ops가 보호된 절차로 동기화한다.

```bash
# $version_dir: 이미 확인된 암호화 디스크 위의 새로운 디렉터리. xtrace는 끈 상태.
umask 077
install -d -o root -g 10001 -m 0700 "$version_dir/runtime" "$version_dir/tls" "$version_dir/scrape"
# 생성 결과를 직접 파일로 보내고 stdout에 표시하지 않는다. 줄바꿈/공백을 넣지 않는다.
openssl rand -base64 32 | tr -d '\r\n' > "$version_dir/runtime/JWT_SECRET"
openssl rand -hex 32 | tr -d '\r\n' > "$version_dir/runtime/MYSQL_PASSWORD"
openssl rand -hex 32 | tr -d '\r\n' > "$version_dir/runtime/REDIS_PASSWORD"
openssl rand -hex 32 | tr -d '\r\n' > "$version_dir/scrape/scrape-password"
# 나머지 승인된 Google/PKCS12/CA 파일을 보호된 관리 절차로 등록한 뒤:
# 각 파일을 명시적으로 root:10001/0440, 각 디렉터리를 root:10001/0550으로 설정한다.
```

JWT는 위의 Base64 형식으로 만든다. 외부 발급 Google Secret과 Kafka 키/비밀번호는 추측하거나 재생성하지 않는다.
`chmod`, `chown`, `stat`은 승인된 정확한 경로에 적용하고 파일 내용 대신 owner/mode만 확인한다.
버전 ID·이미지 digest·등록 담당 및 만료 일정을 비밀 원문 없이 기록한다. 외부 Google Web Client는 #428 callback 확정 뒤 계정 소유자가 등록한다.

Migration CLI는 [`SchemaMigration`](../../backend/src/main/java/junsik/reservation/migration/SchemaMigration.java)의
`MIGRATION_DB_*` 환경 입력을 사용한다. 승인된 일회성 migration 컨테이너에서 별도 RO 파일의 값을 읽어 해당 프로세스에만 주입한다.
Docker `-e MIGRATION_DB_PASSWORD=<값>`, 일반 Backend configtree, Compose settings나 외부 로그에는 전달하지 않는다.

## 배포 전 검사 및 관측 opt-in

실제 Cloud 연결을 시작하기 전 외부 network/volume과 위 보호된 경로의 identity를 확인하고, 별도 환경 설정 파일로 Compose를 해석한다.
승인된 이미지/설정에서 서비스 전체 기동 대신 Backend 설정 검사만 수행한다.

```bash
docker compose --env-file /secure/deploy/settings -f infra/production/compose.yaml config --quiet
docker compose --env-file /secure/deploy/settings -f infra/production/compose.yaml run --rm --no-deps backend --check-production-config
```

`--check-production-config`는 정상 시작과 동일한 검증을 사용하지만 연결 팩토리를 만들지 않는다.
성공 뒤 별도로 #426의 실접속 smoke, app/migration 권한, DB validate, Redis refresh/cache/Room lock,
Kafka producer/consumer/Outbox 등을 승인된 격리 환경에서 확인한다. 인증서 검증을 우회하지 않는다.

관측을 승인한 경우에만 `-f infra/production/observability.compose.yaml`을 추가한다.
별도의 port와 `PRODUCTION_OBSERVABILITY_CONFIG_DIR`를 지정하며 관리 port를 publish하지 않는다. 동일 네트워크 네임스페이스의
전용 수집기만 loopback으로 접근한다. Grafana 및 MySQL observer 비밀은 app 또는 scrape 비밀로 재사용하지 않는다.

## 회전 및 복구

1. 새 버전은 별도 디렉터리/Secret 버전에서 준비한다. 지원되는 경우 DB/Redis/Kafka의 구·신 계정을 제한된 권한으로 잠시 겹쳐
   준비하고, CA는 사전 검증된 신뢰 체인 중첩·SAN/clientAuth 및 만료 일정을 검증한다. 애플리케이션과 서버의 전환 순서를 사전 승인한다.
2. 실제 서비스 연결과 보호 파일 검사를 새 버전에서 먼저 실행한다. 사용자 트래픽을 중단할 범위와 Outbox 상태를 정한다.
   mount source를 새 디렉터리로 변경한 뒤 app을 **재생성**한다. 실행 중 파일을 덮어쓰거나 hot reload를 가정하지 않는다.
3. 최초 요청, DB/Redis/Kafka 접속, 새 인증 및 필요한 권한 거절을 관찰한다. JWT 교체는 single signing key 때문에
   기존 Access와 Refresh 서명이 모두 거절된다. 이전 Redis 값의 TTL을 변경하지 않고 새 로그인으로 교체한다.
   토큰 TTL 변경은 신규 발급에만 적용된다. 데이터베이스/Redis를 초기화하지 않는다.
4. 성공 뒤 구 계정/키를 폐기하고 버전 ID, 승인·성공 시점 및 폐기를 기록한다. 실패 시 승인된 이전 digest와
   이전 **유효하고 미노출된** 비밀 버전만 사용한다. 노출·폐기·만료된 키는 되살리지 말고 새 값을 발급한다.
   데이터/Outbox/offset이 맞지 않으면 쓰기를 중지하고 [백업·복원](backup-restore.md) 절차로 전환한다.

관리형 [Secret Manager](https://docs.cloud.google.com/secret-manager/docs/best-practices)로 전환할 경우 runtime/migrator/admin별
비밀 수준 IAM, 명시적 버전 선택, 읽기·등록·폐기 권한 분리 및 감사 로그를 별도 검토한다.
[가격](https://cloud.google.com/secret-manager/pricing)은 active version, 접근 작업 및 회전 알림 등에 의존하므로 무료를 가정하지 않는다.
현재 보호 파일 후보는 별도 서비스의 과금이나 Secret Manager API를 요구하지 않는다.

## 격리 검증

Docker Linux 컨테이너에서만 보호된 파일 mode/owner를 실제 확인한다. Windows bind mount의 권한 에뮬레이션으로 대체하지 않는다.

```powershell
$revision = git rev-parse HEAD
docker build --platform linux/amd64 --build-arg "REVISION=$revision" -t reservation-427-backend:amd64 backend
node scripts/production/secrets-smoke.mjs reservation-427-backend:amd64
```

Runner는 새 무작위 label의 Linux volume, 생성한 합성 비밀/인증서만 사용한다. root 관리 작업과 UID 10001 runtime을 분리하고
실제 configtree 검사, 잘못된 mode/owner/mount·혼입/overwrite·누락/개발값·PKCS12 오류·CA 오류·새 JWT 버전 재생성 및 출력 비노출을 검사한다.
실제 운영 Secret/OAuth Client/인증서, Cloud 자원 및 외부 OAuth 왕복을 검증한 것은 아니다.

[#426 데이터 스모크](production-data-infrastructure.md)도 동일한 strict 보호 파일 마운트를 사용하도록 갱신했다.
`--check-production-config`와 실제 JVM 접속을 분리해 확인하며 후속 동일 볼륨 복구 검증 이후 합성 JWT를 교체한다.
교체 후 이전 Access/Refresh 거절, 새 로그인 및 저장된 예약 조회를 확인한다. 이는 실제 운영 비밀을 회전하는 작업이 아니다.

| 로컬 검증 | 결과 |
| --- | --- |
| Java 21 Gradle `build` (개발 Redis와 다른 임시 Redis) | Backend 472개 테스트, 실패/오류/skip 0; 후속 strict flag 회귀 테스트도 통과 |
| Linux AMD64 Backend 이미지 build 및 `secrets-smoke.mjs` | 20개 보호 구성·거절·교체 사례 통과, 합성 비밀 출력 없음 |
| #426 데이터 스택 + #427 보호 파일 적용 | 실제 JVM 구성 검사, MySQL V6/권한, Lettuce/Redisson, Kafka mTLS/ACL 및 예약/Outbox/원장 통과 |
| 동일 데이터 volume 재시작 및 JWT 교체 | pending drain, 원장 순서, 기존 토큰 401, 새 로그인 및 기존 예약 조회 통과 |
| Git ignore와 Image context | 자격증명 파일 이름/확장자 제외, Image 환경에 runtime 비밀 없음 |

통합 테스트는 #426 병합 전에 별도 worktree의 동일 fixture/runner와 #427 Backend 이미지로 검증한 후,
병합된 최신 `develop`에 동일 검증 코드를 반영했다. 실제 Cloud 운영 자원 및 사용자 소유 비밀은 미검증이다.
