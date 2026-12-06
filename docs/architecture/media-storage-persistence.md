# Media 영속 경로 및 이전 Runbook (#382)

단일 Backend는 [전용 영속 파일 볼륨](../adr/010-production-media-volume.md)을 사용한다.
실제 배포 권한으로 **예상 볼륨 ID, 장치/경로, 앱 UID/GID, 용량과 가시성**을 확인한다. 런타임
`MEDIA_STORAGE_ROOT`는 이미 존재하고 쓰기 가능한 절대 경로다. non-root 앱 계정에 그 경로만
읽기·쓰기·삭제를 허용하고, 정적 웹서버/공개 mount 또는 신뢰하지 않는 OS 계정에 쓰기를 허용하지 않는다.
일반 디렉터리의 존재나 health check `200`만으로는 올바른 볼륨이 붙었다는 증거가 아니다. 특히
마운트 뒤에 빈 디렉터리가 보이면 앱은 mount identity를 자체 판정하지 못하므로, 배포에서 확인하고
서비스를 열지 않는다. root 자체가 없어 정리할 수 없으면 DB intent를 유지하며, 검증된 root 안에서
개별 파일이 이미 없을 때만 삭제를 멱등 완료할 수 있다.

## 이전 전 준비

1. 올바른 앱·DB·현재 mount와 대상 영속 볼륨을 확인한다. 쓰기 유입을 잠그고 업로드 등 진행 중
   요청을 마친 뒤 **모든 Backend 및 파일 writer를 중지**한다. scheduler뿐 아니라 수동 ADMIN cleanup도
   막는다. 캐시 또는 DB 읽기 중단만으로는 쓰기 정지를 대신할 수 없다.
2. 같은 정지 구간에서 일관된 MySQL 백업과 Media 원본 백업을 짝으로 기록한다. `catalog_media`와
   `media_file_cleanup` 모두 보존한다. 쓰기/삭제가 재개되면 이 시점의 파일만 뽑아 새 DB와 혼합하지 않는다.
3. 원본과 겹치지 않는 **비어 있는 신규 디렉터리**를 준비한다(새 볼륨 루트에 `lost+found`가 있다면
   그 아래 전용 디렉터리를 사용). inventory·manifest는 두 경로 밖의 비공개 관리 경로에 보관한다.

## 복사·비교

아래는 승인된 동일 DB의 읽기 전용 MySQL 계정과 Node 24를 사용하는 POSIX 예시다. DB 접속 대상과
권한을 먼저 확인한다. 자격증명은 기존 secret 주입/로그인 설정을 사용하고 명령 이력에 넣지 않는다.
`MEDIA_LOGIN`/`MEDIA_DB`에는 확인한 로그인 프로필/DB 이름을, 파일 변수에는 실제 canonical 절대 경로를
지정한다. 작업은 전용 운영자 계정과 앱이 신뢰하는 파일시스템에서
수행하며 `--confirm=offline`은 운영자 확인이지 앱/DB를 잠가 주는 옵션이 아니다.

```bash
mysql --login-path="$MEDIA_LOGIN" --database="$MEDIA_DB" --default-character-set=utf8mb4 \
  --batch --raw --skip-column-names < scripts/media/inventory.sql > "$MEDIA_BEFORE" &&
  node scripts/media/relocate.mjs stage --confirm=offline "$MEDIA_BEFORE" "$SOURCE_MEDIA" "$EMPTY_MEDIA" "$MEDIA_MANIFEST"

mysql --login-path="$MEDIA_LOGIN" --database="$MEDIA_DB" --default-character-set=utf8mb4 \
  --batch --raw --skip-column-names < scripts/media/inventory.sql > "$MEDIA_RECHECK" &&
  node scripts/media/relocate.mjs verify --confirm=offline "$MEDIA_RECHECK" "$EMPTY_MEDIA" "$MEDIA_MANIFEST"
```

- SQL은 한 statement snapshot에서 키·byte size, row 개수와 row fingerprint를 내보낸다. ID/owner/
  순서/Metadata 및 intent 상태 변화가 fingerprint에 반영되지만 원문 Metadata나 토큰은 출력하지 않는다.
  도구는 DB 이름/row 개수 및 안정적으로 정렬한 내용을 대조한다. DB 이름/지문이 같다는 사실만으로는
  서버·백업 ID가 같은지 입증하지 않으므로 운영자가 별도로 고정한다. inventory는 백업을 대신하지 않는다.
- live 파일의 누락·길이 불일치·일반 파일이 아닌 참조를 거부한다. 실제 파일을 SHA-256으로 대조하고,
  present pending 파일도 복사하며 missing pending은 별도로 기록한다. live와 intent가 모두 존재하면
  live로 취급한다. staging의 성공 manifest는 모든 대상 파일을 다시 읽어 검증한 뒤에만 생성된다.
  이전 전의 신뢰된 체크섬이 없다면, 기존 원본 자체의 같은 길이 손상까지는 이 도구로 판정할 수 없다.
- DB나 intent에 없는 UUID 파일은 manifest에 표시하고 오프라인 원본에 격리한다. 그 외 항목은 개수만
  남기며 읽거나 이동·삭제하지 않는다. unknown을 DB에 자동 복원하지 않는다. 수동 조사/폐기는 별도 승인이다.
- 명령 실패나 중단 시 **불완전한 대상은 전환하지 않는다**. 원본은 읽기만 했으므로 정지 상태에서
  손상 원인을 조사하고 복구한 뒤 새 빈 대상·새 manifest 경로로 검증한다. 재실행이 기존 파일을 덮어쓰거나
  자동 정리하지 않는다. 읽기 권한을 앱 실행 UID에서 확인하고 파일 소유권 조정 이후에도 `verify`를 수행한다.

## 전환·되돌리기

1. 외부 쓰기를 막은 상태에서 새 볼륨의 정확한 절대경로로 앱을 시작하고
   `MEDIA_CLEANUP_SCHEDULING_ENABLED=false`를 유지한다. 같은 DB와 캐시 설정을 사용한다.
2. 익명 content GET이 이전과 동일한 ID/URL·콘텐츠 타입·SHA-256을 반환하는지 직접 확인한다.
   ADMIN GET의 강한 ETag, 같은 대표/순서/Metadata, 공개 숙소/객실 상세를 대조한다. 캐시 응답만을
   성공 증거로 사용하지 않는다. 누락 파일의 `404`를 DB 행 삭제나 업로드 재전송으로 덮지 않는다.
3. **쓰기 재개 전** 판정이 실패하면 새 앱을 중지하고, 원본 파일과 같은 DB 시점이 맞을 때만 원래
   마운트로 돌아간다. 쓰기나 cleanup이 이미 있었다면 단순히 이전 경로로 바꾸지 않는다. 재차 쓰기를
   막고 현재 DB/파일의 일관된 새 이전이나 짝지은 백업 복원을 승인받아 진행한다.
4. 검증 후에만 쓰기와 scheduler를 허용한다. 정리 작업은 기존대로 READ_COMMITTED에서 현재 live
   참조를 확인한다. 정리 실패/잔여 intent는 원인과 재시도 시간을 검토하고 raw 파일명이나 권리 자료를
   메트릭 label에 넣지 않는다.

## #383 백업·복구 인계

백업 식별자·일관 시각, DB/파일의 원본·복원 대상과 볼륨 ID, DB migration 버전, `MEDIA_STORAGE_ROOT`,
읽기 전용 export, 파일 수/용량/manifest SHA-256, live 누락·pending(존재/없음)·고아의 판단 상태,
복구 검증 기록을 인계한다. 백업에는 앱의 UID/권한·볼륨 마운트 설정을 별도로 기록한다. DB를 복원해도
사진 byte는 돌아오지 않고, 원본 볼륨과 manifest만으로는 ID/Metadata와 정리 의도를 복구할 수 없다.
실제 백업/복원, RPO/RTO, 전환 후 새 쓰기 복원과 공유 스토리지 운영 승인은 #383 및 배포 검증 범위다.

## 격리 검증 방법

Backend Wrapper로 `bootJar`를 빌드한 뒤 저장소 루트에서
`node scripts/integration/run.mjs --media-relocation`을 실행한다. 전용 Compose MySQL/Redis/Kafka와
합성 이미지, 앱과 별개인 임시 디렉터리만 사용한다. 초기 업로드, 누락 주입과 staging 거부, 원본
경로로 앱 재시작, 새 경로로 앱 재시작, SHA-256/앨범/If-Match/캐시·cleanup 대조를 실행한다.
명시적으로 격리된 호스트 프로세스/로컬 파일시스템 시험이며 운영 마운트, S3, 다중 Backend 공유 및
전원 손실에 대한 파일시스템 내구성까지 검증하지 않는다.

2026-12-06 격리 실행에서 숙소 이미지 2개/객실 이미지 1개를 업로드했다. 참조 파일 누락 시
staging을 차단하고 원래 경로로 재기동해 같은 URL·SHA-256을 확인했다. 정상 이전은 live 3개와
pending 1개를 복사하고 고아 1개를 원본에만 남겼다. 새 경로의 공개 응답과 ADMIN 앨범/ETag가
동일했으며, 이전 ETag의 409와 최신 ETag의 정상 업데이트·캐시 무효화, pending 파일의 대상 정리와
원본 보존을 확인했다. 성공한 임시 프로젝트/볼륨/파일만 제거했다.
