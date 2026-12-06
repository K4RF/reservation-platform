import { createHash } from "node:crypto";

export const sha256 = (value) =>
  createHash("sha256").update(value).digest("hex");

export function seal(sql, media, capturedAt, checkpoint) {
  return {
    version: 1,
    capturedAt,
    sqlSha256: sha256(sql),
    mediaSha256: sha256(media),
    checkpointSha256: sha256(JSON.stringify(checkpoint)),
  };
}

export function verifySeal(sql, media, manifest, checkpoint) {
  if (
    !manifest ||
    manifest.version !== 1 ||
    !Number.isFinite(Date.parse(manifest.capturedAt)) ||
    manifest.sqlSha256 !== sha256(sql) ||
    manifest.mediaSha256 !== sha256(media) ||
    manifest.checkpointSha256 !== sha256(JSON.stringify(checkpoint))
  )
    throw new Error("Backup digest mismatch; restore refused");
}

// Only valid for a complete, bounded window read from the same proven topic incarnation.
// Numbers are fixture offsets; missing/expired offsets are deliberately not treated as zero.
export function compareOffsets(records, ledger, committed) {
  if (
    committed.length !== 3 ||
    committed.some((x) => !Number.isSafeInteger(x) || x < 0)
  )
    throw new Error("Missing or invalid committed offset; stop and reconcile");
  const known = new Set(ledger);
  if (known.size !== ledger.length)
    throw new Error("Duplicate ledger evidence");
  const seen = new Set();
  const counts = {
    covered: 0,
    missingBehindCommit: 0,
    duplicateIfRedelivered: 0,
    unprocessed: 0,
  };
  const next = [0, 0, 0];
  for (const r of records) {
    if (
      ![0, 1, 2].includes(r.partition) ||
      r.offset !== next[r.partition]++ ||
      seen.has(r.eventId) ||
      !/^[a-f0-9-]{36}$/.test(r.eventId)
    )
      throw new Error("Incomplete or ambiguous isolated record window");
    seen.add(r.eventId);
    const past = r.offset < committed[r.partition],
      present = known.has(r.eventId);
    counts[
      past
        ? present
          ? "covered"
          : "missingBehindCommit"
        : present
          ? "duplicateIfRedelivered"
          : "unprocessed"
    ]++;
  }
  if (
    ledger.some((id) => !seen.has(id)) ||
    committed.some((n, p) => n > next[p])
  )
    throw new Error(
      "Topic history, ledger or committed offset is outside the observed window",
    );
  return counts;
}
