# GitHub Actions · Google WIF 배포 후보 (#429)

## 승인 상태 (2026-12-23 UTC)

현재 공개는 [Firebase Hosting Spark 정적 포트폴리오](firebase-portfolio.md)이며 전체 예약 시스템은 로컬 시연이다.
GitHub REST 읽기 전용 확인 결과 `K4RF/reservation-platform`은 public, 기본 브랜치 `develop`, repository ID `1319113972`,
owner ID `77157696`이며 작업 계정에 repository admin 권한이 있다. 기존 Main Branch Protection ruleset은 PR,
삭제/강제 push 제한, Backend `Test and Build` 필수 status check를 적용한다. 변경하지 않았다.
`production` Environment는 아직 존재하지 않으며, 실제 승인자, Google IAM/WIF 및 배포 권한은 미설정/미검증이다.

따라서 이번 변경은 자동화 **후보 준비와 보호된 읽기 전용 인증 확인**까지다. 실제 Workflow dispatch, Environment/IAM 생성,
Cloud Billing/API 활성화, Registry push, 운영 SQL/migration, Firebase release 변경 및 배포를 실행하지 않는다.
최초 공개의 기존 승인된 수동 CLI 경로는 그대로 유지한다. **#429의 실제 운영 활성화 조건은 아직 미충족이다.**

## 파이프라인 경계

| Workflow | Trigger | 권한·역할 |
| --- | --- | --- |
| 기존 Backend/Frontend/Portfolio/Data/Terraform CI | 기존 PR/push 및 새 `workflow_call` | 읽기 전용, 기존 테스트/모의 계획만 실행 |
| [Release Pipeline CI](../../.github/workflows/release-pipeline-ci.yml) | develop PR/push 관련 파일 | actionlint 및 mock 정책/아티팩트/복구 검증, Cloud credential 없음 |
| [Release Candidate](../../.github/workflows/release-candidate.yml) | `workflow_dispatch`만, `candidate_sha` 필수 | 정확한 보호 develop tip 검증, 기존 CI 재사용 후 파일/이미지 후보와 증거 준비, OIDC 없음 |
| [Production Eligibility](../../.github/workflows/production-release.yml) | `workflow_dispatch`만, 후보 run ID·SHA·manifest 명시 | 비권한 사전 검사 후 `production` 승인, 전용 viewer WIF/ADC probe만 실행. 배포/쓰기 없음 |

`develop`의 필수 `Test and Build` 체크는 모든 PR에 남긴다. 정확한 PR merge diff의 모든 변경이 문서 또는 Backend와 무관한 Frontend 경로인 경우에만 Gradle·Docker 작업을 생략한다.
그 외에는 필수 Backend 테스트·빌드·카탈로그 검증과 별도 격리 runner 검증을 실행한다. diff가 불명확하거나 수동 릴리스 후보에서 호출되면 전체 검증을 실행한다.
Frontend와 Container Image CI는 각각 실제 입력과 검증 도구 변경에만 자동 실행하고, 데이터 저장소·Terraform·공개 포트폴리오·릴리스 정책은 서로 다른 계약을 검증하므로 유지한다.

공개 GitHub artifact 저장소에 운영 비밀·DB·Media·범용 작업 디렉터리·raw scanner JSON은 업로드하지 않는다.
후보와 생산 적격성 확인은 서로 분리된 전역 concurrency group(`cancel-in-progress: false`)을 사용한다.
fork/PR/`pull_request_target`에서 OIDC 또는 배포 쓰기 권한을 요구하지 않는다. 새 운영 job의 checkout/setup-node/auth 및 artifact action은
확인된 커밋 SHA를 사용하고 credential persistence를 끈다. 정규 CI의 필수 체크 이름은 유지하며 자동 실행 범위만 위 기준으로 제한한다.

## 수동 후보 생성 — Cloud credential 없음

실제 워크플로는 PR 병합 이후 기본 branch에서 실행 가능하다. 실행 전 승인된 정확한 Git SHA를 결정한다.

1. GitHub Actions > Release Candidate > Run workflow, `develop`과 `candidate_sha`에 동일한 최신 SHA를 입력한다.
   스크립트는 event, repo/owner ID, 보호 ref, workflow_ref, SHA 및 GitHub API의 현재 ref tip을 비교한다.
   패키지 작업 직전에도 tip을 다시 검사한다. 그 이후 develop이 이동한 경우 후보를 공개에 사용하지 못하도록 production gate에서 거절한다.
   CI/보호 정책 검사가 실패하면 artifact를 생성하지 않는다.
2. `spark-static`은 Backend/Frontend/Portfolio CI, mock 정책 검증을 통과한 후 정적 빌드 및 `plan.json`을 기록한다.
   `expected_manifest`는 이미 승인된 manifest와 비교할 때만 입력한다. artifact `spark-<sha>-<run_attempt>`는 정확한 정적 `dist`와 plan만 포함한다.
   plan에는 SHA/프로젝트/사이트/Origin/설정 해시, 14개 파일의 이름·크기·SHA-256, 합산 manifest 및 `deploy:false`가 들어간다.
   #430부터 [승인된 가상 Dataset 권리 원장](production-catalog-dataset.md)의 해시와 정확한 공개 범위도 `catalogRights`에 포함하며,
   Production Eligibility에서 동일 로컬 권리 증거와 대조한다. 이전 승인 없는 새 자료나 동적 공개 허용을 추정하지 않는다.
   Repository revision과 파일 byte는 [검증기](../../scripts/production/release-guard.mjs)가 다시 비교한다.
3. `dynamic-candidate`는 Backend/Frontend CI와 실제 격리 V1–V6 migration/Redis/Kafka/Outbox 검증,
   Terraform mock plan 및 mock 승인/rollback을 먼저 완료한다. 실제 이미지 빌드는 Linux AMD64 기준으로만 수행하며
   `PUBLIC_ORIGIN=https://reservation-smoke.example.org`인 합성 후보라서 운영에 배포할 수 없다.
   바로 그 이미지로 컨테이너/보호 Secret smoke를 실행하고 `pnpm audit --prod --audit-level high`와 Trivy 검사를 통과해야 한다.
4. [이미지 package runner](../../scripts/production/package-release-images.mjs)는 `docker save --platform linux/amd64`의 exact archive를
   고정 Trivy 0.77.0 이미지로 검사한다. Docker socket을 제공하거나 원격 Registry로 업로드하지 않는다.
   High/Critical vulnerability 또는 secret 발견, 스캔 오류/불완전 보고서, SHA 불일치 시 후보 발행을 중단한다.
   최종 `image-manifest.json`에 source SHA·타깃 아키텍처·합성 Origin·local image ID·각 tar SHA-256와 byte 크기·검사 결과를 기록한다.
   **archive SHA와 local image ID는 원격 registry manifest digest가 아니다.** 실제 registry push 후 승인된 불변 RepoDigest와 image provenance를 별도 확인한다.

GitHub artifact retention은 7일이다. 실제 대형 이미지 아카이브를 업로드하기 전에 해당 GitHub 저장/전송 한도와 비용을 확인한다.
`spark-static`과 `dynamic-candidate`는 둘 다 `deploy:false`이고 Registry에 쓰지 않는다. 실제 운영 도메인에 사용할 이미지는 승인된 Origin으로 빌드·스캔·동일 이미지 검증을 다시 해야 한다.

## 사용자가 승인해야 하는 운영 보호

1. [GitHub Environments](https://github.com/K4RF/reservation-platform/settings/environments)에서 `production`을 직접 생성한다.
   Selected branches and tags에 **branch `develop` 하나만** 지정하고 tag/wildcard를 허용하지 않는다.
   실제 독립 Required Reviewer(저장소 읽기 권한 있음)를 지정하고 Prevent self-review 활성화, 관리자 bypass 금지 여부를 UI에서 확인한다.
   현재 public repository는 [GitHub 환경 보호 기능](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments)을 사용할 수 있다.
   혼자 관리해 독립 리뷰어를 지정할 수 없다면 우회하지 않고 기존 승인된 수동 배포를 유지한다.
2. Repository ruleset/Actions 권한을 검토한 뒤 Production Eligibility 워크플로의 보호와 승인 대기를 확인한다.
   사전 job은 REST `GET .../environments/production`과 deployment branch policies를 조회해 보호가 없으면 실패한다(암묵적 Environment 생성 방지).
   승인 이후 다시 ref, 보호, 후보 run과 artifact digest를 검사한다. REST로 노출되지 않는 관리자 bypass는 실제 Settings UI에서 확인하고 기록한다.
3. [Google IAM WIF](https://docs.cloud.google.com/iam/docs/workload-identity-federation-with-deployment-pipelines)에서 별도 승인된 전용 pool/provider 역할 계획을 검토한다.
   생성/권한 부여는 계정 관리자 업무다. 다음 명령은 **계획 JSON 출력만** 한다.

   ```powershell
   node scripts/production/release-guard.mjs policy
   ```

   Provider `projects/1017268158653/locations/global/workloadIdentityPools/reservation-github/providers/github-production`,
   issuer `https://token.actions.githubusercontent.com/`, default provider audience, `google.subject=assertion.sub` 및 별도 immutable ID mappings를 사용한다.
   `repository_id`, `repository_owner_id`, `refs/heads/develop`, branch ref type, `workflow_dispatch`, `environment=production`, 정확한 `.github/workflows/production-release.yml@refs/heads/develop`, GitHub-hosted runner가 **모두** 일치해야 한다.
   `principalSet`은 전용 pool 및 `attribute.repository_id/1319113972`만 허용한다. 동일 pool에 다른 provider를 추가하지 않는다.
   실제 issuer/audience/signature/CEL은 Google에서 검증한다. 로컬 조건 mirror의 성공은 실제 WIF 인증을 의미하지 않는다.
4. `reservation-hosting-probe@reservation-platform-portfolio.iam.gserviceaccount.com`에 승인된 principalSet의 `roles/iam.workloadIdentityUser`를 해당 계정에만 적용한다.
   기존 Hosting site 읽기용 `roles/firebasehosting.viewer` 및 필요한 최소 읽기 권한만 검토한다. Owner/Editor, 서비스 활성화, Secret Manager, Registry writer,
   Hosting publish 권한, 장기 JSON 키를 부여하지 않는다. 실제 접근이 거절되면 권한을 넓혀 우회하지 않는다.

### production Environment Variables (값은 공개 식별자, 비밀 아님)

| 이름 | 승인 입력 |
| --- | --- |
| `GCP_PROJECT_ID` | `reservation-platform-portfolio` |
| `GCP_PROJECT_NUMBER` | `1017268158653` |
| `WIF_PROVIDER` | 위 전용 provider resource path |
| `GOOGLE_SERVICE_ACCOUNT` | 위 전용 read-only probe service account |
| `PRODUCTION_WIF_PROBE_APPROVED` | IAM/Environment 보호 및 관리자 bypass 금지 검토 완료 후에만 `true` |

운영 Secret은 [#427 보호 파일](production-secrets.md)을 사용한다. `FIREBASE_TOKEN`, 서비스 계정 private key JSON, 실제 OIDC/Access token을 Secret이나 로그에 등록하지 않는다.
Google auth action의 임시 ADC credential 파일은 ignored `gha-creds-*.json`이며 종료 시 action이 정리한다. 인증 이후 artifact 업로드나 이미지 build는 없다.

## 읽기 전용 적격성 확인과 후속 실제 공개 승인

사용자 승인 이후에만 Production Eligibility의 `candidate_sha`, 성공한 `candidate_run_id`, 명시적으로 검토한 `expected_manifest`를 입력한다.
비권한 guard는 정확한 run/workflow/event/head SHA/성공/attempt 및 만료되지 않은 유일한 static artifact 이름·digest를 확인하고 파일을 내려받는다.
동일 SHA의 정적 소스를 새로 빌드해 plan 및 artifact 모든 byte를 재검증한다. 그 후 Environment의 독립 reviewer 승인을 통과한 job만 `id-token: write`를 받는다.
승인 후 보호·tip·run·artifact digest를 재확인하고 승인된 IAM variable을 검사한다. Cloud 계정 생성이나 결제 승인을 대신하지 않는다.

Google auth action이 short-lived ADC를 제공하면 먼저 기존 Firebase Hosting site를 **GET**하여 API와 대상이 존재하는지 검사한다.
고정 npm Firebase CLI 16.0.0의 `hosting:sites:list --project reservation-platform-portfolio --non-interactive --json`으로 같은 site의 기본 URL을 비교한다.
[Firebase CLI ADC](https://firebase.google.com/docs/cli)는 공식 지원 방침이지만 실제 WIF 교환/CLI 인증은 이 probe의 통과 전까지 미확인이다.
CLI 원문 및 오류는 stdout/공개 artifact에 남기지 않는다. `roles/firebasehosting.viewer`는 배포 권한이 아니며 workflow에 `firebase deploy` 단계가 없다.
API가 비활성화됐거나 권한이 맞지 않으면 중단하고 기존 승인된 수동 CLI 경로를 유지한다.

실제 Spark 배포 자동화는 **이 결과 + 별도 공개 승인** 후에만 활성화한다. 현재 공개 release ID/manifest/billing/Hosting 사용량을 확인하고
이전 정상 버전과 새 정확한 artifact를 대조한다. 실제 게시 담당 identity와 viewer를 분리한다.
Registry를 채택하면 별도 build/push service account의 `roles/artifactregistry.writer`를 승인된 repository 범위로, 배포 runtime은 reader만 부여한다.
동적 배포 계정과 일반 runtime, 별도 migration 계정을 분리한다. [Artifact Registry 가격](https://cloud.google.com/artifact-registry/pricing), 스캔·저장·전송,
GitHub artifact 조건 및 WIF 관련 API/권한에 비용이 있는지 별도 검토한다.

## 동적 migration · health · rollback 리허설

`#426/#427`의 격리 production smoke가 실제 MySQL V1–V6 migration/job, 별도 앱 계정, Redis/Kafka TLS 및 같은 볼륨 재기동 증거를 담당한다.
[release-rehearsal.mjs](../../scripts/production/release-rehearsal.mjs)는 **mock-only**이며 실제 Cloud/Docker/DB adapter가 없다.
Config Check → backup 검증 → 별도 migration 승인/쓰기 중지 → migration 한 번/스키마 확인 → image start → smoke 순서와 실패를 확인한다.
스키마 변경 가능성이 있거나 권한/데이터/이벤트/Media 호환이 불명확하면 쓰기를 중지한다.
DDL 중간 실패 시 재실행/repair/이미지 rollback을 자동 수행하지 않는다. schema 변경이 없는 경우도 이전 digest와 모든 호환성 조건을 명시적으로 확인한 뒤에만 rollback을 리허설한다.
rollback health 실패 시 다시 중지하고 [복구 Runbook](backup-restore.md)으로 넘어간다.

실제 #432 운영 migration 및 #429 배포 활성화는 별도 승인, exact digest/설정, 운영 데이터·Media 백업 및 스키마 판정 후 수행한다.
실제 운영 자동 migration, Registry push, CD, 실제 smoke/rollback은 이번 작업에서 실행하지 않는다.

## 로컬 검증 결과

| 항목 | 결과 |
| --- | --- |
| `actionlint` 1.7.12 (공식 릴리스 SHA-256 대조) | 전체 workflow lint 통과 |
| `node --test scripts/production/release-guard.test.mjs scripts/production/release-rehearsal.test.mjs` | 13개 통과. 허용/거절 claim, 보호 규칙·정확한 run/manifest·위변조, 승인/DDL/rollback mock 검증 |
| `node portfolio/build.mjs` / artifact 비교 | 기존 static manifest와 exact byte 검증 통과 |
| `pnpm --dir frontend audit --prod --audit-level high` | pnpm 11.19.0, 알려진 취약점 없음 |
| 실제 Linux AMD64 archive Trivy | Backend/Frontend 각각 High 0, Critical 0, Secret 0 |

로컬 이미지 검사 입력은 `6a2eb795995532c61af9ef88ff4b39bfc838773f` (#427 병합본)이다. #428은 Backend/Frontend 이미지 소스 변경 없이
edge 검증 및 문서를 추가했다. 로컬 검증은 기존 합성 Origin 이미지와 archive SHA에 관한 결과이며 새 CI run의 빌드·최신 검사 결과나 원격 게시 digest를 보장하지 않는다.
Trivy 검사 시각 `2026-12-23T13:02:46.902Z`의 결과:

| 파일 | archive SHA-256 | 크기(byte) |
| --- | --- | ---: |
| `backend.tar` | `3df1de9e312cfb3565356180506f7f4b773de7d83f6ccb2d184f090e0c33a307` | 205026304 |
| `frontend.tar` | `ff05f3270e108e66a720c855ec8900770a484bfb10c627042bf91590ba5c770d` | 29485056 |

아카이브/manifest는 Git 제외 `.local/`에만 보존하며 raw scan 결과와 임시 cache는 제거했다. 새로운 공개/Registry 업로드는 없었다.
실제 `production` Environments reviewer/branch 설정과 WIF issuer/audience/CEL 허용·거절 교환, Firebase CLI의 실 ADC는 소유자가 승인한 후 검증해야 한다.
