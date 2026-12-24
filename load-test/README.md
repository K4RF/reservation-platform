# 격리 HTTP 부하 테스트 (#342)

숙소 검색·자동완성을 각각 측정하려면 [#343 카탈로그 HTTP 검증](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/performance/search-http-load-baseline.md)을
참고한다. 같은 소유권 가드를 사용하며, SQL 추적과 실행계획 진단은 HTTP 측정이 끝난 뒤 실행한다.

공개 상세의 off/cold/warm 비교, 동시 miss, TTL/무효화, 읽기 fallback은
[#344 상세 Redis Cache 검증](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/performance/detail-cache-http-baseline.md)을 참고한다.
장애 주입은 해당 run의 Redis만 대상으로 하며, 정상 부하나 예약 쓰기 시나리오와 섞지 않는다.

가용 객실·일별 적용 요금의 독립 측정과 가용 응답 기반 조합은
[#345 숙박 조회 Baseline](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/performance/stay-availability-price-http-baseline.md)을 참고한다.
재고/요금 쓰기는 시드에서만 수행하며, 측정 전후 테이블 체크섬을 대조한다.

예약 생성의 동일·분산 객실, 구간 충돌, 소진, Redis 단절은
[#346 예약 생성 Baseline](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/performance/reservation-creation-http-baseline.md),
[#347 예약 생명주기·Kafka Baseline](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/performance/reservation-lifecycle-kafka-http-baseline.md)을 참고한다.
별도 요청 원장과 날짜별 DB 재고·예약·Outbox를 대조하며 모호한 쓰기는 재전송하지 않는다.

같은 생명주기 쓰기·이력 읽기에서 Outbox 폴링 지연과 유휴 DB 조회 비용을 비교하려면
[#348 병목 재검증](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/performance/bottleneck-optimization.md)을 참고한다.
`--outbox-poll=1s|250ms`는 격리 실험에서만 허용한다.

[#384 회귀 비교](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/testing/production-readiness-regression.md)의 `--request-key=on`은
`lifecycle-write`의 준비에서만 허용한다. 생성 POST에 합성 키를 붙이고, 해당 owner와
예약에 매핑되는 활성 원장 행을 DB에서 대조한다. 기존 기본 동작·도착률은 그대로이며
쓰기 재전송, 키 원문/해시 기록, 결과 조회 추가 호출은 하지 않는다.

[v0.5.0 최종 보고서(#349)](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/performance/v0.5.0-final-report.md)에 개별
재검증, `final-read`/`final-mixed`/`final-stability` 조건과 재현 명령을 정리한다.
혼합 모드의 Room 비교는 warm·distributed ↔ warm·hot, Cache 비교는 warm·distributed ↔
cold·distributed로 나누며, 90초 안정성 구간을 운영 soak로 해석하지 않는다.

**로컬에서 러너가 만든 전용 스택**의 Boot JAR에만 HTTP를 보낸다. URL 옵션이나 개발/운영
포트가 없다. Vite/프록시 측정, 신규 기능, 용량 보장 및 운영 SLO는 범위 밖이다.
[기존 격리 통합 스모크](../docs/testing/frontend-backend-integration.md)와
[SQL/서비스 Baseline](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/performance/read-api-query-baseline.md)은 다른 측정이다.

## 실행 및 복구

Node.js 24, Java 21, Docker Linux 엔진(Desktop 포함), Compose가 필요하다. k6는 로컬 설치 없이
Compose의 Grafana k6 2.0.0 이미지와 digest를 사용한다. 저장소 루트에서 실행한다.

```powershell
Push-Location backend
.\gradlew.bat bootJar
Pop-Location
node --test load-test/harness.test.mjs
$stay = (Get-Date).AddDays(35).ToString('yyyy-MM-dd')
node load-test/run.mjs prepare --confirm=isolated --seed=342 "--stay=$stay" --profile=baseline --cache=warm --room=distributed
node load-test/run.mjs run <run-id> --confirm=<run-id>
node load-test/run.mjs cleanup <run-id> --confirm=<run-id>
```

macOS/Linux는 `(cd backend && ./gradlew bootJar)`를 사용하고 미래 날짜를 직접 적는다.
두 숙소 시간대를 고려하여 체크인 날짜는 UTC 기준 9~150일 이후로 제한한다. 준비 명령이 출력한
ID를 사용한다. 같은 seed·날짜·설정으로 다시 준비하려면 `reset <run-id> --confirm=<run-id>`를
실행한다. reset은 옛 DB를 비우지 않고 **새 ID**를 발급한다. 옛 스택은 별도 cleanup 대상이다.

- `reservation-load-<id>`는 전용 internal bridge에만 붙으며 포트를 **전혀 publish하지 않는다**.
  MySQL 8.4·Redis 7.4·Kafka 4.3.1(단일 브로커·3 파티션)과 Media 볼륨을 공유하지 않는다.
- 기존 격리 실행기의 임의 프로젝트/자격증명 방식을 재사용한다. Compose env 파일은 전용 빈 파일이다.
  백엔드는 저장소가 보이지 않는 `/isolated`의 JAR와 classpath만 사용하고
  `isolated` 프로필로 개발 `.env` import를 비활성화한다. 공통 `observability.yaml`도
  classpath에서만 명시적으로 읽는다. 두 후보 위치에 개발 `.env`가 없는지도 확인한다.
- 시작·seed·부하·정리는 명시적 확인과 manifest가 필요하다. 이미 존재하는 이름/라벨, 외부 네트워크
  부착, 변경된 JAR나 컨테이너 ID, 원격 Docker를 거절한다. 가입 API로 만든 테스트 ADMIN
  1명만 전용 SQL로 승격한다. 쓰기 VU는 각각 다른 USER로 로그인하고 토큰 발급은 측정에서 제외한다.
- 실패 시 자동 재전송·정리하지 않는다. 다른 터미널에서
  `node load-test/run.mjs stop <run-id> --confirm=<run-id>`로 해당 k6만 중지한다.
  `docker ps -a --filter label=reservation.load.run=<run-id>`, `docker volume ls --filter label=reservation.load.run=<run-id>`
  및 결과를 확인한다. 셸이 비정상 종료되어 `operation.lock`이 남으면 기록된 PID와 소유 프로세스가
  없음을 확인한 뒤 그 파일만 제거한다. 다른 소유권이 섞인 경우 좁혀 조사하며 전역 prune은 하지 않는다.
- `cleanup`은 확인한 컨테이너·네트워크·볼륨만 삭제하고, `.local/load-test/<run-id>`의 자료는
  비교용으로 남긴다. 토큰이 들어 있는 전용 볼륨은 cleanup 시 함께 제거된다.

격리 Prometheus/Grafana는 단일 Backend에 한해 prepare의 `--monitoring=on`으로 선택한다.
기본값은 꺼져 있고, 켜면 Docker 엔진에 6 vCPU/6 GiB가 필요하다. 호스트 포트 또는 외부 attach 없이
`monitor-check <run-id> --confirm=<run-id>`로 확인한다. [관측 Runbook](../docs/observability/runbook.md)에
자격증명, 실행·복구 및 `up=0`/미수집 판단을 정리했다.
기존 `read-heavy`·`mixed`·`final-mixed`·`create-hot`·`create-distributed` 프로필의
서버 Timer와 k6 요청 수, DB 신규 예약의 일치는
[`--http-metrics=base|histogram`](../docs/observability/runbook.md#http-서버와-k6-동일-구간-검증)으로
같은 구간에서 검증할 수 있다.
모니터링 실행의 `monitoring.json`에는 [MySQL·Hikari snapshot](../docs/observability/mysql-hikari.md)도
포함된다. 기존 구간별 SQL 진단과 snapshot의 시간 경계는 다르며 DB 계측용 자격증명은 cleanup에서 제거된다.
[캐시·생성 지표](../docs/observability/cache-lock-metrics.md)의 `operational`도 동일 snapshot에 담긴다.
기존 SQL/이벤트/생성 실행기 집계와 누적값을 혼합하거나 동일 요청을 재생하지 않는다.
[#366 통합 회귀](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/testing/observability-regression.md)에 같은 fixture의 전체 관측 on/off 비용과
대응 절차를 정리했다. 양쪽의 JSON 로깅 설정은 동일하다.
[#364 Grafana 대시보드와 경보](../docs/observability/dashboards-alerts.md)는 이 overlay에 자동 구성된다.
`dashboard-check <run-id> --confirm=<run-id>`는 모든 패널/경보 쿼리를 읽기 전용으로 검사한다.
`alerts-check <run-id> --confirm=<run-id>`는 **전용 장애 시험**으로 해당 스택의 backend·Prometheus를
중지·복구한다. 상태 기록은 run 디렉터리의 `alert-verification.json`에만 남고 외부 알림은 발송하지 않는다.
[#365 장애·복구 검증](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/testing/observability-fault-verification.md)의
`fault-check <run-id> --confirm=<run-id> --fault=mysql|redis`는 통과한 monitored warm smoke에만
허용된다. 장애는 각각 한 번만 실행하고, 결과가 불명이어도 쓰기를 재전송하지 않는다.

## 데이터와 단계

8숙소×3객실(24), 지역 4곳·`Asia/Seoul` 및 `America/New_York`, 합성 PNG 8장,
메타데이터 객실 8개, 예약/취소 정책 각각 4개, 객실당 5일·총 120개 재고, 첫날 가격 24개,
ADMIN 1 + USER 8, 본인 확정 예약 4건을 생성한다. 고정 seed/날짜는 구성과 가격을 재현한다.
자격증명·임의 번호·시간은 지문에 포함하지 않는다. 숙박은 체크아웃 제외, 변경은 override가
없는 2박, 취소는 무료 기간이다. 넉넉한 재고 32실과 유한 재고 1실을 분리한다.

| 프로필 | 계획 |
| --- | --- |
| `smoke` | 단일 VU가 조회와 예약 생명주기를 1회씩 순서대로 |
| `baseline` | 1 VU 조회 8회 + 2 VU별 생성→변경→취소 2회 |
| `read-heavy` | 2 iterations/s × 12초, 최대 2 VU |
| `write-heavy` | 4 VU별 쓰기 여정 3회 |
| `mixed` | read-heavy + 2 VU별 쓰기 여정 2회 |
| `exhaustion` | 4 VU가 한 객실에 생성 1회씩; 1건 성공 + 3건 `409 INVENTORY_005` |

`--room=hot`은 같은 객실, `distributed`는 VU별 다른 객실이다. 소진은 `hot`만 허용한다.
`--cache=warm`은 선행 상세 조회, `cold`는 해당 run의 상세 키만 제거한 뒤 첫 순회,
`off`는 Backend 응답 캐시만 비활성화(인증/락은 유지)한다. cold는 smoke/baseline/read-heavy에
한하며 read-heavy의 cold는 8회 폐쇄형이다. detail cold는 JVM/DB cold가 아니다.
준비 → seed·단일 사용자 HTTP/소유권 검증·warm-up → k6 → 부하 중지 → 이벤트 drain → 독립 SQL
검증 순이다. 준비와 로그인은 측정 밖이며, 짧은 최초 실행으로 JVM steady state를 보장하지 않는다.

## 관측·결과 형식

`.local/load-test/<id>` 아래 JSON 파일을 보관한다(Git 제외). 요청·응답 본문, 토큰·투숙객 정보,
원시 SQL 및 애플리케이션 로그는 저장·공유 대상이 아니다. 브로커 로그는 집계만 저장한다.
예외로 #343의 사후 진단은 격리 합성 SELECT/바인딩과 실행계획만 `results/catalog-plans.json`에
저장한다. 로그는 대표 요청에만 잠시 활성화하며, 원본 산출물은 Git에 추가하지 않는다.

| 파일 | 범위 |
| --- | --- |
| `manifest.json`, `results/seed.json` | SHA/JAR 해시·이미지·자원·프로필·격리 식별자·단계·데이터 규모/지문 |
| `results/raw.jsonl`, `k6-summary.json`, `summary.json` | 원시 metric, endpoint·시나리오별 표본/RPS/p50/p95/p99, HTTP/도메인 분포, 제공/달성 iteration, drop/timeout |
| `results/observations.jsonl` | 전·후 및 목표 5초마다 JVM PID/heap/GC·Hikari active/idle/total/pending(Local JMX), Docker 자원, MySQL digest/rows/시간/잠금/slow, Redis INFO/명령, Outbox·Kafka lag와 WARN/ERROR 합계 |
| `results/verification.json` | 예약·재고·박별/합계 가격 및 이벤트/처리 원장의 사전/사후 대조, lag와 drain 시간 |

RPS는 첫~마지막 측정 요청 완료 간격 기준이다. n<100이면 p99를 짧은 표본으로 표시한다.
개방형 프로필은 목표 빈도×초를 명목 계획으로 기록한다. k6가 종료 경계에서 시작할 수 있는
1회 초과는 실제 완료로 별도 기록하며 반복 부족과 drop은 허용하지 않는다.
예상 409도 HTTP 오류율에 남고 별도로 분류한다. 연결 실패·5xx·확인할 수 없는 성공 쓰기는
즉시 중지하며 자동 재전송하지 않는다. 시스템 오류, drop, 계획 대비 부족, 불변식 위반이나 이벤트 drain 실패도
실행 실패다. MySQL 250ms 이상은 slow table에서 원문 없이 집계한다. Redis keyspace hits/misses는
전체 인스턴스 통계이며 detail hit rate가 아니다. 누적 지표는 전후 차이를 본다. 샘플링 오버헤드는
`collectorMs`로 기록하며, 짧은 실행은 중간 표본이 없을 수 있다. 미수집 값은 `unavailable`에 표시한다.
요청별 락/재시도 횟수, SQL별 p99, 실제 포화 용량은 이 단계에서 단정하지 않는다.

동일 Docker 호스트에서 MySQL 2 CPU/1536MiB, Kafka 1 CPU/1024MiB, Redis 0.5 CPU/320MiB,
Backend 2 CPU/1536MiB(heap 512MiB), fixture 0.75 CPU/256MiB, k6 1 CPU/320MiB를 제한한다.
같은 호스트의 간섭으로 생성기와 대상의 자원 사용을 구분해 읽어야 한다.
후속 #343~#347에서 VU/제공률을 높이기 전에 생성기 여유·표본 수·오차를 확인한다.
OOM, 지속 오류, 연결/락 대기, 복구되지 않는 backlog, 정합성 위반은 중단 조건이다.
[k6 메트릭](https://grafana.com/docs/k6/latest/using-k6/metrics/reference/)과
[개방형/폐쇄형 모델](https://grafana.com/docs/k6/latest/using-k6/scenarios/concepts/open-vs-closed/)에 맞춰
제공률과 달성률을 구분한다.

## 최초 측정 기록

2026-11-23, Windows / Docker Desktop 29.7.2(Linux VM, 24 논리 CPU·약 7.59GiB),
Compose 5.5.0, Node 24.14.0, Java 21, k6 2.0.0. 기능 기준 `develop`은 `207a23a`,
러너 실행 커밋은 `c0ad34f`(두 실행 모두 깨끗한 작업 트리)이다.
양쪽 Boot JAR SHA-256은 `b1480bccd8eb738abf4f5c198285e6f548fc8ef0386da6c92e5db82f194f0fb1`,
seed 지문은 `c12efeb18529d1cf97d0e92a6ccc1011c1a79c4be0f330b6b9c730c522341223`로 같았다.
seed 342, 2026-12-28 체크인, `baseline / warm / distributed`, 직접 HTTP를 사용했다.

| 반복 | 계획 → 완료 | HTTP 요청 | 측정 간격 | 구간 RPS | drain |
| --- | --- | ---: | ---: | ---: | ---: |
| A | 읽기 8 / 쓰기 4 → 동일 | 44 | 0.294s | 149.66 | 2.439s |
| B | 읽기 8 / 쓰기 4 → 동일 | 44 | 0.325s | 135.38 | 4.805s |

| Endpoint | n/회 | A p50 / p95 / p99 (ms) | B p50 / p95 / p99 (ms) |
| --- | ---: | --- | --- |
| 숙소 검색 | 8 | 11.03 / 33.42 / 33.42 | 14.74 / 25.96 / 25.96 |
| 숙소 상세 | 8 | 2.79 / 4.29 / 4.29 | 2.90 / 47.82 / 47.82 |
| 객실 상세 | 8 | 2.64 / 4.32 / 4.32 | 2.75 / 4.11 / 4.11 |
| 가용 객실 | 8 | 8.73 / 54.78 / 54.78 | 9.32 / 41.96 / 41.96 |
| 예약 생성 | 4 | 23.85 / 42.58 / 42.58 | 27.74 / 62.88 / 62.88 |
| 예약 변경 | 4 | 55.60 / 70.81 / 70.81 | 47.28 / 71.06 / 71.06 |
| 예약 취소 | 4 | 17.00 / 38.08 / 38.08 | 24.30 / 62.89 / 62.89 |

양쪽 모두 HTTP 오류/timeout/drop 0, 최종 확정 4·취소 4, Outbox 16과 처리 원장 16이었다.
재고/가격·이벤트 불일치와 최종 lag가 없었다. p95/p99는 nearest-rank이며 이 표본에서는 사실상
최댓값이다. 0.3초대 버스트의 RPS는 지속 처리량 기준이 아니다.
부하 전후 관측은 모두 수집했으며 1회 비용은 약 5.9~6.5초였다. 이 짧은 구간의 중간 샘플,
Hikari 대기 피크, 인프라 포화는 확인할 수 없다. 두 사후 Hikari 표본은 active/pending 0이었다.

개발 주소 인자는 시작 전에 거절했다. B 준비 후 외부 소유 컨테이너를 전용 네트워크에 붙인
시험에서도 manifest가 `prepared` 상태에 남고 산출물이 없었다. 이를 제거하고 정상 실행했다.
개발 컨테이너/볼륨의 5개 리소스 식별은 전후에 같았다(DB 내용 전체의 비교는 아님).
두 성공 스택은 자신이 만든 컨테이너/볼륨만 정리했다. 원시 metric에서 URL 태그·토큰/이메일
표본을 남기지 않았음을 확인했으며, PR에는 요약만 기록한다.

## Redis·Kafka 영속성 비교 (#381)

두 Backend 및 동일 Kafka 볼륨을 재시작하는 검증은
[Redis·Kafka 재시작 검증](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/testing/redis-kafka-recovery.md)을 참고한다.
`lifecycle-broker-down --cache=warm --monitoring=on --recovery=volatile|aof`에서만 동작하며,
`aof`는 실행 소유 named volume을 사용한다. 개발·운영 Redis 설정에는 영향이 없다.
