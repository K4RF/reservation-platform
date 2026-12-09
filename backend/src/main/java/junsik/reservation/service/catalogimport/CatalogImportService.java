package junsik.reservation.service.catalogimport;

import static junsik.reservation.service.catalogimport.CatalogImportManifest.check;
import static junsik.reservation.service.catalogimport.CatalogImportManifest.digest;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import java.sql.Connection;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.stream.Collectors;
import javax.sql.DataSource;

import jakarta.validation.Validator;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.multipart.MultipartFile;

import junsik.reservation.dto.accommodation.request.CreateAccommodationRequest;
import junsik.reservation.dto.room.request.CreateRoomRequest;
import junsik.reservation.entity.media.ImportedMediaRights;
import junsik.reservation.enums.AccommodationStatus;
import junsik.reservation.enums.MediaOwnerType;
import junsik.reservation.enums.RoomStatus;
import junsik.reservation.global.exception.BusinessException;
import junsik.reservation.repository.AccommodationRepository;
import junsik.reservation.repository.RoomRepository;
import junsik.reservation.service.accommodation.AccommodationService;
import junsik.reservation.service.catalogimport.CatalogImportLedger.Mapping;
import junsik.reservation.service.catalogimport.CatalogImportLedger.Run;
import junsik.reservation.service.catalogimport.CatalogImportManifest.Entry;
import junsik.reservation.service.catalogimport.CatalogImportManifest.Key;
import junsik.reservation.service.media.CatalogMediaCacheEviction;
import junsik.reservation.service.media.MediaContentService;
import junsik.reservation.service.media.MediaManagementService;
import junsik.reservation.service.media.MediaUploadCoordinator;
import junsik.reservation.service.room.RoomService;
import tools.jackson.databind.ObjectMapper;

/** Deliberate runner only: no HTTP endpoint, scheduler, startup invocation, or delete operation. */
@Service
public class CatalogImportService {
	public enum Action { CREATE, UPDATE, SAME, CONFLICT, EXCLUDE }
	public record Decision(int index, Action action, String reason, Long localId, String observed) {}
	public record Plan(long revision, String manifestHash, String datasetHash, int resumeAt,
			String planHash, Map<Action, Long> counts, List<Decision> decisions) {}
	public record Result(long revision, String datasetHash, int nextIndex, int totalRows, int created,
			int updated, int unchanged, int conflict, int excluded, boolean complete, String lastError) {}

	private static final String LOCK = "reservation:catalog-import";
	private final CatalogImportLedger ledger;
	private final AccommodationRepository accommodations;
	private final RoomRepository rooms;
	private final AccommodationService accommodationService;
	private final RoomService roomService;
	private final CatalogMediaCacheEviction eviction;
	private final MediaManagementService media;
	private final MediaContentService content;
	private final MediaUploadCoordinator uploads;
	private final DataSource dataSource;
	private final Validator validator;
	private final ObjectMapper json;
	private final TransactionTemplate read;
	private final TransactionTemplate write;

	CatalogImportService(CatalogImportLedger ledger, AccommodationRepository accommodations, RoomRepository rooms,
			AccommodationService accommodationService, RoomService roomService, CatalogMediaCacheEviction eviction,
			MediaManagementService media, MediaContentService content, MediaUploadCoordinator uploads, DataSource dataSource, Validator validator,
			ObjectMapper json, PlatformTransactionManager manager) {
		this.ledger = ledger;
		this.accommodations = accommodations;
		this.rooms = rooms;
		this.accommodationService = accommodationService;
		this.roomService = roomService;
		this.eviction = eviction;
		this.media = media;
		this.content = content;
		this.uploads = uploads;
		this.dataSource = dataSource;
		this.validator = validator;
		this.json = json;
		this.read = new TransactionTemplate(manager);
		read.setReadOnly(true);
		read.setIsolationLevel(TransactionDefinition.ISOLATION_REPEATABLE_READ);
		this.write = new TransactionTemplate(manager);
		write.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
	}

	public Plan plan(CatalogImportManifest manifest, String fixtureToken) throws SQLException {
		try (var connection = dataSource.getConnection()) { verifyScope(connection, fixtureToken); }
		return read.execute(ignored -> preview(manifest));
	}

	public Result apply(CatalogImportManifest manifest, String fixtureToken, String expectedPlanHash, int maxSteps) throws SQLException {
		check(maxSteps > 0 && maxSteps <= CatalogImportManifest.MAX_ROWS, "step-budget");
		try (var connection = dataSource.getConnection()) {
			verifyScope(connection, fixtureToken);
			check(lock(connection, true), "catalog-import-busy");
			try {
				Plan plan = read.execute(ignored -> preview(manifest));
				check(Objects.equals(expectedPlanHash, plan.planHash()), "stale-plan");
				write.executeWithoutResult(ignored -> { if (!sameRun(ledger.latest(), manifest)) ledger.begin(manifest); });
				int end = Math.min(plan.resumeAt() + maxSteps, manifest.entries().size());
				var ownAlbumRevisions = new HashMap<Key, String>();
				for (int index = plan.resumeAt(); index < end; index++) {
					final int row = index;
					var entry = manifest.entries().get(index);
					var reviewed = plan.decisions().get(row - plan.resumeAt());
					try {
						// Do not nest a transaction around the file coordinator's durable intent.
						if (entry.asset() != null) {
							Action result = reviewed.action() == Action.CONFLICT ? Action.CONFLICT :
									applyMedia(row, entry, reviewed, ownAlbumRevisions);
							write.executeWithoutResult(ignored -> advance(manifest, row, result));
						} else {
							write.executeWithoutResult(ignored -> {
								var decision = decide(row, entry, Set.of(), true);
								if (decision.action() != reviewed.action() && decision.action() != Action.CONFLICT)
									throw new IllegalStateException("reviewed-catalog-action-changed");
								applyCatalog(entry, decision);
								advance(manifest, row, decision.action());
							});
						}
					} catch (RuntimeException | IOException failure) {
						String error = entry.asset() == null ? "catalog-step-failed" : "media-step-failed";
						write.executeWithoutResult(ignored -> ledger.fail(manifest.revision(), row, error));
						break;
					}
				}
				return read.execute(ignored -> result(ledger.latest()));
			} finally {
				lock(connection, false);
			}
		}
	}

	static void verifyScope(Connection connection, String token) throws SQLException {
		var server = connection.getMetaData();
		check(token != null && token.matches("[a-f0-9]{32}") && "reservation_integration".equals(connection.getCatalog())
				&& "MySQL".equals(server.getDatabaseProductName()) && server.getDatabaseMajorVersion() == 8
				&& server.getDatabaseMinorVersion() == 4, "isolated-import-scope-required");
		try (var stmt = connection.prepareStatement("""
				SELECT g.fixture_token FROM catalog_import_guard g
				WHERE g.id=1 AND EXISTS (SELECT 1 FROM flyway_schema_history WHERE version='5' AND success=1)
				"""); var rows = stmt.executeQuery()) {
			check(rows.next() && token.equals(rows.getString(1)), "isolated-import-scope-required");
		}
	}

	private static boolean lock(Connection connection, boolean acquire) throws SQLException {
		try (var statement = connection.prepareStatement(acquire ? "SELECT GET_LOCK(?, 5)" : "SELECT RELEASE_LOCK(?)")) {
			statement.setString(1, LOCK);
			try (var result = statement.executeQuery()) { return result.next() && result.getInt(1) == 1; }
		}
	}

	private Plan preview(CatalogImportManifest manifest) {
		var last = ledger.latest();
		int next = 0;
		if (last != null && sameRun(last, manifest)) {
			check(last.manifestHash().equals(manifest.manifestHash()) && last.datasetHash().equals(manifest.datasetHash())
					&& last.total() == manifest.entries().size(), "different-manifest-for-revision");
			next = last.next();
		} else if (last != null) {
			check(last.revision() < manifest.revision(), "stale-revision");
			check(last.complete(), "resume-existing-revision");
		}
		var pendingParents = new HashSet<Key>();
		var decisions = new ArrayList<Decision>();
		for (int index = next; index < manifest.entries().size(); index++) {
			var entry = manifest.entries().get(index);
			var decision = decide(index, entry, pendingParents, false);
			decisions.add(decision);
			if (entry.asset() == null && decision.action == Action.CREATE && entry.key().kind() == MediaOwnerType.ACCOMMODATION)
				pendingParents.add(entry.key());
		}
		String hash = fingerprint(List.of(manifest.revision(), manifest.manifestHash(), next, decisions));
		var counts = decisions.stream().collect(Collectors.groupingBy(Decision::action, Collectors.counting()));
		return new Plan(manifest.revision(), manifest.manifestHash(), manifest.datasetHash(), next, hash, counts, List.copyOf(decisions));
	}

	private static boolean sameRun(Run last, CatalogImportManifest manifest) {
		return last != null && last.revision() == manifest.revision();
	}

	private Decision decide(int index, Entry entry, Set<Key> pendingParents, boolean lock) {
		if (!"valid".equals(entry.status())) return decision(index, Action.EXCLUDE, "normalization-" + entry.status(), null, null);
		var mapping = ledger.mapping(entry.key());
		if (entry.asset() != null) return mediaDecision(index, entry, mapping);
		if (!valid(entry)) return decision(index, Action.CONFLICT, "invalid-product-fields", mapping, null);
		var parent = entry.parent() == null ? null : ledger.mapping(entry.parent());
		if (entry.parent() != null && parent == null && !pendingParents.contains(entry.parent()))
			return decision(index, Action.CONFLICT, "parent-not-mapped", mapping, null);
		if (mapping == null) return decision(index, Action.CREATE, "new-external-id", null, parent == null ? null : parent.id() + "");
		String current;
		if (entry.key().kind() == MediaOwnerType.ACCOMMODATION) {
			var owner = (lock ? accommodations.lockForMedia(mapping.id()) : accommodations.findById(mapping.id())).orElseThrow();
			current = fingerprint(List.of(owner.getName(), owner.getDescription()));
		} else {
			var owner = (lock ? rooms.lockForMedia(mapping.id()) : rooms.findById(mapping.id())).orElseThrow();
			if (parent == null || !owner.getAccommodation().getId().equals(parent.id()))
				return decision(index, Action.CONFLICT, "mapped-parent-changed", mapping, null);
			current = fingerprint(List.of(owner.getName()));
		}
		if (!current.equals(mapping.appliedHash())) return decision(index, Action.CONFLICT, "admin-edit-preserved", mapping, current);
		return entryHash(entry).equals(current) ? decision(index, Action.SAME, "same-owned-fields", mapping, current)
				: decision(index, Action.UPDATE, "source-text-changed", mapping, current);
	}

	private boolean valid(Entry entry) {
		try {
			Object request = createRequest(entry);
			if (!validator.validate(request).isEmpty()) return false;
			if (request instanceof CreateAccommodationRequest item)
				return "대한민국".equals(item.country()) && "Asia/Seoul".equals(item.timeZone()) && item.isOperatingTimeValid();
			var price = ((CreateRoomRequest) request).nightlyPrice();
			return price.scale() <= 2 && price.compareTo(new java.math.BigDecimal("9999999999.99")) <= 0;
		} catch (RuntimeException invalid) { return false; }
	}

	private Object createRequest(Entry entry) {
		return entry.key().kind() == MediaOwnerType.ACCOMMODATION
				? json.treeToValue(entry.fields(), CreateAccommodationRequest.class)
				: json.treeToValue(entry.fields(), CreateRoomRequest.class);
	}

	private void applyCatalog(Entry entry, Decision decision) {
		if (decision.action() == Action.CREATE) {
			long id;
			if (createRequest(entry) instanceof CreateAccommodationRequest request) {
				id = accommodationService.create(request).accommodationId();
				accommodations.findById(id).orElseThrow().changeStatus(AccommodationStatus.INACTIVE);
				accommodations.flush();
			} else {
				id = roomService.create(ledger.mapping(entry.parent()).id(), (CreateRoomRequest) createRequest(entry)).roomId();
				rooms.findById(id).orElseThrow().changeStatus(RoomStatus.INACTIVE);
				rooms.flush();
			}
			ledger.insert(entry.key(), id, entryHash(entry));
		} else if (decision.action() == Action.UPDATE) {
			if (entry.key().kind() == MediaOwnerType.ACCOMMODATION) {
				accommodations.findById(decision.localId()).orElseThrow()
						.updateImportedText(entry.fields().path("name").asString(), entry.fields().path("description").asString());
				eviction.accommodationChanged(decision.localId());
			} else {
				rooms.findById(decision.localId()).orElseThrow().updateImportedName(entry.fields().path("name").asString());
				eviction.roomChanged(decision.localId());
			}
			ledger.recordHash(entry.key(), entryHash(entry));
		}
	}

	private Decision mediaDecision(int index, Entry entry, Mapping owner) {
		if (owner == null) return decision(index, Action.CONFLICT, "media-owner-not-yet-mapped", null, null);
		var asset = entry.asset();
		var metadata = asset.metadata();
		var rights = ImportedMediaRights.read(metadata.source(), metadata.rightsRecord());
		if (!validator.validate(metadata).isEmpty() || rights == null ||
				!rights.matches(entry.key().kind(), owner.id(), asset.sha256()))
			return decision(index, Action.CONFLICT, "media-rights-or-owner-mismatch", owner, null);
		var album = media.get(entry.key().kind(), owner.id());
		for (var item : album.images()) {
			var existing = ImportedMediaRights.read(item.source(), item.rightsRecord());
			if (existing != null && existing.sha256().equals(asset.sha256())) {
				boolean same = item.source().equals(metadata.source()) && item.rightsRecord().equals(metadata.rightsRecord());
				if (same) {
					try { content.read(item.image().mediaId()); }
					catch (BusinessException unavailable) {
						return decision(index, Action.CONFLICT, "media-reference-unreadable", owner, album.revision());
					}
				}
				return decision(index, same ? Action.SAME : Action.CONFLICT, same ? "media-already-claimed" : "media-evidence-conflict",
						owner, album.revision());
			}
		}
		return decision(index, album.images().size() < 20 ? Action.CREATE : Action.CONFLICT,
				album.images().size() < 20 ? "reviewed-media-add" : "media-album-full", owner, album.revision());
	}

	private Action applyMedia(int row, Entry entry, Decision reviewed, Map<Key, String> ownAlbumRevisions) throws IOException {
		var decision = read.execute(ignored -> mediaDecision(row, entry, ledger.mapping(entry.key())));
		String expected = ownAlbumRevisions.getOrDefault(entry.key(), reviewed.observed());
		check(decision.action() == reviewed.action() && decision.reason().equals(reviewed.reason())
				&& Objects.equals(decision.localId(), reviewed.localId()) && Objects.equals(expected, decision.observed()),
				"media-review-changed");
		if (decision.action() == Action.CREATE) {
			var bytes = CatalogImportManifest.read(entry.asset().path(), CatalogImportManifest.MAX_FILE);
			check(digest(bytes).equals(entry.asset().sha256()), "media-hash-changed");
			var album = uploads.upload(entry.key().kind(), decision.localId(), "\"" + decision.observed() + "\"",
					new ReviewedFile(bytes), entry.asset().metadata(), null);
			ownAlbumRevisions.put(entry.key(), album.revision());
		}
		return decision.action();
	}

	private record ReviewedFile(byte[] bytes) implements MultipartFile {
		@Override public String getName() { return "file"; }
		@Override public String getOriginalFilename() { return null; }
		@Override public String getContentType() { return null; }
		@Override public boolean isEmpty() { return bytes.length == 0; }
		@Override public long getSize() { return bytes.length; }
		@Override public byte[] getBytes() { return bytes; }
		@Override public ByteArrayInputStream getInputStream() { return new ByteArrayInputStream(bytes); }
		@Override public void transferTo(File file) { throw new UnsupportedOperationException(); }
	}

	private static Decision decision(int index, Action action, String reason, Mapping mapping, String observed) {
		return new Decision(index, action, reason, mapping == null ? null : mapping.id(), observed);
	}

	private String entryHash(Entry entry) {
		String name = entry.fields().path("name").asString();
		return fingerprint(entry.key().kind() == MediaOwnerType.ACCOMMODATION ?
				List.of(name, entry.fields().path("description").asString()) : List.of(name));
	}

	private String fingerprint(Object data) { return digest(json.writeValueAsBytes(data)); }

	private void advance(CatalogImportManifest manifest, int index, Action action) {
		ledger.advance(manifest.revision(), index, action, index + 1 == manifest.entries().size());
	}

	private static Result result(Run run) {
		var counts = run.counts();
		return new Result(run.revision(), run.datasetHash(), run.next(), run.total(), counts.created(), counts.updated(),
				counts.unchanged(), counts.conflict(), counts.excluded(), run.complete(), run.lastError());
	}
}
