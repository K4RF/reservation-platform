# Architecture Decision Records

프로젝트의 주요 기술적 의사결정을 ADR 형식으로 기록합니다.

현재 ADR:

- [ADR-003: Redis 기반 Refresh Token 상태 관리](003-redis-refresh-token.md)
- [ADR-004: 예약 가격 Snapshot을 첫 숙박일 가격과 총액으로 저장](004-reservation-price-snapshot.md)
- [ADR-005: 취소 정책을 예약 생성 시 값으로 복제해 Snapshot 저장](005-cancellation-policy-snapshot.md)
- [ADR-006: Redis 직렬화와 Optimistic Lock을 예약 생성 전략으로 채택](006-reservation-concurrency-strategy.md)
- [ADR-007: Catalog Media 메타데이터와 로컬 파일 읽기 분리](007-catalog-media-local-storage.md)
- [ADR-008: Media 파일 작업에 durable intent와 소유자 잠금 사용](008-media-file-lifecycle.md)
- [ADR-009: Outbox 예약 단위 발행 순서](009-outbox-aggregate-ordering.md)
- [ADR-010: 운영 Media 영속 볼륨](010-production-media-volume.md)
- [ADR-011 — Firebase Hosting Spark 포트폴리오 및 로컬 예약 시연](011-spark-portfolio-release.md)

각 ADR은 다음 항목을 포함합니다.

- Context
- Decision
- Alternatives
- Consequences
