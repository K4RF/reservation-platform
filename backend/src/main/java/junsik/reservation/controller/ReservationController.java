package junsik.reservation.controller;

import java.net.URI;

import jakarta.validation.Valid;
import jakarta.validation.constraints.Positive;

import org.springdoc.core.annotations.ParameterObject;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.validation.annotation.Validated;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.ModelAttribute;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.enums.ParameterIn;
import io.swagger.v3.oas.annotations.media.Content;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.responses.ApiResponses;
import io.swagger.v3.oas.annotations.security.SecurityRequirement;
import io.swagger.v3.oas.annotations.tags.Tag;
import junsik.reservation.config.OpenApiConfig;
import junsik.reservation.dto.common.response.CursorPageResponse;
import junsik.reservation.dto.common.response.PageResponse;
import junsik.reservation.dto.reservation.request.CreateReservationRequest;
import junsik.reservation.dto.reservation.request.ReservationCursorSearchRequest;
import junsik.reservation.dto.reservation.request.ReservationSearchRequest;
import junsik.reservation.dto.reservation.request.UpdateReservationScheduleRequest;
import junsik.reservation.dto.reservation.response.ReservationCancellationResponse;
import junsik.reservation.dto.reservation.response.ReservationResponse;
import junsik.reservation.global.exception.ErrorResponse;
import junsik.reservation.security.MemberPrincipal;
import junsik.reservation.service.reservation.ReservationCreationResults;
import junsik.reservation.service.reservation.ReservationService;

@Tag(name = "Reservations", description = "예약 API")
@SecurityRequirement(name = OpenApiConfig.BEARER_AUTH)
		@ApiResponses({
		@ApiResponse(
				responseCode = "400",
				description = "입력값 또는 요청 형식 오류",
				content = @Content(mediaType = MediaType.APPLICATION_JSON_VALUE, schema = @Schema(implementation = ErrorResponse.class))
		),
		@ApiResponse(
				responseCode = "401",
				description = "인증 필요",
				content = @Content(mediaType = MediaType.APPLICATION_JSON_VALUE, schema = @Schema(implementation = ErrorResponse.class))
		),
		@ApiResponse(
				responseCode = "500",
				description = "서버 내부 오류",
				content = @Content(mediaType = MediaType.APPLICATION_JSON_VALUE, schema = @Schema(implementation = ErrorResponse.class))
		)
})
@Validated
@RestController
@RequestMapping("/api/v1/reservations")
public class ReservationController {

	private final ReservationService reservationService;
	private final ReservationCreationResults creationResults;

	public ReservationController(
			ReservationService reservationService,
			ReservationCreationResults creationResults
	) {
		this.reservationService = reservationService;
		this.creationResults = creationResults;
	}

	@Operation(
			summary = "예약 생성",
			description = "동일 객실 예약 생성을 Redis 분산 락으로 직렬화한 뒤 날짜별 재고를 검증·차감합니다. 낙관적 락 충돌은 최대 두 번 재시도합니다.",
			parameters = @Parameter(name = ReservationCreationResults.KEY_HEADER, in = ParameterIn.HEADER,
					description = "선택 UUID v4. 같은 회원·키·입력은 24시간 내 현재 생성 결과를 복구합니다."),
			responses = @ApiResponse(
					responseCode = "201",
					description = "예약 생성 성공",
					content = @Content(
							mediaType = MediaType.APPLICATION_JSON_VALUE,
							schema = @Schema(implementation = ReservationResponse.class)
					)
			)
	)
	@PostMapping
	@ApiResponses({
			@ApiResponse(responseCode = "200", description = "동일 키와 입력으로 이미 생성됨: 본인 예약의 현재 상태"),
			@ApiResponse(
					responseCode = "404",
					description = "회원, 객실 또는 숙박일 재고를 찾을 수 없음",
					content = @Content(mediaType = MediaType.APPLICATION_JSON_VALUE, schema = @Schema(implementation = ErrorResponse.class))
			),
			@ApiResponse(
					responseCode = "409",
					description = "재고 충돌, 분산 락/재시도 한도, 동일 키의 다른 입력 또는 키 경합",
					content = @Content(mediaType = MediaType.APPLICATION_JSON_VALUE, schema = @Schema(implementation = ErrorResponse.class))
			),
			@ApiResponse(
					responseCode = "503",
					description = "Redis 분산 락 서비스 연결 실패",
					content = @Content(mediaType = MediaType.APPLICATION_JSON_VALUE, schema = @Schema(implementation = ErrorResponse.class))
			)
		})
	public ResponseEntity<ReservationResponse> create(
			@AuthenticationPrincipal MemberPrincipal principal,
			@Parameter(hidden = true) @RequestHeader HttpHeaders headers,
			@Valid @RequestBody CreateReservationRequest request
	) {
		var outcome = creationResults.submit(principal.memberId(), request, headers.get(ReservationCreationResults.KEY_HEADER));
		ReservationResponse response = outcome.reservation();
		return ResponseEntity
				.status(outcome.created() ? HttpStatus.CREATED : HttpStatus.OK)
				.location(URI.create("/api/v1/reservations/" + response.reservationId()))
				.cacheControl(CacheControl.noStore())
				.body(response);
	}

	@Operation(summary = "요청 키로 본인 예약 생성 결과 확인",
			description = "404는 진행 중이거나 결과가 없거나 만료된 경우입니다.",
			parameters = @Parameter(name = ReservationCreationResults.KEY_HEADER, in = ParameterIn.HEADER,
					required = true, description = "생성 POST에 사용한 UUID v4"))
	@GetMapping("/creation-result")
	public ResponseEntity<ReservationResponse> lookupCreation(
			@AuthenticationPrincipal MemberPrincipal principal, @Parameter(hidden = true) @RequestHeader HttpHeaders headers) {
		return ResponseEntity.ok().cacheControl(CacheControl.noStore())
				.body(creationResults.lookup(principal.memberId(), headers.get(ReservationCreationResults.KEY_HEADER)));
	}

	@Operation(summary = "본인 예약 단건 조회")
	@ApiResponses({
			@ApiResponse(
					responseCode = "403",
					description = "예약 소유자가 아님",
					content = @Content(mediaType = MediaType.APPLICATION_JSON_VALUE, schema = @Schema(implementation = ErrorResponse.class))
			),
			@ApiResponse(
					responseCode = "404",
					description = "예약을 찾을 수 없음",
					content = @Content(mediaType = MediaType.APPLICATION_JSON_VALUE, schema = @Schema(implementation = ErrorResponse.class))
			)
	})
	@GetMapping("/{reservationId}")
	public ResponseEntity<ReservationResponse> getById(
			@AuthenticationPrincipal MemberPrincipal principal,
			@PathVariable @Positive(message = "예약 ID는 양수여야 합니다.") Long reservationId
	) {
		return ResponseEntity.ok(reservationService.getById(principal.memberId(), reservationId));
	}

	@Operation(summary = "본인 예약 목록 조회")
	@GetMapping
	public ResponseEntity<PageResponse<ReservationResponse>> getAllByMember(
			@AuthenticationPrincipal MemberPrincipal principal,
			@Valid @ModelAttribute @ParameterObject ReservationSearchRequest request
	) {
		return ResponseEntity.ok(reservationService.getAllByMember(principal.memberId(), request));
	}

	@Operation(
			summary = "본인 예약 Cursor 목록 조회",
			description = "예약 ID 내림차순 Keyset Pagination입니다. 다음 조회에는 응답의 nextCursor를 전달합니다."
	)
	@GetMapping("/cursor")
	public ResponseEntity<CursorPageResponse<ReservationResponse>> getAllByMemberCursor(
			@AuthenticationPrincipal MemberPrincipal principal,
			@Valid @ModelAttribute @ParameterObject ReservationCursorSearchRequest request
	) {
		return ResponseEntity.ok(
				reservationService.getAllByMemberCursor(principal.memberId(), request)
		);
	}

	@Operation(
			summary = "본인 예약 일정 변경",
			description = "예약 인원은 유지하며 기존 기간 재고를 복구하고 신규 기간 재고를 검증·차감합니다."
	)
	@ApiResponses({
			@ApiResponse(
					responseCode = "403",
					description = "예약 소유자가 아님",
					content = @Content(mediaType = MediaType.APPLICATION_JSON_VALUE, schema = @Schema(implementation = ErrorResponse.class))
			),
			@ApiResponse(
					responseCode = "404",
					description = "예약 또는 숙박일 재고를 찾을 수 없음",
					content = @Content(mediaType = MediaType.APPLICATION_JSON_VALUE, schema = @Schema(implementation = ErrorResponse.class))
			),
			@ApiResponse(
					responseCode = "409",
					description = "재고 부족, 비활성 숙소·객실 또는 변경할 수 없는 상태",
					content = @Content(mediaType = MediaType.APPLICATION_JSON_VALUE, schema = @Schema(implementation = ErrorResponse.class))
			)
	})
	@PatchMapping("/{reservationId}")
	public ResponseEntity<ReservationResponse> updateSchedule(
			@AuthenticationPrincipal MemberPrincipal principal,
			@PathVariable @Positive(message = "예약 ID는 양수여야 합니다.") Long reservationId,
			@Valid @RequestBody UpdateReservationScheduleRequest request
	) {
		return ResponseEntity.ok(
				reservationService.updateSchedule(principal.memberId(), reservationId, request)
		);
	}

	@Operation(
			summary = "본인 예약 취소",
			description = "예약 숙소의 TimeZone 기준으로 체크인까지 남은 일수를 계산하고 재고를 복구합니다. 취소 시각은 UTC로 저장하며 실제 결제 취소나 환불은 수행하지 않습니다.",
			responses = @ApiResponse(
					responseCode = "200",
					description = "예약 취소와 예상 수수료 계산 성공",
					content = @Content(
							mediaType = MediaType.APPLICATION_JSON_VALUE,
							schema = @Schema(implementation = ReservationCancellationResponse.class)
					)
			)
	)
	@ApiResponses({
			@ApiResponse(
					responseCode = "403",
					description = "예약 소유자가 아님",
					content = @Content(mediaType = MediaType.APPLICATION_JSON_VALUE, schema = @Schema(implementation = ErrorResponse.class))
			),
			@ApiResponse(
					responseCode = "404",
					description = "예약 또는 기존 숙박일 재고를 찾을 수 없음",
					content = @Content(mediaType = MediaType.APPLICATION_JSON_VALUE, schema = @Schema(implementation = ErrorResponse.class))
			),
			@ApiResponse(
					responseCode = "409",
					description = "이미 취소됐거나 체크인 당일·이후인 예약",
					content = @Content(mediaType = MediaType.APPLICATION_JSON_VALUE, schema = @Schema(implementation = ErrorResponse.class))
			)
	})
	@PatchMapping("/{reservationId}/cancel")
	public ResponseEntity<ReservationCancellationResponse> cancel(
			@AuthenticationPrincipal MemberPrincipal principal,
			@PathVariable @Positive(message = "예약 ID는 양수여야 합니다.") Long reservationId
	) {
		return ResponseEntity.ok(reservationService.cancel(principal.memberId(), reservationId));
	}
}
