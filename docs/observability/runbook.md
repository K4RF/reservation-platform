# 격리 모니터링 운영 Runbook (#358–#366)

## Grafana

`prepare --monitoring=on` 실행 후 `dashboard-check <run-id> --confirm=<run-id>`가 대시보드,
규칙, mute 정책을 읽고 provision된 PromQL을 실제 실행한다. 출력에는 패널별 유효 시계열 수와
단일 표본의 값만 있다. 조회 및 경보 정책은 [#364 카탈로그](dashboards-alerts.md)를 참고한다.
호스트 포트를 새로 열지 않는다. `alerts-check <run-id> --confirm=<run-id>`는 **장애 실험**
전용 명령이다. run lock을 잡고 generator가 없을 때 같은 격리 run의 backend·Prometheus만
차례로 중지·재시작하며 `alert-verification.json`에 관측 상태를 기록한다. 개발 스택에는 사용하지
않는다. 검증이 실패해도 자동으로 쓰기를 재실행하지 않는다. 상태 확인 후 소유 스택만 정리한다.

### Scrape

먼저 `up`과 scrape duration을 확인한다. 타깃 down/missing과 Grafana의 datasource Error를
구분한다. 격리 backend 상태·인증·3초 timeout·2,000 sample 상한을 점검한다.

### Collectors

Scrape가 정상일 때만 MySQL·Outbox·Kafka의 마지막 성공 시각을 확인한다. freshness가 35초를
넘으면 gauge를 정상 0으로 해석하지 않는다. 설정·DB observer 권한·Kafka group 조회 권한을 확인한다.
실제 실패와 복구 증거는 [#365 격리 장애 검증](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/testing/observability-fault-verification.md)을 참고한다.

### HTTP

Count와 bucket의 20건 floor를 확인한 뒤 5xx, 기대 409, latency의 분포를 구분한다.
HTTP 전송 오류는 k6에서 확인하고 상관 ID는 로그에서 찾는다. 불명확한 쓰기는 재생하지 않는다.

### DB

Hikari pending, active/max, 획득 timeout을 같은 pool 단위에서 비교한다. MySQL 연결/락
스냅샷과 repository timer를 함께 읽되 풀 포화만으로 DB 장애를 단정하지 않는다.

### Redis

Cache lookup error/DB fallback과 Room lock Redis 실패·경합을 구분한다.
HTTP 503 뒤에는 커밋이 이미 끝났을 수 있으므로 [로그와 지표](request-logging.md)를 대조한다.
GET fallback 성공은 예약 Lock/Refresh 성공을 뜻하지 않는다. Refresh 500이면 Redis 경로와
`COMMON_003` 로그를 확인하고, 401 `AUTH_006`는 저장 토큰 없음/불일치로 분리한다.
격리 실험의 비영속 Redis 사례 외에는 재시작이 토큰을 잃었는지 추정하지 않는다.
재로그인은 인증 복구이며 실패한 예약 쓰기를 재생하는 절차가 아니다.

### Kafka

Oldest/pending, committed lag, send ACK, Outbox/Consumer 원장 및 DLT를 분리해서 본다.
No Data는 lag=0이 아니고 lag=0도 순서 보장이 아니다. 같은 예약 후속의 적체는
pending/blocked와 선두 실패 분류를 대조한다. [Kafka 증거 경계](kafka-outbox.md)를
참고한다. DLT와 결과가 불명확한 요청은 자동 재전송하지 않는다.

DLT가 늘면 retry, DLT recovered/failure, source committed offset 및 저장 eventId/원장을
비교한다. 원문 payload를 출력하지 않는다. 생산자 ACK가 없거나 timeout이면 늦은 ACK 가능성이,
ACK가 있어도 Outbox 트랜잭션이 rollback됐을 가능성이 있다. pending 통계만으로 재발행을 강제하지 않는다.

### Media와 결과 불명

같은 Media ID의 fresh GET과 관리자 album GET에서 실제 상태·최신 ETag를 확인한다.
cleanup WARN은 경로/내용이 아니라 실패 유형과 내구성 있는 cleanup intent로 대조한다.
먼저 해당 intent의 참조 상태와 재시도 여부를 점검하고, 라이브 참조 파일이나 전체 볼륨을 제거하지 않는다.
기존 [Media 복구 계약](../architecture/media-management.md)을 따른다. 사용자 응답과 DB가 불일치하면
실제 소유자 예약의 상태·박별 가격·재고·Outbox/원장/offset을 확인한다. 예약·취소·Media 요청을
자동 재전송하거나 SQL로 재고를 보정하지 않는다.

## 실행 순서

이 절차는 기존 [부하 runner](../../load-test/README.md)와 같이 전용 Compose만 사용한다. 개발 DB, 공유
볼륨, 운영 대상, 원격 Docker, 수동 외부 컨테이너 attach는 금지한다. Dashboard/UI는 호스트에 열지 않는다.
Docker Linux 엔진에 6 vCPU 및 6 GiB 이상을 제공하고, Node.js 24와 Java 21을 사용한다.

```powershell
Push-Location backend
.\gradlew.bat bootJar
Pop-Location
$stay = (Get-Date).AddDays(35).ToString('yyyy-MM-dd')
node load-test/run.mjs prepare --confirm=isolated --seed=358 "--stay=$stay" --profile=smoke --cache=warm --monitoring=on
# 아래 <run-id>는 바로 위가 발급한 값으로 치환
node load-test/run.mjs monitor-check <run-id> --confirm=<run-id>
node load-test/run.mjs run <run-id> --confirm=<run-id>
node load-test/run.mjs cleanup <run-id> --confirm=<run-id>
```

macOS/Linux는 `(cd backend && ./gradlew bootJar)`와 UTC 기준 9~150일 미래 체크인 날짜를 사용한다.
`--monitoring=on`은 prepare에만 사용하며, 두 번째 Backend가 있는 peer 프로필에는 사용할 수 없다.
기본 실행에는 모니터링이 없고, 옵션을 켜면 자원이 달라지므로 이전 Baseline 결과와 같은 조건으로 해석하지 않는다.

## 읽기·종료·실패 대응

1. `monitor-check`가 `up=1`, duration, sample 수, 최근 성공 시각, 세 health 상태와 Grafana datasource를
   확인한다. 준비 결과는 manifest의 `monitoringStartup`, 부하 전후는
   `.local/load-test/<run-id>/results/monitoring.json`에 기록된다. 요약만 공유한다.
2. 준비 또는 monitor-check 실패를 0으로 바꾸지 않는다. `up=0`은 실패 응답이고, 결과 없음/오래된
   결과/검증 불가와 구분한다. 실패한 prepare/run은 부하를 자동 재시작하지 않는다. 소유 라벨의
   컨테이너 상태와 관리 포트 설정을 먼저 확인하고, 실행 중이라면 runner의 `stop`으로 해당 k6만 중지한다.
3. 앱과 DB가 정상이고 collector만 내려갔다면 업무 요청 재실행·DB 복구 대상이 아니다. datasource 파일과
   scrape 상태를 확인한다. 실패한 의존성은 집계/liveness/readiness 의미를 [설계 문서](../architecture/observability.md)에
   따라 나누어 본다. Redis와 특히 Kafka의 자체 근거를 확인한 뒤에만 장애 해소를 선언한다.
4. `cleanup`은 정확한 ID와 소유권 검사를 통과한 Docker 컨테이너·네트워크·볼륨 및 생성된 Secret 파일만
   삭제한다. 결과와 manifest는 남는다. 다른 서비스가 attach되어 있거나 ID가 바뀐 상태에서 강제 정리·prune을
   하지 않는다. 새 실행으로 다시 확인할 때는 기존 DB를 지우지 않는 runner `reset`을 사용한다.

재시작 검증은 disposable stack에서 현재 manifest의 Prometheus/Grafana 컨테이너 ID·소유 라벨·격리
네트워크를 먼저 확인한 뒤 해당 프로세스만 재시작하고 `monitor-check`를 다시 실행한다. 누락된 scrape는
다음 정상 scrape 전까지 가용하지 않다. 설정, 자격증명, 응답 본문, raw Docker 환경값을 로그나 PR에
복사하지 않는다.

## 관리 listener 환경변수

일반 개발/통합 실행 시 아래 변수를 주입하지 않는다. 격리 runner는 파일 방식과 예산을 자동 구성한다.
Java의 전용 테스트처럼 로컬 단독 확인이 필요하면 별도 loopback listener를 사용하고 API와 같은 포트는 쓰지 않는다.

| 변수 | 기본값 및 역할 |
| --- | --- |
| `RESERVATION_OBSERVABILITY_ENABLED` | `false`; opt-in에서만 `true` |
| `RESERVATION_OBSERVABILITY_PORT` | `-1`; 격리 runner는 `9091` |
| `RESERVATION_OBSERVABILITY_ADDRESS` | `127.0.0.1`; 격리 runner만 전용 internal network 안에서 `0.0.0.0` |
| `RESERVATION_SCRAPE_PASSWORD_FILE` | 전용 password 파일 경로. runner가 자동 생성한다. |
| `RESERVATION_SCRAPE_PASSWORD` | 파일 대신 별도 실행 환경에만 주입할 때 사용. 두 방식을 동시에 사용할 수 없다. |
| `RESERVATION_HTTP_HISTOGRAM_ENABLED` | 관측이 켜진 경우 기본 `true`. runner의 `--http-metrics=base`만 비교를 위해 `false`로 설정한다. |
| `RESERVATION_MYSQL_METRICS_ENABLED` | 기본 `false`. 격리 overlay만 켠다. |
| `RESERVATION_MYSQL_METRICS_PASSWORD_FILE` | runner가 만든 별도 MySQL 관측 계정의 파일. 개발 DB 비밀번호를 재사용하지 않는다. |

자격증명은 32바이트 이상의 난수를 Base64URL로 생성한다(코드는 32~128자의 허용 형식을 검사).
Grafana는 별도 랜덤 admin 암호를 파일로 주입하며 익명·가입을 끈다. Prometheus 관리 API는 전용 네트워크
내부에서만 접근한다. 이 로컬 방식에 운영 보안 가정을 적용하거나 임의 포트를 publish하지 않는다.

## HTTP 서버와 k6 동일 구간 검증

Boot JAR을 한 번 빌드하고 동일한 날짜·seed로 아래 모드를 **각각 전용 run**에서 실행한다.
`--http-metrics=base`는 bucket 이외의 HTTP 계측과 JVM/Prometheus/Grafana를 유지한다.
`histogram`은 그 외 설정을 그대로 쓴다. 두 옵션 모두 `read-heavy`, `mixed`, `final-mixed`,
`create-hot`, `create-distributed`에서만 허용된다.

```powershell
$stay = (Get-Date).AddDays(35).ToString('yyyy-MM-dd')
node load-test/run.mjs prepare --confirm=isolated --seed=359 "--stay=$stay" --profile=mixed --cache=warm --room=distributed --monitoring=on --http-metrics=base
# 발급된 base ID로 run 및 cleanup을 마친 뒤 histogram 모드를 준비한다.
node load-test/run.mjs prepare --confirm=isolated --seed=359 "--stay=$stay" --profile=mixed --cache=warm --room=distributed --monitoring=on --http-metrics=histogram
```

각 `run`의 `http-metrics.json`에는 성공 scrape 경계, 서버 count/sum/평균, bucket 분위수(해당 시),
k6 count/transport 오류, 기대한 409/5xx, DB 신규 예약과 생성 commit 차분을 저장한다.
절차와 표본 한계는 [HTTP/JVM 계약](http-jvm-metrics.md), 비용 비교와 인계는
[#366 통합 회귀](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/testing/observability-regression.md)를 참고한다.

## MySQL과 Hikari 격리 검증

```powershell
$stay = (Get-Date).AddDays(35).ToString('yyyy-MM-dd')
node load-test/run.mjs prepare --confirm=isolated --seed=360 "--stay=$stay" --profile=catalog-search --catalog-size=small --cache=off --room=distributed --monitoring=on
# 첫 ID로 run과 cleanup을 마친 뒤 다음 환경을 준비한다.
node load-test/run.mjs prepare --confirm=isolated --seed=360 "--stay=$stay" --profile=stay-availability --catalog-size=small --cache=off --room=distributed --monitoring=on
```

각 ID의 `monitor-check`는 실제 Hikari 계열과 MySQL collector freshness도 확인한다.
부하 실행 결과의 `monitoring.json`과 기존 SQL 진단을 [해석 순서](mysql-hikari.md#진단-절차)에 맞춰 본다.
접속 제한 및 중단 복구 확인은 전체 개발 DB가 아닌 Testcontainers의 전용 MySQL에서만 수행한다.

## 캐시와 예약 생성 격리 검증

동일 seed/날짜와 Boot JAR로 매 행 새 `prepare`와 해당 ID의 `run`/ `cleanup`을 실행한다.
모두 `--monitoring=on`을 사용하며 Redis 장애는 `detail-outage` 프로필 내부가 제한적으로 실행·복구한다.

| `--profile` | `--cache` | `--room` |
| --- | --- | --- |
| detail-reads | cold 또는 warm | distributed |
| detail-outage | warm | distributed |
| detail-lifecycle | warm | distributed |
| create-hot | off | hot |
| create-distributed | off | distributed |

```powershell
$stay = (Get-Date).AddDays(35).ToString('yyyy-MM-dd')
node load-test/run.mjs prepare --confirm=isolated --seed=361 "--stay=$stay" --profile=detail-reads --cache=cold --room=distributed --monitoring=on
```

Prometheus가 수집한 허용 라벨/수치만 `monitoring.json`의 `operational`에 남는다. 빈 배열은
수집된 해당 시계열 없음이지 0으로 판정하지 않는다. [지표 해석과 대조 근거](cache-lock-metrics.md)를 참고한다.

## Redis·Kafka 데이터 복구

프로세스 재시작과 저장소 유실을 구분한다. Redis의 캐시·세션·락, Kafka 로그·그룹
오프셋·Outbox/원장의 보존 결정과 검증은 [데이터 복구 절차](data-recovery.md)를 따른다.
