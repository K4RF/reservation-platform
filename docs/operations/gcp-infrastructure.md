# GCP 배포 구성 및 네트워크 후보 (#425)

## 승인 범위

[ADR-011](../adr/011-spark-portfolio-release.md)의 결정은 Firebase Hosting Spark의 정적 공개와 로컬 전체
예약 시연이다. #425는 **기존 Spark 구성의 재현·검증**과 비용 승인 전 수행 가능한 **로컬 Terraform 후보 검증**까지
다룬다. 실제 동적 Production 리소스, GCS State bootstrap, 유료 전환 또는 새 Firebase 릴리스는 승인되지 않았다.
기존 Spark 프로젝트는 Terraform 후보의 대상이 될 수 없도록 입력을 검증한다. [#424 운영 이미지](production-containers.md)의
AMD64 앱 Compose 골격을 후속 실행 계약으로 사용한다.

[#429 수동 릴리스 후보 및 WIF 확인](release-pipeline.md)은 승인된 Cloud 리소스나 State를 생성하지 않는다.

## Spark 정적 공개

`firebase.json`과 `.firebaserc`는 기존 공개 구성 그대로 유지한다. [정적 포트폴리오](firebase-portfolio.md)의
탐색과 상세에 할당된 네 개의 정확한 rewrite만 허용하고 API/Google 로그인/예약/관리자/알 수 없는 경로는
404다. 전체 SPA wildcard, Cloud Run/Functions rewrite, 추가 target, deploy hook, 외부 API 연결 허용 CSP는
승인하지 않는다. 별도의 Cloud VM/VPC/PD/Registry/GCS State가 필요하지 않으며 기본 `web.app`과 Google TLS를 사용한다.

### 로컬 계획 및 배포 전 대조

```powershell
# 깨끗한 Commit에서 승인 대상 정적 파일을 새로 빌드하고 계획 JSON 출력 (배포하지 않음)
node portfolio/deployment-plan.mjs
# 기존 Live 릴리스 재현 검증 시 기대 hash를 함께 고정
node portfolio/deployment-plan.mjs --expect-manifest c573d4ea24296714e96a00093e31bbb982e5e2ff2ad4607631c7825cafcf93e9
node --test portfolio/deployment-plan.test.mjs
# 기본 검증은 기존 Firebase CLI의 demo 프로젝트 에뮬레이터 사용
npx --yes firebase-tools@16.0.0 emulators:exec --only hosting --project demo-reservation-platform-portfolio --config firebase.json "node portfolio/verify.mjs"
# 별도 승인된 현재 공개 결과의 GET만 확인; CI에서는 실행하지 않음
node portfolio/verify.mjs --live
```

계획은 source Git SHA, 정확한 project/site/origin, Config·target SHA-256, 정적 파일별 이름·크기·SHA-256,
합산 manifest 및 `deploy:false`를 기록한다. 입력 변경이 미커밋 상태이거나 build 중 SHA가 바뀌면 계획을
거부한다. 알려진 산출물 디렉터리를 재빌드하고 예상하지 않은 파일·디렉터리·symlink/junction을 허용하지 않는다.
계획은 승인 증거를 준비할 뿐 실제 플랜/권한을 조회하거나 deploy 명령을 실행하지 않는다.
[Portfolio CI](../../.github/workflows/portfolio-ci.yml)도 자격증명 없는 `demo-` 에뮬레이터에서 동일한 경계를 검증한다.

배포 담당자는 승인된 Git SHA·설정/manifest hash, 대상 project/site, 현재 Live 릴리스, 공개 자산 권리,
Spark 요금제/Cloud Billing 미연결, Hosting 저장·전송 한도 및 필요한 IAM 권한을 다시 대조한다.
[Firebase Hosting 설정](https://firebase.google.com/docs/hosting/full-config)과 [요금/한도](https://firebase.google.com/docs/hosting/usage-quotas-pricing)를 따른다.
프로젝트/플랜/권한/해시가 예상과 다르거나 사용량이 무료 한도에 접근하면 배포를 중단한다. 별도 승인 후에만
[#429](https://github.com/K4RF/reservation-platform/issues/429)의 배포 절차로 진입한다. 이전 정상 릴리스 ID를
보존하고 재배포·rollback·공개 중단은 각각 승인받는다. 이번에는 기존 Live 릴리스를 교체하지 않았다.

## 전체 동적 서비스 — Terraform 후보 (미적용)

소스: [`infra/gcp/candidate`](../../infra/gcp/candidate/main.tf). Terraform 1.17.3 / Google provider 8.12.0과
서명된 provider checksum lock을 사용한다. 서울 `asia-northeast3` 또는 도쿄 `asia-northeast1`의 구체적인 zone,
별도 승인 프로젝트, 비용 승인 참조, 중복 없는 RFC1918 `/24`, 고정 AMD64 OS image 이름이 필요하다.
신규 프로젝트/서비스 API 활성화/결제/IAM grant는 이 코드가 대신하지 않는다. 태그 역할의 식별자는 리소스 이름 및
VM·주소·디스크의 `application/environment/managed_by` label로 지정하며 조직 Resource Manager Tag 바인딩은 별도 승인 대상이다.

```mermaid
flowchart TD
  Internet["Internet"] --> Edge["공개 IPv4 · 80/443 firewall 기본 꺼짐"]
  IAP["Google IAP · 35.235.240.0/20"] --> SSH["TCP 22 · OS Login 및 IAM"]
  subgraph VPC["전용 custom VPC / private subnet"]
    Edge --> VM["E2 AMD64 단일 VM · TLS ingress 후속 검증"]
    SSH --> VM
    VM --> FE["Frontend loopback :18080"]
    FE --> BE["Backend 내부 :8080"]
    BE --> Data["MySQL / Redis / Kafka · Docker 내부망"]
    BE --> PD["영속 data PD · Media / DB"]
  end
```

| 리소스 | 후보와 비용/권한 경계 |
| --- | --- |
| VPC · subnet | Custom VPC 1개, regional routing, Private Google Access, 기본 deny ingress. 기본 VPC나 조직 정책을 재사용/변경하지 않는다. |
| Firewall | 전용 runtime 서비스 계정 대상 IAP `35.235.240.0/20` TCP 22만 기본 허용. `public_ingress_approved=true`일 때만 TCP 80/443 추가. 다른 MySQL/Redis/Kafka/Backend/관리 포트 규칙은 없음. |
| Runtime identity | 사용자 관리 전용 서비스 계정 1개. `cloud-platform` OAuth scope 사용하되 **어떤 Project IAM role이나 key도 이 코드에서 발급하지 않는다.** 실제 필요한 API 권한만 #427/#429에서 부여한다. OS Login과 프로젝트 SSH key 차단, Shielded VM을 설정한다. |
| Compute · IPv4 | e2-standard-4 (4 vCPU/16 GiB) 단일 VM과 지역 외부 IPv4 1개. 웹 ingress를 닫아도 IP는 사용/보관 요금이 있을 수 있다. 기본 egress는 차단하지 않으므로 실제 배포 시 허용 통신·가용성·감사를 확인한다. |
| Persistent Disk | Balanced PD boot 30 GiB + data 70 GiB; VM 삭제 보호, boot auto-delete 해제 및 data `prevent_destroy`. 파일시스템 초기화·DB/Media 배치 및 백업은 #426/#431에서 별도 검증한다. 단일 VM/zone 장애 시 전체 중단 범위다. |
| State / 선택 자원 | GCS State bucket은 별도 bootstrap 승인 필요. Artifact Registry(#429), DB/Media backup GCS/snapshot(#431), Secret Manager(#427), DNS/TLS(#428)는 후보 기본 자원에 포함하거나 생성하지 않는다. |

[#422 비용 가정](../adr/011-spark-portfolio-release.md#대안과-비용)에 따른 예시는 월 730시간,
VM `$0.18/h`, Balanced PD 100 GiB × `$0.12/GiB-month`, Snapshot 50 GiB × `$0.06/GiB-month`,
외부 IPv4 `$0.005/h`의 합계 약 `$150.05 / ¥24,300`이며 전송·State·백업·Registry·로그·세금은 별도다.
Snapshot은 이 코드가 생성하지 않지만 비용 검토 시 포함한다. 선택 리전/운영 기간별 실제 견적을
[Google Cloud Pricing Calculator](https://cloud.google.com/products/calculator)에서 승인받기 전에는 이 금액을 확정 비용이나
한도로 간주하지 않는다. 현재 승인 경로는 월 $0 Spark이며 Terraform 후보로 인한 Cloud 지출은 없다.

### 로컬 검증 (Cloud credential 불필요)

공식 [Terraform 설치](https://developer.hashicorp.com/terraform/install) 후 아래 명령만 사용한다.
Provider 다운로드/검증 외에 GCP API 접속이나 원격 State는 필요하지 않다. 모의 테스트의 모든 `run`은 `command = plan`이며 실제 provider가 아닌 `mock_provider`다.

```sh
cd infra/gcp/candidate
terraform fmt -check -recursive
terraform init -backend=false -lockfile=readonly -input=false
terraform validate -no-color
terraform test -no-color
```

Provider 갱신 작업에서만 `terraform providers lock -platform=windows_amd64 -platform=linux_amd64 -platform=linux_arm64 -platform=darwin_arm64`로
새 lock을 검토한다. [Terraform CI](../../.github/workflows/terraform-ci.yml)는 동일한 명령만 실행하며 Google/WIF/State 비밀 입력,
실제 `terraform plan`, `apply`, `destroy` 권한을 요구하지 않는다. [Provider locking](https://developer.hashicorp.com/terraform/cli/commands/providers/lock) ·
[Mock provider](https://developer.hashicorp.com/terraform/language/tests/mocking)

### State bootstrap 및 실제 Plan 승인 순서 (미실행)

1. **범위/비용 결정:** Spark와 별개의 승인된 프로젝트 ID, 리전·zone·CIDR 비중복, immutable OS 이미지의 AMD64/Secure Boot 지원,
   운영 종료일·최대 허용 비용·승인 담당을 기록한다. 기존 자원/결제 상태와 실제 견적 확인 전 API 활성화나 자원 생성 금지.
2. **State 초기화 승인:** 별도 보안 담당자가 승인된 프로젝트에서 전용 bucket의 고유 이름·리전·암호화·비용과 IAM을 검토한다.
   Uniform bucket-level access, public access prevention, 버전 관리, Google 관리 암호화(별도 CMEK는 비용·권한 승인 필요)를 사용한다.
   GCS backend는 state locking을 지원한다. lock 객체 삭제를 막는 bucket-wide 잠금/보존 정책을 임의로 설정하지 않고 state 버전 보존·복구 정책을 검증한다.
   전용 임시 실행 identity에는 bucket 범위의 필요한 object 권한만 승인하고, bootstrap 관리자와 runtime/deployer를 분리한다.
   State/plan은 민감한 데이터이며 원문을 Git/PR/CI artifact에 두지 않는다. [GCS backend](https://developer.hashicorp.com/terraform/language/backend/gcs)
3. **초기화/읽기 계획 승인:** bucket과 prefix 존재/State identity 및 접근을 읽기 전용으로 확인한다. 기존 state가 있거나 다른 환경이면
   중단한다. 승인된 별도 저장 위치의 `backend.tfbackend` 및 `candidate.tfvars`에 [예시](../../infra/gcp/candidate/backend.tfbackend.example)와
   [입력 예시](../../infra/gcp/candidate/candidate.tfvars.example)를 채우고 단기 ADC/승인 identity를 사용한다. Secret/Key JSON을 저장소에 두지 않는다.
   승인 후에만 `terraform init -backend-config=<보호된-설정파일>`과 `terraform plan -input=false -var-file=<보호된-입력파일> -out=<보호된-plan>`을 실행한다.
   실제 plan은 API 조회와 임시 원격 State lock을 수반하므로 로컬 mock plan과 다르다. 코드의 `approval_reference` 문자열은 인계 참조일 뿐 사람의 승인 자체가 아니다.
4. **Plan 검토 및 중단:** Git SHA, lockfile, project ID, State bucket/prefix, plan SHA-256, 예상 비용·기간, 생성/변경/삭제/교체 개수,
   공개 포트와 기존 자원 drift를 승인 담당과 대조한다. 미승인 role/포트/리전/삭제·교체/비용, lock 또는 State 불일치가 있으면 정지.
   `-lock=false`, 무분별한 `force-unlock`, state 복사/삭제, 자동 `-target`, 강제 `destroy`로 우회하지 않는다.
5. **Apply/회수는 별도 승인:** 검토한 정확한 saved plan과 동일 SHA를 승인받은 뒤에만 실행한다. #426~#431가 운영 네트워크·TLS/IAM·데이터 복원·CI/CD를
   검증하기 전에는 `public_ingress_approved`를 켜지 않는다. [IAP TCP forwarding](https://cloud.google.com/iap/docs/using-tcp-forwarding)와
   [OS Login](https://cloud.google.com/compute/docs/oslogin/set-up-oslogin)의 사용자별 IAM 및 2단계 인증을 실제 환경에서 확인한다.
   중지 시 VM 외에도 남는 boot/data PD·snapshot·IPv4·State bucket/object version·Registry·backup·DNS·log를 대조한다.
   데이터 보존/복원·비용 종료·명시 삭제 승인이 선행하며 보호를 무조건 해제하지 않는다.

위 단계는 **실행 지시가 아닌 승인 절차와 후보 설계**다. 현재 Spark 공개 범위와 별개이고 운영 자원을 실제 계획·적용·삭제하지 않았다.

## #425 검증 결과

| 검증 | 실제 결과 |
| --- | --- |
| 프로젝트·권한 재확인 | 기존 Firebase CLI 16.0.0 인증 세션의 프로젝트 및 Hosting 읽기 조회에서 `reservation-platform-portfolio` / `1017268158653` / `ACTIVE`, 기본 사이트·HTTPS URL을 확인했다. Project `testIamPermissions`에서 `firebase.projects.get`, `firebasehosting.sites.{get,list,create,update}`, `apikeys.keys.{get,getKeyString,list,lookup}` 9개 모두 허용됐다. API key 값은 조회하지 않았다. |
| 플랜·사용량 재확인 | Cloud Billing API 직접 GET은 403 `PERMISSION_DENIED`였다. 결제/API 설정을 변경하지 않고 동일 프로젝트의 [Firebase 개요](https://console.firebase.google.com/project/reservation-platform-portfolio/overview)에서 Spark·무료($0/월), [Google Cloud 연결된 계정](https://console.cloud.google.com/billing/linkedaccount?project=reservation-platform-portfolio)에서 결제 계정 미연결을 확인했다. Firebase 개요의 7일 Downloads 합계는 8.61 MB(표시 기간 12/14~12/20 JST)였다. 이 수치가 당월 전체 사용량을 나타내는 것은 아니다. |
| 기존 Live 보호 | Release `1797522376532000`, version `4e146fa9ce259bc3`, `FINALIZED`를 재조회했다. 공개 HTTPS 및 HTTP→HTTPS, 정상 경로 5개·자산 8개·404 10개, CSP와 빌드 바이트 일치가 통과했다. 새 릴리스/채널/결제/리소스 변경은 없었다. |
| 로컬 Spark Plan | 코드를 포함한 검증 기준 Git SHA `87065bffcef617bb5139093a0cc4d9c21a38a177`에서 `node portfolio/deployment-plan.mjs --expect-manifest ...`를 실행했다. 14개 파일·1,015,175 bytes, manifest `c573d4ea24296714e96a00093e31bbb982e5e2ff2ad4607631c7825cafcf93e9`가 기존 Live/v1.0.0 기록과 일치했다. `firebase.json` SHA `ba6b5b95701d82b9081869f5ae0ba67d74b8a36af02b8958a31919b2a7d87b2a`, `.firebaserc` SHA `b3c6f9aeb71882084613745df013d1036710116b87ddb28c2f5bb3dd8aaada51`도 기록했다. |
| 보호 테스트·에뮬레이터 | Node 보호 테스트는 Windows에서 일반 파일 symlink 권한 제한 1건 제외 11건 통과(디렉터리 junction 차단 성공), Linux CI는 전체 케이스를 실행한다. Firebase `demo-` 에뮬레이터의 동일 정상 5·자산 8·404 10 및 manifest가 통과했다. |
| Terraform 로컬 | 공식 배포 archive SHA-256을 확인한 Terraform 1.17.3, Google provider 8.12.0의 HashiCorp 서명 및 Windows AMD64/Linux AMD64·ARM64/macOS ARM64 lock checksum 등록. `fmt -check`, `init -backend=false -lockfile=readonly`, `validate`, `test` 통과. 9개 mock plan/입력 차단 테스트: 기본 7 add, 웹 gate 8 add, 모두 0 change/0 destroy. 실제 Cloud plan/State bootstrap/apply는 미실행이다. |

Backend/Frontend 소스·애플리케이션 운영 프로필·개발 Compose는 변경하지 않았다. 선행 #424 PR의 4개 검증은 모두
통과했으며 이번 PR은 새 Portfolio/Terraform CI 및 기존 회귀 CI의 상태를 별도로 확인한다.
