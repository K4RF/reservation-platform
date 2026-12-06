# ADR-010: 단일 Backend Media는 앱과 분리된 영속 파일 볼륨에 둔다

## 결정

기존 [로컬 파일 계약](007-catalog-media-local-storage.md)과 [정리 intent](008-media-file-lifecycle.md)를
유지한다. 단일 Backend의 운영 저장소는 컨테이너/릴리스 디렉터리 수명과 무관하게 관리되는
전용 영속 파일시스템을 사용한다. 기존 `MEDIA_STORAGE_ROOT`에 쓰기 가능한 절대 마운트 경로를
지정한다(예: `/var/lib/reservation/media`). 로컬 개발 기본 경로는 변경하지 않는다. 파티션/볼륨 선택,
마운트 및 배포 자동화는 실제 배포 단계에서 한다. 저장소 인터페이스, S3 SDK, 새 API와 스키마는 추가하지 않는다.

| 후보 | 현재 선택 근거 및 비용 |
| --- | --- |
| 단일 Backend + 영속 볼륨 | 기존 `CREATE_NEW`, 공개 GET, DB 재확인 후 삭제를 그대로 활용한다. 용량/IOPS/스냅샷과 복구 운영 비용이 있으며, 단일 호스트·볼륨 장애 동안 가용성을 보장하지 않는다. 컨테이너 쓰기 계층이나 로컬 개발 경로는 대안이 아니다. [Docker volume 수명](https://docs.docker.com/engine/storage/volumes/#a-volumes-lifecycle) 참고. |
| 다중 Backend + 공유 파일시스템 | 같은 key/bytes가 모든 인스턴스에 보이고 원자적 create-if-absent 및 삭제 후 가시성이 재입증돼야 한다. 로컬 볼륨을 복제하거나 일부 인스턴스마다 별도 디스크를 쓰지 않는다. 파일시스템 의미·마운트 실패·권한·DB lock/cleanup 경합·장애를 검증하기 전 배포하지 않는다. |
| S3 호환 객체 저장소 | 공유 접근과 파일 볼륨의 결합을 줄이는 후보이나, 요청·전송·저장 비용, 권한 및 롤백 의미가 추가된다. [AWS S3](https://docs.aws.amazon.com/AmazonS3/latest/userguide/Welcome.html#ConsistencyModel)의 PUT/DELETE 뒤 읽기 일관성을 다른 호환 구현에 가정하지 않는다. 조건부 생성, overwrite 차단, HEAD/GET와 삭제 가시성, timeout의 결과 불명, multipart 잔여, 체크섬·권한·암호화·비용을 별도 평가해야 한다. bucket URL·presigned URL로 기존 공개 ID를 대체하지 않는다. |

## 결과

DB owner/ID/정렬/Metadata/strong If-Match는 경로와 독립이며 기존 캐시 무효화 경로를 유지한다.
DB와 파일은 한 트랜잭션이 아니므로 복사는 모든 Media writer/cleaner 정지 또는 별도로 입증된 동일 시점에서만 한다.
오프라인 복사 도구는 신규 경로와 SHA-256 manifest만 만들고, DB·원본·고아 파일을 수정하지 않는다.
운영 지침과 #383 백업 인계 조건은 [영속 경로 및 이전 Runbook](../architecture/media-storage-persistence.md)에 기록한다.
