// Only the runner's private Compose network can resolve backend. No caller-supplied URL.
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { catalogRows, matrix, matches } from "./catalog-cases.mjs";
import { detailBurstCases, detailCases, detailMatches } from "./detail-cases.mjs";
import { localDay, stayMatches, stayMatrix, stayRows, zones } from "./stay-cases.mjs";
import { creationAccounts } from "./creation-cases.mjs";
import { changeBody, createBody, historyDefinitions, historyMatches, historySeedCount,
  historyPageSize, historyDeepPage, stay } from "./lifecycle-cases.mjs";

const origin = "http://backend:8080";
const privateFile = "/private/input.json";
const adminFile = "/private/admin.json";
const runId = process.env.LOAD_ID;
const guest = {
  name: "Synthetic fixture",
  email: "synthetic-guest@example.test",
  phone: "010-0000-0000",
};
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAABgAAAAMCAYAAAB4MH11AAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAAoSURBVDhPY/j//8N/WmIGdAFq42FggVvTlv+0xKMWEMSjFhDENLcAAHQnVU4wDObtAAAAAElFTkSuQmCC",
  "base64",
);

function ensure(value, label) {
  if (!value) throw new Error(label);
  return value;
}

async function api(path, { method = "GET", body, token, status = 200, tag, headers = {}, measureJson = false, peer = false, timeout = 8000 } = {}) {
  if (!path.startsWith("/") || path.startsWith("//")) throw new Error("Invalid fixture path");
  const multipart = body instanceof FormData;
  let response;
  try {
    response = await fetch((peer ? "http://backend-peer:8080" : origin) + "/api/v1" + path, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(timeout),
      headers: {
        ...(token ? { Authorization: "Bearer " + token } : {}),
        ...(body && !multipart ? { "Content-Type": "application/json" } : {}),
        ...headers,
      },
      body: body && !multipart ? JSON.stringify(body) : body,
    });
  } catch {
    throw new Error("Transport failure in " + (tag ?? method) + "; no replay");
  }
  if (!(Array.isArray(status) ? status.includes(response.status) : response.status === status)) {
    await response.body?.cancel();
    throw new Error((tag ?? method) + " returned HTTP " + response.status);
  }
  if (measureJson) {
    const json = await response.text();
    return { data: JSON.parse(json), bytes: Buffer.byteLength(json) };
  }
  const data = response.headers.get("content-type")?.includes("json")
    ? await response.json()
    : await response.arrayBuffer();
  return { data, headers: response.headers, status: response.status };
}
const get = async (path, token) => (await api(path, { token })).data;
const post = async (path, body, token, tag) =>
  (await api(path, { method: "POST", body, token, status: 201, tag })).data;
const login = async (body) => {
  const { data } = await api("/auth/login", { method: "POST", body, tag: "fixture login" });
  return ensure(data.accessToken, "Missing fixture access token");
};
function credentials(index) {
  return { email: "load-" + index + "@example.test", password: randomBytes(20).toString("hex") };
}
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
function save(path, value) {
  // Only the fixture and pinned generator see this volume; no secrets in results or stdout.
  writeFileSync(path, JSON.stringify(value), { flag: "wx", mode: 0o644 });
}

async function upload(path, token) {
  const album = await api(path, { token });
  const revision = ensure(album.headers.get("etag"), "Missing fixture album revision");
  const body = new FormData();
  body.append("file", new Blob([png], { type: "image/png" }), "synthetic.png");
  body.append("metadata", new Blob([JSON.stringify({
    altText: "Synthetic test image", source: "Generated color bars", rightsRecord: "Synthetic load fixture",
  })], { type: "application/json" }));
  await api(path, { method: "POST", body, token, headers: { "If-Match": revision }, status: 201, tag: "media seed" });
}

const detailAdminFile = "/private/detail-admin.json";
async function seed(seedNumber, firstDay, profile, recovery) {
  const admin = await login(read(adminFile));
  unlinkSync(adminFile);
  if (profile === "detail-lifecycle") save(detailAdminFile, { runId, admin });
  const lifecycle = profile.startsWith("lifecycle-") || profile.startsWith("final-");
  const days = Array.from({ length: 5 }, (_, n) =>
    new Date(Date.parse(firstDay + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10),
  );
  const accommodations = [], rooms = [], accounts = [];
  const locations = [
    ["대한민국", "서울특별시", "종로구", "Asia/Seoul"],
    ["대한민국", "서울특별시", "강남구", "Asia/Seoul"],
    ["대한민국", "제주특별자치도", "서귀포시", "Asia/Seoul"],
    ["미국", "New York", "Manhattan", "America/New_York"],
  ];
  for (let h = 0; h < 8; h++) {
    const [country, city, region, timeZone] = locations[h % locations.length];
    const hotel = await post("/accommodations", {
      name: "Load fixture " + seedNumber + "-" + h,
      description: "Synthetic catalog",
      country, city, region, address: "Fixture address",
      checkInTime: "15:00:00", checkOutTime: "11:00:00", timeZone,
      amenities: h % 2 === 0 ? ["PARKING", "BREAKFAST"] : ["PARKING"],
    }, admin, "accommodation seed");
    const accommodationId = ensure(hotel.accommodationId, "Missing accommodation ID");
    accommodations.push({ id: accommodationId, city, timeZone });
    const path = "/accommodations/" + accommodationId;
    if (h % 2 === 0) {
      await post(path + "/booking-policy", {
        minStayNights: 1, maxStayNights: 4, minAdvanceBookingDays: 0, maxAdvanceBookingDays: 180,
      }, admin, "booking policy seed");
      await post(path + "/cancellation-policy", {
        freeCancellationDaysBeforeCheckIn: 7, cancellationDeadlineDaysBeforeCheckIn: 1,
        feeRules: [{ minDaysBeforeCheckIn: 1, feeRatePercent: 30 }],
      }, admin, "cancellation policy seed");
      await upload(path + "/media", admin);
    }
    for (let r = 0; r < 3; r++) {
      const price = 10000 + (seedNumber * 37 + h * 131 + r * 17) % 7000;
      const room = await post(path + "/rooms", {
        name: "Room " + r,
        capacity: 2 + r,
        nightlyPrice: price,
        amenities: r === 0 ? ["WIFI", "AIR_CONDITIONER"] : ["WIFI"],
        ...(r === 0 ? { metadata: { bedConfiguration: "Queen", areaSquareMeters: 28.5, view: "Courtyard" } } : {}),
      }, admin, "room seed");
      const roomId = ensure(room.roomId, "Missing room ID");
      const roomPath = "/rooms/" + roomId;
      const lastUnit = h === 7 && r === 2;
      rooms.push({ id: roomId, parent: accommodationId, price, firstPrice: price + 1000,
        ...(lifecycle ? { thirdPrice: price + 1800 } : {}) });
      for (const inventoryDate of days)
        await post(roomPath + "/inventories", { inventoryDate,
          totalQuantity: lifecycle && h === 2 && r === 1 && inventoryDate === days[2] ? 0 : lastUnit ? 1 : 32,
        }, admin, "inventory seed");
      await post(roomPath + "/prices", { stayDate: days[0], nightlyPrice: price + 1000 }, admin, "price seed");
      if (lifecycle) await post(roomPath + "/prices", { stayDate: days[2], nightlyPrice: price + 1800 }, admin, "lifecycle override seed");
      if (h % 2 === 0 && r === 0) await upload(roomPath + "/media", admin);
    }
  }
  const accountCount = profile.startsWith("create-") ? creationAccounts : 8;
  for (let i = 0; i < accountCount; i++) {
    const user = credentials(i);
    const member = await post("/members", user, undefined, "member seed");
    if (i === 0 && (profile === "smoke" || recovery)) {
      const { data } = await api("/auth/login", { method: "POST", body: user, tag: "fault fixture login" });
      ensure(data.accessToken && data.refreshToken, "Missing fault fixture tokens");
      save("/private/fault-auth.json", { runId, user, refreshToken: data.refreshToken });
      accounts.push({ memberId: member.memberId, token: data.accessToken });
    } else accounts.push({ memberId: member.memberId, token: await login(user) });
  }
  for (let i = 0; i < 4; i++) {
    const room = rooms[i * 3 + 1];
    const reservation = await post("/reservations", {
      roomId: room.id, checkInDate: days[0], checkOutDate: days[2], guestCount: 2, representativeGuest: guest,
    }, accounts[i].token, "reservation seed");
    ensure(reservation.totalAmount === room.firstPrice + room.price, "Seed price snapshot mismatch");
    accounts[i].reservationId = reservation.reservationId;
  }
  // The four original reservations keep their earlier policies; new lifecycle writes pay 30%.
  if (lifecycle) for (const [i, { id }] of accommodations.entries()) {
    await api("/accommodations/" + id + "/cancellation-policy", {
      method: i % 2 === 0 ? "PUT" : "POST", status: i % 2 === 0 ? 200 : 201, token: admin,
      tag: "lifecycle current cancellation policy seed",
      body: { freeCancellationDaysBeforeCheckIn: 180, cancellationDeadlineDaysBeforeCheckIn: 1,
        feeRules: [{ minDaysBeforeCheckIn: 1, feeRatePercent: 30 }] },
    });
  }
  const endDate = new Date(Date.parse(firstDay + "T00:00:00Z") + 5 * 86400000).toISOString().slice(0, 10);
  const fixture = { runId, accommodations, rooms, accounts, days, endDate, guest };
  save(privateFile, fixture);
  // Fingerprint the deterministic input, excluding auth, IDs, timestamps and reservation numbers.
  console.log(JSON.stringify({
    seed: seedNumber, days, counts: { accommodations: 8, rooms: 24, media: 8,
      metadata: 8, bookingPolicies: 4, cancellationPolicies: lifecycle ? 8 : 4, inventories: 120,
      dailyPrices: lifecycle ? 48 : 24, members: accountCount + 1, reservations: 4 },
    fingerprint: createHash("sha256").update(JSON.stringify({
      seedNumber, locations, days, prices: rooms.map(({ price }) => price),
      ...(lifecycle ? { lifecycle: { fee: 30, freeAt: 180, thirdDayOffset: 1800 } } : {}),
    })).digest("hex"),
  }));
}

async function smoke(cache) {
  const fixture = read(privateFile);
  ensure(fixture.runId === runId, "Fixture ownership mismatch");
  const { accommodations, rooms, accounts, days } = fixture;
  const owner = accounts[0];
  const original = await get("/reservations/" + owner.reservationId, owner.token);
  await api("/reservations/" + owner.reservationId, { token: accounts[1].token, status: 403 });
  ensure(original.memberId === owner.memberId && original.status === "CONFIRMED", "Owner smoke mismatch");
  ensure((await get("/accommodations?size=5")).totalElements === 8, "Catalog smoke mismatch");
  const target = accommodations[0];
  const available = await get("/accommodations/" + target.id + "/rooms/available?" +
    new URLSearchParams({ checkInDate: days[0], checkOutDate: days[2], guestCount: 2 }));
  ensure(available.content.length === 3, "Availability smoke mismatch");
  if (cache === "warm") {
    for (const { id } of accommodations) await get("/accommodations/" + id);
    for (const { id } of rooms) await get("/rooms/" + id);
  }
  console.log(JSON.stringify({ passed: true, cache }));
}

const catalogFile = "/private/catalog.json";
async function checkCatalogCase(test) {
  const data = (await api(test.path, { tag: test.name })).data;
  if (!matches(test, data))
    throw new Error("Catalog contract failed: " + test.name);
  return Array.isArray(data) ? data.length : data.totalElements;
}

async function catalogPreflight(seedNumber, size) {
  const { days, runId: owner } = read(privateFile);
  ensure(owner === runId, "Catalog fixture ownership mismatch");
  const cases = matrix(catalogRows(seedNumber, size), days);
  const totals = {};
  for (const test of [...cases.search, ...cases.suggest, cases.control])
    totals[test.name] = await checkCatalogCase(test);
  for (const test of Object.values(cases.selections)) await checkCatalogCase(test);
  save(catalogFile, { runId, size, cases });
  console.log(JSON.stringify({ totals, selectionCount: Object.keys(cases.selections).length,
    deepPage: cases.search.find((test) => test.name === "search.deep").expected.index }));
}

async function catalogCheck(name) {
  const fixture = read(catalogFile);
  ensure(fixture.runId === runId, "Catalog fixture ownership mismatch");
  const choices = [...fixture.cases.search, ...fixture.cases.suggest, fixture.cases.control];
  if (name) {
    const test = ensure(choices.find((test) => test.name === name), "Unknown test case");
    await checkCatalogCase(test);
  } else {
    for (const test of [...choices, ...Object.values(fixture.cases.selections)])
      await checkCatalogCase(test);
  }
}

const detailFile = "/private/detail.json";
const detailState = () => {
  const state = read(detailFile);
  ensure(state.runId === runId, "Detail fixture ownership mismatch");
  return state.cases;
};
async function detailProbe(test, expected = (data) => detailMatches(test, data)) {
  const begin = performance.now();
  const { data, bytes } = await api(test.path, { tag: test.name, measureJson: true });
  ensure(expected(data), "Detail contract failed: " + test.name);
  return { name: test.name, ms: performance.now() - begin, bytes };
}
async function detailPreflight(seedNumber) {
  const fixture = read(privateFile);
  ensure(fixture.runId === runId, "Base fixture ownership mismatch");
  const cases = detailCases(fixture, seedNumber);
  const probes = [];
  for (const test of [...cases.hotels, ...cases.units, cases.list]) probes.push(await detailProbe(test));
  save(detailFile, { runId, cases });
  console.log(JSON.stringify({ cases, probes }));
}
async function detailPair(checkUpdated) {
  const { hotels, units } = detailState();
  const [hotel, room] = [hotels[0], units[0]];
  const probes = checkUpdated ? await Promise.all([
    detailProbe({ ...hotel, description: "Updated by isolated cache check" }),
    detailProbe(room, (data) => data?.metadata?.view === "Updated view" && detailMatches(room,
      { ...data, metadata: { ...data.metadata, view: "Courtyard" } })),
  ]) : await Promise.all([detailProbe(hotel), detailProbe(room)]);
  console.log(JSON.stringify(probes));
}
async function detailUpdate() {
  const { hotels: [hotel], units: [room] } = detailState();
  const saved = read(detailAdminFile);
  ensure(saved.runId === runId, "Detail admin ownership mismatch");
  unlinkSync(detailAdminFile); // A lost response is not permission to replay a write.
  const oldHotel = await get(hotel.path), oldRoom = await get(room.path);
  ensure(detailMatches(hotel, oldHotel) && detailMatches(room, oldRoom), "Before-update detail mismatch");
  const { name, country, city, region, address, checkInTime, checkOutTime, timeZone, amenities } = oldHotel;
  const response = await api(hotel.path, { method: "PUT", token: saved.admin, tag: "detail accommodation update",
    body: { name, country, city, region, address, checkInTime, checkOutTime, timeZone, amenities,
      description: "Updated by isolated cache check" } });
  ensure(response.data.description === "Updated by isolated cache check", "Updated accommodation response mismatch");
  const updated = await api(room.path, { method: "PUT", token: saved.admin, tag: "detail room update",
    body: { name: oldRoom.name, capacity: oldRoom.capacity, nightlyPrice: oldRoom.nightlyPrice,
      amenities: oldRoom.amenities, metadata: { bedConfiguration: "Queen", areaSquareMeters: 28.5, view: "Updated view" } } });
  ensure(updated.data.metadata?.view === "Updated view", "Updated room response mismatch");
}

const stayFile = "/private/stay.json";
function checkStayBoundary(boundary) {
  const now = Date.now();
  ensure(boundary.west === localDay(now, zones.west) && boundary.east === localDay(now, zones.east),
    "Fixture time-zone date changed; use a fresh run");
}
async function stayProbe(test) {
  const start = performance.now();
  const { data } = await api(test.path, { status: test.status, tag: test.name });
  ensure(stayMatches(test, data), "Stay fixture response mismatch: " + test.name);
  return { name: test.name, status: test.status, ...(test.code ? { code: test.code } : {}),
    ms: performance.now() - start };
}
async function stayPreflight(seed, stay, size, boundary) {
  checkStayBoundary(boundary);
  const cases = stayMatrix(stayRows(seed, stay, size, boundary));
  for (const test of [...cases.availability, ...cases.price]) await stayProbe(test);
  for (const { test, byRoom } of cases.journeys) {
    await stayProbe(test);
    for (const price of Object.values(byRoom).flat()) await stayProbe(price);
  }
  const controls = [];
  for (const test of cases.controls) controls.push(await stayProbe(test));
  checkStayBoundary(boundary);
  save(stayFile, { runId, size, boundary, cases });
  console.log(JSON.stringify({
    controls,
    pages: Object.fromEntries(cases.availability.map(({ name, expected: e }) =>
      [name, { total: e.total, page: e.page, size: e.size, returned: e.rooms.length }])),
    responseTypes: Object.fromEntries([
      ...cases.availability.map(({ name }) => [name, "page"]),
      ...[...cases.price, ...cases.journeys.flatMap(({ byRoom }) => Object.values(byRoom).flat())]
        .map(({ name, expected }) => [name, expected.source]),
    ]),
  }));
}
async function stayCheck(name) {
  const fixture = read(stayFile);
  ensure(fixture.runId === runId, "Stay fixture ownership mismatch");
  checkStayBoundary(fixture.boundary);
  const { availability, price, controls } = fixture.cases;
  const choices = [...availability, ...price, ...controls];
  if (name) await stayProbe(ensure(choices.find((test) => test.name === name), "Unknown stay test"));
  else for (const test of choices) await stayProbe(test);
}

const lifecycleFixture = () => {
  const f = read(privateFile);
  ensure(f.runId === runId, "Lifecycle fixture ownership mismatch");
  return f;
};
async function faultHttp(fault, phase) {
  ensure(["mysql", "redis"].includes(fault) && ["before", "during", "after"].includes(phase), "Invalid fault phase");
  const data = lifecycleFixture(), account = data.accounts[0], down = phase === "during";
  const rows = [];
  const check = async (name, path, status, code, opts = {}) => {
    const started = Date.now();
    const r = await api(path, { ...opts, status, timeout: fault === "mysql" ? 42_000 : 12_000, tag: name });
    const correlationId = r.headers.get("x-correlation-id");
    ensure(/^[0-9a-f-]{36}$/.test(correlationId) && (!code || r.data.code === code), "Unexpected response code or correlation");
    rows.push({ name, status, ...(code && { code }), correlationId, ms: Date.now() - started });
    return r.data;
  };
  const owner = { token: account.token };
  if (fault === "mysql" && down) {
    // Exactly one mutation attempt. A timeout/ambiguous response fails the check, never retries the PATCH.
    const results = await Promise.allSettled([
      check("catalog", "/accommodations?size=1", 500, "COMMON_003"),
      check("cancel", "/reservations/" + account.reservationId + "/cancel", 500, "COMMON_003", { ...owner, method: "PATCH" }),
    ]);
    if (results.some(result => result.status === "rejected")) {
      return { responses: rows, inconclusive: true }; // reconcile durable state after recovery
    }
  } else {
    const booking = await check("owned-read", "/reservations/" + account.reservationId, 200, null, owner);
    ensure(booking.status === "CONFIRMED" && booking.totalAmount === data.rooms[1].firstPrice + data.rooms[1].price,
      "Owned reservation unexpectedly changed");
  }
  if (fault === "redis") {
    const auth = read("/private/fault-auth.json");
    ensure(auth.runId === runId, "Fault fixture ownership mismatch");
    await check("cache-accommodation", "/accommodations/" + data.accommodations[0].id, 200);
    await check("cache-room", "/rooms/" + data.rooms[0].id, 200);
    if (down) {
      // Two fresh read pairs stabilize scrape/increase evidence without replaying any write.
      await check("cache-accommodation-second", "/accommodations/" + data.accommodations[0].id, 200);
      await check("cache-room-second", "/rooms/" + data.rooms[0].id, 200);
    }
    const refresh = refreshToken => ({ method: "POST", body: { refreshToken } });
    if (down) {
      const results = await Promise.allSettled([
        check("lock-create", "/reservations", 503, "INVENTORY_013", {
          ...owner, method: "POST", body: { roomId: data.rooms[0].id, checkInDate: data.days[0],
            checkOutDate: data.days[2], guestCount: 2, representativeGuest: data.guest },
        }),
        check("refresh", "/auth/reissue", 500, "COMMON_003", refresh(auth.refreshToken)),
      ]);
      if (results.some(r => r.status === "rejected")) return { responses: rows, inconclusive: true };
    } else if (phase === "after") {
      // This runner uses nonpersistent Redis. New login is explicit; old-token failure is not a 5xx.
      await check("old-refresh", "/auth/reissue", 401, "AUTH_006", refresh(auth.refreshToken));
      const issued = await check("fresh-login", "/auth/login", 200, null, { method: "POST", body: auth.user });
      ensure(issued.refreshToken, "Recovery login did not issue a Refresh Token");
      await check("new-refresh", "/auth/reissue", 200, null, refresh(issued.refreshToken));
    } else await check("refresh", "/auth/reissue", 200, null, refresh(auth.refreshToken));
  }
  return { responses: rows, inconclusive: false };
}

async function recoveryHttp(phase, policy) {
  ensure(["volatile", "aof"].includes(policy), "Invalid recovery policy");
  const f = lifecycleFixture(), room = f.rooms.at(-1), accommodation = f.accommodations.at(-1);
  const auth = read("/private/fault-auth.json");
  ensure(auth.runId === runId, "Recovery fixture ownership mismatch");
  const token = f.accounts[0].token;
  const details = async () => {
    const [a, r] = await Promise.all([get("/accommodations/" + accommodation.id), get("/rooms/" + room.id)]);
    ensure(a.accommodationId === accommodation.id && r.roomId === room.id && r.nightlyPrice === room.price,
      "Catalog recovery differs from fixture");
    return { accommodation: 200, room: 200 };
  };
  const refresh = (value, status) => api("/auth/reissue", {
    method: "POST", body: { refreshToken: value }, status, tag: "recovery refresh", timeout: 12_000,
  });
  const create = (account, peer, status, name) => api("/reservations", {
    method: "POST", body: { roomId: room.id, checkInDate: f.days[0], checkOutDate: f.days[1],
      guestCount: 2, representativeGuest: guest }, token: f.accounts[account].token,
    peer, status, tag: name, timeout: 12_000,
  });
  const summary = (r) => ({ status: r.status, ...(r.status >= 400 && { code: r.data.code }),
    correlationId: ensure(r.headers.get("x-correlation-id"), "Missing recovery correlation") });
  if (phase === "before") return details();
  if (phase === "unavailable") {
    const results = await Promise.allSettled([details(), refresh(auth.refreshToken, 500),
      create(4, false, 503, "create while Redis is unavailable")]);
    ensure(results.every(r => r.status === "fulfilled"), "Incomplete outage HTTP response; do not replay");
    const [catalog, session, booking] = results.map(r => r.value);
    ensure(session.data.code === "COMMON_003" && booking.data.code === "INVENTORY_013",
      "Unexpected Redis outage error code");
    const owned = await get("/reservations/" + f.accounts[0].reservationId, token);
    ensure(owned.reservationId === f.accounts[0].reservationId && owned.status === "CONFIRMED", "Access token read failed");
    return { catalog, access: 200, refresh: summary(session), booking: summary(booking) };
  }
  if (phase === "lease") {
    const held = await create(5, false, 409, "create behind surviving lease");
    ensure(held.data.code === "INVENTORY_012", "Surviving lease did not block acquisition");
    return summary(held);
  }
  if (phase === "after") {
    const old = await refresh(auth.refreshToken, policy === "aof" ? 200 : 401);
    if (policy === "aof") ensure(old.data.accessToken, "AOF refresh did not issue an access token");
    else ensure(old.data.code === "AUTH_006", "Volatile refresh did not require login");
    const result = { ...(await details()), oldRefresh: summary(old) };
    if (policy === "volatile") {
      const { data } = await api("/auth/login", { method: "POST", body: auth.user, tag: "explicit recovery login" });
      result.newRefreshStatus = (await refresh(ensure(data.refreshToken, "Missing new refresh token"), 200)).status;
    }
    return result;
  }
  ensure(phase === "race", "Invalid recovery phase");
  const outcomes = await Promise.allSettled([create(6, false, [201, 409], "primary last unit"),
    create(7, true, [201, 409], "peer last unit")]);
  ensure(outcomes.every(r => r.status === "fulfilled"), "Incomplete last-unit response; do not replay");
  return outcomes.map(({ value: r }, i) => {
    if (r.status === 201) {
      ensure(r.data.reservationId > 0 && r.data.roomId === room.id && r.data.totalAmount === room.firstPrice,
        "Winning booking price or room differs");
      return { ...summary(r), backend: i ? "peer" : "primary", reservationId: r.data.reservationId };
    }
    return { ...summary(r), backend: i ? "peer" : "primary" };
  });
}
async function seedHistory() {
  const f = lifecycleFixture(), owner = f.accounts[0];
  const expected = stay(f, f.rooms[0], owner.memberId, 0, 2, 30);
  const ids = [owner.reservationId];
  for (let i = 0; i < historySeedCount; i++) {
    const created = await post("/reservations", createBody(expected, f.guest, 1001 + i), owner.token, "history seed");
    ensure(created.memberId === owner.memberId && created.totalAmount === expected.totalAmount, "History seed mismatch");
    ids.push(created.reservationId);
  }
  ids.sort((a, b) => b - a);
  const query = "status=CONFIRMED&checkInFrom=" + f.days[0] + "&checkInTo=" + f.days[0] + "&size=" + historyPageSize;
  let deepCursor;
  for (let i = 0; i < historyDeepPage; i++) {
    const page = await get("/reservations/cursor?" + query + (deepCursor ? "&cursor=" + deepCursor : ""), owner.token);
    ensure(page.hasNext && page.nextCursor === ids[(i + 1) * historyPageSize - 1], "History cursor preparation mismatch");
    deepCursor = page.nextCursor;
  }
  const cases = historyDefinitions(ids, owner.memberId, f.days[0], deepCursor);
  for (const test of cases) ensure(historyMatches(test, await get(test.path, owner.token)), "History contract: " + test.name);
  await api(cases.at(-1).path, { token: f.accounts[1].token, status: 403, tag: "history control" });
  save("/private/history.json", { runId, cases });
  console.log(JSON.stringify({ rows: ids.length, size: historyPageSize, deepPage: historyDeepPage,
    status: "CONFIRMED", sort: "ID DESC", filters: { checkInFrom: f.days[0], checkInTo: f.days[0] } }));
}
async function lifecycleControls(reservationId, ownerIndex) {
  const f = lifecycleFixture(), owner = f.accounts[ownerIndex];
  ensure(Number.isSafeInteger(reservationId) && reservationId > 0 && owner, "Invalid lifecycle control scope");
  const path = "/reservations/" + reservationId;
  const current = await get(path, owner.token);
  ensure(current.status === "CANCELLED" && current.memberId === owner.memberId, "Lifecycle owner detail mismatch");
  const controls = [
    ["GET", path, 403, "RESERVATION_004", f.accounts[(ownerIndex + 1) % f.accounts.length]],
    ["PATCH", path + "/cancel", 409, "RESERVATION_005", owner],
    ["PATCH", path, 409, "RESERVATION_006", owner, changeBody(current)],
    ["PATCH", "/reservations/" + f.accounts[0].reservationId, 409, "BOOKING_POLICY_006", f.accounts[0],
      { checkInDate: f.days[0], checkOutDate: f.endDate }],
    ["PATCH", "/reservations/" + f.accounts[2].reservationId, 409, "INVENTORY_005", f.accounts[2],
      { checkInDate: f.days[1], checkOutDate: f.days[3] }],
  ];
  const done = [];
  for (const [method, route, status, code, actor, body] of controls) {
    const began = performance.now();
    const response = await api(route, { method, status, token: actor.token, body, tag: code });
    ensure(response.data.code === code, "Unexpected lifecycle control code");
    done.push({ method, status, code, ms: performance.now() - began });
  }
  console.log(JSON.stringify(done));
}

try {
  ensure(/^[0-9a-f]{24}$/.test(runId), "Missing isolated runner identity");
  const [action, ...args] = process.argv.slice(2);
  if (action === "ready" || action === "ready-peer") {
    let ready = false;
    for (let i = 0; i < 90 && !ready; i++) {
      ready = await api("/accommodations?size=1", { peer: action === "ready-peer" }).then(() => true, () => false);
      if (!ready) await delay(1000);
    }
    ensure(ready, "Backend readiness timed out");
  } else if (action === "admin") {
    const admin = credentials("admin");
    const member = await post("/members", admin, undefined, "admin signup");
    save(adminFile, admin);
    console.log(ensure(member.memberId, "Missing fixture admin ID"));
  } else if (action === "seed") {
    await seed(Number(args[0]), args[1], args[2] ?? "baseline", args[3]);
  } else if (action === "smoke") {
    await smoke(args[0]);
  } else if (action === "catalog-preflight") {
    await catalogPreflight(Number(args[0]), args[1]);
  } else if (action === "catalog-check") {
    await catalogCheck(args[0]);
  } else if (action === "detail-preflight") {
    await detailPreflight(Number(args[0]));
  } else if (action === "detail-burst") {
    const group = detailBurstCases(detailState(), args[0], args[1]);
    console.log(JSON.stringify(await Promise.all(group.map((test) => detailProbe(test)))));
  } else if (action === "detail-pair" || action === "detail-pair-updated") {
    await detailPair(action === "detail-pair-updated");
  } else if (action === "detail-update") {
    await detailUpdate();
  } else if (action === "stay-preflight") {
    await stayPreflight(Number(args[0]), args[1], args[2], JSON.parse(args[3]));
  } else if (action === "stay-check") {
    await stayCheck(args[0]);
  } else if (action === "creation-fixture") {
    const { runId: owner, accounts, rooms, days, endDate } = read(privateFile);
    ensure(owner === runId, "Creation fixture ownership mismatch");
    console.log(JSON.stringify({ rooms, days, endDate, accounts: accounts.map(({ memberId }) => ({ memberId })) }));
  } else if (action === "lifecycle-fixture") {
    const { rooms, days, endDate, accounts } = lifecycleFixture();
    console.log(JSON.stringify({ rooms, days, endDate, accounts: accounts.map(({ memberId, reservationId }) =>
      ({ memberId, reservationId: reservationId ?? null })) }));
  } else if (action === "lifecycle-history") {
    await seedHistory();
  } else if (action === "lifecycle-controls") {
    await lifecycleControls(Number(args[0]), Number(args[1]));
  } else if (action === "fault-http") {
    console.log(JSON.stringify(await faultHttp(args[0], args[1])));
  } else if (action === "recovery-http") {
    console.log(JSON.stringify(await recoveryHttp(args[0], args[1])));
  } else {
    throw new Error("Unknown fixture action");
  }
} catch (error) {
  // Do not print response bodies, tokens, credentials, SQL, or child traces.
  console.error(error instanceof SyntaxError ? "Malformed fixture response" : error.message);
  process.exitCode = 1;
}
