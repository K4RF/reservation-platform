import {
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { normalizeSynthetic } from "../catalog/normalize-rules.mjs";
import { sha256 } from "../catalog/media-download.mjs";
import { picture } from "./smoke.mjs";

const check = (ok, label) => {
  if (!ok) throw new Error("Catalog import drill: " + label);
};
const ac = (extra = {}) => ({
  provider: "import-fixture",
  contentId: "stay-1",
  name: "Import fixture hotel",
  description: "Synthetic evidence only",
  address: "Synthetic address",
  location: { provinceCode: "11", districtCode: "110" },
  checkInTime: "15:00",
  checkOutTime: "11:00",
  ...extra,
});
const rm = (extra = {}) => ({
  provider: "import-fixture",
  contentId: "stay-1",
  roomId: "room-1",
  name: "Import fixture room",
  capacity: 2,
  nightlyPrice: {
    amount: "10000",
    currency: "KRW",
    kind: "simulated",
    evidence: "fixture-price",
  },
  ...extra,
});
const protectedTables = [
  "reservations",
  "reservation_nights",
  "reservation_creation_claims",
  "reservation_cancellation_fee_snapshots",
  "room_inventories",
  "room_daily_prices",
  "accommodation_booking_policies",
  "accommodation_cancellation_policies",
  "reservation_outbox_events",
  "processed_reservation_events",
];

export async function verifyCatalogImport({
  cli,
  demo,
  sql,
  apiOrigin,
  scratch,
  mediaRoot,
}) {
  function fixture(revision, stays, rooms, asset) {
    const directory = join(scratch, "catalog-" + revision);
    mkdirSync(directory);
    const { report, ...dataset } = normalizeSynthetic({
      accommodations: stays,
      rooms,
    });
    const raw = JSON.stringify(dataset);
    const manifest = {
      version: 1,
      revision,
      classification: "synthetic",
      normalizedSha256: sha256(raw),
    };
    if (asset) {
      manifest.media = [asset];
      writeFileSync(join(directory, asset.sha256 + ".image"), picture, {
        flag: "wx",
      });
    }
    writeFileSync(join(directory, "normalized.json"), raw, { flag: "wx" });
    const review = join(directory, "review.json");
    writeFileSync(review, JSON.stringify(manifest), { flag: "wx" });
    return review;
  }
  const detail = async (kind, id) => {
    const result = await fetch(`${apiOrigin}/api/v1/${kind}/${id}`, {
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
    check(result.status === 200, "existing public detail read");
    return result.json();
  };
  async function plan(review) {
    const result = await cli(["plan", review]);
    check(
      result.code === 0 && /^[a-f0-9]{64}$/.test(result.value?.planHash),
      "preview: " + result.error,
    );
    return result.value;
  }
  const apply = (review, preview, steps = 200) =>
    cli(["apply", review, preview.planHash, String(steps)]);
  const protectedDigest = () =>
    sql("CHECKSUM TABLE " + protectedTables.join(",") + " EXTENDED;");
  const count = (table) => Number(sql("SELECT COUNT(*) FROM " + table));
  function mapped(column) {
    const value = Number(
      sql(
        `SELECT ${column} FROM catalog_import_mappings WHERE ${column} IS NOT NULL;`,
      ),
    );
    check(Number.isSafeInteger(value) && value > 0, "mapped ID expected");
    return value;
  }
  const first = fixture(
    1,
    [ac(), ac({ contentId: "held-1", location: {} })],
    [rm()],
  );
  check(
    (await cli(["plan", first], "0".repeat(32))).error ===
      "isolated-import-scope-required",
    "false guard rejected",
  );
  const review1 = await plan(first);
  check(
    review1.counts.CREATE === 2 &&
      review1.counts.EXCLUDE === 1 &&
      count("catalog_import_runs") === 0 &&
      count("accommodations") === 0 &&
      readdirSync(mediaRoot).length === 0,
    "dry-run reports create/exclude without writes",
  );
  const concurrent = await Promise.all([
    apply(first, review1, 1),
    apply(first, review1, 1),
  ]);
  const pause = concurrent.find(({ code }) => code === 2)?.value;
  check(
    pause?.nextIndex === 1 &&
      pause.created === 1 &&
      concurrent.some(
        ({ code, error }) =>
          code === 1 && ["stale-plan", "catalog-import-busy"].includes(error),
      ) &&
      count("accommodations") === 1 &&
      count("rooms") === 0,
    "concurrent plan has one writer and pauses",
  );
  const resumed = await apply(first, await plan(first));
  check(
    resumed.code === 0 &&
      resumed.value.created === 2 &&
      resumed.value.excluded === 1 &&
      count("catalog_import_mappings") === 2,
    "same revision resumes without duplicate mapping",
  );
  const roomId = mapped("room_id"),
    accommodationId = mapped("accommodation_id");
  const stable = await plan(first);
  check(
    stable.resumeAt === 3 &&
      stable.decisions.length === 0 &&
      (await apply(first, stable)).value?.created === 2 &&
      mapped("room_id") === roomId,
    "completed replay uses the existing receipt",
  );
  console.log(
    "PASS #398 read-only plan, one concurrent writer, checkpoint resume and stable IDs",
  );

  // These are owned disposable rows, to compare the whole protected set before and after import.
  sql(`
    UPDATE accommodations SET name='Administrator title' WHERE id=${accommodationId};
    UPDATE rooms SET capacity=5, nightly_price=20000, status='ACTIVE' WHERE id=${roomId};
    INSERT INTO members(id,email,password,role) VALUES(1,'import-owner@example.test','unused-synthetic','USER');
    INSERT INTO reservations(id,member_id,room_id,reservation_number,check_in_date,check_out_date,status,nightly_price_snapshot,total_amount)
      VALUES(1,1,${roomId},'RSV-20300101-0000000000000001','2030-01-02','2030-01-03','CONFIRMED',12000,12000);
    INSERT INTO reservation_nights(reservation_id,stay_date,price_snapshot) VALUES(1,'2030-01-02',12000);
    INSERT INTO room_inventories(room_id,inventory_date,total_quantity,reserved_quantity,sale_status,version)
      VALUES(${roomId},'2030-01-02',5,1,'OPEN',1);
    INSERT INTO room_daily_prices(room_id,stay_date,nightly_price) VALUES(${roomId},'2030-01-02',12000);
    INSERT INTO reservation_creation_claims(member_id,key_hash,fingerprint,reservation_id,expires_at)
      VALUES(1,REPEAT('a',64),REPEAT('b',64),1,'2060-01-01');
    INSERT INTO reservation_outbox_events(event_version,publish_attempts,aggregate_id,created_at,event_id,aggregate_type,event_type,payload,status)
      VALUES(1,1,1,'2030-01-01','import-fixture-event','RESERVATION','RESERVATION_CREATED','{}','PUBLISHED');
    INSERT INTO processed_reservation_events(aggregate_id,processed_at,event_id,event_type)
      VALUES(1,'2030-01-01','import-fixture-event','RESERVATION_CREATED');
  `);
  const beforeDigest = protectedDigest();
  const before = await detail("rooms", roomId);
  check(
    before.capacity === 5 &&
      before.nightlyPrice === 20000 &&
      before.images.length === 0,
    "warm room snapshot",
  );
  const hash = sha256(picture);
  const next = fixture(
    2,
    [ac({ name: "Source has a different title" })],
    [rm({ name: "New source room title", capacity: 3 })],
    {
      ownerType: "ROOM",
      ownerKey: ["import-fixture", "stay-1", "room-1"],
      sha256: hash,
      metadata: {
        altText: "Synthetic 398 fixture",
        source:
          "https://commons.wikimedia.org/wiki/File:Synthetic_398_fixture.png",
        rightsRecord:
          "media-credit-v1:" +
          JSON.stringify({
            title: "Synthetic 398 fixture",
            author: "Fixture",
            license: "CC_BY_4_0",
            checkedAt: "2026-10-01T00:00:00Z",
            evidenceRef: "isolated-rights",
            matchRef: "isolated-owner",
            ownerType: "ROOM",
            ownerId: roomId,
            sha256: hash,
            storageAllowed: true,
            publishAllowed: true,
            reencodeAllowed: true,
            resizeAllowed: true,
            cropAllowed: true,
          }),
      },
    },
  );
  const review2 = await plan(next);
  check(
    review2.counts.CONFLICT === 1 &&
      review2.counts.UPDATE === 1 &&
      review2.counts.CREATE === 1,
    "updated plan includes admin conflict",
  );
  const holding = join(scratch, "safe-media-holding");
  renameSync(mediaRoot, holding);
  writeFileSync(mediaRoot, "intentional storage failure", { flag: "wx" });
  try {
    const failed = await apply(next, review2);
    check(
      failed.code === 2 &&
        failed.value?.updated === 1 &&
        failed.value.nextIndex === 2 &&
        failed.value.lastError === "media-step-failed" &&
        count("catalog_media") === 0,
      "storage failure leaves completed catalog rows and a retryable media cursor",
    );
  } finally {
    unlinkSync(mediaRoot);
    renameSync(holding, mediaRoot);
  }
  const recovered = await apply(next, await plan(next));
  check(
    recovered.code === 0 &&
      recovered.value.created === 1 &&
      count("catalog_media") === 1 &&
      readdirSync(mediaRoot).length === 1,
    "media resumes with durable reference",
  );
  const fresh = await detail("rooms", roomId);
  const hotel = await detail("accommodations", accommodationId);
  check(
    hotel.name === "Administrator title" &&
      fresh.name === "New source room title" &&
      fresh.capacity === 5 &&
      fresh.nightlyPrice === 20000 &&
      fresh.status === "ACTIVE" &&
      fresh.representativeImage.attribution.author === "Fixture",
    "warm cache refresh preserves administrator fields and credits",
  );
  const image = await fetch(apiOrigin + fresh.representativeImage.url, {
    signal: AbortSignal.timeout(10000),
  });
  check(
    image.status === 200 &&
      image.headers.get("content-type") === "image/png" &&
      (await image.arrayBuffer()).byteLength > 0,
    "existing media content endpoint",
  );
  check(
    readFileSync(join(mediaRoot, readdirSync(mediaRoot)[0])).length > 0 &&
      beforeDigest === protectedDigest() &&
      mapped("room_id") === roomId,
    "stays, claims, inventory and events unchanged",
  );
  const stale = await cli(["plan", first]);
  check(
    stale.code === 1 && stale.error === "stale-revision",
    "old revision rejected",
  );
  const omitted = fixture(
    3,
    [ac({ contentId: "omitted-marker", location: {} })],
    [],
  );
  const last = await apply(omitted, await plan(omitted));
  check(
    last.code === 0 &&
      last.value.excluded === 1 &&
      count("catalog_media") === 1 &&
      count("catalog_import_mappings") === 2 &&
      beforeDigest === protectedDigest(),
    "omission never implies removal",
  );
  const replay = fixture(
    4,
    [ac({ contentId: "replay-marker", location: {} })],
    [],
    JSON.parse(readFileSync(next, "utf8")).media[0],
  );
  const storedName = readdirSync(mediaRoot)[0];
  const ghost = join(scratch, "unavailable-image.png");
  renameSync(join(mediaRoot, storedName), ghost);
  try {
    check(
      (await plan(replay)).decisions[1]?.reason ===
        "media-reference-unreadable",
      "a referenced but missing file is not a successful replay",
    );
  } finally {
    renameSync(ghost, join(mediaRoot, storedName));
  }
  const mediaReplay = await apply(replay, await plan(replay));
  check(
    mediaReplay.code === 0 &&
      mediaReplay.value.unchanged === 1 &&
      (await detail("rooms", roomId)).representativeImage.mediaId ===
        fresh.representativeImage.mediaId &&
      count("catalog_media") === 1 &&
      beforeDigest === protectedDigest(),
    "reconciled replay keeps the same Media ID",
  );
  console.log(
    "PASS #398 administrator edits, stale manifests, media failure/resume, warm detail and reserved history",
  );

  const { verifyCatalogDemo } = await import("./catalog-demo.mjs");
  const eligible = fixture(5, [ac()], [rm({ name: fresh.name })]);
  check(
    (await apply(eligible, await plan(eligible))).code === 0,
    "eligible import completed",
  );
  await verifyCatalogDemo({
    demo,
    sql,
    apiOrigin,
    scratch,
    roomId,
    accommodationId,
    eligible,
    stale: first,
  });
  const { verifyCatalogReleaseBoundaries } =
    await import("./catalog-release-rehearsal.mjs");
  await verifyCatalogReleaseBoundaries({
    cli,
    sql,
    scratch,
    mediaRoot,
    protectedTables,
  });
}
