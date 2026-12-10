import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const check = (ok, label) => {
  if (!ok) throw new Error("Catalog demo drill: " + label);
};

export async function verifyCatalogDemo({
  demo,
  sql,
  apiOrigin,
  scratch,
  roomId,
  accommodationId,
  eligible,
  stale,
}) {
  const day = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    dateStyle: "short",
  }).format(new Date());
  const night = (offset) =>
    new Date(Date.parse(day + "T00:00:00Z") + offset * 86_400_000)
      .toISOString()
      .slice(0, 10);
  const file = join(scratch, "demo-window.json");
  const review = (changes = {}) =>
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        classification: "synthetic-demo",
        roomKey: ["import-fixture", "stay-1", "room-1"],
        firstNight: night(0),
        nights: 4,
        basePrice: "20000",
        dailyPrice: "19000.25",
        quantity: 3,
        bookingPolicy: true,
        ...changes,
      }),
    );
  const plan = (source = eligible) => demo(["plan", source, file]);
  const apply = (hash) => demo(["apply", eligible, file, hash]);
  const inspect = async () => {
    const result = await plan();
    check(
      result.code === 0 && /^[0-9a-f]{64}$/.test(result.value?.planHash),
      "plan: " + result.error,
    );
    return result.value;
  };
  review();
  check(
    (await demo(["plan", eligible, file], "0".repeat(32))).error ===
      "isolated-import-scope-required",
    "wrong fixture token",
  );
  check(
    (await plan(stale)).error === "stale-import-review",
    "stale import receipt",
  );
  review({ roomKey: ["import-fixture", "stay-1", "unmatched"] });
  check((await plan()).error === "unverified-demo-room", "unknown room");
  review({ nights: 181 });
  check(
    (await plan()).error === "invalid-demo-review",
    "bounded to 180 nights",
  );
  review({ firstNight: night(178), nights: 3 });
  check(
    (await plan()).error === "outside-demo-window",
    "far-future window refused",
  );
  review({ basePrice: "10000" });
  check(
    (await plan()).error === "stale-room-facts",
    "old source base price cannot overwrite admin price",
  );
  review();
  sql(
    `UPDATE accommodations SET check_in_time=NULL, check_out_time=NULL WHERE id=${accommodationId};`,
  );
  check(
    (await plan()).error === "stale-room-facts",
    "missing operating hours held without defaults",
  );
  sql(
    `UPDATE accommodations SET check_in_time='15:00', check_out_time='11:00', status='ACTIVE' WHERE id=${accommodationId};`,
  );

  // A real, pre-existing occupied row plus an intentionally inconsistent later date in this disposable database.
  sql(`INSERT INTO reservations(id,member_id,room_id,reservation_number,check_in_date,check_out_date,status,nightly_price_snapshot,total_amount)
    VALUES(2,1,${roomId},'RSV-20300101-0000000000000002','${night(0)}','${night(1)}','CONFIRMED',12345,12345),
          (3,1,${roomId},'RSV-20300101-0000000000000003','${night(3)}','${night(4)}','CONFIRMED',12345,12345);
    INSERT INTO room_inventories(room_id,inventory_date,total_quantity,reserved_quantity,sale_status,version)
    VALUES(${roomId},'${night(0)}',7,1,'CLOSED',8);
    INSERT INTO room_daily_prices(room_id,stay_date,nightly_price) VALUES(${roomId},'${night(0)}',12345);`);
  const reservations = () =>
    sql(
      "CHECKSUM TABLE reservations, reservation_nights, reservation_creation_claims, reservation_outbox_events EXTENDED;",
    );
  const before = reservations();
  check(
    (await plan()).error === "occupied-date-missing-inventory",
    "occupied missing inventory never reopened",
  );
  sql(`INSERT INTO room_inventories(room_id,inventory_date,total_quantity,reserved_quantity,sale_status,version)
    VALUES(${roomId},'${night(3)}',5,1,'OPEN',1);`);
  const first = await inspect();
  check(
    first.priceDates.length === 3 &&
      first.inventoryDates.length === 2 &&
      first.addBookingPolicy &&
      sql("SELECT COUNT(*) FROM catalog_demo_batches") === "0",
    "plan previews additions without writes",
  );
  sql(
    `INSERT INTO room_daily_prices(room_id,stay_date,nightly_price) VALUES(${roomId},'${night(1)}',17000);`,
  );
  check(
    (await apply(first.planHash)).error === "stale-plan",
    "administrator insert invalidates preview",
  );
  const next = await inspect();
  const writes = await Promise.all([
    apply(next.planHash),
    apply(next.planHash),
  ]);
  check(
    writes.filter(({ code }) => code === 0).length === 1,
    "one competing plan commits",
  );
  const replay = await inspect();
  check(
    replay.priceDates.length === 0 &&
      replay.inventoryDates.length === 0 &&
      !replay.addBookingPolicy &&
      (await apply(replay.planHash)).code === 0 &&
      sql("SELECT COUNT(*) FROM catalog_demo_batches") === "1",
    "replay does not overwrite or add receipt",
  );

  sql(`UPDATE accommodation_booking_policies SET max_stay_nights=5 WHERE accommodation_id=${accommodationId};
    UPDATE room_daily_prices SET nightly_price=21000 WHERE room_id=${roomId} AND stay_date='${night(2)}';`);
  review({ firstNight: night(2), nights: 178, dailyPrice: "19500" });
  const extension = await inspect();
  check(
    extension.priceDates.length === 176 &&
      extension.inventoryDates.length === 176 &&
      !extension.addBookingPolicy &&
      (await apply(extension.planHash)).code === 0,
    "extend only inside 180-night horizon",
  );
  check(
    before === reservations() &&
      sql(
        `SELECT CONCAT(total_quantity,':',reserved_quantity,':',sale_status,':',version) FROM room_inventories WHERE room_id=${roomId} AND inventory_date='${night(0)}'`,
      ) === "7:1:CLOSED:8" &&
      sql(
        `SELECT max_stay_nights FROM accommodation_booking_policies WHERE accommodation_id=${accommodationId}`,
      ) === "5" &&
      sql(
        "SELECT SUM(prices_added), SUM(inventory_added) FROM catalog_demo_batches",
      ) === "178\t178",
    "occupied rows, history and administrator policy preserved",
  );

  async function request(
    path,
    { expected = 200, method = "GET", body, token } = {},
  ) {
    const headers = {
      ...(body && { "Content-Type": "application/json" }),
      ...(token && { Authorization: `Bearer ${token}` }),
    };
    const result = await fetch(apiOrigin + "/api/v1" + path, {
      method,
      headers,
      body: body && JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
    check(
      result.status === expected,
      `expected ${expected}, got ${result.status}: ${path}`,
    );
    return result.json();
  }
  const stay = `/accommodations/${accommodationId}`,
    room = `/rooms/${roomId}`;
  const dates = `checkInDate=${night(1)}&checkOutDate=${night(3)}&guestCount=2`;
  check(
    (
      await request(
        "/accommodations?status=ACTIVE&page=0&size=2&sortBy=ID&direction=ASC",
      )
    ).content[0]?.accommodationId === accommodationId &&
      (await request("/accommodations?status=ACTIVE&" + dates)).content[0]
        ?.accommodationId === accommodationId &&
      (await request(stay + "/rooms/available?" + dates)).content[0]?.roomId ===
        roomId,
    "Home and dated Search/Detail use API data",
  );
  check(
    (await request(stay)).timeZone === "Asia/Seoul" &&
      (await request(room)).nightlyPrice === 20000 &&
      (await request(stay + "/booking-policy")).maxStayNights === 5 &&
      (await request(room + "/prices/" + night(2))).nightlyPrice === 21000 &&
      (await request(room + "/prices/" + night(179))).nightlyPrice === 19500 &&
      (await request(room + "/prices/" + night(180))).source === "DEFAULT",
    "source fields, existing daily rates, extension and base fallback through API",
  );

  const user = {
    email: "demo-owner@example.test",
    password: randomBytes(16).toString("hex"),
  };
  const admin = { ...user, email: "demo-admin@example.test" };
  for (const body of [user, admin])
    await request("/members", { expected: 201, method: "POST", body });
  sql("UPDATE members SET role='ADMIN' WHERE email='demo-admin@example.test'");
  const ownerSession = await request("/auth/login", {
    method: "POST",
    body: user,
  });
  const adminSession = await request("/auth/login", {
    method: "POST",
    body: admin,
  });
  await request(
    `${room}/inventories?startDate=${night(0)}&endDate=${night(3)}`,
    { token: adminSession.accessToken },
  );
  const booking = await request("/reservations", {
    expected: 201,
    method: "POST",
    token: ownerSession.accessToken,
    body: {
      roomId,
      guestCount: 2,
      checkInDate: night(1),
      checkOutDate: night(3),
      representativeGuest: {
        name: "Synthetic Guest",
        email: "guest@example.test",
        phone: "010-0000-0000",
      },
    },
  });
  const stored = await request("/reservations/" + booking.reservationId, {
    token: ownerSession.accessToken,
  });
  check(
    stored.status === "CONFIRMED" &&
      stored.totalAmount === 38000 &&
      stored.nights.length === 2,
    "demo booking saves exact date price snapshots",
  );
  console.log(
    "PASS #399 isolated dry run, stale/collision guards, repeat/extension, protected history and public/admin/booking HTTP reads",
  );
}
