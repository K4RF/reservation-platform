# Redis·Kafka 재시작 검증 (#381)

[운영 정책과 복구 절차](../observability/data-recovery.md)와 분리된 합성 검증이다.
`volatile`은 기본 Redis tmpfs/RDB off/AOF off, `aof`는 전용 named volume/RDB off/AOF `everysec`다.
모두 두 Backend와 같은 Kafka 토픽·그룹을 쓰지만 **실행 ID마다 다른 스택**이다. 호스트에는 포트를
열지 않고 manifest에 기록된 컨테이너·내부 네트워크만 조작한다. 운영 자료나 외부 주소는 사용하지 않는다.
Prometheus는 기존대로 Primary만 수집한다. Publisher/Consumer는 두 Backend 모두 실행되므로
이벤트 연결은 두 로그를 대조하고, 완료 판정은 공유 DB/그룹 offset으로 한다.

## 재현

1. Backend Gradle Wrapper에서 `bootJar`를 빌드한다. 최소 Docker 엔진 6 CPU/7 GiB 및
   AOF overlay의 `!reset`을 지원하는 Docker Compose가 필요하다.
2. 각 정책을 **새 ID**로 준비하고 한 번만 `run`한다. 예시는 PowerShell이며 날짜는 9~150일 뒤를 지정한다.

```powershell
$stay = (Get-Date).AddDays(35).ToString('yyyy-MM-dd')
node load-test/run.mjs prepare --confirm=isolated --seed=381 "--stay=$stay" --profile=lifecycle-broker-down --cache=warm --monitoring=on --recovery=volatile
node load-test/run.mjs run <id> --confirm=<id>
```

같은 seed·날짜에 `--recovery=aof`로 별도 ID를 만든다. 두 실행은 순차로 수행한다.
결과를 확인한 뒤 각각 `node load-test/run.mjs cleanup <id> --confirm=<id>`로 끝낸다.
실패는 증거를 남기며 예약 POST/PATCH를 반복하지 않는다. 기존 `lifecycle-broker-down --cache=off`는
Broker만 재시작하는 #380 검증이고, #381은 cache warm 옵션/두 Backend로 별도 실행한다.

## 판정

| 경계 | 증거 |
| --- | --- |
| Kafka 중단 및 Backend 정지 | 합성 예약 1건의 생성·변경·취소가 MySQL에 남는다. 선두 send 실패와 PENDING 3/blocked 2를 관측한 뒤 generator가 없는 상태에서 두 Backend를 멈춘다. 정지 뒤에도 세 Event가 PENDING이어야 한다. |
| 동일 Broker 볼륨 | 앱을 다시 켜기 **전**에 Source/DLT Topic ID, 3개 파티션의 끝 offset과 그룹의 커밋 offset을 전후 대조한다. 이후 두 Backend가 다시 연결되고 drain, DB·Kafka·원장, 순서를 검증한다. 같은 이벤트 바이트를 격리 Source에 **한 번** 추가하는 Consumer 중복 검사는 예약 API 재실행이 아니다. |
| Redis 정지·복구 | 연결 중단 중 두 상세는 200, 기존 Access Token의 소유자 GET은 200, 재발급은 `500 COMMON_003`, 새 예약은 `503 INVENTORY_013`이며 DB 변화가 없다. 복구 직후 캐시/세션 키의 TTL을 HTTP로 채우기 전에 확인한다. 비영속이면 없어져 새 로그인과 캐시 재구축, AOF면 잔여 TTL과 기존 Refresh의 유효성을 확인한다. 짧은 TTL의 합성 키는 재시작 후 돌아오면 실패다. |
| Room Lease와 경쟁 | 실제 Redis에 폐기된 `RLock`과 같은 해시/TTL 형식의 **합성 키**를 한 번 만든다. 휘발 시 키 소실, AOF 시 남은 Lease 동안 `409 INVENTORY_012`와 연장 없는 만료를 검사한다. 만료 후 서로 다른 두 Backend에 동시에 새 요청을 한 건씩 보낸다. 마지막 1실의 단일 예약·재고 Version `+1`·확정 1박 금액·CREATED/원장 각 1건을 확인한다. 실제 업무 중 JVM 강제 종료, 살아 있는 이전 소유자의 fencing 검증은 아니다. |
| Kafka 저장소 유실 | 새 Topic ID, 없어진 그룹 offset 또는 초기화된 end offset을 복구 실패로 분류하는 대조는 Node 계약 테스트로 격리한다. 실제 Kafka 볼륨을 삭제/치환하지 않는다. 동일 볼륨 재시작만 실측하며, 빈 Kafka를 붙여 자동 복구 가능하다고 해석하지 않는다. |

`lifecycle-outage.json`은 중단·재기동/관측과 offset 대조, `lifecycle-broker.json`은 합성 ID별
순서/중복 검사, `verification.json`은 drain과 DB 정합성, `redis-recovery.json`은 TTL·재고 경합·
실패/복구 코드 및 일부 지표·규칙 상태를 기록한다. `logging.json`은 HTTP→Outbox→Consumer 이벤트
연결 수만 남긴다. 원시 응답/토큰/요청 본문은 수집하지 않는다. 경보 평가/복구 및 DLT 적재·발행 실패
계약 자체는 [#365](observability-fault-verification.md)와 [Kafka 실패 테스트](kafka-failure-scenarios.md)를
참조한다. 새 시험의 DLT 대조는 Topic 유지와 에러 증가가 없었는지를 확인하며, 기존 DLT 메시지의
백업 복원이나 retention 기간 전체 경과를 시험하지 않는다.

## 실측 (2026-12-06, 격리 Docker)

`aof` (`63d1b4ec095758cd1b1bc368`): Broker 중단 때 pending 3/blocked 2를 관측했다. 두
Backend가 멈춘 동안 Source/DLT Topic ID가 유지됐고 Source end/committed offset은 각각
`[1, 1, 2]`, DLT end는 `[0, 0, 0]`이었다. Backend 준비 이후 drain 대조는 5.873초였다.
파티션 0 최초 전달 offset `1/2/3`에서 `CREATED → CHANGED → CANCELLED`, 세 이벤트의
구조화 로그 연결, 동일 Event 재전달 시 원장 유지, DLT 증가 없음 및 파티션 lag 0을 확인했다.

Redis 중단 중 상세·소유자 GET은 `200`, Refresh는 `500`, 락 획득은 `503`이었다. 재시작 후
상세 키·Refresh가 남아 기존 Refresh가 `200`이었다. 동일 락 TTL은 약 29.4초에서 15.8초로 줄었고
남은 동안 `409 INVENTORY_012`, 만료 뒤 마지막 재고에서 Primary `201`/Peer `409 INVENTORY_005`를
확인했다. 재고 Version `+1`, 1박 저장 금액, Outbox/원장 각 1건과 lag 0을 대조했다.
Primary에서 fallback 2, Redis 락 오류 1 및 Grafana Redis 경보 **Pending**을 관측했다(Firing은 주장하지 않는다).

`volatile` (`58cf91c618f9f2e840ce4ccd`): 같은 Kafka Topic ID와 Source end/committed offset
`[1, 1, 2]`, DLT end `[0, 0, 0]`을 재기동 전후 대조했다. Backend 준비 후 drain은 8.090초였다.
동일 파티션·offset에서 `CREATED → CHANGED → CANCELLED`, 재전달 원장 유지, DLT 증가 없음 및 lag 0을
확인했다. Redis 시작 직후 캐시 두 키·Refresh·락은 모두 없음(`PTTL=-2`)이었다. 상세는 다시 채워졌고,
기존 Refresh `401 AUTH_006` 뒤 새 로그인과 Refresh가 `200`이었다. 마지막 재고 경쟁은 `201` 1건,
`409 INVENTORY_005` 1건, Version `+1`, Outbox/원장 각 1건이었다. fallback 2와 락 오류 1을
관측했고 경보 표본은 Inactive였다. 두 정책 모두 각 실행의 전용 스택만 정리했다.
