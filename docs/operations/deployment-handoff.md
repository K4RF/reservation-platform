# v1.0.0 배포 인계 체크리스트 (#384)

v0.7.0의 [격리 통합 회귀](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/testing/production-readiness-regression.md)를 인계한다.
[v1.0.0](https://github.com/K4RF/reservation-platform/milestone/11)의 첫 공개는 무료 한도 내 Firebase Hosting Spark 정적 포트폴리오다.
전체 예약 시스템은 로컬에서 시연한다. 프로젝트 플랜·기본 HTTPS·공개 자산·공개 확인 절차는 [ADR-011](../adr/011-spark-portfolio-release.md)을 따른다.
[공개 포트폴리오 및 로컬 시연의 v1.0.0 최종 검증과 릴리스 인계 (#433)](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/operations/v1.0.0-release-handoff.md)를 확인한다.
아래 체크리스트는 전체 예약 시스템을 운영 환경에 공개할 때 적용한다. 운영 환경 구성과 유료 자원 생성은 사용자 승인 이후 진행한다.

[#425 Spark 배포 계획 및 GCP Terraform 후보](gcp-infrastructure.md)는 현재 무료 공개와 실제 운영 인프라의 승인 경계를
구분한다. 원격 State 초기화·실제 Plan/Apply는 별도 승인 전 수행하지 않는다.

## 이미지와 배포 입력 — 릴리스 담당자

[#424 운영 이미지 빌드 및 로컬 격리 검증](production-containers.md)을 사용한다. 운영 배포 승인 전에는
실제 외부 데이터 네트워크, Secret/TLS 또는 배포 Registry를 연결하지 않는다.

[#429 릴리스 후보 및 WIF 승인 경계](release-pipeline.md)는 정확한 SHA/아티팩트/보호 Environment를 연결한다.
실제 운영 WIF와 배포는 사용자의 승인 전 활성화하지 않는다.

- [ ] 배포 후보 Git SHA, Backend Boot JAR SHA-256, Backend 이미지 digest 및 build provenance를 한 릴리스로 연결한다.
  Java 21·Gradle Wrapper 9.5.1로 `./gradlew build`한 `bootJar`(plain JAR 제외)를 사용한다. 원격 CI 통과와 실제 이미지
  검증은 별개다. 앱은 비루트 계정으로 실행하고 베이스 이미지와 공급망 상태를 배포 시 다시 검사한다.
- [ ] `pnpm@11.19.0` 및 잠금 파일로 의존성을 고정해 `pnpm install --frozen-lockfile`, `pnpm test`, `pnpm build`를 실행한다.
  `VITE_API_BASE_URL`과 `VITE_OAUTH2_BACKEND_URL`은 빌드 시 사용하는 공개 값이다. 어느 `VITE_*`에도 비밀을 넣지 않는다.
  프록시/정적 호스팅이 SPA 직접 진입을 지원하고 예약/관리자 경로를 우회 노출하지 않는지 확인한다.
- [ ] 이미지와 설정을 재빌드 없이 추적할 수 있게 고정하고, 배포/롤백의 승인 주체와 불변 digest·이전 정상 구성 버전을 기록한다.
  Compose 개발 기본값, `.env`·로컬 파일·격리용 secret/로그/fixture/output은 이미지와 운영 구성에 포함하지 않는다.

## 구성·권한·공개 경계 — 플랫폼/보안 담당자

- [ ] [운영 프로필 계약](../architecture/production-configuration.md)과 [값 없는 입력 예시](../architecture/production-settings.example)를
  기준으로 실제 런타임 계정에서 `java -jar backend.jar --check-production-config`를 통과시킨다.
  (`production` 프로필을 선택하고, 비밀은 별도 환경/읽기 전용 secret tree로 전달.) **형식 검사만으로 서비스 접속이 증명되지 않는다.**
  [#427 보호 파일 관리](production-secrets.md)의 root:10001/0440 권한, 역할별 읽기 전용 mount, CA-only truststore 및 버전 회전을 확인한다.
- [ ] MySQL DNS/CA와 `VERIFY_IDENTITY`, DB 앱 DML·별도 Flyway 계정; Redis TLS·전용 ACL과 Refresh TTL·Room 락;
  Kafka TLS/mTLS·기존 Source/DLT 토픽/파티션·Consumer Group 권한을 실제 배포망에서 확인한다. 개발용 주소·인증서 검증 완화로 우회하지 않는다.
  비밀의 배포/회전/폐기 주체를 정하고 `env`, 토큰, 원문 요청/통신 비밀을 앱·프록시·수집 로그에 남기지 않는다.
  [#426 데이터 서비스 후보와 격리 검증](production-data-infrastructure.md)을 참고하되 실제 암호화 디스크·DNS/CA·비용 승인은 별도로 확인한다.
- [ ] [운영 API 보안](../architecture/production-api-security.md)에 따라 익명/USER/ADMIN·예약 소유권과 업로드 제한을 점검한다.
  실제 HTTPS/HSTS, 신뢰 프록시·전달 헤더 제거, 허용 Origin, Google 등록 redirect/session/state와 승인된 테스트 계정 왕복을 확인한다.
  개발 Swagger, Actuator/Prometheus, Grafana는 공개 진입점에서 노출되지 않아야 한다. 로그인·가입·토큰·Google 경로의 남용 제한과 429를 확인한다.
  [#428 공개 HTTPS 및 Google OAuth 인계](production-https-oauth.md)의 기본 Spark와 승인된 동적 경계를 구분한다.

## 데이터·복구·관측 — 운영/DB 담당자

현재 Spark 정적 공개의 담당자·HTTPS smoke·무료 한도 점검·정적 복구 기준은 [#431 공개 관측 Runbook](public-monitoring-recovery.md)을 따른다.
아래 동적 운영 체크리스트의 실제 적용은 별도 승인된 스택 대상이다.

- [ ] 실제 숙소 카탈로그를 공개하는 배포라면 [#402 Dataset 인계](catalog-release-handoff.md)의 승인·버전·해시와
  별도 DB/Media 복원 결과를 확보한다. 합성 검증이나 공급자 명세 검토를 실제 데이터 준비 완료로 간주하지 않는다.
  [#430 자체 제작 승인 snapshot 및 격리 데이터 후보](production-catalog-dataset.md)와 실제 공급자 권리·운영 적용을 구분한다.
- [ ] [Flyway 절차](../erd/schema-migration.md)로 **별도 복원본**에서 정확한 스키마를 먼저 판정한다. 변경 전 DB와 Media 짝 백업을 확보하고
  격리 복원에서 구조/이력/데이터가 일치하는지 확인한다. 운영 앱의 `validate`는 기준선/DDL/repair 실행을 대신하지 않는다.
  새 버전으로 바꾸기 전 구·신 Publisher/Writer 혼용을 피하고 [Outbox 전환 기준](../adr/009-outbox-aggregate-ordering.md)을 따른다.
- [ ] [Media 이전 기준](../architecture/media-storage-persistence.md)에 따라 영속 볼륨 identity·권한·용량과 사진 체크섬을 확인한다.
  공유 쓰기·삭제 가시성이 검증되기 전 단일 Backend로 운영한다. 경로 변경과 DB/파일 시점이 어긋난 상태에서 cleanup을 켜지 않는다.
- [ ] [백업·복원 절차](backup-restore.md)대로 암호화된 짝 백업·키/권한·보존·복구 담당을 지정한다.
  실제 복원 측정과 업무 허용 손실로 목표를 승인한다. Kafka 토픽/보존과 DB/원장/offset 앞섬·뒤처짐을 대조한 뒤 재개한다.
  동시점 복원이 입증되지 않으면 쓰기/Publisher/Consumer/cleanup을 닫고 조사한다. 자동 offset reset·DLT replay는 하지 않는다.
- [ ] [관측 Runbook](../observability/runbook.md)의 내부 scrape·대시보드/Alert 라우팅·알림 담당을 검증한다.
  운영 scrape 계정·네트워크 확인과 DBA 승인 없는 격리 MySQL observer 재사용 금지. HTTP 완료, DB commit, Outbox ACK/PUBLISHED,
  Consumer 원장, lag/DLT를 구분한다. 관측 중단, stale/누락, zero를 분리하며 복구·실패 로그는 식별값 대신 집계만 공유한다.

## Go/No-Go와 롤백 경계

1. 배포 전 스테이징에서 승인된 경로의 smoke, 실제 DNS/TLS/권한, OAuth, 막힌 경로와 백업 무결성을 먼저 확인한다.
   [격리 성능 기준선](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/testing/production-readiness-regression.md)은 운영 허용량이 아니다. 실제 데이터 분포·동시성·배포 자원으로
   단계적으로 관측하고, 반복 가능한 지연/조회 행 증가가 사용자 영향이나 용량 한계로 이어질 때만 최적화 범위와 측정 기준을 정한다.
2. 예약·재고·가격/취소·요청 키·Outbox/원장이 맞지 않거나, mount identity·secret/DNS/TLS/보안 경계·재개 근거가 불명확하면 **중단**한다.
   API 오류뿐 아니라 drain 미수렴·같은 예약 후속 선점·처리 원장 불일치도 중단 신호다. 원인과 영향 범위를 좁히고 별도 검증한다.
3. 무상태 코드 롤백도 현재 스키마·이벤트/요청 키 계약을 지원할 때만 한다. 새 스키마/파일 경로에 쓰기가 발생한 뒤 단순 바이너리·경로
   롤백을 하지 않는다. 읽기 전용으로 유지하며 DB와 Media의 동시점 교체·Kafka 결정·비밀 회전 위험을 함께 승인한다.
   인증 유출 키를 다시 신뢰하거나 만료 요청을 자동 재제출하지 않는다.

현재 남은 제한: 동일 객실 Room 락 직렬화와 단일 Redis 가용성, 일부 날짜 검색/가용 COUNT의 반복 재고 검사,
승인 전 다중 Media Backend, 백업/PITR 및 이벤트 외부 부작용 복구 미검증, 즉시 Access Token 폐기 없음.
단일 격리 Broker/낮은 부하의 결과로 다중 AZ/HA, 처리량 또는 SLO를 약속하지 않는다.

배포 전에는 특히 같은 예약의 이벤트가 짧게 연속 생성되는 경우를 확인한다. #380 이후 선행 이벤트가
ACK·DB commit될 때까지 후속 이벤트가 뒤 poll로 밀린다. HTTP가 빠르고 최종 lag가 0이어도
발행 지연/oldest pending이 수용 가능한지는 실제 소비 목적과 부하로 별도 승인해야 한다.
