# 공개 서비스 Monitoring·Alerting 및 Backup / Restore (#431)

## 현재 운영 경로와 담당자

[ADR-011](../adr/011-spark-portfolio-release.md)의 Firebase Hosting Spark 정적 포트폴리오만 운영한다.
예산은 월 $0 / ¥0, 대상은 `reservation-platform-portfolio` 프로젝트의 동일 이름 기본 사이트다.
소유자 **K4RF**가 가용성/사용량 확인, 장애 분류, 공개 복귀 승인 및 실행, 결과 기록을 담당한다.
대체 담당자 및 외부 수신자/유료 보존은 승인되지 않았다. 운영 MySQL·Redis·Kafka·Media와 관리 포트는 없다.

| 범위 | 확인 주기·증거 | 실패/중단 기준 |
| --- | --- | --- |
| 공개 HTTPS/콘텐츠 | [Public Portfolio Monitor](../../.github/workflows/portfolio-monitor.yml), develop 기준 매일 03:23 UTC 및 수동 실행. 5 routes/8 assets/18개 금지 경로/HTTP→HTTPS, 권리 및 manifest | Redirect 이탈, 전송 실패/timeout, 헤더/상태/바이트 불일치 시 실패. 마지막 정상 run이 36시간 이상 없거나 skipped/실행 결과 없음은 No Data로 보고 owner가 확인 |
| Hosting 비용/사용량 | 소유자가 매일 및 배포/복귀 전 [Hosting Usage](https://console.firebase.google.com/project/reservation-platform-portfolio/hosting/usage/reservation-platform-portfolio/current-billing/storage)에서 프로젝트 전체 저장·전송 기간/값/한도 및 Billing 미연결 확인 | 누적 전송/저장 80% 이상이면 새 공개/복제 보류; 한도 도달·결제 연결·미확인/24시간보다 오래된 값·권한/target 불일치도 HOLD |
| 복원 및 보존 | 기존 승인 Release + Git snapshot/rights/파일 manifest, 로컬 별도 사본 검증 | 릴리스 이력/버전/권리 또는 bytes 불일치 시 변경 중지, 승인된 이전 정상 상태 확인. 자동 삭제/rollback/재배포하지 않음 |

GitHub Actions 실패와 Job Summary는 **운영자 검토 신호**다. 새 이메일/Slack/Webhook/Cloud 알림 채널을 연결하지 않는다.
실제 외부 수신/구독이 확인됐다고 보고하지 않는다. GitHub의 [schedule 동작](https://docs.github.com/actions/using-workflows/events-that-trigger-workflows#schedule)은 지연되거나 비활성화될 수 있어,
성공한 관측 한 건은 연속 uptime/SLA가 아니다. 이 workflow는 merge 후 default branch(develop)에서만 예정대로 동작하며 credential 및 cloud write가 없다.

## 가용성 관측

```powershell
node portfolio/build.mjs
node portfolio/verify.mjs --live
# 로컬/CI 단위 및 복구 리허설
node --test portfolio/hosting-observation.test.mjs portfolio/recovery-rehearsal.test.mjs
```

Smoke는 승인된 HTTPS 주소에만 GET을 보내며 리디렉션을 따라가지 않는다. 먼저 고정 빌드/권리 원장과 파일 hash를 검증한다.
응답은 예상 파일 크기 또는 404당 32 KiB까지 읽고 제한을 초과하면 실패한다. 요청별 10초 timeout, 재시도 없음, 예정 job timeout 8분.
정상 결과는 검사 시각, 요청 수, 수신 body bytes, latency 합계, manifest/rights hash를 출력한다. 실패는 본문이나 원격 헤더를 출력하지 않고 nonzero로 종료한다.
현재 정상 public smoke에서 body는 약 1.04 MB였다. 1일 1회 × 31일이면 약 32.3 MB이며, 전체 정상 파일+404별 cap 기준 계획값은 월 약 50 MB 미만이다.
이는 **HTTP body 기반 추정치**이지 CDN 청구 계수/전송 상한 또는 실 사용량이 아니다. 반복 수동 검사·방문자 등은 별도 소비한다.

## 무료 한도·비용 확인

[Hosting 요금/한도](https://firebase.google.com/docs/hosting/usage-quotas-pricing), [Firebase 요금표](https://firebase.google.com/pricing)는 저장 10 GB, 전송 월 10 GB와 Spark 일 360 MB(약 10 GB/월)를 안내한다.
콘솔과 실제 provider gauge의 분모/기간을 사용하며 월 전송량과 일별 요금표의 안내값을 동일한 지표로 취급하지 않는다.
Cloud Monitoring의 [Firebase Hosting 지표](https://docs.cloud.google.com/monitoring/api/metrics_gcp_d_h#firebasehosting)에는 채집 간격/반영 지연이 있다.
API 키나 제공자 숙소 데이터는 필요 없다. 저장/전송 사용량은 파일 크기의 합으로 계산하거나 `데이터 없음`을 0으로 치환하지 않는다.

### 읽기 전용 operator 도구

콘솔의 현재 기간과 대상 프로젝트를 먼저 확인한다. Google Cloud CLI가 설치되어 있고 최소 조회 권한을 가진 로그인 세션이 있는 경우,
토큰을 짧게 발급해 stdin으로만 읽는다(로그인/계정 설정/권한 부여는 소유자의 별도 조치).

```powershell
gcloud auth print-access-token --quiet | node portfolio/hosting-observation.mjs --confirm-current-period
```

도구는 고정된 [Hosting REST](https://firebase.google.com/docs/reference/hosting/rest), Cloud Billing `projects.getBillingInfo`, Monitoring `timeSeries.list`에 GET만 보낸다.
단일 기본 사이트 및 기대 domain의 최근 48시간 정확한 gauge(`storage/total_bytes`, `storage/limit`, `network/monthly_sent`, `network/monthly_sent_limit`)를 확인한다.
여러 사이트/도메인/페이지가 있으면 단일 사이트 값으로 프로젝트 전체 사용량을 가정하지 않고 HOLD한다. Live channel과 release history에서 승인된 ID/version/FINALIZED를 대조한다.
새 release ID나 다른 버전은 별도 검토가 필요하다. Cloud Billing 조회 결과와 Hosting 사용량/limit 표본 시각을 보존하되 토큰/응답 원문/이메일은 출력하지 않는다.
기간 확인이 불가하면 실행을 보류한다. 인증 오류, 값 누락, 미래/24시간 초과 표본 또는 모호한 기간은 No Data/HOLD. `OBSERVED`도 **배포 승인 아님** (`deploy:false`).

Cloud CLI가 없거나 API 접근이 불가할 때에는 콘솔에서 직접 확인하고 Git 제외 `.local/`에 프로젝트 단위 집계만 작성해 `node portfolio/usage-review.mjs .local/hosting-usage.json`으로 검사한다.
입력은 `projectId`, `siteId`, `observedAt` (UTC ISO), `billingEnabled`, `billingLinked`, `periodConfirmed`, `storage`, `transfer`이며 각 표본은 `usedBytes`, `limitBytes`, `sampleAt`, `limitSampleAt`을 가진다.
실제 값을 확인할 수 없는 항목은 `null`로 기록한다. `WITHIN_REVIEWED_LIMITS`는 관측 결과일 뿐 새 배포/Cloud Billing을 허용하지 않는다.

### 2026-12-23 UTC 읽기 전용 실측

| 항목 | 확인 값 |
| --- | --- |
| Billing | `billingEnabled=false`, 연결 계정 없음 |
| Hosting storage | 996,381 / 10,737,418,240 bytes (0.01%), 표본 08:30:53 |
| Hosting monthly transfer | 14,221,756 / 10,737,418,240 bytes (0.13%), 표본 13:26:59 |
| 최근 24h provider delta 참고 | 조회된 `network/sent_bytes_count` 5개 포인트 합 4,176,864 bytes. 13:39:28까지의 관측분이며 정확한 일별 기간/완전한 청구량을 보장하지 않음 |
| Live/보존 | 1개 기본 사이트, 현재 승인 release `1797522376532000`, version `4e146fa9ce259bc3`, FINALIZED. 이전 별도 릴리스 없음 |
| HTTPS | 32 GET / 정상 5 routes·8 assets·18개 404, body 1,042,664 bytes, 실행 430 ms. 기존 승인 14개 파일/1,015,175 bytes manifest 일치 |

이 기록은 기존 로컬 Firebase 인증의 조회 권한에서 얻었으며, 관측 시각 14:03:53의 상태다. 실제 재조회에 필요한 최소 권한은 Hosting Viewer/Monitoring Viewer 및 프로젝트 Billing Info 조회다.
역할이나 토큰을 새로 생성/공유하지 않았다. 현재 제한된 Spark 경로에는 Cloud Billing Budget이 적용되지 않는다. 결제 연결이나 Blaze 전환으로 경보를 만들지 않는다.
동적 경로 승인 시에는 프로젝트 범위의 실제 비용 50/80/100%, 예측 100% 경보 후보와 합의한 월 예산, 알림 채널 구독을 별도 검토한다.
[Cloud Billing budget](https://docs.cloud.google.com/billing/docs/how-to/budgets)의 alerts-only 경보는 비용을 제한하지 않으며 사용량/청구 반영에도 지연이 있다. 자동 과금 연결·자동 비용 중단은 하지 않는다.

## 실패 대응 및 승인된 정적 복원

1. 소유자가 예정 run/결과/시각을 확인하고 로컬 clean build와 HTTPS smoke, Hosting 사용량·Live release/version을 대조한다. No Data/timeout/한도 정지와 콘텐츠 오류를 구분한다. 오류 원문/토큰은 PR에 기록하지 않는다.
2. 새 공개를 중지하고 [#430 권리 원장](production-catalog-dataset.md)과 [#429 Artifact guard](release-pipeline.md)로 마지막 승인 release/권리/14파일/manifest를 확인한다.
   보존할 버전을 삭제하거나 새 버전을 현재 정상이라고 추정하지 않는다. Hosting release history를 별도 비용이 없는 동적 DB 백업처럼 간주하지 않는다.
3. 별도 승인이 있는 경우에만 [Hosting release history](https://firebase.google.com/docs/hosting/manage-hosting-resources)에서 정상 상태로 복귀한다.
   rollback은 이전 version을 참조하는 새 release를 생성한다. 실제 rollback ID/version/기간/정상 GET, Billing/사용량과 권리 hash를 기록하고 기존 마지막 정상 version을 보존한다.
   현재 이전 이력이 없으므로 재배포+복귀 시험은 실제 Live 이력 쓰기를 수반한다. 승인 없는 공개 변경이나 유료 보존·삭제는 금지. 그 전에는 clean rebuild/이전 승인 Artifact의 독립 복사로 복구 가능성을 검증한다.
4. 복귀 이후 정상 5 routes/8 assets/18개 404 및 HTTPS, exact manifest, 운영 사용량을 재검증한다. 실패하면 추가 deploy/replay/rollback을 자동 실행하지 않고 소유자가 조사·승인한다.

### 격리 복구 시험

`portfolio/recovery-rehearsal.test.mjs`는 별도 임시 디렉터리의 승인 `dist`+plan 사본을 기존 `verifyStaticArtifact`로 먼저 검증한다.
loopback 임시 포트의 HTTP fixture에서 승인 정적 route/header를 모델링하고 503, 빈 본문, 404 경계 이탈, transport 실패 및 asset 변조를 감지한다.
변조된 후보 파일은 guard가 거부하며 실제 개발/운영 서버에 장애를 주입하지 않는다. 다시 독립 복사한 사본의 plan/rights/14파일 bytes를 대조한 뒤 HTTP 대상으로 전환하고 원래 smoke와 manifest/전송 bytes 일치를 확인한다.
로컬 실측 예: 오류 확인부터 별도 복원 smoke까지 306 ms, 31 GET, 14개 파일 1,015,175 bytes, manifest `c573d4ea24296714e96a00093e31bbb982e5e2ff2ad4607631c7825cafcf93e9` 일치.
Firebase Hosting Emulator에서도 정상 31 GET/동일 body bytes를 확인했다. 복원 시험은 Firebase API의 실제 release 생성·rollback이 아닌 **로컬 HTTP 모델**이며 실제 RTO/SLA를 주장하지 않는다.
새 cloud version/preview channel/Release 생성과 외부 알림 발송은 미실행이다.

## 동적 운영 후보 (현재 미선택)

승인 전에는 운영 scrape/알림/DB·Media 보존 리소스를 생성하지 않는다. #426/#427 승인 스택에서 [관측 Runbook](../observability/runbook.md)과
[지표 카탈로그](../observability/metrics-catalog.md)를 재사용한다. HTTP/JVM/DB/Redis/Kafka/Outbox pending/blocked/lag과 host disk/CPU/memory 및 No Data를 분리하고
loopback/private scraper, 최소 DBA 관측 역할·자격증명·Grafana/Prometheus 접근을 검증한다. 격리 observer를 임의 운영 활성화하거나 management port를 공개하지 않는다.
[기존 DB+Media 복구](backup-restore.md) 및 [#430 V6 사본 복원](production-catalog-dataset.md) 증거는 합성 격리 자료다.
동적 선택 시 소유자가 백업 암호화/키와 제한된 저장소, 보존 기간·비용/restore Role, RPO/RTO 목표 및 승인 수신자(구독 확인)를 먼저 정한다.
동일 시점 DB+Media/offset·ledger를 봉인하여 별도 복원에서 동등성·실제 복원 시간/손실 범위 및 실제 알림 전달을 검증한다.
이 검증은 이번 Spark 경로의 필수 조건이 아니고 동적 장애 주입/외부 알림/운영 암호화 백업이 완료됐다는 뜻도 아니다.
