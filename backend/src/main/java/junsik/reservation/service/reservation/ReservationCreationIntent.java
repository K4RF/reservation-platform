package junsik.reservation.service.reservation;

import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.List;
import java.util.UUID;
import java.util.regex.Pattern;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

import junsik.reservation.dto.reservation.request.CreateReservationRequest;
import junsik.reservation.enums.ReservationErrorCode;
import junsik.reservation.global.exception.BusinessException;

record ReservationCreationIntent(String keyHash, String fingerprint) {
	private static final Pattern KEY = Pattern.compile("(?i)[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}");
	private static final HexFormat HEX = HexFormat.of();

	static UUID parse(List<String> values) {
		if (values == null || values.size() != 1 || !KEY.matcher(values.getFirst()).matches()) {
			throw new BusinessException(ReservationErrorCode.INVALID_IDEMPOTENCY_KEY);
		}
		return UUID.fromString(values.getFirst());
	}

	static String hash(UUID key) {
		try {
			return HEX.formatHex(MessageDigest.getInstance("SHA-256").digest(bytes(key)));
		} catch (GeneralSecurityException failure) {
			throw new IllegalStateException("Cannot initialize reservation key digest", failure);
		}
	}

	static ReservationCreationIntent forRequest(UUID key, CreateReservationRequest request) {
		try {
			Mac mac = Mac.getInstance("HmacSHA256");
			mac.init(new SecretKeySpec(bytes(key), "HmacSHA256"));
			mac.update("reservation.create.v1\0".getBytes(StandardCharsets.UTF_8));
			mac.update(ByteBuffer.allocate(28).putLong(request.roomId()).putInt(request.guestCount())
					.putLong(request.checkInDate().toEpochDay()).putLong(request.checkOutDate().toEpochDay()).array());
			var guest = request.representativeGuest();
			for (String field : List.of(guest.name(), guest.email(), guest.phone())) {
				byte[] text = field.trim().getBytes(StandardCharsets.UTF_8); // Same transformation as RepresentativeGuest.
				mac.update(ByteBuffer.allocate(4).putInt(text.length).array());
				mac.update(text);
			}
			return new ReservationCreationIntent(hash(key), HEX.formatHex(mac.doFinal()));
		} catch (GeneralSecurityException failure) {
			throw new IllegalStateException("Cannot initialize reservation fingerprint", failure);
		}
	}

	private static byte[] bytes(UUID key) {
		return ByteBuffer.allocate(16).putLong(key.getMostSignificantBits()).putLong(key.getLeastSignificantBits()).array();
	}
}
