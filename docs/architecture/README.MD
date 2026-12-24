# Architecture

Reservation Platform의 시스템 및 애플리케이션 아키텍처 문서를 관리합니다.

주요 문서:

- [예약 상태 및 상태 전이 정책](reservation-status-policy.md)
- [날짜별 객실 재고 정책](room-inventory-policy.md)
- [예약 생성 동시성 제어 결정](../adr/006-reservation-concurrency-strategy.md)
- [날짜별 객실 가격 정책](room-daily-price-policy.md)
- [예약 취소 및 수수료 정책](reservation-cancellation-policy.md)
- [숙소별 예약 정책](accommodation-booking-policy.md)
- [조회 Query 및 Cache 최종 구조](read-query-cache-architecture.md)
- [Reservation Event 계약 및 Kafka Topic 전략](reservation-event-contract.md)
- [관측성 구성](observability.md)
- [운영 설정 및 보안](production-configuration.md)
- [운영 API 보안](production-api-security.md)
- [실제 공개 및 운영 후보의 경계](../operations/firebase-portfolio.md)

아키텍처 변경 시 변경 이유와 영향을 함께 기록합니다.
