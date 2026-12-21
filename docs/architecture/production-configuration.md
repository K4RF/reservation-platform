# 운영 프로필과 비밀 관리 (#377)

## 실행 환경 분리

| 실행 | 설정 소스 | 데이터 경계 |
| --- | --- | --- |
| 개발 (기본) | 패키지 기본값, 실행 디렉터리와 상위 `.env`. OS 환경변수가 파일보다 우선 | 로컬 Compose; 기본 주소와 Hibernate `update` 유지 |
| Backend 테스트 / CI | 테스트 classpath의 별도 `application.yaml`, 테스트별 동적 설정 | H2, 테스트 전용 Redis·MySQL Testcontainers; 개발 볼륨을 사용하지 않음 |
| 격리 부하/관측 러너 | `isolated`, 패키지 YAML 및 manifest가 확인한 환경변수·파일 | 임의 실행 ID 전용 내부 네트워크·볼륨. 개발 `.env`·운영 secret tree 모두 사용하지 않음 |
| 운영 | `SPRING_PROFILES_ACTIVE=production`, 패키지 YAML, 선택적 `/run/secrets/reservation/`, 배포 환경변수 | 검증된 운영 연결만 허용; Hibernate `validate`; SQL 자동 초기화 없음 |

운영 프로필은 실행 환경에서 명시적으로 켠다. 실행 디렉터리나 상위 디렉터리의
`.env`, 외부 `application.*` 및 `config/`를 탐색하지 않는다. `spring.config.*`로
추가 파일을 가져오거나 `production`과 `isolated`/개발 프로필을 섞지 않는다.
명시적인 외부 import/location 재정의는 시작 오류다. 예전 운영 스키마 검증용
`schema-managed`는 함께 사용 가능하나, `production`이 이미 `validate`를 지정하므로 불필요하다.

DB URL·호스트·포트 같은 일반 설정은 배포 환경에 등록한다. 비밀은 배포 도구가 주입하는
환경변수 또는 읽기 전용 config tree 파일을 사용한다. 예를 들어 `JWT_SECRET`의 파일 이름은
`/run/secrets/reservation/JWT_SECRET`이며, 텍스트 값 한 줄만 넣는다. 같은 키를 환경과 파일에
중복 등록하지 않는다. 두 곳에 있으면 OS 환경변수가 우선한다. 값은 PR, 커맨드라인 인자,
Docker 이미지 레이어, 배포 로그에 남기지 않는다. `SPRING_APPLICATION_JSON` 및 일반
Spring/드라이버 저수준 속성 재정의는 배포 계약으로 사용하지 않는다.

[#427 운영 Secret 관리](../operations/production-secrets.md)의 Linux 보호 파일 모드는
`infra/production/compose.yaml`에서 필수로 사용한다. 실제 런타임 UID/GID, 파일 mode/owner,
역할별 mount, CA-only truststore 및 값 없는 오류를 시작 전에 검사한다. 승인된 대체 주입 방식은
기존 환경변수 계약을 사용할 수 있으나 별도의 동등한 접근 통제 검증이 필요하다.

## 연결과 권한

| 기능 | 입력 이름/조건 | 운영 계약 |
| --- | --- | --- |
| MySQL | `DB_URL`, `MYSQL_USER`, `MYSQL_PASSWORD` | `jdbc:mysql://<DB DNS>:<포트>/<스키마>?sslMode=VERIFY_IDENTITY`. URL에 자격증명이나 다른 파라미터를 붙이지 않는다. 애플리케이션 계정은 업무 테이블 DML만 허용한다. |
| Redis | `REDIS_HOST`, `REDIS_PORT`, `REDIS_USERNAME`, `REDIS_PASSWORD` | DNS·명시적 TLS 포트와 전용 ACL 사용자를 지정한다. Lettuce와 Redisson 모두 같은 TLS 주소와 자격증명을 사용한다. Refresh·OAuth 교환 및 Cache/Lock에 필요한 키·채널과 명령만 승인하고 기본 사용자·관리자 ACL을 공유하지 않는다. 현재 계약은 단일 서버 주소이며 Cluster/Sentinel 설정은 별도 검증이 필요하다. |
| Kafka (기본 켜짐) | `KAFKA_BOOTSTRAP_SERVERS`, `KAFKA_KEYSTORE_LOCATION`, `KAFKA_KEYSTORE_PASSWORD` | DNS와 포트를 쉼표로 구분한다. SSL/mTLS와 호스트명 검증을 사용한다. 클라이언트 키·체인 PKCS12를 읽기 전용 경로에 마운트하고 `file:/run/tls/reservation-kafka.p12`처럼 지정한다. PKCS12 저장소와 키는 같은 비밀번호를 사용한다. |
| OAuth2 | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `OAUTH2_FRONTEND_BASE_URL`, `OAUTH2_API_ORIGIN` | 프런트엔드와 API 공개 HTTPS origin을 지정한다. API origin은 끝 슬래시 없이 입력한다. Google에 등록할 callback과 세션·CORS 정책은 [운영 API 보안](production-api-security.md)을 따른다. |
| JWT | `JWT_SECRET`, 선택 `JWT_ISSUER`, `JWT_ACCESS_TOKEN_EXPIRATION`, `JWT_REFRESH_TOKEN_EXPIRATION` | HS256, 최소 **32 랜덤 바이트를 표준 Base64**로 인코딩한다(Base64URL 아님). 공통 기본값은 Access 30분, Refresh 14일이다. Refresh는 Access보다 길어야 한다. |
| Media | `MEDIA_STORAGE_ROOT` | 기존 쓰기 가능한 절대경로의 영속 볼륨. `.local/media`는 사용하지 않는다. [#382 볼륨·이전 Runbook](media-storage-persistence.md)의 마운트 검증과 DB/파일 짝을 유지하고, 공유 저장소 검증 전에는 단일 Backend로 운영한다. |

DNS는 로컬호스트, IP 리터럴, Compose 단일 서비스 이름, 개발 예시 도메인을 허용하지
않는다. 방화벽, 서비스 DNS/라우팅과 실제 TLS 인증서 SAN 검증은 인프라 책임이다. MySQL,
Redis, Kafka 서버 인증에 필요한 CA는 런타임 JVM이 신뢰해야 한다(사설 CA는 배포 시 JVM
trust store에 제공). 런타임에서 인증서 검증을 완화해 연결을 복구하지 않는다.

[#426 데이터 인프라 후보](../operations/production-data-infrastructure.md)는 사설 CA, 별도 권한,
private network, 영속 볼륨과 실제 운영 프로필의 격리 연결 검증 방법을 설명한다.

- MySQL: [#376 Flyway 절차](../erd/schema-migration.md)의 **별도** Migration 계정으로
  먼저 배포 대상 스키마를 검사/업그레이드한다. 애플리케이션에는 DDL이나
  `flyway_schema_history` 변경 권한을 주지 않는다. 관리형 DB의 TLS URL을 Migration
  명령에도 별도로 제공한다.
- Kafka: 운영 앱에서 토픽을 자동 생성하지 않는다. 배포 작업이 동일한 파티션 수의
  이벤트 토픽과 DLT, 복제 설정을 먼저 준비한다. 앱 인증서 주체는 각 토픽의
  Produce/Consume/Describe, 지정 Consumer Group 및 idempotent producer에 필요한
  권한만 받는다. 실제 broker ACL과 인증서 교체 후 재접속은 배포 환경에서 확인한다.
  Kafka를 사용하지 않는 격리 시작에는 `RESERVATION_KAFKA_ENABLED=false`와
  `RESERVATION_KAFKA_OUTBOX_ENABLED=false`를 함께 지정한다. 이 경우 예약 이벤트
  저장/발행/소비가 실행되지 않는다. 임시 장애 중 Outbox를 살리려고 끄는 설정이 아니다.
- `RESERVATION_CACHE_ENABLED=false`는 응답 캐시만 끈다. Refresh 저장과 예약 Lock에
  Redis가 여전히 필요하다. Media 정리 중단(`MEDIA_CLEANUP_SCHEDULING_ENABLED=false`)은
  파일 삭제를 지연시킬 뿐 영속 경로 요구를 제거하지 않는다.

## 관리 포트와 Grafana

- 기본 `RESERVATION_OBSERVABILITY_ENABLED=false`, `management.server.port=-1`로
  관리 listener를 열지 않는다. GET health(하위 probe 포함)/prometheus만 제공하는
  기존 별도 관리 보안 체인은 API Bearer/일반 사용자 인증과 분리된다.
- 필요한 경우에만 `RESERVATION_OBSERVABILITY_ENABLED=true`,
  `RESERVATION_OBSERVABILITY_PORT`에 API와 다른 포트,
  `RESERVATION_SCRAPE_PASSWORD_FILE`에 읽기 전용 절대경로 파일을 주입한다.
  운영에서는 인라인 scrape 비밀번호가 거절되고 `127.0.0.1`에서만 듣는다.
  scraper는 같은 네트워크 네임스페이스에서만 접속하며 포트를 publish/공개 프록시하지
  않는다. 접근 경계는 [운영 API 보안](production-api-security.md), 실제 배포 네트워크와 TLS는 v1.0.0 인계 범위다.
- 기존 격리용 MySQL 상태 수집기는 runner의 MySQL 주소와 전용 계정을 쓰므로 운영에서
  활성화할 수 없다. 격리 Grafana는 기존 `GF_SECURITY_ADMIN_PASSWORD__FILE`을 사용한다.
  운영 Grafana를 별도로 배포할 때도 전용 관리 secret-file을 마운트하고 scrape/DB
  비밀번호와 공유하지 않는다. 이 변경은 운영 Grafana나 외부 수집 리소스를 만들지 않는다.

## 사전 검증과 교체

배포 도구가 운영 변수/파일을 준비한 다음 패키징된 앱과 **같은 실행 계정**에서 실행한다.
변수 이름은 [비밀값 없는 입력 예시](production-settings.example)도 참고한다.
아래 예시는 비밀을 전달하지 않고 운영 프로필만 선택한다.

```bash
export SPRING_PROFILES_ACTIVE=production
java -jar /opt/reservation/backend.jar --check-production-config
# 구성 검증 및 별도 Flyway 작업 이후
java -jar /opt/reservation/backend.jar
```

검증 모드는 실제 ConfigData 로더와 정상 실행에서 쓰는 동일한 가드를 실행한다.
성공은 구성 형식/필수값/로컬 파일 확인만 뜻한다. DB·Redis·Kafka나 Google에 접속하지
않는다. 실패 시 출력에는 설정 키와 조치만 남긴다. 검증 뒤 별도로 실제 서비스 인증,
TLS, 필요한 ACL, 스키마 검증, 영속 볼륨, 관리 접속 제한을 staging에서 확인한다.
조치 과정에서도 `env` 덤프, 설정 원문, 토큰이나 전체 연결 문자열을 남기지 않는다.

Access가 길면 로그아웃 후에도 이미 발급된 토큰이 더 오래 사용 가능하다.
Refresh 설정은 새 발급 시 토큰 만료와 Redis TTL에 반영되며, 이미 발급된 토큰의
만료/TTL을 재작성하지 않는다. 현재 키는 하나이므로 키 교체 시 **기존 Access와 Refresh가
모두 즉시 거절**되고 사용자는 로그인해야 한다. 키 교체는 다음 순서로 한다.

1. staging에서 새 키의 사전 검증과 로그인/재발급을 확인한다. Redis/MySQL을 비우지 않는다.
2. 유지보수 구간을 정해 구·신 키 인스턴스가 동시에 요청을 받지 않게 한다. 새 키로
   전 인스턴스를 갱신한 후 한 그룹으로 트래픽을 복구한다.
3. 합성 사용자로 이전 Access/Refresh 거절과 새 로그인/재발급 성공을 확인한다.
   예전 Redis Refresh 값은 기존 TTL로 사라지거나 새 로그인으로 교체된다.
   노출된 키로 되돌리면 옛 서명이 다시 유효해질 수 있으므로 유출 시 이전 키로 롤백하지 않는다.

다른 비밀은 공급자에서 새 자격증명 준비 → 앱/수집기 설정 및 컨테이너 교체 →
staging에서 재접속 확인 → 옛 자격증명 폐기 순서로 검증한다. 이번 변경은 실제 공급자 계정,
키 교체, HTTPS·도메인 또는 배포를 수행하지 않는다.
