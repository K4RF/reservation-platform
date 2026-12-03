package junsik.reservation.enums;

import org.springframework.http.HttpStatus;

import junsik.reservation.global.exception.ErrorCode;

public enum ReservationErrorCode implements ErrorCode {

	INVALID_PERIOD(HttpStatus.BAD_REQUEST, "RESERVATION_001", "체크인 날짜는 체크아웃 날짜보다 이전이어야 합니다."),
	PERIOD_OVERLAP(HttpStatus.CONFLICT, "RESERVATION_002", "해당 기간에 이미 예약된 객실입니다."),
	NOT_FOUND(HttpStatus.NOT_FOUND, "RESERVATION_003", "존재하지 않는 예약입니다."),
	ACCESS_DENIED(HttpStatus.FORBIDDEN, "RESERVATION_004", "본인의 예약만 조회, 변경 또는 취소할 수 있습니다."),
	ALREADY_CANCELLED(HttpStatus.CONFLICT, "RESERVATION_005", "이미 취소된 예약입니다."),
	SCHEDULE_CHANGE_NOT_ALLOWED(HttpStatus.CONFLICT, "RESERVATION_006", "취소된 예약은 일정을 변경할 수 없습니다."),
	INVALID_SEARCH_PERIOD(HttpStatus.BAD_REQUEST, "RESERVATION_007", "예약 조회 시작일은 종료일 이하여야 합니다."),
	CAPACITY_EXCEEDED(HttpStatus.BAD_REQUEST, "RESERVATION_008", "예약 인원이 객실 최대 수용 인원을 초과했습니다."),
	CANCELLATION_NOT_ALLOWED(HttpStatus.CONFLICT, "RESERVATION_009", "체크인 당일 또는 이후에는 예약을 취소할 수 없습니다."),
	INVALID_IDEMPOTENCY_KEY(HttpStatus.BAD_REQUEST, "RESERVATION_010", "Idempotency-Key는 UUID v4 한 개여야 합니다."),
	IDEMPOTENCY_CONFLICT(HttpStatus.CONFLICT, "RESERVATION_011", "이 요청 키는 다른 예약 입력에 사용되었습니다."),
	CREATION_RESULT_UNAVAILABLE(HttpStatus.NOT_FOUND, "RESERVATION_012", "이 요청 키로 확인 가능한 예약 결과가 없습니다."),
	CREATION_IN_PROGRESS(HttpStatus.CONFLICT, "RESERVATION_013", "같은 요청의 완료 여부를 아직 확인할 수 없습니다.");

	private final HttpStatus status;
	private final String code;
	private final String message;

	ReservationErrorCode(HttpStatus status, String code, String message) {
		this.status = status;
		this.code = code;
		this.message = message;
	}

	@Override
	public HttpStatus getStatus() {
		return status;
	}

	@Override
	public String getCode() {
		return code;
	}

	@Override
	public String getMessage() {
		return message;
	}
}
