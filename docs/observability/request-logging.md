# 요청과 예약 이벤트를 로그에서 연결하기 (#363)

API 응답의 `X-Correlation-ID`로 `http.request` 오류 또는 `outbox.record`를 찾는다.
예를 들어 예약 취소에서 `outbox.record / commit`이 있으면 **그 행의 eventId**로
`outbox.send / ack`와 `consumer.process / processed`(또는 `duplicate`)를 조회한다.
이 값들은 같은 성공을 뜻하지 않는다. [Kafka 지표](kafka-outbox.md)와 DB/offset을 함께 확인한다.

| 경계 | 정책 |
| --- | --- |
| HTTP | Security 전 필터가 UUID 표기 36자의 단일 헤더만 그대로 허용한다. 누락·반복·잘못된 문자나 길이는 새 UUID로 교체한다. 클라이언트가 값을 재사용할 수 있으므로 인증·멱등 키·고유 요청 수 집계에 쓰지 않는다. 컨테이너가 Servlet 진입 전 거절한 요청에는 응답 헤더 보장이 없다. |
| MDC | REQUEST/ASYNC/ERROR dispatch는 request attribute의 같은 ID를 바인딩하고 finally에서 이전 thread 값을 복원한다. 임의 executor 작업에 HTTP MDC를 복사하지 않는다. 종료 로그는 filter return이 아니라 Servlet 요청 종료 기준이다. |
| HTTP 종료 | 성공은 DEBUG, 4xx/5xx는 WARN. method·MVC template(없으면 SECURITY/UNMATCHED)·status·durationMs·허용 errorCode를 기록한다. 예상하지 못한 advice 예외만 별도 ERROR로 분류한다. 예외 메시지·stack은 내보내지 않는다. 락 실패는 HTTP 결과와 별개의 시도다. |
| Outbox 기록 | 예약 생성/변경/취소의 같은 트랜잭션에서 완료 콜백을 등록한다. commit/rollback/unknown을 구분하며 rollback 행은 durable bridge가 아니다. 이벤트 생성 전 거절된 요청에는 연결할 eventId가 없다. |
| 비동기 발행/소비 | scheduler 및 listener는 HTTP ID를 비운 scope에서 실행한다. 발행 ACK는 Outbox DB 커밋이 아니다. Consumer는 처리 트랜잭션 반환 뒤 처리/중복을 기록하고, 재시도·DLT 오류의 WARN은 error handler에서 담당한다. handler 내부 audit는 DEBUG이며 커밋 증거가 아니다. |

Boot 4의 structured console/file 출력과 JSON writer에 허용 목록 formatter를 연결했다. 기본 JSON 형식이
모든 message·MDC·throwable을 직렬화하면 JDBC/Kafka의 제3자 예외에서 원문이 노출될 수 있기 때문이다.
UTC timestamp, service, level, logger와 해당 이벤트에 필요한 필드만 기록한다. 검토되지 않은 라이브러리
메시지는 출력하지 않으며 logger/level과 가능한 exceptionType만 남긴다. 격리 성능 TRACE의 고정 숫자/enum
메시지는 기존 runner와 호환한다. 요청·응답 body, 토큰·쿠키, query, SQL/bind, 예약번호, Kafka key는
허용 필드가 아니다. 컨테이너 access log·외부 proxy·별도 appender는 이 formatter의 적용 대상이 아니다.

원래 HTTP ID는 Event/Outbox/원장 스키마에 저장하지 않는다. **재시작 후에도 eventId는 남지만
commit 로그가 유실되면 원래 HTTP ID는 복원할 수 없다.** 로그 append와 DB 커밋은 원자적이지 않다.
재발행·중복을 허용하기 때문에 로그 줄 수로 예약 수를 집계하지 않는다. ID를 메트릭 label로 사용하지
않으며 이 기능은 분산 tracing이나 외부 로그 저장소가 아니다.

### 격리 검증

[공통 runner](../../load-test/README.md)의 `lifecycle-write --cache=off`, seed 363,
동일 숙박일로 변경 전후를 각각 새 스택에서 한 번 실행했다. CPU/할당은 JVM before→after
누적 차이(검증 및 관측 포함), 로그는 측정 시작부터 drain 후 조회 시점까지의 Docker 출력이다.

| 정상 lifecycle | 기준선 | 구조 로그 |
| --- | ---: | ---: |
| 측정 HTTP / 오류 | 132 / 0 | 129 / 0 |
| 로그 줄 / UTF-8 bytes | 680 / 166,607 | 536 / 137,099 |
| JVM process CPU 초 / 할당 MiB | 6.29 / 105.14 | 6.56 / 101.81 |
| steady 생성 / 변경 / 취소 p95 (ms) | 126.7 / 23.0 / 18.4 | 148.0 / 31.3 / 27.5 |

구조 로그에서 합성 이벤트 **129/129**가 HTTP ID를 가진 커밋 로그와 HTTP ID가 없는 발행 ACK·
Consumer 처리 로그에 연결됐다. steady 표본은 작업별 24~25건으로 작고 JVM/호스트 편차가 있어
포매터 단독 비용이나 운영 SLO로 해석할 수 없다. runner는 원시 로그를 파일로 남기지 않고
`logging.json`에 크기·줄 수·오류/경고 줄 수·연결된 이벤트 수만 기록한다.
