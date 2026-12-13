# 실제 카탈로그 품질 및 배포 인계 검증 (#400)

**판정: 실제 텍스트 파일럿의 격리 독립 재현까지 검증한다. 실제 배포 준비는 보류다.**
[#402 인계](../operations/catalog-release-handoff.md)의 격리 텍스트 증거는 시뮬레이션과 공개용 배포 승인,
실제 분포의 성능 측정을 대신하지 않는다.

## 읽기 전용 파일럿 검증

키나 컨테이너 없이 리포지토리 루트에서 실행한다. 실행 ID는 [#402 산출물](../operations/catalog-liteapi-evaluation.md)의
로컬 폴더명으로 바꾼다.

```sh
node scripts/catalog/catalog-readiness-audit.mjs pilot-XXXXXX
node --test scripts/catalog/catalog-readiness-audit.test.mjs
```

- Git에서 제외된 `.local/catalog-liteapi-pilot/<pilot-id>/`만 읽는다. 이전 포맷이나 다른 분류는 거부한다. 체크포인트,
  Raw·정규화 바이트의 SHA-256, 프로필·필드 범위·숙소/객실의 고유 키, 부모 연결, 이름·정원·운영시간과 투영 건수를
  대조한다. 원문·식별값·경로·키를 stdout에 내보내지 않는다.
- **종료 2**는 파일럿 감사 보고를 냈지만 배포 준비가 보류됐다는 뜻이다. 보고서의 `pilotAudit`은 `passed` 또는
  `held`이고, `releaseReadiness`는 항상 `blocked`다. **종료 1**은 읽기 또는 입력 검증 거절이다. 파일럿이
  완료로 승격되는 경로, 입력 수정, 네트워크, DB 쓰기는 없다.
- 실제 로컬 표본 결과: 서울 숙소 1곳, 공급자가 반환한 객실 16개, 대조한 객실 16개, 미보존 0개, 사진 입력 0개.
  중복·부모 불일치나 체크섬 오류가 없었다. 사진 0개는 **이 텍스트 파일럿에 포함되지 않았다**는 뜻이며, 사진
  권리나 지역 전체의 가용성에 대한 판정이 아니다. 이전 보류 표본은 현재 출처 증거 형식이 없어 거절했다.

## 같은 실제 표본의 독립 격리 재현

[#402의 실제 Import 구현](https://github.com/K4RF/reservation-platform/pull/415)을 먼저 적용한 뒤, 동일 실행 ID로
`node scripts/integration/run.mjs --catalog-liteapi-verify=pilot-XXXXXX`를 실행한다.
별도 스택에 최초·반복 적용하고, 각 실행마다 다시 빈 MySQL/Redis와 빈 Media 인벤토리로 복원한다.
원본·독립 실행의 백업 폴더를 차례로 넘겨 결과를 비교한다.

```sh
node scripts/catalog/catalog-readiness-audit.mjs pilot-XXXXXX liteapi-backup-AAAAAA liteapi-backup-BBBBBB
```

두 영수증이 **같은 정규화 Dataset 해시**를 가리키는지, 서로 다른 실행 목적, 각 SQL·Media 백업 해시, V6,
dry-run 쓰기 0, 재실행 쓰기 0과 복원 후 쓰기 0을 대조한다. 생성 시각을 포함하는 두 SQL 덤프의 바이트가
서로 같을 것을 요구하지는 않는다. 각 덤프는 해당 복원본과 일치해야 한다. 영수증은 로컬 실행 증거이지
공급자 라이선스나 제3자 서명이 아니다.

실제 결과: 같은 서울 숙소 1곳·객실 16개의 입력을 두 새 MySQL에 각각 적용했다. 각 실행에서 고유 매핑 17개와
반복 쓰기 0건을 확인했고, 두 빈 복원 대상에서 V6·DB/Media 해시·상세 응답·복원 후 무변경 재실행을 대조했다.

## #402 인계 후에만 수행할 검증

| 확인할 것 | 받을 근거와 재현 절차 |
| --- | --- |
| 버전과 원본 계보 | 읽기 접근 권한이 있는 실제 승인 Dataset, 스키마 버전·소스 SHA·Raw/Normalized manifest와 각 체크섬, 승인 참조와 보존/공개 범위를 먼저 대조한다. 파일럿이나 합성 자료의 분류를 바꿔 인계하지 않는다. |
| 품질과 라이선스 | 지역별 숙소·객실·사진의 유효/누락/중복/제외 수와 이유, 안정 ID의 부모 연결, 파일별 권리와 매칭, 공개 Attribution 및 Empty/Fallback을 확인한다. |
| 적용과 무중복 | 새 격리 DB/Media에서 동일 배치로 계획·최초 적용·재실행을 검증한다. ID·객실 수·참조·시뮬레이션 요금·재고와 보호된 기존 데이터의 해시를 비교한다. 원본 누락을 삭제 신호로 해석하지 않는다. |
| 탐색 및 예약 | 위치 자동완성, 부분 검색, 필터·페이지, 상세/갤러리, 날짜별 가용성, 생성→변경→취소, Admin, 멱등 원장·재고·스냅샷·캐시·Outbox/Consumer 순서를 독립 대조한다. |
| 백업과 복원 | [DB·Media 짝 복원](../operations/backup-restore.md)으로 별도 새 환경에서 복원 지점·DB 참조·파일 해시를 대조한다. 실패·모호한 쓰기는 자동 재실행하지 않는다. |
| 성능·관측 | 승인된 분포를 지원하는 격리 하네스에서만 날짜 검색/Availability Count를 재측정한다. 실행계획의 조사 행과 SQL/HTTP 지연을 분리하고, 동일 기간·선택도·데이터 버전으로 비교한다. k6를 현재 개발 스택/복원본에 보내거나 합성 Baseline을 실제 Dataset 성능으로 보고하지 않는다. |

기존 [합성 회귀](production-readiness-regression.md), [격리 Catalog Import 리허설](../operations/catalog-release-handoff.md),
[가드된 부하 실행기](../../load-test/README.md)와 별도로 실제 입력에서 수행한 항목과 결과만 위에 추가한다.
로컬 실제 파일럿 HTTP 검증은 비활성 상태의 숙소·객실 상세, 사진 없음, 활성 목록에서의 제외까지다. 실제 분포의 날짜
검색/가용성 부하와 데모 예약 전체 흐름은 별도이며, 원격 CI의 합성 결과와 합쳐서 보고하지 않는다.
AWS/운영 배포나 기존 목업 변경은 이 이슈의 실행 범위가 아니다.
