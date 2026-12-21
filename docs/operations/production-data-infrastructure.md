# 운영 데이터 인프라 후보 (#426)

> 전체 동적 서비스가 승인된 경우에만 적용한다. Firebase Spark 정적 포트폴리오에는
> 아래 서버가 필요 없다. 이 구성은 단일 노드 격리 후보이며 클라우드 리소스를 생성하지 않는다.

## 연결 및 영속성 계약

[`infra/production/data.compose.yaml`](../../infra/production/data.compose.yaml)은 #424 Backend 이미지와
[운영 프로필](../architecture/production-configuration.md)을 대상으로 한다. Linux AMD64 이미지는
버전 계열과 digest를 함께 고정한다. 외부 네트워크와 볼륨은 자동 생성하지 않는다.

| 서비스 | 후보 버전 | private DNS / 포트 | 데이터 경로 |
| --- | --- | --- | --- |
| MySQL | 8.4.11 | `mysql.reservation.internal:3306` | `/var/lib/mysql` |
| Redis | 7.4.10 | `redis.reservation.internal:6380` (TLS) | `/data` |
| Kafka | 4.3.1 | `kafka.reservation.internal:9092` (mTLS) | `/var/lib/kafka/data` |

- 세 서비스는 host port를 publish하지 않는다. Kafka Controller는 컨테이너의 `localhost:9093`만 사용한다.
- [값 없는 입력 예시](../../infra/production/data.settings.example)의 network에 접근 가능한 앱/관리 작업만 연결한다.
  실제 배포 시 내부 네트워크 여부, 외부 방화벽, DNS 및 세 볼륨의 고유 identity를 증거로 남긴다.
  앱의 Media도 별도 영속 경로를 사용한다. 개발 스택·볼륨과 공유하지 않는다.
- 운영에서는 사전에 승인된 암호화 디스크에 각 볼륨을 연결하고 디스크 ID, 마운트 위치,
  재부팅 후 연결, 암호화 키·백업 권한을 확인한다. GCP Persistent Disk는 기본 저장 시 암호화를 제공하며
  CMEK는 별도 승인 대상이다. 로컬 Docker volume smoke는 디스크 암호화를 증명하지 않는다.
- CPU/메모리/디스크 및 Kafka 보존량은 후보일 뿐이다. 단일 MySQL, Redis, Kafka는 HA가 아니며
  장애 중 쓰기 거절·Outbox 지연을 허용한다. 운영 부하·RTO/RPO·비용을 별도로 승인한다.

승인된 배포 설정의 구조만 확인할 때는 저장소 `.env` 대신 보호된 별도 설정 파일을 명시한다.
아래 명령은 서비스를 기동하거나 볼륨을 초기화하지 않는다.

```bash
docker compose --env-file /secure/deploy/data.settings -f infra/production/data.compose.yaml config --quiet
```

앱 쪽 `infra/production/settings.example`의 `PRODUCTION_DATA_NETWORK`도 동일한 private network로 지정한다.
실제 부착/기동은 network·volume identity와 암호화 및 TLS 파일 소유권 검증 이후에만 한다.

[#425 GCP 후보](gcp-infrastructure.md)는 `e2-standard-4` VM과 별도 70 GiB `pd-balanced` data disk를 정의한다.
승인된 Linux 호스트에서는 예를 들어 `/mnt/reservation-data`에 이 데이터 디스크를 마운트하고
`mysql`, `redis`, `kafka`, `media`의 전용 디렉터리를 분리하여 external Docker local bind volume으로 연결한다.
`findmnt -T`와 `lsblk`로 디스크 ID·파일시스템·마운트를 확인하고, `docker volume inspect`의 `Options.device`가
각 승인된 경로인지 대조한다. 신규 빈 디스크 여부를 확인하지 않고 포맷하지 않는다.
Docker 서비스의 기동/자동 재시작도 데이터 디스크 기동 순서와 mount 검증에 종속시켜야 한다
(예: `RequiresMountsFor`와 실제 mountpoint 검사). 부팅 디스크의 빈 디렉터리로 조용히 초기화되는 상태를 허용하지 않는다.
이 호스트 구성과 암호화 증거는 실제 VM 승인 후 #429/#431 인계에서 확인할 항목이다.

## 인증 파일과 계정

각 config 디렉터리는 보호된 외부 경로에서 읽기 전용으로 마운트한다. `.example`의 placeholder는
배포 담당자가 보호된 입력으로 채우고, 비밀 원문이나 생성된 파일은 Git/이미지/로그에 남기지 않는다.
파일 소유권/권한은 컨테이너의 해당 실행 UID가 읽을 수 있는 최소 범위로 정한다.
CA 개인 키는 서버나 앱에 마운트하지 않는다.

| 주체 | 필요한 파일 / 계약 |
| --- | --- |
| MySQL | `ca.pem`, `server.pem`, `server-key.pem`, `root-password`; 서버 SAN은 MySQL DNS |
| Redis | 위의 CA/서버 인증서/키, `users.acl`; 서버 SAN은 Redis DNS |
| Kafka broker | `broker.p12`, `truststore.p12`, `server.properties`; 서버 DNS와 Controller `localhost` SAN, serverAuth/clientAuth |
| Backend | 공개 CA-only JVM truststore, `reservation-kafka.p12`(clientAuth), `/run/secrets/reservation/`의 runtime secret; 별도 MySQL/Redis 계정 |
| Kafka 관리자 | 별도 clientAuth 키/인증서, truststore; 앱 키와 공유 금지 |

실행 JVM은 MySQL·Lettuce·Redisson·Kafka 공통 신뢰 체인을 사용한다. 예를 들어 공개 CA-only JKS를
`-Djavax.net.ssl.trustStore=/run/tls/truststore.jks -Djavax.net.ssl.trustStoreType=JKS`로 지정하고
해당 공개 truststore의 무결성 확인용 비밀이 아닌 값(격리 예시는 CA-only JKS의 관례적 `changeit`)을 제공한다.
개인 키가 든 PKCS12 비밀번호는 보호된 secret으로 전달한다.
기본 플랫폼 CA가 필요한 외부 HTTPS도 별도로 검증하고, 신뢰를 무제한으로 확대하지 않는다.

### MySQL

`require_secure_transport=ON`, TLS 1.2/1.3과 URL `jdbc:mysql://mysql.reservation.internal:3306/<schema>?sslMode=VERIFY_IDENTITY`를 사용한다.
root는 local socket 관리에만 쓴다. DBA는 승인된 schema에서
[`mysql-roles.sql.example`](../../infra/production/data/mysql-roles.sql.example)의 별도 migration/app 계정을 준비한다.
Migration은 schema 읽기·DDL과 Flyway history에 한정된 쓰기 권한을 가지며, 앱에는 V6 이후
[`mysql-app-grants.sql.example`](../../infra/production/data/mysql-app-grants.sql.example)의 업무 테이블 DML만 제공한다.
앱은 DDL, Flyway history 및 import staging 권한을 갖지 않는다.
실제 운영 마이그레이션은 #432 승인 게이트 및 [Flyway 판정/백업 절차](../erd/schema-migration.md)를 따른다.
기존 볼륨 복원본을 확인하기 전에 baseline/migrate를 실행하지 않는다.

### Redis

[`redis.conf`](../../infra/production/data/redis.conf)로 평문 포트를 끄고 TLS 1.2/1.3과 별도 ACL을 사용한다.
[`redis.acl.example`](../../infra/production/data/redis.acl.example)은 default 계정을 끄고 app/ops를 분리하며
애플리케이션에 Refresh, OAuth login-code, detail cache/cache-miss lock, Room lock 및 관련 Redisson 키/채널만 허용한다.
명령은 이 계약에 필요한 범위만 허용한다(단, SCAN은 키 이름의 열거를 제한하지 않으므로 동일 인스턴스에 다른 서비스 데이터를 넣지 않는다).
관리 명령이나 전체 flush는 앱에서 거절된다. ACL 비밀번호는 SHA-256 hash로 설정 파일에 기록하고 원문은 앱 secret에만 제공한다.

- AOF `everysec`, `noeviction`: 갑작스러운 장애에서 최근 쓰기 유실 가능성이 있으며 용량 부족 시 명시적인 쓰기 실패를 관측한다.
- Refresh(기본 14일), OAuth 교환 코드 및 cache(기본 10분)는 유효 TTL을 유지한다.
  Room lock/캐시 miss lock은 일시적 동기화 상태로 만료되어야 하며, 활성 lock을 강제로 해제하거나 TTL을 연장하여 복구하지 않는다.
- 복원본의 Refresh, DB 및 JWT 키 시점이 불일치하면 재인증 정책을 협의하고 cache를 권위 데이터로 사용하지 않는다.

### Kafka

[`kafka.server.properties.example`](../../infra/production/data/kafka.server.properties.example)의 combined KRaft 단일 노드는
mTLS와 `StandardAuthorizer`, 기본 거절 정책을 사용한다. `CN=reservation-broker`, `CN=reservation-admin`은 bootstrap/관리 주체다.
앱 `CN=reservation-app`에는 `reservation.events.v1` 및 `reservation.events.v1.dlt` 각각 Read/Write/Describe,
`reservation-platform-reservation-post-processing-v1` group Read/Describe, cluster IdempotentWrite만 부여한다.
운영 앱에서 자동 토픽 생성은 비활성화된다.

초기 준비는 **신규임이 확인된 빈 Kafka 볼륨에서만** 고유 cluster ID로 `kafka-storage.sh format`을 실행한다.
서비스는 `meta.properties`가 없으면 시작을 거절한다. 이후 관리자 mTLS로 Source/DLT 각각 3 partition,
replication factor 1인 토픽을 사전 생성하고 위 ACL을 부여한다. 기존 볼륨에는 format/partition 증가/offset reset을 하지 않는다.
Topic ID, 볼륨 identity, partition별 end/committed offset, Outbox/Consumer ledger를 재시작 전후 비교한다.
이벤트 순서는 동일 Reservation ID key 및 [Outbox 순서 계약](../adr/009-outbox-aggregate-ordering.md)을 따른다.
기본 Kafka 보존 기간은 백업을 대신하지 않는다. 실제 보존/복원 및 DLT 처리 정책은 운영 승인 대상이다.

## 인증서 회전 및 장애 처리

1. 만료 일정, 발급자, DNS SAN, clientAuth/serverAuth 및 인증서 주체를 기록한다. 키 유출 시 정상 교체와 별도 사고 경로를 사용한다.
2. 격리 환경에서 새 CA/인증서와 필요한 신뢰 체인 중첩을 검증한다. 운영 교체는 실제 발급 권한과 승인된 trust policy로 수행한다.
3. 서버 인증서, 클라이언트 PKCS12 및 비밀번호를 버전이 일치하는 세트로 교체한다. 앱 재접속·ACL/TTL/offset·ledger를 검증한다.
   이전 신뢰를 제거하기 전에 새 연결 성공과 기존 연결 종료를 확인한다. 만료·잘못된 SAN·미승인 주체를 우회하지 않는다.
4. 복구는 호환되는 이전 이미지/설정으로만 수행한다. volume/offset/ledger 시점이 다르면 쓰기 및 Publisher/Consumer를 중단하고
   [백업·복원](backup-restore.md) 및 [배포 인계](deployment-handoff.md)를 따른다. 자동 DLT replay는 하지 않는다.

## 재현 가능한 격리 검증

Docker Linux 컨테이너, Java 21 `keytool`, Node 24 및 OpenSSL이 필요하다. Windows의 기본 OpenSSL 경로가 다르면
`OPENSSL`에 실행 파일 경로를 지정한다. PowerShell에서 저장소 루트 기준:

```powershell
$revision = git rev-parse HEAD
docker build --platform linux/amd64 --build-arg "REVISION=$revision" -t reservation-426-backend:amd64 backend
node scripts/production/data-smoke.mjs $revision
```

Runner는 로컬 Docker만 허용하며 임의 이름의 내부 network/volume, 2일짜리 합성 CA와 인증 정보를 사용한다.
앱 이미지의 revision·아키텍처·실행 UID를 검사하고 실제 운영 프로필을 실행한다. 끝나면 자신의 label을 가진 자원만 제거한다.
개발 DB와 실제 계정에는 접근하지 않는다. CI도 같은 스크립트를 실행하며 Cloud/Google OAuth 자격 증명을 사용하지 않는다.
검증 항목은 MySQL TLS 및 잘못된 SAN/평문/권한 차단, V1–V6 fresh와 V1 baseline 후 upgrade,
Redis TLS/ACL 및 보존, Kafka mTLS와 ACL, 예약 생성/변경/취소 및 Broker 중단 후 동일 볼륨으로 재시작·pending/ledger drain이다.
격리 결과와 운영 디스크 암호화, 실제 CA 발급 및 관리형 서비스의 검증을 구분한다.

#427 이후 runner는 실제 Linux UID 10001의 [보호 Secret/TLS 파일](production-secrets.md)을 사용하고,
`--check-production-config` 및 접속/복구 이후 JWT 교체까지 검증한다. #426 초기 실행 결과는 아래에 보존한다.

### 로컬 실행 결과

Backend 소스 SHA `36224597388f0a86cd74e0cd0b4828dfe68b151d` (#424 병합본)으로 Linux AMD64 이미지 빌드 및
위 runner 실행을 완료했다. 후속 #425는 Backend 소스를 변경하지 않았다.

| 확인 | 결과 |
| --- | --- |
| private network, 외부 volume, 읽기 전용 config, 포트 비공개 | 통과 |
| MySQL 실제 TLS, app DDL/history 및 migration 업무 쓰기 차단, 평문·잘못된 SAN 차단 | 통과 |
| Flyway V1–V6 fresh / unmanaged V1 baseline 후 upgrade 및 기존 fixture row 보존 | 통과 |
| Redis TLS, key/관리 명령/잘못된 ACL 자격증명 거절, AOF·noeviction | 통과 |
| Kafka mTLS, Source/DLT 3 partition, app metadata 접근, 관리 명령/미승인 주체/무인증서 차단 | 통과 |
| production JVM: MySQL, Lettuce cache/Refresh, Redisson Room lock, Kafka producer/consumer, 예약 생성 | 통과 |
| 동일 볼륨 재시작: 예약 변경·취소·재고 반환, Redis TTL, 토픽 ID/offset, pending 2건 drain 및 원장 순서 | 통과 |
| 소유 label 기반 격리 자원 정리 | 통과 |

초기 검증에서 Docker Desktop의 MySQL TLS 옵션 파일 마운트가 적용되지 않아 인증서 검증에 실패했고,
명시적인 서버 TLS 옵션과 실제 적용값 검사로 해결했다. Kafka 관리용 topic describe는 앱에 불필요한
DescribeConfigs 권한을 요구해 runtime에 필요한 ListOffsets로 대조했다. 미승인 주체에는 토픽이 숨겨지고,
별도 관리 요청도 인증 권한 오류로 거절되는 것을 확인했다. TLS 검증/ACL을 약화하지 않았다.

실제 CA 회전, 암호화된 클라우드 disk attach 및 운영 복원, 외부 Google OAuth는 미검증이다.
GitHub Actions의 결과와 운영 환경 승인 여부는 로컬 격리 결과와 별개다.

## GCP 관리형 대안과 비용 경계

관리형 채택 및 결제는 미승인이다. 후보를 도입하기 전에 계약, 비용 견적, ADR과 실제 네트워크/인증 검증을 다시 수행한다.

| 후보 | 채택 전 확인 |
| --- | --- |
| [Cloud SQL for MySQL](https://docs.cloud.google.com/sql/docs/mysql/configure-ssl-instance) | MySQL 8.4, 선택 CA 모드와 인증서 SAN/DNS의 `VERIFY_IDENTITY`, 별도 role·migration 권한. Proxy/Connector 사용 시 연결 계약이 달라진다. [인스턴스·저장·백업 비용](https://cloud.google.com/sql/pricing) 별도. |
| [Memorystore for Redis](https://docs.cloud.google.com/memorystore/docs/redis/supported-versions) | 문서의 지원 버전(7.2까지)과 현재 Redis 7.4의 차이, [인스턴스 AUTH](https://docs.cloud.google.com/memorystore/docs/redis/about-redis-auth)와 전용 ACL, TLS/TTL/AOF 보존 계약을 비교해야 한다. 확인 전 대체하지 않는다. 용량·네트워크 비용 별도. |
| [Managed Service for Apache Kafka](https://docs.cloud.google.com/managed-service-for-apache-kafka/docs/authn-types-kafka) | 선택 클러스터의 mTLS 지원, CA Service, PKCS12 principal/ACL·DNS·버전 및 파티션/offset 계약 검증. [서비스 비용](https://cloud.google.com/managed-service-for-apache-kafka/pricing)과 CA, 저장/네트워크 비용 별도. |

[Persistent Disk 암호화](https://docs.cloud.google.com/compute/docs/disks/disk-encryption)와 자체 호스팅 VM/디스크/백업의 비용도 별도 확인한다.
Spark 정적 공개에서는 위 리소스가 필요 없고 이번 작업은 비용을 발생시키는 Cloud API 작업을 수행하지 않는다.
