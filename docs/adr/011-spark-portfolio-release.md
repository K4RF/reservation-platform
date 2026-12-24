# ADR-011 — Firebase Hosting Spark로 포트폴리오를 먼저 공개한다

- 관련 이슈는 [#422 — 배포 아키텍처 및 무료 운영 검토](https://github.com/K4RF/reservation-platform/issues/422)다.
- 사용자가 승인한 첫 공개 범위는 **Firebase Hosting Spark 정적 포트폴리오, 클라우드 예산 월 $0 / ¥0**다. 전체 예약 시스템은 로컬에서 시연한다.
- 대상 프로젝트의 플랜과 배포 권한은 [Spark 사전 점검 기록](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/operations/firebase-hosting-preflight.md)에서 확인할 수 있다. [#432](https://github.com/K4RF/reservation-platform/issues/432)에서 공개했으며, [#433](https://github.com/K4RF/reservation-platform/issues/433)의 승인으로 v1.0.0을 발행했다.

## 배경

`develop`의 포트폴리오는 숙소 검색과 예약 UI뿐 아니라 MySQL의 재고·예약 트랜잭션, Redis의 캐시·인증·객실 락, Kafka의 Outbox와 Consumer를 보여 준다. 예약을 실제로 실행하려면 이 서비스들과 Media 파일 경로가 필요하다. [격리 운영 회귀](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/testing/production-readiness-regression.md), [성능 검증](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/performance/v0.5.0-final-report.md), [카탈로그 배포 인계](../operations/catalog-release-handoff.md)에 실행 근거와 공개 데이터 제한이 있다.

## 결정

```mermaid
flowchart LR
    subgraph Public["공개 포트폴리오"]
        Visitor["방문자"] -->|HTTPS| Hosting["Firebase Hosting Spark · web.app"]
        Hosting --> Static["프로젝트 소개 · 화면 캡처 · 승인된 정적 데모"]
    end
    subgraph Local["로컬 예약 시연 · 루프백"]
        Operator["시연 브라우저"] --> Vite["Frontend · Vite"]
        Vite --> Backend["Spring Boot · 격리 실행기"]
        Backend --> MySQL["MySQL · 예약·재고·Outbox"]
        Backend --> Redis["Redis · 인증·캐시·락"]
        Backend --> Kafka["Kafka · Publisher·Consumer"]
        Backend --> Media["격리 Media 디렉터리"]
    end
```

| 범위 | 공개 방식과 검증 기준 |
| --- | --- |
| 공개 포트폴리오 | Firebase **Hosting**의 기본 `https://<site-id>.web.app`과 제공 TLS를 사용한다. Hosting CDN을 사용하므로 VM 리전·상시 컴퓨팅을 고를 필요가 없다. 프로젝트 설명, 예약 화면, 동시성·이벤트 설계와 검증 결과를 소개한다. 캡처나 탐색형 데모를 싣는 경우 정적 자산과 공개 가능한 합성 데이터로 만들고 시연임을 표시한다. |
| 공개 빌드 경계 | #425에서 별도 정적 산출물을 호스팅 대상으로 지정한다. 검색·상세 예시는 정적 데이터 안에서 탐색할 수 있다. 로그인·Google OAuth·예약 제출·관리자 경로, 결제, 백엔드 동적 rewrite, 로컬 주소로의 API 호출은 공개 배포에서 제외한다. 브라우저 네트워크 기록과 산출물 검사로 이 경계를 확인한다. |
| 로컬 전체 시연 | 기존 [격리 통합 실행기](../testing/frontend-backend-integration.md)와 전용 Compose에 Vite/Backend를 연결한다. 합성 숙소·Guest와 임시 계정으로 검색 → 가용성/요금 → 예약 → 본인 조회·일정 변경·취소, ADMIN 구성 흐름을 시연한다. 예약 및 재고 최종 상태, Outbox 발행과 Consumer 원장을 대조한다. 개발·운영 데이터나 공개 터널 사용을 금지한다. |
| 데이터와 이미지 공개 | [#430](https://github.com/K4RF/reservation-platform/issues/430)에서 공개용 자산의 출처·권리·버전을 확인한다. 현재 LiteAPI 파일럿은 `publishable:false`다. 자체 제작 또는 공개권이 확인된 자산만 사용할 수 있다. 원본 파일럿·운영 데이터·개인정보·로컬 Media/DB 파일 및 비밀은 배포 디렉터리에서 제외한다. |

로컬 HTML/HTTP 시연에는 Java 21, `bootJar`, 잠금 파일 기준 Frontend 의존성, 로컬 Docker Compose v2가 필요하다.
수동 계정 확인은 통합 가이드의 마스킹된 임시 비밀번호 입력을 사용하고 루트에서 아래 명령을 실행한다.
`--hold` 시 `http://127.0.0.1:15199`를 연다. 종료 시 실행 전용 자원을 정리한다.
격리 실행기의 Google 자격증명은 더미이므로 시연 로그인은 로컬 계정을 사용한다.
화면 시연 순서는 [브라우저 검수 절차](../testing/frontend-final-user-review.md)를 따르고, 기존 [격리 HTTP 회귀 기록](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/testing/catalog-v041-regression.md)을 참고한다.

```sh
node scripts/integration/run.mjs --booking --management --admin --hold
```

## 대안과 비용

| 대안 | 기능과 기간 | 월간 비용 및 청구 위험 |
| --- | --- | --- |
| **A. Spark + 로컬** | 정적 포트폴리오 상시 공개 목표, 로컬 실행 중 전체 예약 시연. Hosting 무료 사용량이 공개 가용성을 제한한다. | 한도 내 Google 청구 **$0 / ¥0**. Spark 및 Cloud Billing 미연결 상태를 유지한다. 저장 한도에 도달하면 새 배포가 막힐 수 있고, 전송 한도에 도달하면 공개 사이트가 일시 중지될 수 있다. |
| B. GCP Free Trial | 자격이 있는 계정의 $300 크레딧으로 최대 90일 전용 환경에서 전체 스택을 짧게 검증하는 후보. 기간 또는 크레딧 소진 전에 중단과 정리를 준비한다. | 자격과 적용 가능 크레딧 내 **실청구 $0 / ¥0**. 기반 자원은 사용량대로 크레딧을 소비한다. 아래 24/7 가정이면 **월 약 $150 / ¥24,300 상당**으로 전송 및 기타 추가 항목 이전 수치다. 결제 수단 확인이나 임시 승인, 유료 전환 시 과금 가능성이 있으므로 현재 경로에서 등록·실행을 보류한다. |
| C. 승인된 상시 전체 스택 | 서울 `asia-northeast3` 우선, 도쿄 `asia-northeast1` 대안. 단일 VM의 Backend·MySQL·Redis·Kafka와 영속 저장소부터 검증한다. 관리형 DB/Cache/Broker는 가용성·운영 부담을 별도로 평가한다. | 단일 VM 예시 **월 약 $150 / ¥24,300 + 변동비**. VM 외에 영속 디스크, 스냅샷, 백업, 외부 IP, 레지스트리, 전송, 로그·관측이 과금될 수 있다. 관리형 전환은 별도 견적이 필요하다. |

예시 산식은 월 730시간, VM `$0.18/h`, Persistent Disk 100 GiB × `$0.12/GiB-month`, 저장된 스냅샷 50 GiB × `$0.06/GiB-month`, 외부 IPv4 `$0.005/h`를 적용한 **$150.05/월**이다. `¥162/USD`는 비교용 환산 가정이다. 예시 단가는 실계정 견적이나 승인 상한을 뜻하지 않는다. 전체 공개를 다시 검토할 때 [Google Cloud Pricing Calculator](https://cloud.google.com/products/calculator)에 리전별 단가와 백업·전송·로그·레지스트리, 세금 등을 넣고 실제 운영 기간 및 최대 허용 비용을 승인받는다.

Calculator 재견적 입력은 서울과 도쿄 각각 `e2-standard-4`, Linux, On-demand(약정 없음), 월 730시간, Balanced Persistent Disk 합계 100 GiB, Standard Snapshot 저장량 50 GiB, 외부 IPv4 1개, 실제 예상 전송량과 백업·Registry·로그 사용량이다. [VM 단가표](https://cloud.google.com/products/compute/pricing/general-purpose)와 [디스크·스냅샷 단가표](https://cloud.google.com/compute/disks-image-pricing)를 함께 대조한다. 현 예시만으로도 Trial 크레딧 $300은 약 두 달치이며, 90일 내내 전체 스택이 무료라는 근거는 아니다. 계정별 Calculator 견적과 실제 리전 단가는 현재 승인 범위에 필요하지 않아 확정하지 않았다. 이 입력값은 향후 전체 공개 검토를 위한 후보이며 구매 또는 자원 생성 지시가 아니다.

### Spark 한도와 대응

- 공식 가이드는 프로젝트 단위 Hosting 저장 공간 **10 GB**와 데이터 전송 **10 GB/월**을 설명한다. Spark 요금표는 전송량을 **360 MB/일**로 표시한다. 두 수치를 계획에 사용하고 #423에서 대상 프로젝트의 `Hosting → Usage`에 표시되는 기간, 사용량과 한도를 확인해 기록한다. [Hosting 사용량 가이드](https://firebase.google.com/docs/hosting/usage-quotas-pricing) · [Firebase 요금표](https://firebase.google.com/pricing)
- 브라우저에서 이미지 크기·전송량을 확인하고 동영상 자동 재생이나 대용량 직접 호스팅을 피한다. #431에서 사용량 확인 담당을 정한다. 계획상 한도의 80%에 접근하면 이미지·릴리스 보존 범위를 점검하고 공개 전송이 계속 증가하면 공개 범위 축소나 중단을 검토한다. 마지막 정상 버전을 보존해 Live release history에서 복귀할 수 있도록 한다. 전송 한도 중지 시 무료로 재개될 때까지 기다리거나 별도 승인을 받는다. [릴리스 보존과 롤백](https://firebase.google.com/docs/hosting/manage-hosting-resources)
- **결제 등록, Cloud Billing 연결, Blaze 전환, Trial 등록, 유료 도메인 구매 또는 청구 가능 자원 생성은 사용자 명시 승인 전 보류한다.** Cloud Billing 연결은 Firebase를 Blaze로 자동 전환할 수 있다. 한도나 권한 때문에 비용이 필요한 단계에 도달하면 공개 작업을 멈추고 로컬 시연을 이어 간다. [Firebase 플랜 전환 조건](https://firebase.google.com/docs/projects/billing/firebase-pricing-plans)

### 전체 스택 무료 대안 검증

- Compute Engine Free Tier의 e2-micro는 공유 CPU와 **1 GiB RAM**이며 지정 미국 리전(`us-west1`, `us-central1`, `us-east1`)의 인스턴스에 적용된다. 무료 항목은 표준 디스크 30 GB-month 및 대상 지역의 전송 1 GB/월 등을 포함한다. Free Tier에는 활성 Billing 계정이 필요하며 계정의 Trial 자격과 잔여 크레딧은 확인되지 않았다. [Google Cloud Free Program](https://docs.cloud.google.com/free/docs/free-cloud-features) · [E2 사양](https://docs.cloud.google.com/compute/docs/general-purpose-machines#e2_machine_types)
- 저장소의 [격리 부하 설정](../../load-test/compose.yaml)에서 MySQL 1,536 MiB, Redis 320 MiB, Kafka 1,024 MiB(Kafka heap 384 MiB), Backend 1,536 MiB(JVM 최대 heap 512 MiB)로 합산 제한이 **4,416 MiB**다. [별도 관측 설정](../../infra/observability/compose.yaml)의 Prometheus 256 MiB와 Grafana 384 MiB를 더하면 호스트·부하 생성기 제외 **5,056 MiB**다. 이 값은 설정상 상한 합계다. e2-micro에 전체 서비스가 들어간다는 실측 근거는 없으므로 그 경로를 채택하지 않는다.
- Cloud Run의 요청 기반 서비스가 0개로 축소되면 기존 Spring 스케줄러의 Outbox poll과 상주 Kafka Consumer가 멈춘다. 백그라운드 연속 처리에는 CPU를 요청 밖에서도 사용할 수 있는 설정과 상시 인스턴스 또는 별도 Worker가 필요하다. MySQL·Redis·Kafka 및 영속 Media도 별도 비용·네트워크·접근 제어가 필요하므로 Cloud Run 무료 구간을 전체 스택 무료 운영의 근거로 삼지 않는다. [Cloud Run 과금 설정](https://docs.cloud.google.com/run/docs/configuring/billing-settings) · [Cloud Run 컨테이너 파일시스템](https://docs.cloud.google.com/run/docs/container-contract#filesystem) · [Cloud Run 가격](https://cloud.google.com/run/pricing)

## 후속 검증과 인계

1. **[#423](https://github.com/K4RF/reservation-platform/issues/423) 계정 확인.** 프로젝트 ID/번호, Hosting site ID, Spark 표시, Cloud Billing 미연결, Hosting 사용량과 한도, 배포 권한을 확인한다. 기본 `web.app` 사용을 기록하고 실제 플랜을 증명할 수 없거나 결제 연결이 필요하면 외부 작업을 중단한다. Spark에는 Trial 자격/크레딧과 DB·OAuth 비밀이 필요 없다. 계정 증빙은 비밀을 제거한 확인 결과로 남긴다.
2. **[#425](https://github.com/K4RF/reservation-platform/issues/425) 정적 산출물과 설정.** 에뮬레이터에서 초기 진입·새로고침·존재하지 않는 경로·이미지/404를 점검한다. 모든 공개 경로에서 실제 로그인·예약·관리 URL과 호출이 없음을 확인하고 승인된 산출물의 Git SHA와 해시를 기록한다. [#428](https://github.com/K4RF/reservation-platform/issues/428)은 기본 도메인의 HTTPS 검증으로 한정한다. 커스텀 도메인과 Google OAuth는 첫 공개의 선행 조건에서 제외한다. [#429](https://github.com/K4RF/reservation-platform/issues/429)에서 배포 권한과 절차를 검증하고, Spark 자동화에 새 과금 경로가 필요하거나 인증 호환성이 확인되지 않으면 승인된 수동 CLI 절차를 사용한다.
3. **[#432](https://github.com/K4RF/reservation-platform/issues/432) 공개 및 [#433](https://github.com/K4RF/reservation-platform/issues/433) 확인.** 플랜과 자산 승인, 배포 대상, 보존할 버전과 롤백 경로를 확인한 뒤 해당 이슈에서 공개한다. 정적 사이트의 URL, 배포 SHA/릴리스 ID, HTTPS·내비게이션·모바일·네트워크 점검은 공개 증빙으로 남긴다. 로컬 로그인·예약 쓰기와 MySQL/Redis/Kafka 결과는 로컬 시연 증빙으로 남긴다. 전체 스택 운영 완료에는 실제 운영 환경의 별도 증빙이 필요하다.
4. **전체 공개 재검토 시 검증.** 비용 승인 후에만 서울 또는 도쿄의 e2-standard-4(4 vCPU/16 GiB), 영속 디스크 100 GiB를 초기 검증 후보로 삼는다. 기준선·증가 부하·재시작에서 JVM heap/RSS·GC, CPU, MySQL·Kafka 지연, 디스크 I/O·성장, Outbox 적체·Consumer lag를 측정해 리소스를 재산정한다. 외부는 HTTPS만 제공하고 데이터·관리 경로는 네트워크에서 차단한다. MySQL `VERIFY_IDENTITY`, 별도 Flyway 계정/앱 DML 권한, Redis TLS/ACL, Kafka TLS/mTLS 및 Source/DLT·Group ACL을 [운영 인계 기준](../operations/deployment-handoff.md)으로 확인한다. 장시간 요청이 없거나 재시작한 뒤에도 발행과 소비가 진행되는지 확인한다. 단일 VM/Broker 장애는 전체 중단 범위로 보고 DB·Media 동시점 복원과 Kafka 오프셋·Outbox/Consumer 원장 대조를 실행한다. 종료 후 VM과 별개로 남는 IP·디스크·스냅샷·백업·이미지·로그도 확인한다.

## 결정 적용 결과와 남은 승인 범위

아래는 실제 공개 및 릴리스 당시의 확인 기록이며, 이후 시점의 결제 상태나 무료 한도 사용량을 새로 조회한 결과는 아니다.

| 확인 기준 | 적용 결과 및 근거 |
| --- | --- |
| 공개 목표·예산 | 사용자가 Spark 정적 공개 및 전체 예약 시스템의 로컬 시연, 클라우드 월 $0 / ¥0 범위를 승인했다. [#433 릴리스 승인 기록](https://github.com/K4RF/reservation-platform/issues/433) |
| 프로젝트·플랜 | `reservation-platform-portfolio`, Spark, Cloud Billing 미연결(`billingEnabled=false`). Trial 가입·크레딧은 검증하지 않았으며 선택 경로에 필요하지 않다. [#423 사전 점검](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/operations/firebase-hosting-preflight.md) · [#433 비용 확인](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/operations/v1.0.0-release-handoff.md#검증-결과) |
| Region·공개 네트워크 | [기본 Hosting 주소](https://reservation-platform-portfolio.web.app/)와 Google 제공 HTTPS를 사용한다. VM·별도 Region·외부 IP는 생성하지 않았다. [Hosting 설정](../../firebase.json)은 정적 파일만 제공하며 API 연결을 허용하지 않는다. |
| 자원 적합성 | 무료 e2-micro RAM 1 GiB보다 기존 격리 스택의 메모리 제한 합계 4,416 MiB가 크다(관측 포함 5,056 MiB). 이는 실제 RSS 측정이나 최소 필요량이 아니라 구성 한도 비교다. 전체 무료 VM 배포의 적합성을 입증하지 못했으므로 보류한다. |
| 실제 검증과 인계 | [#432 공개 기록](../operations/firebase-portfolio.md)과 [#433 검증](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/operations/v1.0.0-release-handoff.md), [v1.0.0 Release](https://github.com/K4RF/reservation-platform/releases/tag/v1.0.0)로 연결한다. 정적 탐색은 공개 환경에서, 예약·인증·이벤트 처리 등은 격리 환경에서 검증했다. |

이 결정은 **전체 동적 Production 운영 승인**과 구분한다. #424의 로컬 이미지 검증은 비용 승인과 무관하게 진행할 수 있지만, #425–#431의 Cloud 인프라·DB·Secret·공개 인증·CD·데이터 이전·관측에 대한 미완료 조건은 실제 운영 범위가 다시 승인될 때까지 남겨 둔다. 기존 정적 공개에 해당하는 부분 검증을 전체 운영의 완료 증거로 대체하지 않는다. 이번 결정의 완료는 유료 전환, 재배포, 마일스톤 종료의 승인을 의미하지 않는다.
