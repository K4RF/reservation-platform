package junsik.reservation.entity.media;

import java.net.URI;
import java.time.DateTimeException;
import java.time.Instant;
import java.util.Objects;

import junsik.reservation.enums.MediaOwnerType;
import tools.jackson.core.JacksonException;
import tools.jackson.core.StreamReadFeature;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.MapperFeature;
import tools.jackson.databind.cfg.EnumFeature;
import tools.jackson.databind.json.JsonMapper;

/** Versioned, ADMIN-only evidence in the existing rights_record field. */
public record ImportedMediaRights(String title, String author, License license, String checkedAt,
		String evidenceRef, String matchRef, MediaOwnerType ownerType, Long ownerId, String sha256,
		boolean storageAllowed, boolean publishAllowed, boolean reencodeAllowed, boolean resizeAllowed, boolean cropAllowed) {
	public static final String PREFIX = "media-credit-v1:";
	private static final JsonMapper JSON = JsonMapper.builder()
			.enable(StreamReadFeature.STRICT_DUPLICATE_DETECTION)
			.enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS)
			.enable(EnumFeature.FAIL_ON_NUMBERS_FOR_ENUMS)
			.disable(MapperFeature.ALLOW_COERCION_OF_SCALARS)
			.build();

	public enum License { KOGL_1, CC_BY_4_0 }

	public static boolean recorded(String value) {
		return value != null && value.trim().startsWith("media-credit-");
	}

	// A legacy (free-form) record or an invalid externally managed record is never public credit.
	public static ImportedMediaRights read(String source, String value) {
		if (source == null || !recorded(value) || !value.trim().startsWith(PREFIX)) return null;
		try {
			var record = JSON.readValue(value.trim().substring(PREFIX.length()), ImportedMediaRights.class);
			return record != null && record.valid(source) ? record : null;
		} catch (JacksonException | IllegalArgumentException | DateTimeException invalid) {
			return null;
		}
	}

	private boolean valid(String source) {
		if (!text(title, 120) || !text(author, 100) || license == null || !reference(evidenceRef) ||
				!reference(matchRef) || ownerType == null || ownerId == null || ownerId <= 0 ||
				sha256 == null || !sha256.matches("[a-f0-9]{64}") || !storageAllowed || !publishAllowed ||
				!reencodeAllowed || !resizeAllowed || !cropAllowed || checkedAt == null || checkedAt.length() > 30) return false;
		if (!Instant.parse(checkedAt).toString().equals(checkedAt)) return false;
		URI url = URI.create(source.trim());
		if (!"https".equals(url.getScheme()) || url.getUserInfo() != null || url.getPort() != -1 ||
				url.getRawFragment() != null || url.getRawPath() == null || !url.normalize().equals(url)) return false;
		return switch (license) {
			case KOGL_1 -> "korean.visitkorea.or.kr".equals(url.getHost()) &&
					"/detail/ms_detail.do".equals(url.getPath()) && url.getRawQuery() != null &&
					url.getRawQuery().matches("cotid=[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}");
			case CC_BY_4_0 -> "commons.wikimedia.org".equals(url.getHost()) && url.getRawQuery() == null &&
					url.getRawPath().startsWith("/wiki/File:") && url.getRawPath().length() > "/wiki/File:".length() &&
					!url.getRawPath().substring("/wiki/File:".length()).contains("/");
		};
	}

	public boolean matches(MediaOwnerType type, Long id, String originalSha256) {
		return type == ownerType && Objects.equals(id, ownerId) && sha256.equals(originalSha256);
	}

	private static boolean text(String value, int max) {
		return value != null && !value.isBlank() && value.length() <= max &&
				value.codePoints().noneMatch(c -> Character.isISOControl(c) || Character.getType(c) == Character.FORMAT);
	}

	private static boolean reference(String value) {
		return value != null && value.matches("[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,63}");
	}
}
