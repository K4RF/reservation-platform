# #378 의존성 보안 검토 (2026-12-03)

Gradle Wrapper의 `dependencies --configuration runtimeClasspath`와 실제 Boot JAR
`BOOT-INF/lib`, pnpm의 `--frozen-lockfile`과 잠금 파일의 해석된 버전을 비교했다.
2026-05-01 이후 GitHub의 reviewed Maven/npm 공개 권고를 다운로드해 로컬에서
전체 런타임 Maven 좌표 및 잠금 패키지 이름·버전을 대조했다. 보고서 후보는 실제 버전
범위와 철회·중복 여부를 재확인했다(특히 Snappy의 네 자리 버전). 의존성 목록을 외부
검사 API에 업로드하지 않았다. 아래는 이 시점의 범위 제한 검토이며, SCA 상시 실행이나
컨테이너 이미지·JDK·OS 패키지 검사를 대체하지 않는다.

| 실제 사용 구성 (변경 후) | 적용 조건/조치 |
| --- | --- |
| Boot **4.0.10**, Spring MVC **7.0.11**, Security **7.0.9**, Jackson 2 **2.21.8** / 3 **3.1.8** | HTTP/JSON/OAuth를 직접 사용하는 런타임이다. 개별 Spring JAR 대신 [Boot 4.0.10 BOM](https://github.com/spring-projects/spring-boot/releases/tag/v4.0.10)으로 같은 계열을 정렬했다. [Spring Framework 권고](https://github.com/advisories/GHSA-j9f9-w8pj-32f8), [Spring Security 권고](https://spring.io/security/cve-2026-59276/)와 [Jackson 권고](https://github.com/advisories/GHSA-7hhh-6rmp-j9qf)의 버전 조건을 확인했다. 모든 SAML/X.509/SSR 전제 조건이 앱에 있는 것은 아니다. |
| Tomcat **11.0.29**, Netty **4.2.21.Final** | 공개 HTTP 파서/서블릿 및 Redis TLS 네트워크 경계다. [Tomcat 보안 공지](https://tomcat.apache.org/security-11.html) 및 [Netty 유지보수 릴리스](https://github.com/netty/netty/releases/tag/netty-4.2.21.Final)를 반영해 BOM보다 높은 동일 계열로 정렬했다. AJP·서버 WebSocket은 애플리케이션에서 구성하지 않는다. |
| Kafka 전이 Snappy **1.1.10.12**, LZ4 **1.11.4** | broker/consumer가 공유하는 코덱이다. 앱이 외부에 코덱 API를 제공하지 않고 현재 이벤트는 제한된 Kafka 경로만 사용하나, 런타임에 자리하는 네이티브/압축 라이브러리는 [Snappy](https://github.com/advisories/GHSA-gwq9-9ffj-mvrv), [LZ4](https://github.com/advisories/GHSA-mcr4-qmvw-px4g)의 수정 범위로 올렸다. Kafka 브로커 이미지의 패치 검토는 별도다. |
| React Router **7.18.5** / Vite **8.3.8** | 서비스는 정적 SPA이며 [React Router의 서버 렌더링 전제](https://github.com/remix-run/react-router/security/advisories/GHSA-2rq8-3rm6-2w8f)에 해당하는 서버를 사용하지 않는다. 같은 7.x 패치로 갱신했다. [Vite dev/preview 관련 권고](https://github.com/vitejs/vite/security/advisories/GHSA-9jrq-w75r-8gcw)도 반영했다. 운영에는 Vite dev/preview 포트를 게시하지 않는다. |
| Vitest **4.1.12**, ws **8.23.0**, cross-spawn **7.1.0**, zod **4.6.6** | 테스트·빌드·lint 경계의 [Vitest](https://github.com/advisories/GHSA-qxg6-89mg-rqv8), [ws](https://github.com/advisories/GHSA-37g9-w4hg-h9qr), [cross-spawn](https://github.com/advisories/GHSA-ghv9-86vm-4v8m), [zod](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) 권고를 반영했다. 운영 브라우저 기능과는 별개로 개발·CI 입력도 신뢰 경계로 취급한다. |

남겨둔 항목: `minimatch 10.2.6`의 [권고](https://github.com/advisories/GHSA-c859-jr93-m5j4)는
패치가 11.x이며 현재 ESLint/개발 도구 경로에서만 확인했다. 저장소에서 정한 glob 설정만
사용하고, 런타임 API/브라우저 입력을 전달하지 않는다. 전이 메이저 강제 교체보다는
상위 도구 호환 릴리스를 따라간다. `picomatch` 후보 권고는 철회됐으며, Snappy 후보
중복 권고도 철회되었다. 활성 Snappy 권고의 상한은 1.1.10.8로, JAR에 든 버전은 범위 밖이다.

패치 후 MySQL Connector/J **26.10.0**, Spring Kafka **4.0.9**, Flyway **11.14.1**도 JAR에서
확인했다. 기존 모니터링·MySQL 스키마 검증·Kafka 이벤트 회귀와 프런트엔드 인증 테스트로
동작을 검증한다. 운영 전에는 실제 OCI 이미지 digest 및 빌드 산출물의 SBOM에 대한
최신 권고 검사와 취약 의존성 인계가 필요하다.
