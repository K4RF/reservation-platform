package junsik.reservation.service.catalogimport;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.List;
import java.util.Set;

import junsik.reservation.dto.media.request.MediaMetadataRequest;
import junsik.reservation.enums.MediaOwnerType;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** An already reviewed #396 snapshot; a review never promotes synthetic data to live. */
public record CatalogImportManifest(long revision, String manifestHash, String datasetHash, List<Entry> entries) {
	static final int MAX_ROWS = 200;
	static final long MAX_FILE = 10 * 1024 * 1024;
	public record Key(String provider, MediaOwnerType kind, String externalKey) {}
	public record Asset(String sha256, Path path, MediaMetadataRequest metadata) {}
	public record Entry(Key key, Key parent, String status, JsonNode fields, Asset asset) {}

	public CatalogImportManifest { entries = List.copyOf(entries); }

	public static CatalogImportManifest load(Path reviewPath, ObjectMapper json) throws IOException {
		Path review = reviewPath.toAbsolutePath().normalize();
		Path root = review.getParent();
		check(root != null && root.toRealPath().equals(root), "unsafe-review-directory");
		byte[] manifest = read(review, 256 * 1024);
		var request = json.readTree(manifest);
		check(request.path("version").isInt() && request.path("version").intValue() == 1 &&
				request.path("revision").isIntegralNumber() && request.path("revision").canConvertToLong() &&
				request.path("revision").asLong() > 0 && "synthetic".equals(request.path("classification").asString()), "review-version");
		String normalizedSha = request.path("normalizedSha256").asString();
		check(hash(normalizedSha), "dataset-hash");
		byte[] normalized = read(root.resolve("normalized.json"), 2 * 1024 * 1024);
		check(normalizedSha.equals(digest(normalized)), "dataset-hash");
		var dataset = json.readTree(normalized);
		check(dataset.path("version").isInt() && dataset.path("version").intValue() == 1 &&
				"catalog-kr-preview-v1".equals(dataset.path("rulesVersion").asString()) &&
				"synthetic".equals(dataset.path("classification").asString()) && dataset.path("publishable").isBoolean() &&
				!dataset.path("publishable").asBoolean(), "dataset-version");
		var entries = new ArrayList<Entry>();
		readRows(dataset.path("accommodations"), MediaOwnerType.ACCOMMODATION, entries);
		readRows(dataset.path("rooms"), MediaOwnerType.ROOM, entries);
		var assets = request.path("media");
		var owners = new HashSet<String>();
		check(assets.isMissingNode() || assets.isArray(), "media-list");
		for (var item : assets) {
			check(entries.size() < MAX_ROWS, "too-many-rows");
			var kind = safeText(item.path("ownerType"));
			check(Set.of("ACCOMMODATION", "ROOM").contains(kind), "media-owner");
			var owner = key(item.path("ownerKey"), MediaOwnerType.valueOf(kind));
			String sha = item.path("sha256").asString();
			var metadata = json.treeToValue(item.path("metadata"), MediaMetadataRequest.class);
			check(owner != null && hash(sha) && metadata != null && owners.add(owner + ":" + sha), "media-evidence");
			Path file = root.resolve(sha + ".image");
			check(sha.equals(digest(read(file, MAX_FILE))), "media-hash");
			entries.add(new Entry(owner, null, "valid", null, new Asset(sha, file, metadata)));
		}
		check(!entries.isEmpty(), "empty-dataset");
		return new CatalogImportManifest(request.path("revision").asLong(), digest(manifest), normalizedSha, entries);
	}

	/** Separate, non-publishable one-stay input; never accepted by the synthetic loader. */
	static CatalogImportManifest loadLiteApiPilot(Path reviewPath, ObjectMapper json, String expectedHash) throws IOException {
		Path review = reviewPath.toAbsolutePath().normalize();
		Path root = review.getParent();
		check(root != null && root.toRealPath().equals(root) && hash(expectedHash), "pilot-scope");
		byte[] manifest = read(review, 16 * 1024);
		var request = json.readTree(manifest);
		check(request.path("version").isInt() && request.path("version").intValue() == 1 && pilot(request) &&
				"liteapi-v3.0".equals(safeText(request.path("sourceContract"))) &&
				"project-owner-reported-provider-email".equals(safeText(request.path("approvalBasis"))) &&
				request.path("blockers").isArray() && request.path("blockers").isEmpty() &&
				!request.has("media"), "pilot-manifest");
		byte[] normalized = read(root.resolve("normalized.json"), 128 * 1024);
		check(expectedHash.equals(safeText(request.path("normalizedSha256"))) && expectedHash.equals(digest(normalized)) &&
				digest(read(root.resolve("raw.json"), 128 * 1024)).equals(safeText(request.path("rawSha256"))), "dataset-hash");
		var dataset = json.readTree(normalized);
		check(pilot(dataset) && "liteapi".equals(safeText(dataset.path("source"))) &&
				"isolated-text-review-only".equals(safeText(dataset.path("scope"))) && !dataset.has("media"), "pilot-dataset");
		var stays = dataset.path("accommodations");
		var rooms = dataset.path("rooms");
		check(stays.isArray() && stays.size() == 1 && rooms.isArray() && rooms.size() >= 1 && rooms.size() <= 20 &&
				request.path("counts").path("roomsRetained").intValue() == rooms.size(), "pilot-row-count");
		var stay = stays.get(0);
		Key parent = key(stay.path("key"), MediaOwnerType.ACCOMMODATION);
		check(parent != null && "liteapi".equals(parent.provider()) &&
				"reviewable".equals(safeText(stay.path("status"))) && stay.path("fields").isObject(), "pilot-stay");
		check(stay.path("fields").size() == 9 && !stay.path("fields").has("amenities"), "pilot-stay");
		var entries = new ArrayList<Entry>();
		entries.add(new Entry(parent, null, "valid", stay.path("fields"), null));
		var seen = new HashSet<Key>();
		for (var row : rooms) {
			var id = key(row.path("key"), MediaOwnerType.ROOM);
			check(id != null && parent.provider().equals(id.provider()) &&
					parent.externalKey().equals(id.externalKey().split("/", 2)[0]) && seen.add(id) &&
					"reviewable".equals(safeText(row.path("status"))), "pilot-room");
			var fields = row.path("fields");
			check(fields.isObject() && fields.size() == 2 && fields.path("name").isString() &&
					fields.path("capacity").isInt() && fields.path("capacity").intValue() > 0, "pilot-room");
			// Required by the existing room create contract. No supplier rate is read; rows stay INACTIVE.
			var demoFields = json.createObjectNode().put("name", fields.path("name").asString())
					.put("capacity", fields.path("capacity").intValue()).put("nightlyPrice", 100_000);
			entries.add(new Entry(id, parent, "valid", demoFields, null));
		}
		return new CatalogImportManifest(1L, digest(manifest), expectedHash, entries);
	}

	private static boolean pilot(JsonNode node) {
		return "liteapi-isolated-text-pilot".equals(safeText(node.path("classification"))) &&
				node.path("publishable").isBoolean() && !node.path("publishable").asBoolean();
	}

	private static void readRows(JsonNode rows, MediaOwnerType kind, List<Entry> entries) {
		check(rows.isArray(), "dataset-rows");
		var validKeys = new HashSet<Key>();
		for (var row : rows) {
			check(entries.size() < MAX_ROWS, "too-many-rows");
			String status = safeText(row.path("status"));
			check(Set.of("valid", "held", "excluded").contains(status), "row-status");
			var id = key(row.path("key"), kind);
			if ("valid".equals(status)) check(id != null && validKeys.add(id) && row.path("fields").isObject(), "row-key");
			var parent = id != null && kind == MediaOwnerType.ROOM ?
					new Key(id.provider, MediaOwnerType.ACCOMMODATION, id.externalKey.split("/", 2)[0]) : null;
			entries.add(new Entry(id, parent, status, row.path("fields"), null));
		}
	}

	private static Key key(JsonNode value, MediaOwnerType kind) {
		int size = kind == MediaOwnerType.ROOM ? 3 : 2;
		if (!value.isArray() || value.size() != size) return null;
		for (var part : value) if (!safeText(part).matches("[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}")) return null;
		return new Key(value.get(0).asString(), kind, size == 3 ?
				value.get(1).asString() + "/" + value.get(2).asString() : value.get(1).asString());
	}

	private static String safeText(JsonNode value) { return value.isString() ? value.asString() : ""; }
	static boolean hash(String value) { return value != null && value.matches("[a-f0-9]{64}"); }
	static void check(boolean condition, String error) {
		if (!condition) throw new IllegalArgumentException(error);
	}

	static byte[] read(Path path, long limit) throws IOException {
		check(Files.isRegularFile(path, LinkOption.NOFOLLOW_LINKS) && Files.size(path) <= limit, "unsafe-input-file");
		try (var input = Files.newInputStream(path, LinkOption.NOFOLLOW_LINKS)) {
			byte[] bytes = input.readNBytes((int) limit + 1);
			check(bytes.length <= limit, "input-size");
			return bytes;
		}
	}

	static String digest(byte[] bytes) {
		try { return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes)); }
		catch (NoSuchAlgorithmException unavailable) { throw new IllegalStateException("SHA-256 unavailable"); }
	}
}
