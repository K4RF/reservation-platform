import { createHash } from "node:crypto";
import { fixtureRequestKey } from "./k6/lifecycle-cases.js";

// ReservationCreationIntent hashes the UUID's 16 network-order bytes, not its text.
const hash = key => createHash("sha256").update(Buffer.from(key.replaceAll("-", ""), "hex")).digest("hex");
export const claimRows = `SELECT JSON_OBJECT('keyHash',key_hash,'memberId',member_id,'reservationId',reservation_id,
  'active',IF(expires_at>UTC_TIMESTAMP(6),1,0)) FROM reservation_creation_claims ORDER BY id;`;

export function verifyRequestClaims(runId, records, accounts, claims) {
  const expected = new Map(records.map(({ id, ordinal, ownerIndex }) =>
    [hash(fixtureRequestKey(runId, ordinal)), { reservationId: id, memberId: accounts[ownerIndex].memberId }]));
  if (!records.length || expected.size !== records.length || claims.length !== expected.size)
    throw new Error("Synthetic creation claim count differs from verified HTTP creations");
  for (const { keyHash, reservationId, memberId, active } of claims) {
    const row = expected.get(keyHash);
    if (!row || row.memberId !== memberId || row.reservationId !== reservationId || active !== 1)
      throw new Error("Synthetic key did not resolve to its committed reservation and owner");
    expected.delete(keyHash);
  }
  return { committedClaims: claims.length, httpCreates: records.length };
}
