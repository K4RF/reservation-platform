# AGENTS.md

## Project Overview

`Reservation Platform` is a personal backend portfolio project focused on
preventing reservation conflicts under concurrent traffic.

The sequential reservation-domain baseline is complete. MySQL pessimistic locking
was verified first; the active inventory concurrency strategy is now JPA optimistic
locking with `RoomInventory.version`. Reservation creation retries an optimistic
conflict in a fresh transaction up to two times and is serialized by a Room-scoped
Redisson lock before entering the database transaction. Other retry scopes and
concurrency strategies remain roadmap work. Features in `README.md` require source
verification.

## Source of Truth

- Treat the source code, build files, and runtime configuration as the source of
  truth for the current implementation.
- Use `README.md` for the project overview and local run instructions, but verify
  every implementation claim against the repository. Historical development and
  verification reports are indexed in the [Notion archive](https://app.notion.com/p/43f3bbc0582a81ca9087c11a9281c440)
  and preserved at the merged Git revision `c5add21cef79eadecd08399103c2519fb42533d7`.
  Archived reports are historical evidence, not current runtime contracts.
- Clearly distinguish confirmed behavior, planned work, and recommendations in
  reports and documentation.
- Do not infer requirements or implemented modules from empty directories,
  placeholder files, or roadmap text.

## Repository Structure

```text
reservation-platform/
├── backend/       # Spring Boot application and Gradle project root
├── frontend/      # React/TypeScript/Vite browser application; pnpm project root
├── infra/         # Isolated integration and opt-in monitoring Compose
├── load-test/     # Guarded, isolated k6 runner, fixtures, metrics and checks
├── docs/          # Architecture, ADR, API, ERD, and operational guides
├── .github/       # Issue and pull request templates
├── docker-compose.yml
└── README.md
```

The Gradle project root is `backend/`, not the repository root.

Backend code keeps the top-level layered packages. Within `entity/` and
`service/`, files are grouped by API/domain: `accommodation`, `member`,
`reservation`, and `room`; authentication services use `service/auth`. Place new
entities and services in the matching subpackage and mirror that package in focused
tests. Cross-domain database constraint tests may remain at the shared test package.

## Current Backend Stack

- Java 21 toolchain
- Spring Boot 4.0.10
- Gradle Wrapper 9.5.1
- Spring MVC
- Bean Validation
- Spring Data JPA
- Spring Security 7 with a stateless filter chain
- Spring Security OAuth2 JOSE for HS256 JWT creation and validation
- Spring Security OAuth2 Client with Google as the initial provider
- Spring Data Redis for Refresh Token storage and TTL management
- Spring Cache with Redis for accommodation and room detail Response caching
  using transaction-aware after-success eviction, a configurable TTL, locking
  Cache Writer request coalescing, and Database fallback on Cache-only failures
- Redisson 4.7.0 for Room-scoped reservation-creation distributed locks
- Spring Kafka 4.0.6 and Apache Kafka 4.3.1 for the Reservation lifecycle Event
  contract, versioned Topic declaration, Producer/Consumer base configuration, and
  Transactional Outbox publication, Event-ID-based persistent Consumer idempotency,
  bounded fixed-backoff Consumer retry and Dead Letter Topic recovery, typed Consumer
  handlers, an asynchronous structured Audit Log stub, and Reservation-ID Key based
  aggregate ordering across a three-partition Topic
- Springdoc OpenAPI 3.0.3 with Swagger UI and JWT Bearer authentication scheme
- Spring Boot Actuator and Micrometer Prometheus 1.16.9; isolated opt-in Prometheus
  3.13.5 / Grafana 13.3.2, with no host-published management ports
- MySQL Connector/J
- Lombok
- JUnit Platform and H2 for fast tests
- Testcontainers 2.0.5 with MySQL 8.4 for database constraints and Redis 7.4 for
  distributed-lock integration tests

External Kafka post-processing, automatic DLT replay, raw deserialization-error recovery,
Outbox/processed-event Cleanup, additional OAuth2 providers, Access Token blacklisting,
business observability meters, Grafana Dashboards/Alerts, and CD
are planned but are not currently configured unless the repository is
updated to include them.

## Build and Test Commands

Always use the checked-in Gradle Wrapper.

Windows PowerShell:

```powershell
cd backend
.\gradlew.bat test
.\gradlew.bat build
.\gradlew.bat bootRun
```

macOS/Linux:

```bash
cd backend
./gradlew test
./gradlew build
./gradlew bootRun
```

Run the narrowest relevant tests while developing. Run the full `test` task
before handing off backend changes, and run `build` for backend-wide or build
configuration changes.

The full test and build tasks require a Docker-compatible container runtime for
the MySQL Testcontainers suite. Tests must not use or mutate the local Docker
Compose database or its volumes.

`docker-compose.yml` defines MySQL 8.4, Redis 7.4, and Kafka 4.3.1 for local development.
Do not report application integration as available until the corresponding
Backend configuration and behavior are implemented and verified.

For #342 HTTP performance work, follow `load-test/README.md`. Run k6 only
through the manifest-verified runner on its own internal Compose network;
do not target the development stack, override the endpoint, replay ambiguous
writes, expose raw payloads/tokens, or treat the small Baseline as a capacity test.
For #358 monitoring, see `docs/architecture/observability.md` and
`docs/observability/runbook.md`. Enable it through the same runner only; never
publish the management listener or attach an external collector.
For #359 use the existing HTTP Timer and label/bucket budget in
`docs/observability/http-jvm-metrics.md`. Keep management traffic, client
transport failures and committed business outcomes separate.
For #360 see `docs/observability/mysql-hikari.md`. Do not add synchronous SQL
to scrape or reuse the application's pool or database credentials for collection.
For #361 see `docs/observability/cache-lock-metrics.md`. Keep cache lookup/fallback,
Redis deletion acknowledgement, Room lock outcomes, and durable commit distinct.

## Frontend Design References

- Before any Frontend UI/UX issue, read the issue, `docs/ui/prototype-rebuild.md`,
  `docs/ui/approved-design.md`, and the executable prototype under
  `docs/ui/prototypes/premium-travel/`. Historical captures are linked from the
  approved design document; keep the prototype source and UI-audit fixtures.
  Open the prototype in a Browser and verify
  predecessor results against current source/tests. Do not rely on another chat,
  a local `.codex` path, or the name "A1" alone.
- Approved target: Home A1, Navy & Ivory, Search for comparison and Detail for
  accommodation/room exploration. A2 and other palettes are archived alternatives.
- Use `docs/ui/frontend-guide.md` for screen ownership, query/selection state,
  mutation safety and the f0.6.0 verification checklist. Rebuild information
  architecture and interactions, not only colors. Preserve API/domain/Auth and
  mutation contracts, not previous markup or pixel values.
- Compare 1440/390 full-page and same-position Viewport renders without prototype
  Studio controls, including Media present/missing/failed. Verify narrow and
  enlarged reflow, keyboard/Focus, safe area and sticky/fixed occlusion. Keep
  wide price/inventory tables in labelled, keyboard-focusable scroll regions;
  do not mask document overflow. Attach one-off captures to the review, not Git.
- Use only real response Media/metadata/prices. Keep consumer copy centered on
  destination, stay, room, price and next action, including safety messages about
  fees and ambiguous outcomes. Reuse the lifecycle suites for behavior and
  distinguish Mock, isolated HTTP, Browser, remote CI and final user approval.
- f0.5.2 (Milestone #19, historically also named f0.5.3) and the new f0.5.3
  (Milestone #21) are distinct. The approved prototype is not approval of the
  whole implementation; final user UI/UX approval remains in f0.6.0.

## Working Rules

- Read `README.md`, `backend/build.gradle`, and the relevant source and test files
  before making changes.
- Keep each change scoped to the requested issue or task.
- Preserve unrelated user changes in the working tree.
- Do not implement roadmap features unless the current task requires them.
- Add or update tests whenever behavior changes.
- Update documentation when commands, configuration, architecture, dependencies,
  or supported behavior change.
- Record significant architectural decisions under `docs/adr/` when requested or
  when the task explicitly includes documenting the decision.
- Prefer small, reviewable changes and avoid unrelated refactoring.
- Review the final diff before committing or handing off work.

## Generated Files and Repository Hygiene

- Do not edit or commit generated files under `backend/build/`,
  `backend/.gradle/`, or `backend/bin/`.
- Do not add IDE-specific files, operating-system metadata, logs, or temporary
  files.
- Do not create placeholder package structures unless the task requires them;
  empty directories are not preserved by Git.
- Use the existing naming and package conventions in nearby code. Do not invent a
  new architecture based only on the target structure described in `README.md`.

## Configuration and Secrets

- `backend/src/main/resources/application.yaml` configures the MySQL datasource
  from environment variables and can optionally load the repository `.env` file.
- JWT signing requires a Base64-encoded secret of at least 32 bytes through
  `JWT_SECRET`; never add a real signing secret to tracked configuration.
- Google OAuth2 login requires `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`;
  keep both values in the ignored `.env` file or environment variables.
- Never commit passwords, tokens, private keys, production connection strings, or
  other credentials.
- Use environment variables or explicitly ignored local configuration for secret
  values.
- Document newly required environment variables and local setup steps without
  including real secret values.

## Verification and Handoff

Before completing a change:

1. Review `git diff` and confirm that only intended files changed.
2. Run the tests relevant to the modified behavior.
3. Run the full backend test or build task when the change scope warrants it.
4. Confirm that no generated files, IDE files, or secrets were added.
5. Report what changed, what was verified, and anything that could not be
   verified.

## Current Limitations

- Catalog Media read contracts are implemented in #272. Accommodation/Room responses
  add representativeImage and immutable images (list/availability: at most one,
  detail/update: at most 20), ordered by sortOrder then mediaId; first is representative.
  Legacy rows return null/empty. Media belongs to exactly one accommodation or room.
  Public `GET /api/v1/media/{id}/content` serves immutable UUID-named local files
  under MEDIA_STORAGE_ROOT (default .local/media relative to backend cwd); no remote
  URL fetching or BLOB JSON. Keep files ignored and persist/back up DB and storage together.
  Detail cache prefixes are reservation:cache:v2: for Accommodation and v3: for Room.
  #328 adds optional Room metadata (description, bed configuration, square meters,
  view) to detail and management responses only. PUT omission/null preserves it;
  a supplied object replaces it, and `{}` clears it. See docs/architecture/room-metadata.md
  for the one-time MySQL upgrade. #334 connects the ADMIN editor. #335 renders only
  provided values in the customer's Room dialog/Sheet from its existing detail GET,
  with no card prefetch and no effect on room selection or pricing.
  Media write transactions must call
  CatalogMediaCacheEviction through its proxy; repository/SQL writes are not
  automatically detected. #273 implements ADMIN album GET/upload/metadata/order/
  representative/replacement/deletion with owner-row locks and mandatory strong
  If-Match from the latest ADMIN GET. JPEG/PNG uploads are decoded/re-encoded,
  limited to 10MiB, 8192px per dimension, 16M pixels and 20 per owner. WebP is read-only.
  A durable media_file_cleanup intent precedes file creation; commit claims the new
  file, while rollback/crash and obsolete files are cleaned with PK locks and fresh
  READ_COMMITTED reference checks. Never bulk-delete storage or replay Media writes.
  See docs/architecture/media-management.md for cleanup settings/recovery and SQL.
  Frontend API validation, CatalogImage/Gallery and ADMIN album management are
  connected in #276. See `docs/ui/frontend-guide.md` for staged writes,
  mandatory fresh ADMIN GET/review after failures and verification boundaries.
  Home layout is rebuilt in #277, Search in #278, Detail in #279 and Booking in #280;
  final user approval remains separate. See
  docs/architecture/catalog-media.md and docs/erd/mysql-catalog-media-upgrade.sql.
- Member sign-up, email/password login, Google OAuth2 login, MySQL persistence,
  stateless Spring Security, and JWT Access Token issuance and authentication
  are implemented.
- Google accounts are linked to existing members by verified email; otherwise a
  new member and provider-specific social account are created.
- Accommodation creation, information updates, and `ACTIVE/INACTIVE` status
  changes are restricted to `ADMIN`; newly created accommodations are `ACTIVE`.
  New create/update requests require country, city, region, and the legacy
  `address` field as the detail address. Pre-upgrade rows may retain null
  structured fields without guessing values from their address. Accommodation
  amenities are `PARKING`, `BREAKFAST`, `POOL`, `GYM`, and `PET_FRIENDLY`.
  Anonymous and authenticated users can read details and search paginated lists by optional
  name, exact city/region, required accommodation/room amenities, status,
  active-room capacity/base-nightly-price, and stay-period inventory availability
  conditions. Multiple amenities use AND semantics. Dates default to available
  search and availability requires a valid `[check-in, check-out)` pair. Only
  `ID` and `NAME` sorting is allowed; dated search prices do not use daily-price
  overrides or total-stay amounts.
- Administrators can create and update one optional booking policy per
  accommodation. Minimum/maximum stay nights and advance-booking days apply
  consistently to accommodation availability search, available-room queries,
  reservation creation, and schedule changes. Accommodations without a policy
  retain the previous behavior. Public booking-policy GET returns current stored
  limits (`200`), no content for an unconfigured policy (`204`), or the existing
  accommodation-not-found error (`404`). It does not evaluate dates or inventory.
- Room creation, information updates, and `ACTIVE/INACTIVE` status changes are
  restricted to `ADMIN`; new rooms are `ACTIVE` and creation requires a positive
  nightly price. Anonymous and authenticated users can read room details and filter
  accommodation-scoped paginated lists by minimum capacity, nightly-price
  range, status, and required `WIFI`/`AIR_CONDITIONER` amenities. Allowed sort
  fields are `ID`, `NAME`, `CAPACITY`, and `NIGHTLY_PRICE`.
- Administrators can create and update a positive daily price for one room and
  stay date, including preparing prices for inactive rooms. Anonymous and authenticated users
  can query the effective price: a stored override reports `DAILY`, while a
  missing override falls back to the room's base nightly price and reports
  `DEFAULT`. A room/date UNIQUE constraint prevents duplicate overrides.
- Authenticated members can create `CONFIRMED` room reservations and query only
  their own reservation details and paginated lists. Lists support optional
  status and inclusive check-in/check-out `From/To` filters. Allowed sort fields
  are `ID`, `CHECK_IN_DATE`, `CHECK_OUT_DATE`, and `TOTAL_AMOUNT`; the default is
  ID ascending. Reservation periods use `[check-in, check-out)` semantics and
  member identity comes from the JWT principal, not the request body.
- Reservation creation resolves every `[check-in, check-out)` stay date from a
  daily override or the room base-price fallback and sums those `BigDecimal`
  values. `nightlyPriceSnapshot` stores the first stay date's effective price,
  while `totalAmount` is the authoritative aggregate snapshot. Later source
  price changes do not alter an existing reservation's amount. Each stay date
  and applied price is stored as a `ReservationNight`; its sum must equal
  `totalAmount` and schedule changes rebuild the complete per-night snapshot.
- New reservations receive a stable, unique public number in
  `RSV-yyyyMMdd-XXXXXXXXXXXXXXXX` format and store only the representative
  guest's name, contact email, and phone separately from the owning Member.
- New accommodation create/update requests require distinct default check-in
  and check-out times plus a valid IANA ZoneId. Legacy accommodation rows may
  keep null times, while their TimeZone is backfilled to `Asia/Seoul` to preserve
  the former application-wide policy.
- Room capacity and reservation guest count both represent total guests without
  adult/child separation. Reservation creation requires at least one guest and
  rejects counts above room capacity. The accepted count is stored on the
  reservation; schedule changes keep it immutable and revalidate it against the
  room's current capacity.
- Reservation owners can change the dates of a `CONFIRMED` reservation. The
  update retains inventory for shared dates, releases removed dates, reserves
  added dates, and reprices the complete new stay using the current daily-price
  and fallback policy. Both first-night and total snapshots are replaced.
  `CANCELLED` reservations cannot be changed.
- Administrators can create and update one optional cancellation policy per
  accommodation using a free-cancellation boundary, a cancellation deadline,
  and ordered partial-fee tiers with integer rates from 1% to 100%. New
  reservations copy the current policy into a value snapshot; later policy and
  schedule changes do not alter that snapshot. Accommodations without a policy
  use the former 7-day/30%/50% default as the reservation snapshot.
- Booking-policy advance days, cancellation dates, and public reservation-number
  dates use each accommodation's TimeZone. System event timestamps remain UTC
  `Instant` values and server-default TimeZone is not used. Cancellation uses the
  reservation's stored cancellation-policy snapshot. Fees use `totalAmount` and
  `HALF_UP` rounding to two decimals. An allowed cancellation restores every
  stay-date inventory, changes the state to `CANCELLED`, and stores UTC
  `cancelledAt`, the applied fee, and estimated refund in one transaction. No
  payment cancellation, refund completion, or PG transaction is implemented.
- `Reservation` owns schedule-change and cancellation state rules. Invalid
  operations on `CANCELLED` reservations raise a domain state-transition
  exception that the API maps to the existing reservation error responses.
- Daily room inventory is modeled by `RoomInventory` with one row per room and
  date. It stores total and reserved quantities plus `OPEN/CLOSED` sale status,
  derives the available quantity, and enforces a room/date UNIQUE constraint plus
  non-negative quantity CHECKs. New inventory defaults to `OPEN`.
- Administrators can create date inventory, update total quantity and sale
  status, and read an inclusive date-range inventory Calendar. `CLOSED` dates are
  excluded from availability and new inventory reservation, while existing
  reservations and cancellation releases remain intact.
- `RoomInventoryService` supports creation, Calendar lookup, total/status changes,
  reservation, and release. Reservation creation, cancellation, and schedule changes update
  every `[check-in, check-out)` inventory date and the reservation in one
  transaction. `RoomInventory.version` uses JPA `@Version`; concurrent writes to
  the same inventory are detected at update time and the losing transaction is
  rolled back. Reservation creation is wrapped by a non-transactional Retry Service
  and makes at most three attempts, each through the transactional Service proxy.
  A retry reloads inventory in a fresh transaction. Exhaustion maps to
  `409 INVENTORY_011`; no delay or Backoff is implemented. Reservation creation
  first acquires `reservation:lock:room:{roomId}` with a three-second wait and a
  30-second fixed Lease. Only the owning Thread unlocks it, and the Lease bounds
  lock retention after client or unlock failure. Lock wait failure maps to
  `409 INVENTORY_012`; Redis communication failure fails fast as
  `503 INVENTORY_013` without a database-lock fallback. Schedule changes load the sorted union of
  old and new stay dates in one query and are not locked or retried.
- Anonymous and authenticated users can query ID-ordered paginated available rooms for an
  accommodation by check-in, check-out, and guest count. The query includes only
  rooms whose room and accommodation are both `ACTIVE`, have sufficient
  capacity, and have available inventory on every `[check-in, check-out)` stay
  date. New reservations for inactive rooms or accommodations are rejected,
  while existing reservation history is retained.
- Search and filters use Spring Data JPA Specifications. Arbitrary sort fields,
  full-text/Elasticsearch search, Retry Backoff/Jitter, Retry for schedule changes
  or cancellations, custom atomic conditional inventory updates, and distributed
  locking are not implemented.
- Entity mappings define NOT NULL, length, enum string storage, named UNIQUE/FK,
  and CHECK constraints for required text, positive capacity, non-negative
  monetary values, positive daily prices, and valid reservation periods.
  Room/date inventory and daily-price UNIQUE indexes plus the member reservation
  index match current query patterns; speculative indexes were not added.
- Hibernate `ddl-auto=update` does not backfill CHECK constraints into an
  existing database. Existing local volumes require the reviewed one-time SQL
  under `docs/erd/`, including the cancellation-policy snapshot upgrade for
  pre-issue-76 reservations and reservation-night/result upgrade for issue 78.
  The issue-79 catalog upgrade adds nullable structured-location columns,
  location indexes, and accommodation/room amenity tables without inferring
  legacy location values.
  The issue-80 reservation-details upgrade backfills stable public numbers using
  the migration date, while leaving unknown historical guest and operating-time
  values null.
  The issue-82 TimeZone upgrade backfills accommodations to `Asia/Seoul` to
  preserve the earlier fixed business-zone behavior.
  The issue-95 inventory upgrade initializes existing `RoomInventory.version`
  values to zero as the optimistic-lock starting point.
  The issue-132 Outbox upgrade creates `reservation_outbox_events`; historical
  Reservation Events are not reconstructed or backfilled.
  The issue-133 Consumer idempotency upgrade creates `processed_reservation_events`;
  historical processing results are not reconstructed or backfilled.
  Historical per-night prices and past cancellation results cannot be inferred
  exactly and are intentionally not backfilled. #376 adds explicit Flyway V1/V2
  migration and a validate-only `schema-managed` profile; local defaults are unchanged.
  Follow `docs/erd/schema-migration.md`; do not apply to a development/production DB
  or modify an applied migration. Deployment configuration and grants are separate.
- Email/password and Google OAuth2 login issue Access and Refresh Tokens. Refresh
  Tokens are stored as `refresh:{memberId}` in Redis with matching TTL and are
  validated for Access Token reissue.
- Logout deletes the member's Refresh Token. Access Token blacklisting is not
  implemented, so an existing Access Token remains valid until expiration.
- Redis caching outside accommodation/room detail reads, distributed locks outside reservation creation, alternative
  database concurrency strategies beyond the recorded pessimistic/optimistic
  variants, and external Kafka Consumer business integrations are not implemented. Kafka
  infrastructure, a three-partition versioned Reservation Topic, Reservation-ID Key based
  aggregate ordering, and Entity-independent Created/Changed/Cancelled Event contracts are
  configured. Reservation changes and a
  `PENDING` JSON Outbox snapshot are stored in one Database Transaction. A scheduled Publisher
  locks a bounded pending batch, waits for Kafka acknowledgement, and changes successful rows
  to `PUBLISHED`; failed rows remain `PENDING` with attempt details for a later poll. One
  Consumer group dispatches all three Event types to dedicated handlers and records a
  structured, non-durable Audit Log stub. A persistent Event-ID ledger and UNIQUE constraint
  skip sequential, concurrent, and post-restart duplicate deliveries. The ledger insert and
  Handler run in one transaction, so a Handler failure rolls the ledger back and propagates to
  the listener container for retry. The Outbox remains at-least-once across the Kafka
  acknowledgement/Outbox commit boundary, while the Consumer provides effectively-once
  handling for transactional database side effects. Consumer failures retry twice with a
  fixed configurable Backoff (three total attempts); exhausted failures go to
  `reservation.events.v1.dlt` with the original key/payload/location and standard exception
  Headers. Contract `IllegalArgumentException`s go directly to DLT. Successful DLT recovery
  advances the source record so later records continue, while DLT publication failure does not.
  Automatic DLT replay, Retry Topics, raw pre-record deserialization recovery, external
  side-effect atomicity, and Outbox/processed-row Cleanup are not implemented.
- The v0.3.0 read architecture is finalized in
  `docs/architecture/read-query-cache-architecture.md`. MySQL remains the source
  of truth; only accommodation and room detail response snapshots are cached.
  Search, lists, availability, inventory, price, policy, and reservation reads
  deliberately bypass the response cache.
- Docker Compose defines MySQL, Redis, and single-node Kafka services.
- A Backend GitHub Actions workflow runs tests and builds for `develop`.
- Swagger UI (`/swagger-ui.html`) and OpenAPI JSON (`/v3/api-docs`) are publicly
  accessible for development and API verification. Protected controller
  operations declare the `bearerAuth` JWT security requirement. Documented API
  errors use the common `ErrorResponse` schema with `application/json` content.
- API errors consistently use 400 for validation/request input, 401 for
  authentication, 403 for role/ownership denial, 404 for missing resources, 409
  for duplicate/state conflicts, and 500 for unexpected failures. Bean,
  binding, method-parameter, and constraint validation share `COMMON_001` and
  field details; malformed or unbindable requests use `COMMON_002`.
- Frontend uses React, TypeScript, Vite, and pnpm. Public accommodation exploration
  requires no token; booking creation/result and admin areas remain authenticated.
  Catalog Login return URLs carry only stay conditions, catalog IDs and a validated
  original search Query, never representative guest data or tokens. Detail's `search`
  parameter retains original filters/sort/page independently of edited booking conditions.
  Scroll/Trigger position is document-lifetime UI memory, not URL/Auth/persistent storage.
  See [archived frontend-exploration-return-context.md](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/testing/frontend-exploration-return-context.md) for return contracts.
  Public Room cards open a native modal (Mobile bottom Sheet) using a fresh public
  Room detail GET and validate both Room and Accommodation IDs. Same-URL Router
  state holds only a scope and IDs; Back/close/Escape dismiss without changing
  stay/page/selection. Forward reloads detail, never replays selection or a write.
  Only a verified available-result context offers explicit selection; changed
  detail fields, INACTIVE status or insufficient capacity disable that action
  and instruct an availability refresh. Catalog-only detail is read-only. Detail
  base price is not a daily-price sum or reservation snapshot; do not invent
  currency, bed, size, view or descriptions absent from RoomResponse. Backend Media
  fields exist after #272; #276 renders them without changing room selection gates.
  Room Gallery stays inside the existing Room modal, never a nested selection modal.
  See [archived frontend-room-detail-selection.md](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/testing/frontend-room-detail-selection.md) for focus/scroll/history
  behavior, design differences and Browser/HTTP verification boundaries.
  Always reload availability before restoring a selected room after login.
  See [archived public-exploration-booking-flow.md](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/testing/public-exploration-booking-flow.md) for access boundaries and
  non-destructive local demo preparation. `/reservations` now loads the owner's
  offset-paginated history; `/reservations/:reservationId` provides an owner-only
  detail with saved guest, per-night price, cancellation-policy snapshots, and
  cancellation results. Reservation names come from current public Room/Accommodation
  lookups, not historical snapshots. Do not infer cancellation eligibility or a
  fee quote from browser time; the response has no such fields. A
  cancellation confirmation rechecks owner detail on opening, shows the saved
  policy's relative boundaries and rates, and explicitly marks pre-cancel fee
  and refund amounts as unavailable. Never invoke cancel to obtain a preview.
  A rechecked CANCELLED status shows stored results, not another cancel action.
  Explicit acknowledgement followed by a bodyless cancel PATCH executes cancellation.
  The operation response supplies the applied rate, business date, remaining days,
  fee and estimated refund; Detail uses refundAmount rather than estimatedRefundAmount.
  Never automatically replay a cancel PATCH, including after 401. Every cancel
  failure locks submission/closing until a fresh detail GET and new confirmation.
  Transport/response/5xx errors may occur after commit. Pending changes/cancellations
  disable the other operation in the current UI. Success reloads detail and lists
  reload on remount. No payment cancellation or completed refund is implemented.
  The ADMIN-only `/admin` layout provides accommodation, room, price and inventory
  navigation. Accommodation management reuses public catalog GETs without the
  public UI's ACTIVE filter, with name/city/region, status, pagination and ID/NAME
  sorting. ADMIN writes support create, full update and status PATCH, not deletion.
  Separate booking/cancellation policy forms require an explicit POST/PUT choice,
  complete input and acknowledgement. #336 uses the public booking policy GET
  in customer operating info and ADMIN booking policy management. Show only saved
  bounds; 204 means unconfigured and 404 is an error. The customer read never
  gates calendar, availability or booking. ADMIN reads on entry and after saving
  and keeps current values, drafts and last-write responses separate. Ambiguous
  booking writes require a fresh successful GET and explicit review; never
  infer or switch POST/PUT. There is no cancellation policy GET or policy
  DELETE. All Admin writes disable
  automatic 401 replay and share a page-level submit gate; ambiguous outcomes lock
  writes until explicit outcome review. Detail reloads after catalog update/status
  success; lists reload on remount. Room management selects a parent accommodation
  via catalog links or ID, reuses public scoped lists with all statuses and supported
  filters/sorts, and supports ADMIN create/full update/status PATCH only. Validate
  RoomResponse roomId/accommodationId against the selected context. Parent changes
  reset list filters/page/form state and ignore stale responses. Capacity is total
  guests; room PUT changes the base price, not daily overrides or stored reservations.
  Price input conservatively respects DECIMAL(12,2), without silent rounding.
  Room metadata drafts start from a freshly verified detail GET, never a list row.
  Omit unchanged metadata, preserve untouched fields in an intentional replacement,
  and send `{}` only when clearing all saved fields. Ambiguous edits need a new
  successful detail GET and explicit review before unlocking. See
  [archived frontend-admin-rooms.md](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/testing/frontend-admin-rooms.md#객실-메타데이터-연동-334).
  Daily-price management supports one Room/stayDate GET plus ADMIN POST/PUT.
  Reuse the effective-price response: DEFAULT/null ID is a valid base fallback,
  DAILY/positive ID is an override. Choose create/update from the last successful
  GET only; 409/404 never trigger automatic operation switching or writes.
  Success reloads the effective price; ambiguous writes remain locked across GET
  until explicit review. Room/date/session changes reset state and ignore stale
  responses. Do not add client fallback, currency, Calendar/batch or DELETE/reset
  behavior absent from the API. Inventory management uses an inclusive date-range
  Calendar; missing dates are uncreated, never zero or CLOSED. All Inventory HTTP
  APIs require ADMIN authentication, including GET. Only totalQuantity and
  OPEN/CLOSED are editable; never send reservedQuantity, availableQuantity or
  version. INACTIVE Rooms are readable but not writable. CLOSED does not release
  occupancy, and its available quantity may remain positive. Single-date POST/PUT
  only; no batch or delete. The 366-day UI limit is a rendering guard, not a Backend
  policy. Every inventory write failure requires a successful fresh Calendar GET,
  explicit result review and new submission acknowledgement. INVENTORY_006/011
  never trigger automatic repair or replay. JPA Version detects overlapping
  transactions; the API does not expose version/If-Match for stale-screen edits.
  See [archived frontend-admin-inventories.md](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/testing/frontend-admin-inventories.md). See
  [archived frontend-admin-accommodations.md](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/testing/frontend-admin-accommodations.md) and [archived frontend-admin-rooms.md](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/testing/frontend-admin-rooms.md).
  See [archived frontend-admin-daily-prices.md](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/testing/frontend-admin-daily-prices.md) for price management.
  It reuses AuthProvider/ProtectedRoute and JWT role hints;
  it does not add persistent token storage or restore ADMIN after full reload.
  Backend Spring Security remains the authorization boundary. #273 adds only an
  explicit ADMIN Media cleanup POST under `/api/v1/admin/media/cleanup`; a
  reservation-wide Admin controller/menu is not implied by the UI.
  See [archived frontend-admin-layout.md](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/testing/frontend-admin-layout.md) for contracts and verification.
  `test/AdminManagementFlow.integration.test.tsx` connects email login, navigation,
  accommodation/policies, rooms, price and inventory at the HTTP-mock boundary,
  including ADMIN owner-detail/foreign-403 UI regression. It does not prove server
  authorization or a real inventory race. Reuse fine-grained suites rather than
  duplicating them. `CatalogStatusForm` shares only catalog status input and
  acknowledgement; domain API calls, page-level gates and after-success GETs stay
  in pages. Policy/price/inventory recovery rules remain distinct. See
  [archived frontend-admin-management-flow.md](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/testing/frontend-admin-management-flow.md) for coverage, API/type/state
  responsibilities, actual HTTP/Browser/remote-CI limits and f0.6.0 readiness gates.
  CONFIRMED reservations support
  date-only schedule changes with fixed room/guest count. Reference estimates
  reuse public daily-price reads; the PATCH response is the authoritative amount.
  Never automatically replay a change PATCH, including after 401. Ambiguous
  transport/response/5xx results lock resubmission and direct users to detail GET.
  Success reloads owner detail; reservation lists reload on remount without a
  shared response cache. Client aborts do not imply server rollback.
  General availability does not exclude the owner's existing occupancy: do not
  treat a missing room as change denial or a listed room as guaranteed success.
  The change API is the final authority; do not correct inventory in the browser.
  See [archived frontend-my-reservations.md](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/testing/frontend-my-reservations.md),
  [archived frontend-reservation-detail.md](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/testing/frontend-reservation-detail.md),
  [archived frontend-reservation-change-availability.md](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/testing/frontend-reservation-change-availability.md),
  [archived frontend-reservation-change-flow.md](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/testing/frontend-reservation-change-flow.md),
  [archived frontend-cancellation-summary.md](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/testing/frontend-cancellation-summary.md), and
  [archived frontend-reservation-cancel-flow.md](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/testing/frontend-reservation-cancel-flow.md) for contracts and verification.
  The complete creation-to-list/detail/change/cancel lifecycle is covered by
  `ReservationManagementFlow.integration.test.tsx` at the HTTP mock boundary.
  Existing fine-grained suites remain the coverage source; do not duplicate them.
  Shared reservationContract helpers check IDs, not JWT ownership. Read projections
  and mutation lock policies remain distinct. ADMINs also manage only their own
  reservations in the user area; global reservation Admin UI is not implemented.
  Catalog/price/inventory Admin management is separate from owner reservations. See
  [archived frontend-reservation-management-flow.md](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/testing/frontend-reservation-management-flow.md) for the coverage matrix,
  isolated real HTTP evidence, state/component responsibilities,
  and explicit Browser/remote-CI verification boundaries.
- Test fixtures for members, accommodations, rooms, daily room inventories,
  daily room prices, reservations, and JWT Bearer headers live under
  `backend/src/test/java/junsik/reservation/support`.
  Regular integration tests use isolated H2 transactions, while database
  constraint, reservation-domain baseline, and transaction rollback tests share
  an ephemeral MySQL 8.4 Testcontainer. The singleton MySQL support is the
  extension point for Phase 2 concurrency tests.
- Automated tests cover the application context, global exception handling,
  member sign-up, login failure normalization, Google OAuth2 member mapping,
  JWT issuance, authenticated access, and accommodation registration and query
  behavior, room registration and query behavior, daily-price creation, update,
  fallback, validation and authorization, accommodation integrated search by
  name/region/room/inventory conditions, one-night and mixed daily reservation
  pricing, price snapshot stability, schedule repricing, booking-policy
  boundaries, cancellation-policy management and snapshot stability,
  cancellation fee boundaries and denied-cancellation inventory retention, and inventory-backed
  per-night price persistence, schedule snapshot reconstruction, cancellation-result persistence,
  reservation creation, missing and insufficient inventory, checkout exclusion,
  schedule inventory adjustment, transaction rollback, amount recalculation,
  owner-scoped queries, pagination, status/period filtering, allowed sorting,
  cancellation inventory release, database constraint violations, validation
  error details, HTTP error policy, and generated OpenAPI/Swagger UI error
  responses using H2. A
  dedicated MVP integration test connects sign-up, login, admin accommodation
  and room creation, inventory setup, user queries, reservation creation and
  schedule change, owner queries, cancellation, and inventory restoration in
  one transaction. A separate MySQL 8.4 baseline test connects integrated
  accommodation search, available-room and effective-price queries, mixed
  daily/default price reservation, schedule repricing and inventory movement,
  cancellation fees, and complete inventory restoration. MySQL rollback testing
  verifies that forced reservation persistence failure restores all inventory
  after failure. MySQL concurrency tests cover the lock-free overselling baseline,
  the recorded pessimistic-lock behavior, and active optimistic Version conflicts
  for one-night, multi-night, and schedule-change races. Inventory tests verify
  Version increments for reserve, release, and total-quantity updates. Reservation
  creation Retry tests cover success in a fresh transaction, inventory exhaustion,
  the three-attempt limit, and immediate propagation of non-retryable failures.
  Redisson tests cover Room-key acquisition timeout, interruption, owner-only
  unlock, exception cleanup, and same-Room reservation serialization using an
  ephemeral Redis 7.4 Testcontainer. A five-run comparison Probe applies ten
  simultaneous requests to one inventory item for no Lock, MySQL pessimistic,
  optimistic, optimistic with Retry, and Redis distributed-lock strategies. It
  records reservation success/failure, Overselling, Retry, Lock failure, and
  elapsed time; it is not a substitute for v0.5.0 load testing.
  Query/Cache comparison tests reuse one 10-accommodation, 50-room Fixture while
  keeping Query-only MySQL measurements separate from Redis Cold/Warm measurements.
  They record SQL/Collection Fetch counts and local timing samples; timing is not
  an API SLO or a substitute for v0.5.0 multi-user load testing.
  `QueryCacheArchitectureIntegrationTest` runs the selected production search,
  room, availability, effective-price, policy, detail-cache, and admin-update
  paths against disposable MySQL 8.4 and Redis 7.4 together. Reservation Event
  Consumer tests verify key validation, failure propagation, Event-ID duplicate skipping,
  processing-ledger rollback, concurrent same-event handling, restart persistence, bounded
  transient retries, immediate non-retryable recovery, DLT metadata, post-DLT continuation, complete handler
  registration, Created/Changed/Cancelled JSON deserialization and dispatch, same-Reservation
  lifecycle ordering, and different-Reservation distribution across multiple partitions against
  an Embedded Kafka broker without requiring the local Compose broker. Outbox tests
  verify commit/rollback atomicity, mandatory transaction participation, failure retention,
  later retry after an injected broker failure, and the complete Outbox-to-Kafka-to-Consumer
  path. [archived kafka-failure-scenarios.md](https://github.com/K4RF/reservation-platform/blob/c5add21cef79eadecd08399103c2519fb42533d7/docs/testing/kafka-failure-scenarios.md) records coverage and clarifies that actual
  Broker process shutdown/recovery is outside the Embedded Kafka test scope.
