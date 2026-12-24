# Reservation Platform

[![Backend CI](https://github.com/K4RF/reservation-platform/actions/workflows/backend-ci.yml/badge.svg)](https://github.com/K4RF/reservation-platform/actions/workflows/backend-ci.yml)
[![Frontend CI](https://github.com/K4RF/reservation-platform/actions/workflows/frontend-ci.yml/badge.svg)](https://github.com/K4RF/reservation-platform/actions/workflows/frontend-ci.yml)
[![Portfolio CI](https://github.com/K4RF/reservation-platform/actions/workflows/portfolio-ci.yml/badge.svg)](https://github.com/K4RF/reservation-platform/actions/workflows/portfolio-ci.yml)

동시 예약 요청이 발생해도 객실 재고와 예약의 정합성을 유지하도록 설계한 숙소 예약 플랫폼입니다.

숙소 탐색부터 예약·변경·취소, 관리자 운영까지 연결하고, Spring Boot 기반의 트랜잭션·동시성 제어·캐시·이벤트 처리·관측성을 하나의 프로젝트로 구현했습니다.

**[공개 데모](https://reservation-platform-portfolio.web.app/)** · [v1.0.0 Release](https://github.com/K4RF/reservation-platform/releases/tag/v1.0.0)

> 공개 데모는 가상 숙소와 AI 생성 이미지로 구성된 정적 포트폴리오입니다.
> 로그인·실제 API·예약 시연은 로컬 환경에서 사용할 수 있으며 결제 및 실제 숙박 예약은 제공하지 않습니다.

## 주요 기능

- 회원가입, 이메일/Google 로그인, JWT 인증 및 Redis 기반 Refresh Token 관리
- 숙소 검색, 객실 상세·사진, 날짜별 가용성 및 요금 조회
- 예약 생성·조회·변경·취소, 숙박일별 가격 및 취소 정책 스냅샷
- 관리자 숙소·객실·사진·가격·재고·운영 정책 관리

## 핵심 설계

| 영역 | 구현 |
| --- | --- |
| 예약 정합성 | 객실 단위 Redisson 락, JPA Optimistic Lock, 제한 Retry와 요청 멱등성 |
| 데이터 일관성 | 예약·일별 재고·가격 스냅샷을 트랜잭션으로 처리 |
| 조회 최적화 | JPA Specification, 인덱스 및 Pagination, 숙소·객실 상세 Redis Cache |
| 이벤트 처리 | Transactional Outbox, Kafka, Consumer 멱등 처리, Retry 및 DLT |
| 관측·검증 | Actuator/Micrometer, 격리 Prometheus·Grafana, k6 및 DB/Media 복원 |

```mermaid
flowchart LR
    Web[React / TypeScript] --> API[Spring Boot API]
    API --> DB[(MySQL)]
    API --> Redis[(Redis)]
    DB --> Outbox[Outbox Publisher]
    Outbox --> Kafka[Kafka]
    Kafka --> Consumer[Event Consumer]
    Consumer --> DB
    API -. Metrics .-> Prom[Prometheus]
    Prom --> Grafana[Grafana]
```

전체 구성도는 로컬 및 격리 검증 환경을 나타냅니다. 공개 데모는 Firebase Hosting Spark에서 별도로 제공합니다.

## 기술 스택

| 영역 | 기술 |
| --- | --- |
| Backend | Java 21, Spring Boot 4.0.10, Spring Security, Spring Data JPA, Gradle |
| Frontend | React 19, TypeScript 6, Vite 8, React Router, pnpm |
| Database / Cache | MySQL 8.4, Flyway, Redis 7.4, Redisson |
| Messaging | Apache Kafka 4.3.1, Spring Kafka |
| Infrastructure | Docker Compose, GitHub Actions, Firebase Hosting |
| Test / Monitoring | JUnit, Testcontainers, Vitest, Testing Library, k6, Prometheus, Grafana |

## 프로젝트 구조

```text
reservation-platform/
├── backend/          # Spring Boot API
├── frontend/         # React 웹 애플리케이션
├── portfolio/        # 공개 정적 데모
├── infra/            # 통합·관측·운영 인프라
├── scripts/          # 통합 검증 및 데이터 운영 도구
├── load-test/        # 격리 k6 부하 테스트
├── docs/             # 설계·API·DB·운영 가이드
├── .github/          # GitHub Actions
└── docker-compose.yml
```

## 시작하기

### 사전 준비

Java 21, Docker 및 Docker Compose, Node.js 24, pnpm 11.19.0을 준비합니다.

```bash
git clone https://github.com/K4RF/reservation-platform.git
cd reservation-platform
cp .env_sample .env
```

Windows PowerShell에서는 `Copy-Item .env_sample .env`를 사용합니다. 기존 `.env`가 있다면 덮어쓰지 마세요.
[.env_sample](.env_sample)을 참고해 MySQL 비밀번호, `JWT_SECRET`(32바이트 이상 난수의 Base64 값), Google Client 설정을 입력합니다.
실제 Google 로그인을 사용하려면 OAuth Redirect URI를 `http://localhost:8080/login/oauth2/code/google`로 등록합니다. 비밀값은 Git에 올리지 않습니다.

JWT 키는 macOS/Linux에서 `openssl rand -base64 32`, PowerShell에서 `[Convert]::ToBase64String([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(32))`로 생성할 수 있습니다.

### 실행

저장소 루트에서 개발 인프라를 실행합니다.

```bash
docker compose up -d --wait
```

MySQL `3307`, Redis `6380`, Kafka `9092` 포트를 기본으로 사용합니다.

별도 터미널에서 Backend를 실행합니다.

```bash
cd backend
./gradlew bootRun
```

Windows PowerShell에서는 `.\gradlew.bat bootRun`을 실행합니다.

다른 터미널에서 Frontend를 실행합니다.

```bash
cd frontend
pnpm install --frozen-lockfile
pnpm dev
```

- 웹: [http://localhost:5173](http://localhost:5173)
- API 문서: [Swagger UI](http://localhost:8080/swagger-ui.html)
- OpenAPI: [http://localhost:8080/v3/api-docs](http://localhost:8080/v3/api-docs)

처음 실행한 DB에는 카탈로그·예약 예시가 없을 수 있습니다. 개발 DB를 건드리지 않고 합성 데이터로 전체 기능을 확인하려면 [격리 시연 가이드](docs/testing/frontend-backend-integration.md)를 따르세요.
종료는 루트에서 `docker compose down`을 사용합니다. 기존 DB Volume을 삭제하지 않습니다.

## 테스트

```bash
# Backend
cd backend
./gradlew test

# Frontend
cd ../frontend
pnpm test
pnpm build
```

Windows에서는 `.\gradlew.bat test`를 사용합니다.
Backend 전체 테스트에는 Docker 및 테스트용 Redis(`localhost:6380`)가 필요합니다.
[격리 부하 테스트](load-test/README.md)는 개발 DB나 공개 서비스와 분리된 환경에서 실행합니다.

## 문서

- [설계 결정](docs/adr/README.MD) · [DB Migration](docs/erd/schema-migration.md) · [개발 규칙](AGENTS.md)
- [운영 및 공개 가이드](docs/operations/firebase-portfolio.md) · [모니터링·복구](docs/operations/public-monitoring-recovery.md)
- [개발·검증 기록 아카이브 (Notion)](https://app.notion.com/p/43f3bbc0582a81ca9087c11a9281c440) — 상세 개발 과정 및 과거 실험 자료(열람 권한 필요)
