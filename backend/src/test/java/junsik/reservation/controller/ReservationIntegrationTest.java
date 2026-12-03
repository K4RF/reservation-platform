package junsik.reservation.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.containsInAnyOrder;
import static org.mockito.BDDMockito.given;
import static org.mockito.BDDMockito.then;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static junsik.reservation.support.AccommodationFixture.accommodation;
import static junsik.reservation.support.MemberFixture.member;
import static junsik.reservation.support.ReservationFixture.reservation;
import static junsik.reservation.support.ReservationFixture.freeCancellationQuote;
import static junsik.reservation.support.RoomFixture.room;

import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;

import jakarta.persistence.EntityManager;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.annotation.Transactional;

import junsik.reservation.entity.accommodation.Accommodation;
import junsik.reservation.entity.member.Member;
import junsik.reservation.entity.reservation.Reservation;
import junsik.reservation.entity.reservation.ReservationNight;
import junsik.reservation.entity.room.Room;
import junsik.reservation.entity.room.RoomDailyPrice;
import junsik.reservation.entity.room.RoomInventory;
import junsik.reservation.enums.MemberRole;
import junsik.reservation.enums.ReservationStatus;
import junsik.reservation.enums.RoomStatus;
import junsik.reservation.enums.AccommodationStatus;
import junsik.reservation.event.reservation.ReservationCancelledEvent;
import junsik.reservation.event.reservation.ReservationChangedEvent;
import junsik.reservation.event.reservation.ReservationCreatedEvent;
import junsik.reservation.event.reservation.ReservationEvent;
import junsik.reservation.event.reservation.ReservationEventPublisher;
import junsik.reservation.event.reservation.ReservationEventType;
import junsik.reservation.repository.AccommodationRepository;
import junsik.reservation.repository.MemberRepository;
import junsik.reservation.repository.ReservationRepository;
import junsik.reservation.repository.RoomDailyPriceRepository;
import junsik.reservation.repository.RoomInventoryRepository;
import junsik.reservation.repository.RoomRepository;
import junsik.reservation.security.JwtTokenProvider;
import junsik.reservation.service.reservation.ReservationDateProvider;

@SpringBootTest
@AutoConfigureMockMvc
@Transactional
class ReservationIntegrationTest {

	private static final String RESERVATIONS_URL = "/api/v1/reservations";
	private static final LocalDate CHECK_IN = LocalDate.of(2030, 1, 10);
	private static final LocalDate CHECK_OUT = LocalDate.of(2030, 1, 15);
	private static final BigDecimal NIGHTLY_PRICE = new BigDecimal("125000.00");
	private static final int GUEST_COUNT = 2;
	private static final LocalDate CANCELLATION_DATE = LocalDate.of(2030, 1, 1);
	private static final Instant CANCELLATION_INSTANT = Instant.parse("2030-01-01T03:00:00Z");

	@Autowired
	private MockMvc mockMvc;

	@Autowired
	private MemberRepository memberRepository;

	@Autowired
	private AccommodationRepository accommodationRepository;

	@Autowired
	private RoomRepository roomRepository;

	@Autowired
	private ReservationRepository reservationRepository;

	@Autowired
	private RoomInventoryRepository roomInventoryRepository;

	@Autowired
	private RoomDailyPriceRepository roomDailyPriceRepository;

	@Autowired
	private JdbcTemplate jdbcTemplate;

	@Autowired
	private EntityManager entityManager;

	@Autowired
	private JwtTokenProvider jwtTokenProvider;

	@MockitoBean
	private ReservationDateProvider reservationDateProvider;

	@MockitoBean
	private ReservationEventPublisher reservationEventPublisher;

	@BeforeEach
	void setUpCancellationDate() {
		given(reservationDateProvider.today(org.mockito.ArgumentMatchers.any(java.time.ZoneId.class)))
				.willReturn(CANCELLATION_DATE);
		given(reservationDateProvider.now()).willReturn(CANCELLATION_INSTANT);
	}

	@Test
	void createsConfirmedReservationForAuthenticatedMember() throws Exception {
		Member member = saveMember("member@example.com");
		Room room = saveRoom();
		ensureInventories(room, CHECK_IN, CHECK_OUT);

		mockMvc.perform(post(RESERVATIONS_URL)
					.header("Authorization", bearerToken(member.getId()))
					.contentType(MediaType.APPLICATION_JSON)
					.content(createRequest(room.getId(), CHECK_IN, CHECK_OUT)))
				.andExpect(status().isCreated())
				.andExpect(header().string(
						"Location",
						org.hamcrest.Matchers.matchesPattern("/api/v1/reservations/\\d+")
				))
				.andExpect(jsonPath("$.reservationId").isNumber())
				.andExpect(jsonPath("$.reservationNumber").value(
						org.hamcrest.Matchers.matchesPattern("RSV-20300101-[A-F0-9]{16}")
				))
				.andExpect(jsonPath("$.memberId").value(member.getId()))
				.andExpect(jsonPath("$.roomId").value(room.getId()))
				.andExpect(jsonPath("$.guestCount").value(GUEST_COUNT))
				.andExpect(jsonPath("$.representativeGuest.name").value("Test Guest"))
				.andExpect(jsonPath("$.representativeGuest.email").value("guest@example.com"))
				.andExpect(jsonPath("$.representativeGuest.phone").value("010-1234-5678"))
				.andExpect(jsonPath("$.checkInDate").value("2030-01-10"))
				.andExpect(jsonPath("$.checkOutDate").value("2030-01-15"))
				.andExpect(jsonPath("$.nightlyPriceSnapshot").value(125000.00))
				.andExpect(jsonPath("$.stayNights").value(5))
				.andExpect(jsonPath("$.totalAmount").value(625000.00))
				.andExpect(jsonPath("$.nights.length()").value(5))
				.andExpect(jsonPath("$.nights[0].stayDate").value("2030-01-10"))
				.andExpect(jsonPath("$.nights[0].priceSnapshot").value(125000.00))
				.andExpect(jsonPath("$.cancelledAt").doesNotExist())
				.andExpect(jsonPath("$.cancellationFeeAmount").doesNotExist())
				.andExpect(jsonPath("$.refundAmount").doesNotExist())
				.andExpect(jsonPath("$.status").value("CONFIRMED"));

		Reservation reservation = reservationRepository.findAll().getFirst();
		assertThat(reservation.getMember().getId()).isEqualTo(member.getId());
		assertThat(reservation.getRoom().getId()).isEqualTo(room.getId());
		assertThat(reservation.getGuestCount()).isEqualTo(GUEST_COUNT);
		assertThat(reservation.getReservationNumber()).matches("RSV-20300101-[A-F0-9]{16}");
		assertThat(reservation.getRepresentativeGuest().getName()).isEqualTo("Test Guest");
		assertThat(reservation.getNightlyPriceSnapshot()).isEqualByComparingTo("125000.00");
		assertThat(reservation.getStayNights()).isEqualTo(5);
		assertThat(reservation.getTotalAmount()).isEqualByComparingTo("625000.00");
		assertThat(reservation.getNights())
				.extracting(ReservationNight::getStayDate)
				.containsExactly(
						CHECK_IN,
						CHECK_IN.plusDays(1),
						CHECK_IN.plusDays(2),
						CHECK_IN.plusDays(3),
						CHECK_IN.plusDays(4)
				);
		assertThat(reservation.getStatus()).isEqualTo(ReservationStatus.CONFIRMED);
		assertThat(inventories(room, CHECK_IN, CHECK_OUT))
				.extracting(RoomInventory::getReservedQuantity)
				.containsOnly(1);
		assertThat(roomInventoryRepository.findByRoomIdAndInventoryDate(room.getId(), CHECK_OUT))
				.isEmpty();

		ReservationCreatedEvent event = publishedEvent(ReservationCreatedEvent.class);
		assertThat(event.metadata().eventType()).isEqualTo(ReservationEventType.RESERVATION_CREATED);
		assertThat(event.metadata().aggregateId()).isEqualTo(reservation.getId());
		assertThat(event.metadata().occurredAt()).isEqualTo(CANCELLATION_INSTANT);
		assertThat(event.payload().memberId()).isEqualTo(member.getId());
		assertThat(event.payload().roomId()).isEqualTo(room.getId());
		assertThat(event.payload().checkInDate()).isEqualTo(CHECK_IN);
		assertThat(event.payload().checkOutDate()).isEqualTo(CHECK_OUT);
		assertThat(event.payload().totalAmount()).isEqualByComparingTo("625000.00");
	}

	@Test
	void createsReservationWhenGuestCountMatchesRoomCapacity() throws Exception {
		Member member = saveMember("member@example.com");
		Room room = saveRoom(4);

		performCreate(member.getId(), room.getId(), 4, CHECK_IN, CHECK_OUT)
				.andExpect(status().isCreated())
				.andExpect(jsonPath("$.guestCount").value(4));

		assertThat(reservationRepository.findAll().getFirst().getGuestCount()).isEqualTo(4);
	}

	@Test
	void rejectsReservationWhenGuestCountExceedsRoomCapacity() throws Exception {
		Member member = saveMember("member@example.com");
		Room room = saveRoom(4);

		performCreate(member.getId(), room.getId(), 5, CHECK_IN, CHECK_OUT)
				.andExpect(status().isBadRequest())
				.andExpect(jsonPath("$.code").value("RESERVATION_008"))
				.andExpect(jsonPath("$.message").value("예약 인원이 객실 최대 수용 인원을 초과했습니다."));

		assertThat(reservationRepository.count()).isZero();
	}

	@Test
	void rejectsNonPositiveReservationGuestCount() throws Exception {
		Member member = saveMember("member@example.com");
		Room room = saveRoom(4);

		performCreate(member.getId(), room.getId(), 0, CHECK_IN, CHECK_OUT)
				.andExpect(status().isBadRequest())
				.andExpect(jsonPath("$.code").value("COMMON_001"))
				.andExpect(jsonPath("$.errors[0].field").value("guestCount"));

		assertThat(reservationRepository.count()).isZero();
	}

	@Test
	void calculatesOneNightReservationAmount() throws Exception {
		Member member = saveMember("member@example.com");
		Room room = saveRoom();

		performCreate(member.getId(), room.getId(), CHECK_IN, CHECK_IN.plusDays(1))
				.andExpect(status().isCreated())
				.andExpect(jsonPath("$.nightlyPriceSnapshot").value(125000.00))
				.andExpect(jsonPath("$.stayNights").value(1))
				.andExpect(jsonPath("$.totalAmount").value(125000.00));
	}

	@Test
	void sumsDifferentDailyPricesAndFallsBackToRoomPrice() throws Exception {
		Member member = saveMember("member@example.com");
		Room room = saveRoom();
		saveDailyPrice(room, CHECK_IN, "150000.00");
		saveDailyPrice(room, CHECK_IN.plusDays(2), "175000.00");
		saveDailyPrice(room, CHECK_OUT, "999999.00");

		performCreate(member.getId(), room.getId(), CHECK_IN, CHECK_OUT)
				.andExpect(status().isCreated())
				.andExpect(jsonPath("$.nightlyPriceSnapshot").value(150000.00))
				.andExpect(jsonPath("$.stayNights").value(5))
				.andExpect(jsonPath("$.totalAmount").value(700000.00))
				.andExpect(jsonPath("$.nights[*].priceSnapshot").value(
						org.hamcrest.Matchers.contains(
								150000.00,
								125000.00,
								175000.00,
								125000.00,
								125000.00
						)
				));
	}

	@Test
	void keepsReservationPriceSnapshotWhenRoomPriceChanges() {
		Member member = saveMember("member@example.com");
		Room room = saveRoom();
		Reservation reservation = saveReservation(member, room, CHECK_IN, CHECK_OUT);

		jdbcTemplate.update(
				"update rooms set nightly_price = ? where id = ?",
				new BigDecimal("200000.00"),
				room.getId()
		);
		entityManager.clear();

		Reservation reloaded = reservationRepository.findById(reservation.getId()).orElseThrow();
		assertThat(reloaded.getRoom().getNightlyPrice()).isEqualByComparingTo("200000.00");
		assertThat(reloaded.getNightlyPriceSnapshot()).isEqualByComparingTo("125000.00");
		assertThat(reloaded.getStayNights()).isEqualTo(5);
		assertThat(reloaded.getTotalAmount()).isEqualByComparingTo("625000.00");
	}

	@Test
	void keepsReservationAmountWhenDailyPricesChangeAfterCreation() throws Exception {
		Member member = saveMember("member@example.com");
		Room room = saveRoom();
		RoomDailyPrice firstNight = saveDailyPrice(room, CHECK_IN, "150000.00");

		performCreate(member.getId(), room.getId(), CHECK_IN, CHECK_IN.plusDays(2))
				.andExpect(status().isCreated())
				.andExpect(jsonPath("$.nightlyPriceSnapshot").value(150000.00))
				.andExpect(jsonPath("$.totalAmount").value(275000.00));
		Reservation reservation = reservationRepository.findAll().getFirst();

		firstNight.changeNightlyPrice(new BigDecimal("300000.00"));
		room.update(room.getName(), room.getCapacity(), new BigDecimal("250000.00"));
		roomDailyPriceRepository.flush();
		roomRepository.flush();
		entityManager.clear();

		Reservation reloaded = reservationRepository.findById(reservation.getId()).orElseThrow();
		assertThat(reloaded.getNightlyPriceSnapshot()).isEqualByComparingTo("150000.00");
		assertThat(reloaded.getTotalAmount()).isEqualByComparingTo("275000.00");
		assertThat(reloaded.getNights())
				.extracting(ReservationNight::getPriceSnapshot)
				.containsExactly(new BigDecimal("150000.00"), new BigDecimal("125000.00"));
	}

	@Test
	void updatesOwnConfirmedReservationScheduleWithCurrentDailyPricePolicy() throws Exception {
		Member member = saveMember("member@example.com");
		Room room = saveRoom();
		Reservation reservation = saveReservation(member, room, CHECK_IN, CHECK_OUT);
		jdbcTemplate.update(
				"update rooms set nightly_price = ? where id = ?",
				new BigDecimal("200000.00"),
				room.getId()
		);
		entityManager.clear();
		Room reloadedRoom = roomRepository.findById(room.getId()).orElseThrow();
		saveDailyPrice(reloadedRoom, LocalDate.of(2030, 2, 10), "210000.00");
		saveDailyPrice(reloadedRoom, LocalDate.of(2030, 2, 12), "230000.00");

		performUpdate(
				member.getId(),
				reservation.getId(),
				LocalDate.of(2030, 2, 10),
				LocalDate.of(2030, 2, 13)
		)
				.andExpect(status().isOk())
				.andExpect(jsonPath("$.reservationId").value(reservation.getId()))
				.andExpect(jsonPath("$.checkInDate").value("2030-02-10"))
				.andExpect(jsonPath("$.checkOutDate").value("2030-02-13"))
				.andExpect(jsonPath("$.nightlyPriceSnapshot").value(210000.00))
				.andExpect(jsonPath("$.stayNights").value(3))
				.andExpect(jsonPath("$.totalAmount").value(640000.00))
				.andExpect(jsonPath("$.nights[*].stayDate").value(
						org.hamcrest.Matchers.contains("2030-02-10", "2030-02-11", "2030-02-12")
				))
				.andExpect(jsonPath("$.nights[*].priceSnapshot").value(
						org.hamcrest.Matchers.contains(210000.00, 200000.00, 230000.00)
				))
				.andExpect(jsonPath("$.status").value("CONFIRMED"));

		reservationRepository.flush();
		entityManager.clear();
		Reservation reloaded = reservationRepository.findById(reservation.getId()).orElseThrow();
		assertThat(reloaded.getCheckInDate()).isEqualTo(LocalDate.of(2030, 2, 10));
		assertThat(reloaded.getCheckOutDate()).isEqualTo(LocalDate.of(2030, 2, 13));
		assertThat(reloaded.getNightlyPriceSnapshot()).isEqualByComparingTo("210000.00");
		assertThat(reloaded.getTotalAmount()).isEqualByComparingTo("640000.00");
		assertThat(reloaded.getNights())
				.extracting(ReservationNight::getStayDate)
				.containsExactly(
						LocalDate.of(2030, 2, 10),
						LocalDate.of(2030, 2, 11),
						LocalDate.of(2030, 2, 12)
				);
		assertThat(reloaded.getNights())
				.extracting(ReservationNight::getPriceSnapshot)
				.containsExactly(
						new BigDecimal("210000.00"),
						new BigDecimal("200000.00"),
						new BigDecimal("230000.00")
				);
		assertThat(inventories(room, CHECK_IN, CHECK_OUT))
				.extracting(RoomInventory::getReservedQuantity)
				.containsOnly(0);
		assertThat(inventories(room, LocalDate.of(2030, 2, 10), LocalDate.of(2030, 2, 13)))
				.extracting(RoomInventory::getReservedQuantity)
				.containsOnly(1);

		ReservationChangedEvent event = publishedEvent(ReservationChangedEvent.class);
		assertThat(event.metadata().eventType()).isEqualTo(ReservationEventType.RESERVATION_CHANGED);
		assertThat(event.metadata().aggregateId()).isEqualTo(reservation.getId());
		assertThat(event.payload().previousCheckInDate()).isEqualTo(CHECK_IN);
		assertThat(event.payload().previousCheckOutDate()).isEqualTo(CHECK_OUT);
		assertThat(event.payload().checkInDate()).isEqualTo(LocalDate.of(2030, 2, 10));
		assertThat(event.payload().checkOutDate()).isEqualTo(LocalDate.of(2030, 2, 13));
		assertThat(event.payload().totalAmount()).isEqualByComparingTo("640000.00");
	}

	@Test
	void revalidatesStoredGuestCountWhenReservationScheduleChanges() throws Exception {
		Member member = saveMember("member@example.com");
		Room room = saveRoom(4);
		Reservation reservation = saveReservation(member, room, 4, CHECK_IN, CHECK_OUT);
		room.update(room.getName(), 3, room.getNightlyPrice());
		roomRepository.flush();

		performUpdate(
				member.getId(),
				reservation.getId(),
				LocalDate.of(2030, 2, 10),
				LocalDate.of(2030, 2, 13)
		)
				.andExpect(status().isBadRequest())
				.andExpect(jsonPath("$.code").value("RESERVATION_008"));

		assertThat(reservation.getCheckInDate()).isEqualTo(CHECK_IN);
		assertThat(reservation.getCheckOutDate()).isEqualTo(CHECK_OUT);
	}

	@Test
	void excludesCurrentReservationFromScheduleOverlapCheck() throws Exception {
		Member member = saveMember("member@example.com");
		Reservation reservation = saveReservation(member, saveRoom(), CHECK_IN, CHECK_OUT);

		performUpdate(member.getId(), reservation.getId(), CHECK_IN, CHECK_OUT)
				.andExpect(status().isOk())
				.andExpect(jsonPath("$.checkInDate").value("2030-01-10"))
				.andExpect(jsonPath("$.checkOutDate").value("2030-01-15"));
	}

	@Test
	void rejectsScheduleUpdateWhenNewPeriodInventoryIsInsufficient() throws Exception {
		Member member = saveMember("member@example.com");
		Member otherMember = saveMember("other@example.com");
		Room room = saveRoom();
		Reservation reservation = saveReservation(member, room, CHECK_IN, CHECK_OUT);
		saveReservation(
				otherMember,
				room,
				LocalDate.of(2030, 2, 10),
				LocalDate.of(2030, 2, 15)
		);
		roomInventoryRepository
				.findAllByRoomIdAndInventoryDateGreaterThanEqualAndInventoryDateLessThanOrderByInventoryDateAsc(
						room.getId(),
						LocalDate.of(2030, 2, 12),
						LocalDate.of(2030, 2, 15)
				)
				.forEach(inventory -> inventory.changeTotalQuantity(inventory.getReservedQuantity()));

		performUpdate(
				member.getId(),
				reservation.getId(),
				LocalDate.of(2030, 2, 12),
				LocalDate.of(2030, 2, 17)
		)
				.andExpect(status().isConflict())
				.andExpect(jsonPath("$.code").value("INVENTORY_005"));

		assertThat(reservation.getCheckInDate()).isEqualTo(CHECK_IN);
		assertThat(reservation.getCheckOutDate()).isEqualTo(CHECK_OUT);
	}

	@Test
	void rejectsOtherMembersReservationScheduleUpdate() throws Exception {
		Member owner = saveMember("owner@example.com");
		Member otherMember = saveMember("other@example.com");
		Reservation reservation = saveReservation(owner, saveRoom(), CHECK_IN, CHECK_OUT);

		performUpdate(otherMember.getId(), reservation.getId(), CHECK_IN.plusDays(1), CHECK_OUT.plusDays(1))
				.andExpect(status().isForbidden())
				.andExpect(jsonPath("$.code").value("RESERVATION_004"));
	}

	@Test
	void rejectsCancelledReservationScheduleUpdate() throws Exception {
		Member member = saveMember("member@example.com");
		Reservation reservation = saveReservation(member, saveRoom(), CHECK_IN, CHECK_OUT);
		reservation.cancel(freeCancellationQuote(reservation));
		reservationRepository.flush();

		performUpdate(member.getId(), reservation.getId(), CHECK_IN.plusDays(1), CHECK_OUT.plusDays(1))
				.andExpect(status().isConflict())
				.andExpect(jsonPath("$.code").value("RESERVATION_006"))
				.andExpect(jsonPath("$.message").value("취소된 예약은 일정을 변경할 수 없습니다."));
	}

	@Test
	void rejectsInvalidReservationScheduleUpdatePeriod() throws Exception {
		Member member = saveMember("member@example.com");
		Reservation reservation = saveReservation(member, saveRoom(), CHECK_IN, CHECK_OUT);

		performUpdate(member.getId(), reservation.getId(), CHECK_IN, CHECK_IN)
				.andExpect(status().isBadRequest())
				.andExpect(jsonPath("$.code").value("RESERVATION_001"));

		performUpdate(member.getId(), reservation.getId(), CHECK_OUT, CHECK_IN)
				.andExpect(status().isBadRequest())
				.andExpect(jsonPath("$.code").value("RESERVATION_001"));
	}

	@Test
	void rejectsMissingReservationScheduleUpdateFields() throws Exception {
		Member member = saveMember("member@example.com");
		Reservation reservation = saveReservation(member, saveRoom(), CHECK_IN, CHECK_OUT);

		mockMvc.perform(patch(RESERVATIONS_URL + "/{reservationId}", reservation.getId())
					.header("Authorization", bearerToken(member.getId()))
					.contentType(MediaType.APPLICATION_JSON)
					.content("""
							{
							  "checkInDate": null,
							  "checkOutDate": null
							}
							"""))
				.andExpect(status().isBadRequest())
				.andExpect(jsonPath("$.code").value("COMMON_001"))
				.andExpect(jsonPath("$.errors[*].field", containsInAnyOrder(
						"checkInDate",
						"checkOutDate"
				)));
	}

	@Test
	void rejectsUnknownReservationScheduleUpdate() throws Exception {
		Member member = saveMember("member@example.com");

		performUpdate(member.getId(), 999999L, CHECK_IN, CHECK_OUT)
				.andExpect(status().isNotFound())
				.andExpect(jsonPath("$.code").value("RESERVATION_003"));
	}

	@Test
	void rejectsReservationCreationWithoutAuthentication() throws Exception {
		Room room = saveRoom();

		mockMvc.perform(post(RESERVATIONS_URL)
					.contentType(MediaType.APPLICATION_JSON)
					.content(createRequest(room.getId(), CHECK_IN, CHECK_OUT)))
				.andExpect(status().isUnauthorized())
				.andExpect(jsonPath("$.code").value("AUTH_001"));

		assertThat(reservationRepository.count()).isZero();
	}

	@Test
	void rejectsReservationCreationForInactiveRoom() throws Exception {
		Member member = saveMember("member@example.com");
		Room room = saveRoom();
		room.changeStatus(RoomStatus.INACTIVE);
		roomRepository.flush();

		performCreate(member.getId(), room.getId(), CHECK_IN, CHECK_OUT)
				.andExpect(status().isConflict())
				.andExpect(jsonPath("$.code").value("ROOM_004"));

		assertThat(reservationRepository.count()).isZero();
	}

	@Test
	void rejectsReservationCreationForInactiveAccommodation() throws Exception {
		Member member = saveMember("member@example.com");
		Room room = saveRoom();
		room.getAccommodation().changeStatus(AccommodationStatus.INACTIVE);
		accommodationRepository.flush();

		performCreate(member.getId(), room.getId(), CHECK_IN, CHECK_OUT)
				.andExpect(status().isConflict())
				.andExpect(jsonPath("$.code").value("ACCOMMODATION_002"));

		assertThat(reservationRepository.count()).isZero();
	}

	@Test
	void keepsExistingReservationAfterRoomAndAccommodationDeactivation() throws Exception {
		Member member = saveMember("member@example.com");
		Room room = saveRoom();
		Reservation reservation = saveReservation(member, room, CHECK_IN, CHECK_OUT);

		room.changeStatus(RoomStatus.INACTIVE);
		room.getAccommodation().changeStatus(AccommodationStatus.INACTIVE);
		roomRepository.flush();
		accommodationRepository.flush();

		mockMvc.perform(get(RESERVATIONS_URL + "/{reservationId}", reservation.getId())
					.header("Authorization", bearerToken(member.getId())))
				.andExpect(status().isOk())
				.andExpect(jsonPath("$.reservationId").value(reservation.getId()))
				.andExpect(jsonPath("$.status").value("CONFIRMED"));

		assertThat(reservationRepository.count()).isOne();
	}

	@Test
	void rejectsMissingReservationFields() throws Exception {
		Member member = saveMember("member@example.com");

		mockMvc.perform(post(RESERVATIONS_URL)
					.header("Authorization", bearerToken(member.getId()))
					.contentType(MediaType.APPLICATION_JSON)
					.content("""
							{
							  "roomId": null,
							  "guestCount": null,
							  "checkInDate": null,
							  "checkOutDate": null,
							  "representativeGuest": null
							}
							"""))
				.andExpect(status().isBadRequest())
				.andExpect(jsonPath("$.code").value("COMMON_001"))
				.andExpect(jsonPath("$.errors[*].field", containsInAnyOrder(
						"roomId",
						"guestCount",
						"checkInDate",
						"checkOutDate",
						"representativeGuest"
				)));

		assertThat(reservationRepository.count()).isZero();
	}

	@Test
	void rejectsInvalidRepresentativeGuestInformation() throws Exception {
		Member member = saveMember("member@example.com");
		Room room = saveRoom();

		mockMvc.perform(post(RESERVATIONS_URL)
					.header("Authorization", bearerToken(member.getId()))
					.contentType(MediaType.APPLICATION_JSON)
					.content("""
							{
							  "roomId": %d,
							  "guestCount": 2,
							  "checkInDate": "2030-01-10",
							  "checkOutDate": "2030-01-15",
							  "representativeGuest": {
							    "name": " ",
							    "email": "invalid-email",
							    "phone": "phone#"
							  }
							}
							""".formatted(room.getId())))
				.andExpect(status().isBadRequest())
				.andExpect(jsonPath("$.code").value("COMMON_001"))
				.andExpect(jsonPath("$.errors[*].field", containsInAnyOrder(
						"representativeGuest.name",
						"representativeGuest.email",
						"representativeGuest.phone"
				)));
	}

	@Test
	void rejectsSameOrReversedReservationPeriod() throws Exception {
		Member member = saveMember("member@example.com");
		Room room = saveRoom();

		performCreate(member.getId(), room.getId(), CHECK_IN, CHECK_IN)
				.andExpect(status().isBadRequest())
				.andExpect(jsonPath("$.code").value("RESERVATION_001"));

		performCreate(member.getId(), room.getId(), CHECK_OUT, CHECK_IN)
				.andExpect(status().isBadRequest())
				.andExpect(jsonPath("$.code").value("RESERVATION_001"));

		assertThat(reservationRepository.count()).isZero();
	}

	@Test
	void rejectsReservationForUnknownRoom() throws Exception {
		Member member = saveMember("member@example.com");

		performCreate(member.getId(), 999999L, CHECK_IN, CHECK_OUT)
				.andExpect(status().isNotFound())
				.andExpect(jsonPath("$.code").value("ROOM_001"))
				.andExpect(jsonPath("$.path").value(RESERVATIONS_URL));
	}

	@Test
	void rejectsReservationForUnknownAuthenticatedMember() throws Exception {
		Room room = saveRoom();

		performCreate(999999L, room.getId(), CHECK_IN, CHECK_OUT)
				.andExpect(status().isNotFound())
				.andExpect(jsonPath("$.code").value("MEMBER_002"))
				.andExpect(jsonPath("$.path").value(RESERVATIONS_URL));
	}

	@Test
	void rejectsReservationWhenExistingReservationConsumesAllInventory() throws Exception {
		Member firstMember = saveMember("first@example.com");
		Member secondMember = saveMember("second@example.com");
		Room room = saveRoom();
		saveReservation(firstMember, room, CHECK_IN, CHECK_OUT);
		roomInventoryRepository
				.findAllByRoomIdAndInventoryDateGreaterThanEqualAndInventoryDateLessThanOrderByInventoryDateAsc(
						room.getId(),
						CHECK_IN,
						CHECK_OUT
				)
				.forEach(inventory -> inventory.changeTotalQuantity(inventory.getReservedQuantity()));

		performCreate(secondMember.getId(), room.getId(), CHECK_IN.plusDays(2), CHECK_OUT.plusDays(2))
				.andExpect(status().isConflict())
				.andExpect(jsonPath("$.status").value(409))
				.andExpect(jsonPath("$.code").value("INVENTORY_005"))
				.andExpect(jsonPath("$.message").value("예약 가능한 객실 재고가 부족합니다."));

		assertThat(reservationRepository.count()).isOne();
	}

	@Test
	void adjustsOnlyChangedInventoryDatesWhenSchedulePartiallyOverlaps() throws Exception {
		Member member = saveMember("member@example.com");
		Room room = saveRoom();
		Reservation reservation = saveReservation(member, room, CHECK_IN, CHECK_OUT);
		LocalDate changedCheckIn = CHECK_IN.plusDays(2);
		LocalDate changedCheckOut = CHECK_OUT.plusDays(2);

		performUpdate(member.getId(), reservation.getId(), changedCheckIn, changedCheckOut)
				.andExpect(status().isOk())
				.andExpect(jsonPath("$.checkInDate").value(changedCheckIn.toString()))
				.andExpect(jsonPath("$.checkOutDate").value(changedCheckOut.toString()));

		assertThat(inventories(room, CHECK_IN, changedCheckIn))
				.extracting(RoomInventory::getReservedQuantity)
				.containsOnly(0);
		assertThat(inventories(room, changedCheckIn, CHECK_OUT))
				.extracting(RoomInventory::getReservedQuantity)
				.containsOnly(1);
		assertThat(inventories(room, CHECK_OUT, changedCheckOut))
				.extracting(RoomInventory::getReservedQuantity)
				.containsOnly(1);
	}

	@Test
	void rejectsReservationWhenAnyStayDateInventoryIsMissing() throws Exception {
		Member member = saveMember("member@example.com");
		Room room = saveRoom();
		ensureInventories(room, CHECK_IN, CHECK_OUT.minusDays(1));

		mockMvc.perform(post(RESERVATIONS_URL)
					.header("Authorization", bearerToken(member.getId()))
					.contentType(MediaType.APPLICATION_JSON)
					.content(createRequest(room.getId(), CHECK_IN, CHECK_OUT)))
				.andExpect(status().isNotFound())
				.andExpect(jsonPath("$.code").value("INVENTORY_001"));

		assertThat(reservationRepository.count()).isZero();
		assertThat(inventories(room, CHECK_IN, CHECK_OUT.minusDays(1)))
				.extracting(RoomInventory::getReservedQuantity)
				.containsOnly(0);
	}

	@Test
	void allowsReservationStartingOnExistingCheckoutDate() throws Exception {
		Member firstMember = saveMember("first@example.com");
		Member secondMember = saveMember("second@example.com");
		Room room = saveRoom();
		saveReservation(firstMember, room, CHECK_IN, CHECK_OUT);

		performCreate(secondMember.getId(), room.getId(), CHECK_OUT, CHECK_OUT.plusDays(3))
				.andExpect(status().isCreated())
				.andExpect(jsonPath("$.checkInDate").value("2030-01-15"))
				.andExpect(jsonPath("$.checkOutDate").value("2030-01-18"));

		assertThat(reservationRepository.count()).isEqualTo(2);
	}

	@Test
	void getsOwnReservationById() throws Exception {
		Member member = saveMember("member@example.com");
		Room room = saveRoom();
		Reservation reservation = saveReservation(member, room, CHECK_IN, CHECK_OUT);

		mockMvc.perform(get(RESERVATIONS_URL + "/{reservationId}", reservation.getId())
					.header("Authorization", bearerToken(member.getId())))
				.andExpect(status().isOk())
				.andExpect(jsonPath("$.reservationId").value(reservation.getId()))
				.andExpect(jsonPath("$.memberId").value(member.getId()))
				.andExpect(jsonPath("$.roomId").value(room.getId()))
				.andExpect(jsonPath("$.checkInDate").value("2030-01-10"))
				.andExpect(jsonPath("$.checkOutDate").value("2030-01-15"))
				.andExpect(jsonPath("$.status").value("CONFIRMED"));
	}

	@Test
	void getsOnlyOwnReservationsWithPagination() throws Exception {
		Member member = saveMember("member@example.com");
		Member otherMember = saveMember("other@example.com");
		Room room = saveRoom();
		Reservation first = saveReservation(member, room, CHECK_IN, CHECK_OUT);
		Reservation second = saveReservation(member, room, CHECK_OUT, CHECK_OUT.plusDays(2));
		Reservation third = saveReservation(member, room, CHECK_OUT.plusDays(2), CHECK_OUT.plusDays(4));
		saveReservation(otherMember, room, CHECK_OUT.plusDays(4), CHECK_OUT.plusDays(6));

		mockMvc.perform(get(RESERVATIONS_URL)
					.header("Authorization", bearerToken(member.getId()))
					.param("page", "0")
					.param("size", "2"))
				.andExpect(status().isOk())
				.andExpect(jsonPath("$.content.length()").value(2))
				.andExpect(jsonPath("$.content[0].reservationId").value(first.getId()))
				.andExpect(jsonPath("$.content[1].reservationId").value(second.getId()))
				.andExpect(jsonPath("$.page").value(0))
				.andExpect(jsonPath("$.size").value(2))
				.andExpect(jsonPath("$.totalElements").value(3))
				.andExpect(jsonPath("$.totalPages").value(2))
				.andExpect(jsonPath("$.first").value(true))
				.andExpect(jsonPath("$.last").value(false));

		mockMvc.perform(get(RESERVATIONS_URL)
					.header("Authorization", bearerToken(member.getId()))
					.param("page", "1")
					.param("size", "2"))
				.andExpect(status().isOk())
				.andExpect(jsonPath("$.content.length()").value(1))
				.andExpect(jsonPath("$.content[0].reservationId").value(third.getId()))
				.andExpect(jsonPath("$.last").value(true));
	}

	@Test
	void getsOwnReservationsWithStableDescendingCursor() throws Exception {
		Member member = saveMember("member@example.com");
		Member otherMember = saveMember("other@example.com");
		Room room = saveRoom();
		Reservation first = saveReservation(member, room, CHECK_IN, CHECK_OUT);
		Reservation second = saveReservation(member, room, CHECK_OUT, CHECK_OUT.plusDays(2));
		Reservation third = saveReservation(member, room, CHECK_OUT.plusDays(2), CHECK_OUT.plusDays(4));
		saveReservation(otherMember, room, CHECK_OUT.plusDays(4), CHECK_OUT.plusDays(6));

		mockMvc.perform(get(RESERVATIONS_URL + "/cursor")
					.header("Authorization", bearerToken(member.getId()))
					.param("size", "2"))
				.andExpect(status().isOk())
				.andExpect(jsonPath("$.content.length()").value(2))
				.andExpect(jsonPath("$.content[0].reservationId").value(third.getId()))
				.andExpect(jsonPath("$.content[1].reservationId").value(second.getId()))
				.andExpect(jsonPath("$.size").value(2))
				.andExpect(jsonPath("$.nextCursor").value(second.getId()))
				.andExpect(jsonPath("$.hasNext").value(true))
				.andExpect(jsonPath("$.totalElements").doesNotExist());

		mockMvc.perform(get(RESERVATIONS_URL + "/cursor")
					.header("Authorization", bearerToken(member.getId()))
					.param("cursor", second.getId().toString())
					.param("size", "2"))
				.andExpect(status().isOk())
				.andExpect(jsonPath("$.content.length()").value(1))
				.andExpect(jsonPath("$.content[0].reservationId").value(first.getId()))
				.andExpect(jsonPath("$.nextCursor").doesNotExist())
				.andExpect(jsonPath("$.hasNext").value(false));
	}

	@Test
	void appliesReservationFiltersAndValidationToCursorPagination() throws Exception {
		Member member = saveMember("member@example.com");
		Room room = saveRoom();
		saveReservation(member, room, LocalDate.of(2030, 1, 1), LocalDate.of(2030, 1, 3));
		Reservation cancelled = saveReservation(
				member,
				room,
				LocalDate.of(2030, 1, 5),
				LocalDate.of(2030, 1, 10)
		);
		cancelled.cancel(freeCancellationQuote(cancelled));
		reservationRepository.flush();

		mockMvc.perform(get(RESERVATIONS_URL + "/cursor")
					.header("Authorization", bearerToken(member.getId()))
					.param("status", "CANCELLED")
					.param("checkInFrom", "2030-01-05")
					.param("checkInTo", "2030-01-05")
					.param("checkOutFrom", "2030-01-10")
					.param("checkOutTo", "2030-01-10"))
				.andExpect(status().isOk())
				.andExpect(jsonPath("$.content.length()").value(1))
				.andExpect(jsonPath("$.content[0].reservationId").value(cancelled.getId()))
				.andExpect(jsonPath("$.content[0].status").value("CANCELLED"));

		mockMvc.perform(get(RESERVATIONS_URL + "/cursor")
					.header("Authorization", bearerToken(member.getId()))
					.param("cursor", "0"))
				.andExpect(status().isBadRequest())
				.andExpect(jsonPath("$.code").value("COMMON_001"));

		mockMvc.perform(get(RESERVATIONS_URL + "/cursor")
					.header("Authorization", bearerToken(member.getId()))
					.param("checkInFrom", "2030-01-11")
					.param("checkInTo", "2030-01-10"))
				.andExpect(status().isBadRequest())
				.andExpect(jsonPath("$.code").value("RESERVATION_007"));
	}

	@Test
	void filtersOwnReservationsByStatus() throws Exception {
		Member member = saveMember("member@example.com");
		Member otherMember = saveMember("other@example.com");
		Room room = saveRoom();
		Reservation confirmed = saveReservation(member, room, CHECK_IN, CHECK_OUT);
		Reservation cancelled = saveReservation(member, room, CHECK_OUT, CHECK_OUT.plusDays(2));
		cancelled.cancel(freeCancellationQuote(cancelled));
		Reservation otherCancelled = saveReservation(
				otherMember,
				room,
				CHECK_OUT.plusDays(2),
				CHECK_OUT.plusDays(4)
		);
		otherCancelled.cancel(freeCancellationQuote(otherCancelled));
		reservationRepository.flush();

		mockMvc.perform(get(RESERVATIONS_URL)
					.header("Authorization", bearerToken(member.getId()))
					.param("status", "CANCELLED"))
				.andExpect(status().isOk())
				.andExpect(jsonPath("$.content.length()").value(1))
				.andExpect(jsonPath("$.content[0].reservationId").value(cancelled.getId()))
				.andExpect(jsonPath("$.content[0].memberId").value(member.getId()))
				.andExpect(jsonPath("$.content[0].status").value("CANCELLED"))
				.andExpect(jsonPath("$.totalElements").value(1));

		assertThat(confirmed.getStatus()).isEqualTo(ReservationStatus.CONFIRMED);
	}

	@Test
	void filtersReservationDatesWithInclusiveBoundaries() throws Exception {
		Member member = saveMember("member@example.com");
		Member otherMember = saveMember("other@example.com");
		Room room = saveRoom();
		saveReservation(member, room, LocalDate.of(2030, 1, 1), LocalDate.of(2030, 1, 3));
		Reservation firstMatch = saveReservation(
				member,
				room,
				LocalDate.of(2030, 1, 5),
				LocalDate.of(2030, 1, 10)
		);
		Reservation secondMatch = saveReservation(
				member,
				room,
				LocalDate.of(2030, 1, 10),
				LocalDate.of(2030, 1, 20)
		);
		saveReservation(otherMember, room, LocalDate.of(2030, 1, 7), LocalDate.of(2030, 1, 12));

		mockMvc.perform(get(RESERVATIONS_URL)
					.header("Authorization", bearerToken(member.getId()))
					.param("checkInFrom", "2030-01-05")
					.param("checkInTo", "2030-01-10")
					.param("checkOutFrom", "2030-01-10")
					.param("checkOutTo", "2030-01-20"))
				.andExpect(status().isOk())
				.andExpect(jsonPath("$.content.length()").value(2))
				.andExpect(jsonPath("$.content[0].reservationId").value(firstMatch.getId()))
				.andExpect(jsonPath("$.content[1].reservationId").value(secondMatch.getId()))
				.andExpect(jsonPath("$.totalElements").value(2));
	}

	@Test
	void combinesReservationFiltersSortingAndPagination() throws Exception {
		Member member = saveMember("member@example.com");
		Room room = saveRoom();
		Reservation shortest = saveReservation(
				member,
				room,
				LocalDate.of(2030, 2, 1),
				LocalDate.of(2030, 2, 3)
		);
		Reservation middle = saveReservation(
				member,
				room,
				LocalDate.of(2030, 2, 4),
				LocalDate.of(2030, 2, 7)
		);
		Reservation longest = saveReservation(
				member,
				room,
				LocalDate.of(2030, 2, 8),
				LocalDate.of(2030, 2, 12)
		);
		shortest.cancel(freeCancellationQuote(shortest));
		middle.cancel(freeCancellationQuote(middle));
		longest.cancel(freeCancellationQuote(longest));
		reservationRepository.flush();

		mockMvc.perform(get(RESERVATIONS_URL)
					.header("Authorization", bearerToken(member.getId()))
					.param("status", "CANCELLED")
					.param("checkInFrom", "2030-02-01")
					.param("checkInTo", "2030-02-10")
					.param("page", "1")
					.param("size", "1")
					.param("sortBy", "TOTAL_AMOUNT")
					.param("direction", "DESC"))
				.andExpect(status().isOk())
				.andExpect(jsonPath("$.content.length()").value(1))
				.andExpect(jsonPath("$.content[0].reservationId").value(middle.getId()))
				.andExpect(jsonPath("$.content[0].totalAmount").value(375000.00))
				.andExpect(jsonPath("$.page").value(1))
				.andExpect(jsonPath("$.size").value(1))
				.andExpect(jsonPath("$.totalElements").value(3))
				.andExpect(jsonPath("$.totalPages").value(3));
	}

	@Test
	void rejectsInvalidReservationSearchConditions() throws Exception {
		Member member = saveMember("member@example.com");

		mockMvc.perform(get(RESERVATIONS_URL)
					.header("Authorization", bearerToken(member.getId()))
					.param("checkInFrom", "2030-01-11")
					.param("checkInTo", "2030-01-10"))
				.andExpect(status().isBadRequest())
				.andExpect(jsonPath("$.code").value("RESERVATION_007"));

		mockMvc.perform(get(RESERVATIONS_URL)
					.header("Authorization", bearerToken(member.getId()))
					.param("checkOutFrom", "2030-01-11")
					.param("checkOutTo", "2030-01-10"))
				.andExpect(status().isBadRequest())
				.andExpect(jsonPath("$.code").value("RESERVATION_007"));

		mockMvc.perform(get(RESERVATIONS_URL)
					.header("Authorization", bearerToken(member.getId()))
					.param("sortBy", "MEMBER_ID"))
				.andExpect(status().isBadRequest());
	}

	@Test
	void cancelsOwnConfirmedReservation() throws Exception {
		Member member = saveMember("member@example.com");
		Room room = saveRoom();
		Reservation reservation = saveReservation(member, room, CHECK_IN, CHECK_OUT);

		mockMvc.perform(patch(RESERVATIONS_URL + "/{reservationId}/cancel", reservation.getId())
					.header("Authorization", bearerToken(member.getId())))
				.andExpect(status().isOk())
				.andExpect(jsonPath("$.reservationId").value(reservation.getId()))
				.andExpect(jsonPath("$.status").value("CANCELLED"))
				.andExpect(jsonPath("$.cancelledAt").value(CANCELLATION_INSTANT.toString()))
				.andExpect(jsonPath("$.cancellationDate").value("2030-01-01"))
				.andExpect(jsonPath("$.daysBeforeCheckIn").value(9))
				.andExpect(jsonPath("$.totalAmount").value(625000.00))
				.andExpect(jsonPath("$.cancellationFeeRate").value(0))
				.andExpect(jsonPath("$.cancellationFeeAmount").value(0.00))
				.andExpect(jsonPath("$.estimatedRefundAmount").value(625000.00));

		reservationRepository.flush();
		entityManager.clear();
		Reservation cancelled = reservationRepository.findById(reservation.getId()).orElseThrow();
		assertThat(cancelled.getStatus()).isEqualTo(ReservationStatus.CANCELLED);
		assertThat(cancelled.getCancelledAt()).isEqualTo(CANCELLATION_INSTANT);
		assertThat(cancelled.getCancellationFeeAmount()).isEqualByComparingTo("0.00");
		assertThat(cancelled.getRefundAmount()).isEqualByComparingTo("625000.00");
		assertThat(inventories(room, CHECK_IN, CHECK_OUT))
				.extracting(RoomInventory::getReservedQuantity)
				.containsOnly(0);

		ReservationCancelledEvent event = publishedEvent(ReservationCancelledEvent.class);
		assertThat(event.metadata().eventType()).isEqualTo(ReservationEventType.RESERVATION_CANCELLED);
		assertThat(event.metadata().aggregateId()).isEqualTo(reservation.getId());
		assertThat(event.metadata().occurredAt()).isEqualTo(CANCELLATION_INSTANT);
		assertThat(event.payload().cancelledAt()).isEqualTo(CANCELLATION_INSTANT);
		assertThat(event.payload().cancellationFeeAmount()).isEqualByComparingTo("0.00");
		assertThat(event.payload().refundAmount()).isEqualByComparingTo("625000.00");
	}

	@Test
	void cancelsWithThirtyPercentFeeThreeDaysBeforeCheckIn() throws Exception {
		Member member = saveMember("member@example.com");
		Room room = saveRoom();
		LocalDate checkInDate = CANCELLATION_DATE.plusDays(3);
		Reservation reservation = saveReservation(
				member,
				room,
				checkInDate,
				checkInDate.plusDays(2)
		);

		mockMvc.perform(patch(RESERVATIONS_URL + "/{reservationId}/cancel", reservation.getId())
					.header("Authorization", bearerToken(member.getId())))
				.andExpect(status().isOk())
				.andExpect(jsonPath("$.daysBeforeCheckIn").value(3))
				.andExpect(jsonPath("$.totalAmount").value(250000.00))
				.andExpect(jsonPath("$.cancellationFeeRate").value(30))
				.andExpect(jsonPath("$.cancellationFeeAmount").value(75000.00))
				.andExpect(jsonPath("$.estimatedRefundAmount").value(175000.00));

		assertThat(inventories(room, checkInDate, checkInDate.plusDays(2)))
				.extracting(RoomInventory::getReservedQuantity)
				.containsOnly(0);
	}

	@Test
	void rejectsCancellationOnCheckInDateWithoutRestoringInventory() throws Exception {
		Member member = saveMember("member@example.com");
		Room room = saveRoom();
		Reservation reservation = saveReservation(
				member,
				room,
				CANCELLATION_DATE,
				CANCELLATION_DATE.plusDays(1)
		);

		mockMvc.perform(patch(RESERVATIONS_URL + "/{reservationId}/cancel", reservation.getId())
					.header("Authorization", bearerToken(member.getId())))
				.andExpect(status().isConflict())
				.andExpect(jsonPath("$.code").value("RESERVATION_009"));

		assertThat(reservation.getStatus()).isEqualTo(ReservationStatus.CONFIRMED);
		assertThat(inventories(room, CANCELLATION_DATE, CANCELLATION_DATE.plusDays(1)))
				.extracting(RoomInventory::getReservedQuantity)
				.containsOnly(1);
	}

	@Test
	void rejectsOtherMembersReservationQueryAndCancellation() throws Exception {
		Member owner = saveMember("owner@example.com");
		Member otherMember = saveMember("other@example.com");
		Reservation reservation = saveReservation(owner, saveRoom(), CHECK_IN, CHECK_OUT);

		mockMvc.perform(get(RESERVATIONS_URL + "/{reservationId}", reservation.getId())
					.header("Authorization", bearerToken(otherMember.getId())))
				.andExpect(status().isForbidden())
				.andExpect(jsonPath("$.code").value("RESERVATION_004"));

		mockMvc.perform(patch(RESERVATIONS_URL + "/{reservationId}/cancel", reservation.getId())
					.header("Authorization", bearerToken(otherMember.getId())))
				.andExpect(status().isForbidden())
				.andExpect(jsonPath("$.code").value("RESERVATION_004"));

		assertThat(reservation.getStatus()).isEqualTo(ReservationStatus.CONFIRMED);
	}

	@Test
	void administratorStillCannotReadOrCancelAnotherMembersReservation() throws Exception {
		Member owner = saveMember("owner@example.com");
		Member other = saveMember("admin-owner-check@example.com");
		Reservation reservation = saveReservation(owner, saveRoom(), CHECK_IN, CHECK_OUT);
		String adminBearer = "Bearer " + jwtTokenProvider.createAccessToken(other.getId(), MemberRole.ADMIN);
		mockMvc.perform(get(RESERVATIONS_URL + "/{reservationId}", reservation.getId())
					.header("Authorization", adminBearer))
				.andExpect(status().isForbidden())
				.andExpect(jsonPath("$.code").value("RESERVATION_004"));
		mockMvc.perform(patch(RESERVATIONS_URL + "/{reservationId}/cancel", reservation.getId())
					.header("Authorization", adminBearer))
				.andExpect(status().isForbidden())
				.andExpect(jsonPath("$.code").value("RESERVATION_004"));
	}

	@Test
	void rejectsUnknownReservationQueryAndCancellation() throws Exception {
		Member member = saveMember("member@example.com");

		mockMvc.perform(get(RESERVATIONS_URL + "/{reservationId}", 999999L)
					.header("Authorization", bearerToken(member.getId())))
				.andExpect(status().isNotFound())
				.andExpect(jsonPath("$.code").value("RESERVATION_003"));

		mockMvc.perform(patch(RESERVATIONS_URL + "/{reservationId}/cancel", 999999L)
					.header("Authorization", bearerToken(member.getId())))
				.andExpect(status().isNotFound())
				.andExpect(jsonPath("$.code").value("RESERVATION_003"));
	}

	@Test
	void rejectsCancellingAlreadyCancelledReservation() throws Exception {
		Member member = saveMember("member@example.com");
		Reservation reservation = saveReservation(member, saveRoom(), CHECK_IN, CHECK_OUT);

		mockMvc.perform(patch(RESERVATIONS_URL + "/{reservationId}/cancel", reservation.getId())
					.header("Authorization", bearerToken(member.getId())))
				.andExpect(status().isOk());

		mockMvc.perform(patch(RESERVATIONS_URL + "/{reservationId}/cancel", reservation.getId())
					.header("Authorization", bearerToken(member.getId())))
				.andExpect(status().isConflict())
				.andExpect(jsonPath("$.code").value("RESERVATION_005"))
				.andExpect(jsonPath("$.message").value("이미 취소된 예약입니다."));
	}

	private org.springframework.test.web.servlet.ResultActions performCreate(
			Long memberId,
			Long roomId,
			LocalDate checkInDate,
			LocalDate checkOutDate
	) throws Exception {
		roomRepository.findById(roomId).ifPresent(room -> ensureInventories(room, checkInDate, checkOutDate));
		return mockMvc.perform(post(RESERVATIONS_URL)
				.header("Authorization", bearerToken(memberId))
				.contentType(MediaType.APPLICATION_JSON)
				.content(createRequest(roomId, checkInDate, checkOutDate)));
	}

	private org.springframework.test.web.servlet.ResultActions performCreate(
			Long memberId,
			Long roomId,
			int guestCount,
			LocalDate checkInDate,
			LocalDate checkOutDate
	) throws Exception {
		roomRepository.findById(roomId).ifPresent(room -> ensureInventories(room, checkInDate, checkOutDate));
		return mockMvc.perform(post(RESERVATIONS_URL)
				.header("Authorization", bearerToken(memberId))
				.contentType(MediaType.APPLICATION_JSON)
				.content(createRequest(roomId, guestCount, checkInDate, checkOutDate)));
	}

	private org.springframework.test.web.servlet.ResultActions performUpdate(
			Long memberId,
			Long reservationId,
			LocalDate checkInDate,
			LocalDate checkOutDate
	) throws Exception {
		if (checkInDate.isBefore(checkOutDate)) {
			reservationRepository.findById(reservationId)
					.map(Reservation::getRoom)
					.ifPresent(room -> ensureInventories(room, checkInDate, checkOutDate));
		}
		return mockMvc.perform(patch(RESERVATIONS_URL + "/{reservationId}", reservationId)
				.header("Authorization", bearerToken(memberId))
				.contentType(MediaType.APPLICATION_JSON)
				.content(updateRequest(checkInDate, checkOutDate)));
	}

	private Member saveMember(String email) {
		return memberRepository.saveAndFlush(member(email));
	}

	private Room saveRoom() {
		return saveRoom(4);
	}

	private Room saveRoom(int capacity) {
		Accommodation accommodation = accommodationRepository.saveAndFlush(accommodation());
		return roomRepository.saveAndFlush(room(accommodation, "Deluxe Room", capacity, NIGHTLY_PRICE));
	}

	private Reservation saveReservation(
			Member member,
			Room room,
			LocalDate checkInDate,
			LocalDate checkOutDate
	) {
		return saveReservation(member, room, GUEST_COUNT, checkInDate, checkOutDate);
	}

	private Reservation saveReservation(
			Member member,
			Room room,
			int guestCount,
			LocalDate checkInDate,
			LocalDate checkOutDate
	) {
		ensureInventories(room, checkInDate, checkOutDate).forEach(inventory -> inventory.reserve(1));
		return reservationRepository.saveAndFlush(
				reservation(member, room, guestCount, checkInDate, checkOutDate)
		);
	}

	private List<RoomInventory> ensureInventories(
			Room room,
			LocalDate checkInDate,
			LocalDate checkOutDate
	) {
		if (!checkInDate.isBefore(checkOutDate)) {
			return List.of();
		}
		List<RoomInventory> inventories = checkInDate.datesUntil(checkOutDate)
				.map(date -> roomInventoryRepository.findByRoomIdAndInventoryDate(room.getId(), date)
						.orElseGet(() -> roomInventoryRepository.save(RoomInventory.create(room, date, 100))))
				.toList();
		roomInventoryRepository.flush();
		return inventories;
	}

	private List<RoomInventory> inventories(
			Room room,
			LocalDate checkInDate,
			LocalDate checkOutDate
	) {
		return roomInventoryRepository
				.findAllByRoomIdAndInventoryDateGreaterThanEqualAndInventoryDateLessThanOrderByInventoryDateAsc(
						room.getId(),
						checkInDate,
						checkOutDate
				);
	}

	private RoomDailyPrice saveDailyPrice(Room room, LocalDate stayDate, String nightlyPrice) {
		return roomDailyPriceRepository.saveAndFlush(RoomDailyPrice.create(
				room,
				stayDate,
				new BigDecimal(nightlyPrice)
		));
	}

	private String bearerToken(Long memberId) {
		return junsik.reservation.support.AuthenticationTestSupport.bearerToken(
				jwtTokenProvider,
				memberId,
				MemberRole.USER
		);
	}

	private String createRequest(Long roomId, LocalDate checkInDate, LocalDate checkOutDate) {
		return createRequest(roomId, GUEST_COUNT, checkInDate, checkOutDate);
	}

	private String createRequest(
			Long roomId,
			int guestCount,
			LocalDate checkInDate,
			LocalDate checkOutDate
	) {
		return """
				{
				  "roomId": %d,
				  "guestCount": %d,
				  "checkInDate": "%s",
				  "checkOutDate": "%s",
				  "representativeGuest": {
				    "name": "Test Guest",
				    "email": "guest@example.com",
				    "phone": "010-1234-5678"
				  }
				}
				""".formatted(roomId, guestCount, checkInDate, checkOutDate);
	}

	private String updateRequest(LocalDate checkInDate, LocalDate checkOutDate) {
		return """
				{
				  "checkInDate": "%s",
				  "checkOutDate": "%s"
				}
				""".formatted(checkInDate, checkOutDate);
	}

	private <T extends ReservationEvent> T publishedEvent(Class<T> eventType) {
		ArgumentCaptor<ReservationEvent> captor = ArgumentCaptor.forClass(ReservationEvent.class);
		then(reservationEventPublisher).should().publish(captor.capture());
		return eventType.cast(captor.getValue());
	}
}
