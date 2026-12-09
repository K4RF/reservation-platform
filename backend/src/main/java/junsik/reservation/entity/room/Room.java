package junsik.reservation.entity.room;

import junsik.reservation.entity.accommodation.Accommodation;

import java.math.BigDecimal;
import java.util.LinkedHashSet;
import java.util.Set;

import jakarta.persistence.CollectionTable;
import jakarta.persistence.Column;
import jakarta.persistence.CheckConstraint;
import jakarta.persistence.ElementCollection;
import jakarta.persistence.Embedded;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.FetchType;
import jakarta.persistence.ForeignKey;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Index;
import jakarta.persistence.JoinColumn;
import jakarta.persistence.ManyToOne;
import jakarta.persistence.Table;
import jakarta.persistence.UniqueConstraint;

import org.hibernate.annotations.BatchSize;
import org.hibernate.annotations.ColumnDefault;

import junsik.reservation.enums.RoomAmenity;
import junsik.reservation.enums.RoomStatus;

@Entity
@Table(
		name = "rooms",
		indexes = @Index(
				name = "idx_rooms_accommodation_status_id",
				columnList = "accommodation_id, status, id"
		),
		check = {@CheckConstraint(
				name = "chk_rooms_business_values",
				constraint = "char_length(trim(name)) > 0 and capacity >= 1 and nightly_price >= 0"
		), @CheckConstraint(
				name = "chk_rooms_metadata_values",
				constraint = "(metadata_description is null or char_length(trim(metadata_description)) > 0)"
						+ " and (metadata_bed_configuration is null or char_length(trim(metadata_bed_configuration)) > 0)"
						+ " and (metadata_area_square_meters is null or metadata_area_square_meters between 0.01 and 9999.99)"
						+ " and (metadata_view is null or char_length(trim(metadata_view)) > 0)"
		)}
)
public class Room {

	@Id
	@GeneratedValue(strategy = GenerationType.IDENTITY)
	private Long id;

	@ManyToOne(fetch = FetchType.LAZY, optional = false)
	@JoinColumn(
			name = "accommodation_id",
			nullable = false,
			foreignKey = @ForeignKey(name = "fk_rooms_accommodation")
	)
	private Accommodation accommodation;

	@Column(nullable = false, length = 100)
	private String name;

	@Column(nullable = false)
	private int capacity;

	@Column(nullable = false, precision = 12, scale = 2)
	@ColumnDefault("0.00")
	private BigDecimal nightlyPrice;

	@Embedded
	private RoomMetadata metadata;

	@ElementCollection(fetch = FetchType.LAZY)
	@BatchSize(size = 100)
	@CollectionTable(
			name = "room_amenities",
			joinColumns = @JoinColumn(name = "room_id", nullable = false),
			foreignKey = @ForeignKey(name = "fk_room_amenities_room"),
			uniqueConstraints = @UniqueConstraint(
					name = "uk_room_amenities_room_amenity",
					columnNames = {"room_id", "amenity"}
			)
	)
	@Enumerated(EnumType.STRING)
	@Column(name = "amenity", nullable = false, length = 50)
	private Set<RoomAmenity> amenities = new LinkedHashSet<>();

	@Enumerated(EnumType.STRING)
	@Column(nullable = false, length = 20)
	@ColumnDefault("'ACTIVE'")
	private RoomStatus status;

	protected Room() {
	}

	private Room(
			Accommodation accommodation,
			String name,
			int capacity,
			BigDecimal nightlyPrice,
			Set<RoomAmenity> amenities
	) {
		this.accommodation = accommodation;
		this.name = name;
		this.capacity = capacity;
		this.nightlyPrice = nightlyPrice;
		this.amenities.addAll(copyAmenities(amenities));
		this.status = RoomStatus.ACTIVE;
	}

	public static Room create(Accommodation accommodation, String name, int capacity) {
		return create(accommodation, name, capacity, BigDecimal.ZERO);
	}

	public static Room create(
			Accommodation accommodation,
			String name,
			int capacity,
			BigDecimal nightlyPrice
	) {
		return create(accommodation, name, capacity, nightlyPrice, Set.of());
	}

	public static Room create(
			Accommodation accommodation,
			String name,
			int capacity,
			BigDecimal nightlyPrice,
			Set<RoomAmenity> amenities
	) {
		return new Room(accommodation, name, capacity, nightlyPrice, amenities);
	}

	public Long getId() {
		return id;
	}

	public Accommodation getAccommodation() {
		return accommodation;
	}

	public String getName() {
		return name;
	}

	public int getCapacity() {
		return capacity;
	}

	public BigDecimal getNightlyPrice() {
		return nightlyPrice;
	}

	public Set<RoomAmenity> getAmenities() {
		return Set.copyOf(amenities);
	}

	public RoomStatus getStatus() {
		return status;
	}

	public RoomMetadata getMetadata() {
		return metadata;
	}

	public void replaceMetadata(RoomMetadata metadata) {
		this.metadata = metadata;
	}

	public boolean isActive() {
		return status == RoomStatus.ACTIVE;
	}

	public boolean canAccommodate(int guestCount) {
		return guestCount >= 1 && guestCount <= capacity;
	}

	public void update(String name, int capacity, BigDecimal nightlyPrice) {
		this.name = name;
		this.capacity = capacity;
		this.nightlyPrice = nightlyPrice;
	}

	public void update(
			String name,
			int capacity,
			BigDecimal nightlyPrice,
			Set<RoomAmenity> amenities
	) {
		this.name = name;
		this.capacity = capacity;
		this.nightlyPrice = nightlyPrice;
		this.amenities.clear();
		this.amenities.addAll(copyAmenities(amenities));
	}

	public void updateImportedName(String name) {
		this.name = name;
	}

	public void changeStatus(RoomStatus status) {
		this.status = status;
	}

	private static Set<RoomAmenity> copyAmenities(Set<RoomAmenity> amenities) {
		return amenities == null ? Set.of() : Set.copyOf(amenities);
	}
}
