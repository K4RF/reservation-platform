import { deepEqual, throws } from "node:assert/strict";
import { test } from "node:test";
import { compareOffsets, seal, verifySeal } from "./backup-evidence.mjs";

const ids = [1, 2, 3, 4].map(
  (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
);
const records = [
  { partition: 0, offset: 0, eventId: ids[0] },
  { partition: 0, offset: 1, eventId: ids[1] },
  { partition: 1, offset: 0, eventId: ids[2] },
  { partition: 2, offset: 0, eventId: ids[3] },
];

test("paired digests reject changed SQL, a mixed Media manifest and a missing timestamp", () => {
  const checkpoint = { committed: [1, 1, 1] };
  const pair = seal(
    "synthetic SQL",
    "synthetic files",
    "2026-12-06T09:00:00.000Z",
    checkpoint,
  );
  verifySeal("synthetic SQL", "synthetic files", pair, checkpoint);
  throws(
    () => verifySeal("corrupt SQL", "synthetic files", pair, checkpoint),
    /refused/,
  );
  throws(
    () => verifySeal("synthetic SQL", "different epoch", pair, checkpoint),
    /refused/,
  );
  throws(
    () =>
      verifySeal("synthetic SQL", "synthetic files", pair, {
        committed: [2, 1, 1],
      }),
    /refused/,
  );
  throws(
    () =>
      verifySeal(
        "synthetic SQL",
        "synthetic files",
        { ...pair, capturedAt: "" },
        checkpoint,
      ),
    /refused/,
  );
});

test("offset points to the next record and distinguishes missed prior effects and candidate duplicates", () => {
  deepEqual(compareOffsets(records, [ids[0], ids[2], ids[3]], [2, 1, 1]), {
    covered: 3,
    missingBehindCommit: 1,
    duplicateIfRedelivered: 0,
    unprocessed: 0,
  });
  deepEqual(compareOffsets(records, ids, [1, 1, 1]), {
    covered: 3,
    missingBehindCommit: 0,
    duplicateIfRedelivered: 1,
    unprocessed: 0,
  });
  deepEqual(compareOffsets(records, [ids[0], ids[2], ids[3]], [1, 1, 1]), {
    covered: 3,
    missingBehindCommit: 0,
    duplicateIfRedelivered: 0,
    unprocessed: 1,
  });
});

test("expired offsets, an incomplete window, unknown ledger IDs and duplicate deliveries fail closed", () => {
  throws(() => compareOffsets(records, ids, [null, 1, 1]), /offset/);
  throws(() => compareOffsets(records, ids, [3, 1, 1]), /outside/);
  throws(() => compareOffsets(records.slice(1), ids, [2, 1, 1]), /window/);
  throws(() => compareOffsets(records.slice(0, 3), ids, [2, 1, 0]), /outside/);
  throws(
    () =>
      compareOffsets(
        [...records, { partition: 2, offset: 1, eventId: ids[0] }],
        ids,
        [2, 1, 1],
      ),
    /ambiguous/,
  );
});
