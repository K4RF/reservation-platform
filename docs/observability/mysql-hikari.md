# MySQL 및 HikariCP 관측 (#360)

## 계층마다 다른 지표

세 지표를 서로 대체하지 않는다. Pool은 연결 차용 상태, MySQL은 서버 전체의 현재·누적 통계,
조회 타이머는 애플리케이션이 선택한 Repository 호출의 벽시계 시간을 나타낸다.
별도 의존성을 추가하거나 쿼리·페이지 계약·트랜잭션 범위를 바꾸지 않았다.

### HikariCP (Boot 4.0.7 BOM, Hikari 7.0.2)

| Prometheus 이름 | 의미 |
| --- | --- |
| `hikaricp_connections_active`, `_idle`, `_max`, `_min`, `hikaricp_connections` | 차용 중, 유휴, 최대, 최소, 현재 pool 전체 연결 수 |
| `hikaricp_connections_pending` | Pool에서 연결을 기다리는 application thread 수. 짧은 대기는 15초 scrape에서 보이지 않을 수 있다. |
| `hikaricp_connections_acquire_seconds_count/sum/max` | 성공한 연결 차용 소요 시간(초). 시간 초과는 별도 counter다. |
| `hikaricp_connections_usage_seconds_count/sum/max` | 획득한 연결이 반환될 때 기록하는 보유 시간(초). SQL 실행 시간만이 아니다. |
| `hikaricp_connections_creation_seconds_count/sum/max` | 새 물리 연결 생성 시간(초). 매 request마다 증가하지 않는다. |
| `hikaricp_connections_timeout_total` | 설정된 연결 획득 시간 안에 빌리지 못한 횟수. SQL·HTTP timeout과 구분한다. |

Boot가 기본 binder 및 Hikari Micrometer tracker를 연결한다. `jdbc_connections_active/idle/max/min`은
일반 DataSource 메타데이터로 겹칠 수 있으므로 Hikari series와 합산하지 않는다. 새 histogram은 없다.
metric tracker가 등록되기 전에 생성된 연결은 creation Timer에 없을 수 있으므로, 연결 수가 양수이고
creation count가 0이라고 해서 수집 실패로 취급하지 않는다.
Pool label은 설정된 이름(`ReservationLoad`)이며 scrape label `instance`가 측정한 애플리케이션을 나타낸다.
다중 instance에서는 Pool별 대기·고갈을 먼저 진단하고 합계가 필요할 때만 같은 성격의 pool을 합산한다.
[Spring Boot DataSource Metrics](https://docs.spring.io/spring-boot/4.0/reference/actuator/metrics.html#actuator.metrics.supported.jdbc)를 참고한다.

### MySQL 8.4 bounded collector

포트가 열려 있는 별도 exporter 대신 기존 내부 Actuator로 마지막 snapshot만 내보낸다. runner가
모니터링을 켰을 때만 전용 DB에 랜덤 자격증명의 `reservation-observer`를 만들고 읽기 전용 파일을
Backend에 연결한다. 해당 계정은 TLS와 동시 연결 1개를 요구한다. 아래 두 상태 테이블 외에는
[#362 backlog](kafka-outbox.md)에 필요한 Outbox의 `status, created_at` 두 열만 읽을 수 있다.
payload, 투숙객 정보, `PROCESS`, `mysql.slow_log`, digest/lock 테이블, 쓰기·관리 권한은 없다.
프로비저닝 권한은 기존 runner의 전용 MySQL 컨테이너에 남으며 수집에 재사용하지 않는다.
TLS는 격리망에서 암호화를 강제한다(운영 서버 신원 검증/CA 구성은 범위 밖).

- `performance_schema.global_status`: 이름이 고정된 7개 변수. `@@GLOBAL.max_connections` 한 값 추가.
- `performance_schema.events_statements_summary_global_by_event_name`: `statement/sql/select` 한 이벤트의
  count, sum timer, rows examined만 사용한다. digest, raw SQL, 바인딩, DB 사용자/스키마 또는 요청 식별자는 읽지 않는다.
- 전용 worker 하나가 한 refresh에 직접 JDBC 연결 하나와 최대 11개 결과의 SELECT 하나를 처리하고 닫는다.
  refresh 완료 후 15초 대기, connect timeout 1초, socket timeout 1.5초, MySQL SELECT 실행시간 힌트 900ms.
  다단계 연결과 OS 제한 때문에 이 세 값의 단순 합을 모든 상황의 하드 deadline으로 해석하지 않는다.
  별도 Pool, 요청 경로의 JDBC, scrape 시 동기 SQL, 자동 업무 재시도는 없다.
  MySQL snapshot 14개와 6개 Timer 조합(count/sum/max)으로 최대 32 sample을 사용한다.

출력 이름은 모두 `reservation_mysql_`로 시작하며 사용자 정의 label은 없다.

| 접미사 | 단위/의미 |
| --- | --- |
| `connections_current`, `connections_limit`, `threads_running` | 현재 연결·설정 최대·실행 중인 thread 개수. 수집 세션 자체와 같은 서버의 다른 세션을 포함할 수 있다. |
| `row_lock_waits_current` | 현재 InnoDB row lock 대기 수 |
| `row_lock_waits_since_start`, `row_lock_wait_seconds_since_start` | MySQL 누적 row lock 대기 횟수·초(ms → s) |
| `slow_queries_since_start` | 설정된 `long_query_time`을 넘은 쿼리 누적 수. slow logging 활성 여부와 그 파일/테이블의 남은 레코드 수는 다르다. |
| `select_count_since_start`, `select_seconds_since_start`, `select_rows_examined_since_start` | 서버 전체 SELECT 횟수·초(ps → s)·검사한 행 누적. 느린 SELECT만의 시간도, 특정 예약 요청의 기여량도 아니다. 수집 쿼리 자체의 영향이 포함된다. |
| `uptime_seconds` | 관측된 MySQL uptime 초 |
| `collector_up`, `collector_refresh_duration_seconds`, `collector_last_success_timestamp_seconds` | 유효한 snapshot 1/없음 0, 최근 시도 전체 소요 초, 마지막 성공 Unix 시각(초) |

최초 성공 전·grant 부족·타임아웃 후·35초 이상 지난 snapshot은 서버 값이 `NaN`(미수집)이다.
실제 0건과 구분하고, scrape 성공 `up=1`이어도 `collector_up=0`일 수 있다. 기간 평균을 만들 때
먼저 freshness·uptime·현재 값 존재를 확인한다. `*_since_start`는 커넥션마다 가져오는 MySQL 원본 누적값을
담는 **gauge**다. 같은 서버·같은 reset 전 구간의 전후 차분을 초로 나누면 평균 rate다.
restart/리셋(예: 관리자가 Performance Schema summary를 reset)·감소·수집 공백을 0이나 정상 증가 처리하지 않는다.
다중 애플리케이션이 동일 DB를 관측하게 되면 서버 전체 지표를 중복 합산하지 않는다. 지금은 단일 collector다.
정의와 단위는 [MySQL 서버 상태 변수](https://dev.mysql.com/doc/refman/8.4/en/server-status-variables.html)와
[Performance Schema statement summary](https://dev.mysql.com/doc/refman/8.4/en/performance-schema-statement-summary-tables.html) 참고.

### 명명된 조회 타이머

`reservation_db_read_seconds_count/sum/max`는 `operation=catalog_search|catalog_search_dated|stay_availability`와
`outcome=success|failure`만 가진다. 6개 조합이 상한이며 레이블에 날짜 수, ID, 쿼리 조건과 SQL을 넣지 않는다.
획득, 본문 SELECT, 필요할 때 실행하는 count, JDBC/JPA 페이지 매핑 등 호출 내 시간을 포함할 수 있다.
이를 count 한 문장, DB row lock 대기, 전체 HTTP 또는 트랜잭션 시간으로 해석하지 않는다.
앞의 조건 검증·숙소/타임존/예약 정책 조회, 뒤의 이미지 보강 및 commit은 이 Timer에 없다.
실패는 Repository 호출이 던진 것으로, 관측 결과가 예외나 응답을 변경하지 않는다.

## 진단 절차

1. [runbook](runbook.md#mysql과-hikari-격리-검증)의 두 명령으로 같은 seed/표본 규모에서 읽기
   프로필을 각각 준비·실행한다. `monitoring.json`의 사전/사후 DB 및 pool 지표는 보조 snapshot이다.
   시드·health·다른 세션도 포함하므로 k6 구간에 정확히 귀속하지 않는다.
2. 측정 중/전후의 `observations.jsonl`에서 JMX active/idle/max/pending, Docker/GC, MySQL 현재 row lock,
   누적 slow count 및 **slow log 총 소요 초**, digest별 호출·시간·rows examined를 함께 확인한다.
   slow log 시간은 250ms 임계값의 **격리 fixture 진단 전용**이다. 새 collector는 누적 slow 수만
   내보내며 운영 slow log를 켜거나 매 scrape에서 스캔하지 않는다.
3. k6 구간 SQL은 `catalog-sql.json` 또는 `stay-plans.json`의 기존 본문·count 구분 및 대표 EXPLAIN을
   사용한다. 조건 선택도가 다른 검색/페이지, 1·3·5박과 큰 페이지를 비교하고, 큰 페이지에서
   Spring Data가 count를 생략했는지 확인한다. 운영 입력을 복제하지 말고 기존 합성 fixture만 사용한다.
   [검색 진단](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/performance/search-http-load-baseline.md), [가용성 진단](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/performance/stay-availability-price-http-baseline.md),
   [기존 병목 비교](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/performance/bottleneck-optimization.md)를 참고한다.
4. pending 상승과 timeout delta가 동반될 때 연결 대기·포화를 먼저 확인한다. Pool 지표가 평탄해도
   slow/rows.examined 증가나 count 계획의 반복 Inventory scan을 반증하지 않는다.
   pool 고장, observer 계정 문제, DB 중단을 구분한다. 쓰기 결과가 불명확할 때는 재시도하지 않는다.

### 격리 검증 기록

MySQL 8.4의 별도 `small` fixture, seed 360, 날짜 2027-01-04, `cache=off` 및
`room=distributed` 조건에서 profile마다 전용 DB로 실행했다. 두 profile의 k6 transport 오류,
timeout, drop은 0이었다.

| Profile | HTTP | 본문 SQL 호출 / 검사 행 | count SQL 호출 / 검사 행 |
| --- | ---: | ---: | ---: |
| `catalog-search` | 84 | 84 / 342,944 | 66 / 520,891 |
| `stay-availability` | 60 | 60 / 398,398 | 46 / 1,028,082 |

예를 들어 가용성 count는 적은 호출에도 본문보다 검사 행이 많았다. 이때 pool pending/timeout의
표본 0은 SQL 비용이 0임을 의미하지 않는다. 첫 검색의 MySQL collector refresh 표본은 준비 후
29.0ms, 종료 후 13.0ms였다(연결·SELECT·close 포함). 이는 폴링 관측값이지 collector의 순수
부하나 운영 성능의 근거는 아니다.
가용성 환경의 종료 snapshot은 refresh 9.9ms, 누적 row lock 대기 1건(0.309초), slow query 1건을
기록했다. snapshot 구간에 seed·부가 작업도 있으므로 이 값을 가용성 count SQL에 귀속하지 않는다.

별도 Testcontainers의 1-connection Hikari 테스트에서는 실제 점유 중 pending 1과 acquire
timeout 1회를 확인하고 연결을 반환한 뒤 차용과 쿼리가 복구됐다. 또한 observer의 동시 연결
상한·쓰기/시스템 테이블 거부, grant 부족 상태, MySQL pause 시 미수집/마지막 시각 유지,
unpause 후 새 snapshot 수집을 확인했다. 모두 개발 DB를 쓰지 않았다.
