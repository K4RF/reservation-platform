package junsik.reservation.service.catalogimport;

import java.util.List;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import junsik.reservation.enums.MediaOwnerType;
import junsik.reservation.service.catalogimport.CatalogImportManifest.Key;

@Component
class CatalogImportLedger {
	private final JdbcTemplate jdbc;

	CatalogImportLedger(JdbcTemplate jdbc) { this.jdbc = jdbc; }

	record Mapping(long id, String appliedHash) {}
	record Counts(int created, int updated, int unchanged, int conflict, int excluded) {}
	record Run(long revision, String manifestHash, String datasetHash, int next, int total,
			Counts counts, boolean complete, String lastError) {}

	Mapping mapping(Key key) {
		var rows = jdbc.query("""
				SELECT COALESCE(accommodation_id, room_id), applied_sha256
				FROM catalog_import_mappings WHERE provider=? AND entity_kind=? AND external_key=?
				""", (rs, row) -> new Mapping(rs.getLong(1), rs.getString(2)), key.provider(), key.kind().name(), key.externalKey());
		return rows.isEmpty() ? null : rows.getFirst();
	}

	void insert(Key key, long id, String hash) {
		jdbc.update("""
				INSERT INTO catalog_import_mappings(provider, entity_kind, external_key, accommodation_id, room_id, applied_sha256)
				VALUES (?, ?, ?, ?, ?, ?)
				""", key.provider(), key.kind().name(), key.externalKey(),
				key.kind() == MediaOwnerType.ACCOMMODATION ? id : null,
				key.kind() == MediaOwnerType.ROOM ? id : null, hash);
	}

	void recordHash(Key key, String hash) {
		jdbc.update("""
				UPDATE catalog_import_mappings SET applied_sha256=? WHERE provider=? AND entity_kind=? AND external_key=?
				""", hash, key.provider(), key.kind().name(), key.externalKey());
	}

	Run latest() {
		List<Run> rows = jdbc.query("""
				SELECT revision, manifest_sha256, dataset_sha256, next_index, total_rows, created_count, updated_count,
					unchanged_count, conflict_count, excluded_count, completed_at, last_error
				FROM catalog_import_runs ORDER BY revision DESC LIMIT 1
				""", (rs, row) -> new Run(rs.getLong(1), rs.getString(2), rs.getString(3), rs.getInt(4), rs.getInt(5),
						new Counts(rs.getInt(6), rs.getInt(7), rs.getInt(8), rs.getInt(9), rs.getInt(10)),
						rs.getTimestamp(11) != null, rs.getString(12)));
		return rows.isEmpty() ? null : rows.getFirst();
	}

	void begin(CatalogImportManifest manifest) {
		jdbc.update("INSERT INTO catalog_import_runs(revision, manifest_sha256, dataset_sha256, total_rows) VALUES (?, ?, ?, ?)",
				manifest.revision(), manifest.manifestHash(), manifest.datasetHash(), manifest.entries().size());
	}

	void advance(long revision, int index, CatalogImportService.Action action, boolean finished) {
		int changed = jdbc.update("""
				UPDATE catalog_import_runs SET next_index=?, created_count=created_count+?, updated_count=updated_count+?,
					unchanged_count=unchanged_count+?, conflict_count=conflict_count+?, excluded_count=excluded_count+?,
					last_error=NULL, completed_at=IF(?, CURRENT_TIMESTAMP(6), NULL)
				WHERE revision=? AND next_index=?
				""", index + 1, action == CatalogImportService.Action.CREATE ? 1 : 0, action == CatalogImportService.Action.UPDATE ? 1 : 0,
				action == CatalogImportService.Action.SAME ? 1 : 0, action == CatalogImportService.Action.CONFLICT ? 1 : 0,
				action == CatalogImportService.Action.EXCLUDE ? 1 : 0, finished, revision, index);
		if (changed != 1) throw new IllegalStateException("checkpoint-changed");
	}

	void fail(long revision, int index, String error) {
		jdbc.update("UPDATE catalog_import_runs SET last_error=? WHERE revision=? AND next_index=?", error, revision, index);
	}
}
