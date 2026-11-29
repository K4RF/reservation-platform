package junsik.reservation.service.reservation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static junsik.reservation.support.OperationalMeterTestConfiguration.count;

import java.time.LocalDate;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.orm.ObjectOptimisticLockingFailureException;

import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import junsik.reservation.dto.reservation.request.CreateReservationRequest;
import junsik.reservation.dto.reservation.request.RepresentativeGuestRequest;
import junsik.reservation.dto.reservation.response.ReservationResponse;
import junsik.reservation.entity.room.RoomInventory;
import junsik.reservation.enums.RoomInventoryErrorCode;
import junsik.reservation.global.exception.BusinessException;
import junsik.reservation.global.observability.OperationalMeters;

@ExtendWith(MockitoExtension.class)
class ReservationRetryServiceTest {

	private static final Long MEMBER_ID = 1L;
	private static final CreateReservationRequest REQUEST = new CreateReservationRequest(
			10L,
			1,
			LocalDate.of(2036, 2, 1),
			LocalDate.of(2036, 2, 2),
			new RepresentativeGuestRequest(
					"Retry Guest",
					"retry-guest@example.com",
					"010-1234-5678"
			)
	);

	@Mock
	private ReservationService reservationService;

	private ReservationRetryService reservationRetryService;
	private final SimpleMeterRegistry registry = new SimpleMeterRegistry();

	@BeforeEach
	void setUp() {
		reservationRetryService = new ReservationRetryService(reservationService, new OperationalMeters(registry));
	}

	@AfterEach
	void closeRegistry() {
		registry.close();
	}

	@Test
	void retriesOptimisticConflictAndReturnsSuccessfulResult() {
		ObjectOptimisticLockingFailureException conflict = optimisticConflict();
		ReservationResponse expected = mock(ReservationResponse.class);
		when(reservationService.create(MEMBER_ID, REQUEST))
				.thenThrow(conflict)
				.thenReturn(expected);

		ReservationResponse actual = reservationRetryService.create(MEMBER_ID, REQUEST);

		assertThat(actual).isSameAs(expected);
		verify(reservationService, times(2)).create(MEMBER_ID, REQUEST);
		assertThat(meter("transaction", "conflict")).isEqualTo(1);
		assertThat(meter("transaction", "returned")).isEqualTo(1);
		assertThat(meter("retry", "started")).isEqualTo(1);
		assertThat(meter("retry", "exhausted")).isZero();
	}

	@Test
	void stopsAfterThreeAttemptsAndPropagatesTheLastConflict() {
		ObjectOptimisticLockingFailureException conflict = optimisticConflict();
		when(reservationService.create(MEMBER_ID, REQUEST)).thenThrow(conflict);

		assertThatThrownBy(() -> reservationRetryService.create(MEMBER_ID, REQUEST))
				.isSameAs(conflict);
		verify(reservationService, times(ReservationRetryService.MAX_ATTEMPTS))
				.create(MEMBER_ID, REQUEST);
		assertThat(meter("transaction", "conflict")).isEqualTo(3);
		assertThat(meter("retry", "started")).isEqualTo(2);
		assertThat(meter("retry", "exhausted")).isEqualTo(1);
	}

	@Test
	void doesNotRetryNonOptimisticFailure() {
		BusinessException insufficient = new BusinessException(RoomInventoryErrorCode.INSUFFICIENT_QUANTITY);
		when(reservationService.create(MEMBER_ID, REQUEST)).thenThrow(insufficient);

		assertThatThrownBy(() -> reservationRetryService.create(MEMBER_ID, REQUEST))
				.isSameAs(insufficient);
		verify(reservationService).create(MEMBER_ID, REQUEST);
		assertThat(meter("transaction", "rejected")).isEqualTo(1);
		assertThat(meter("retry", "started")).isZero();
	}

	private double meter(String suffix, String outcome) {
		return count(registry, "reservation.creation." + suffix, "outcome", outcome);
	}

	private ObjectOptimisticLockingFailureException optimisticConflict() {
		return new ObjectOptimisticLockingFailureException(RoomInventory.class, 1L);
	}
}
