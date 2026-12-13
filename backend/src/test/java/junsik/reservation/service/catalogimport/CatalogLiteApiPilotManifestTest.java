package junsik.reservation.service.catalogimport;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.file.Files;
import java.nio.file.Path;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import tools.jackson.databind.ObjectMapper;

class CatalogLiteApiPilotManifestTest {
	private final ObjectMapper json = new ObjectMapper();
	@TempDir Path folder;

	private String fixture(String parent, boolean publishable) throws Exception {
		byte[] raw = "{\"fixture\":true}".getBytes(java.nio.charset.StandardCharsets.UTF_8);
		var normalized = json.readTree("""
				{"classification":"liteapi-isolated-text-pilot","publishable":%s,"source":"liteapi",
				"scope":"isolated-text-review-only",
				"accommodations":[{"key":["liteapi","stay"],"status":"reviewable","fields":{
				"name":"test","description":"test","country":"대한민국","city":"서울","region":"중구",
				"address":"test address","timeZone":"Asia/Seoul","checkInTime":"15:00:00","checkOutTime":"11:00:00"}}],
				"rooms":[{"key":["liteapi","%s","room"],"status":"reviewable","fields":{"name":"test room","capacity":2}}]}
				""".formatted(publishable, parent));
		byte[] dataset = json.writeValueAsBytes(normalized);
		String hash = CatalogImportManifest.digest(dataset);
		Files.write(folder.resolve("raw.json"), raw);
		Files.write(folder.resolve("normalized.json"), dataset);
		Files.writeString(folder.resolve("manifest.json"), """
				{"version":1,"classification":"liteapi-isolated-text-pilot","publishable":false,
				"sourceContract":"liteapi-v3.0","approvalBasis":"project-owner-reported-provider-email",
				"blockers":[],"counts":{"roomsRetained":1},"normalizedSha256":"%s","rawSha256":"%s"}
				""".formatted(hash, CatalogImportManifest.digest(raw)));
		return hash;
	}

	@Test
	void requiresPilotLoaderAndBindsVerifiedDatasetToExistingRoomParent() throws Exception {
		String hash = fixture("stay", false);
		Path manifest = folder.resolve("manifest.json");
		assertEquals("review-version", assertThrows(IllegalArgumentException.class,
				() -> CatalogImportManifest.load(manifest, json)).getMessage());
		var loaded = CatalogImportManifest.loadLiteApiPilot(manifest, json, hash);
		assertEquals(2, loaded.entries().size());
		assertEquals(loaded.entries().getFirst().key(), loaded.entries().getLast().parent());
		assertEquals(100_000, loaded.entries().getLast().fields().path("nightlyPrice").intValue());
		assertTrue(loaded.entries().stream().allMatch(entry -> "valid".equals(entry.status())));
		assertNull(loaded.entries().getLast().asset());
	}

	@Test
	void rejectsWrongParentPublicationAndUnboundOrChangedFiles() throws Exception {
		Path manifest = folder.resolve("manifest.json");
		String first = fixture("other", false);
		assertEquals("pilot-room", assertThrows(IllegalArgumentException.class,
				() -> CatalogImportManifest.loadLiteApiPilot(manifest, json, first)).getMessage());
		String published = fixture("stay", true);
		assertEquals("pilot-dataset", assertThrows(IllegalArgumentException.class,
				() -> CatalogImportManifest.loadLiteApiPilot(manifest, json, published)).getMessage());
		String valid = fixture("stay", false);
		assertThrows(IllegalArgumentException.class,
				() -> CatalogImportManifest.loadLiteApiPilot(manifest, json, null));
		Files.writeString(folder.resolve("raw.json"), "changed");
		assertEquals("dataset-hash", assertThrows(IllegalArgumentException.class,
				() -> CatalogImportManifest.loadLiteApiPilot(manifest, json, valid)).getMessage());
	}
}
