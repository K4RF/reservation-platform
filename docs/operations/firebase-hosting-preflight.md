# Firebase Hosting Spark 사전 점검 (#423)

[ADR-011](../adr/011-spark-portfolio-release.md)에 따라 정적 포트폴리오 전용 프로젝트를 준비했다. 2026-12-18에 다음을 확인했다.

| 확인 항목 | 결과 |
| --- | --- |
| Firebase 프로젝트 | `reservation-platform-portfolio` · 프로젝트 번호 `1017268158653` · `ACTIVE` |
| 비용 | Firebase 사용량 및 결제 화면에서 Spark 및 월 $0을 확인했다. Google Cloud의 연결된 계정 화면에서 결제 계정 미연결을 확인했다. |
| Hosting | 기본 사이트 ID `reservation-platform-portfolio` · 기본 HTTPS 주소 `https://reservation-platform-portfolio.web.app` · 조회된 릴리스 0건 |
| 계정 및 도구 | Firebase 콘솔의 프로젝트 소유자와 로컬 Firebase CLI `16.0.0`에 로그인한 계정이 일치한다. Google 로그인과 CLI 동의는 소유자가 직접 완료했다. |
| 유효 권한 | 현재 계정으로 `testIamPermissions`를 호출해 `firebase.projects.get`, `firebasehosting.sites.{get,list,create,update}`와 API Keys Viewer에 대응하는 `apikeys.keys.{get,getKeyString,list,lookup}`가 모두 허용됨을 확인했다. 권한명만 조회했다. |

`firebase projects:list`의 목록에는 확인 시점에 새 프로젝트가 표시되지 않았다. Firebase Management API의 `projects.get`에서 대상 ID와 번호를 콘솔과 대조했다. Hosting 사이트와 릴리스는 GET으로만 확인했다. [프로젝트 목록의 반영 방식](https://firebase.google.com/docs/reference/firebase-management/rest/v1beta1/projects/list) · [Hosting 권한](https://firebase.google.com/docs/projects/iam/roles-predefined-product#firebase_hosting_roles)

## 배포 인계

- [#425 정적 산출물과 에뮬레이터 인계](firebase-portfolio.md)에서 위 프로젝트와 기본 Hosting 사이트를 사용한다. [#432](https://github.com/K4RF/reservation-platform/issues/432)는 실제 공개 직전에 Spark, Cloud Billing 미연결, 대상 사이트, Hosting 사용량 및 보존할 릴리스를 다시 확인한다.
- Firebase CLI는 이 작업에서 Git 제외 폴더 `.local/firebase-cli-423`에만 설치했다. OAuth 세션은 그 아래 `config`의 로컬 CLI 캐시에 저장했다. 다른 환경이나 세션 만료 후에는 동일한 대상과 권한을 다시 검증한다. 배포 전용 계정이 필요하면 [#429](https://github.com/K4RF/reservation-platform/issues/429)에서 Hosting Admin과 API Keys Viewer 범위를 검토한다.
- 이번 점검에서 IAM 역할 변경, Cloud Billing 연결, 유료 리소스 생성, 미리보기 채널 배포 및 Live 릴리스 생성은 수행하지 않았다.
