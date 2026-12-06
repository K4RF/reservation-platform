import { createHash } from "node:crypto";
import {
  lstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import {
  dirname,
  isAbsolute,
  join,
  normalize,
  relative,
  resolve,
  sep,
} from "node:path";
import { pathToFileURL } from "node:url";

const keyPattern =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.(jpg|png|webp)$/;
const hashPattern = /^[a-f0-9]{64}$/;
const maxBytes = 10 * 1024 * 1024;
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const stable = (value) => JSON.stringify(value);
const compareKey = (a, b) => (a.key < b.key ? -1 : a.key === b.key ? 0 : 1);

function stat(path) {
  return lstatSync(path, { throwIfNoEntry: false });
}

function realDirectory(path) {
  if (!path || !isAbsolute(path))
    throw new Error("Media directories and artifact paths must be absolute");
  const requested = resolve(path);
  if (
    !stat(requested)?.isDirectory() ||
    realpathSync(requested) !== requested ||
    dirname(requested) === requested
  )
    throw new Error(
      "Expected an existing canonical non-root directory (no symlinks)",
    );
  return requested;
}

function within(parent, child) {
  const diff = relative(parent, child);
  return (
    !diff ||
    (!isAbsolute(diff) && diff !== ".." && !diff.startsWith(".." + sep))
  );
}

export function parseInventory(text) {
  const [header, ...rows] = text
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line));
  if (
    header?.kind !== "inventory" ||
    header.version !== 1 ||
    typeof header.database !== "string" ||
    !header.database ||
    ![header.live, header.pending].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    )
  )
    throw new Error("Invalid MySQL inventory header");
  const live = new Map(),
    pending = new Map();
  for (const row of rows) {
    if (
      !row ||
      typeof row.key !== "string" ||
      !keyPattern.test(row.key) ||
      typeof row.fingerprint !== "string" ||
      !hashPattern.test(row.fingerprint) ||
      !["live", "pending"].includes(row.kind)
    )
      throw new Error("Invalid Media inventory row");
    const entries = row.kind === "live" ? live : pending;
    if (entries.has(row.key)) throw new Error("Duplicate Media inventory key");
    if (
      row.kind === "live" &&
      !(
        Number.isSafeInteger(row.bytes) &&
        row.bytes > 0 &&
        row.bytes <= maxBytes
      )
    )
      throw new Error("Invalid live Media byte size");
    entries.set(row.key, {
      key: row.key,
      fingerprint: row.fingerprint,
      ...(row.kind === "live" && { bytes: row.bytes }),
    });
  }
  if (live.size !== header.live || pending.size !== header.pending)
    throw new Error("Incomplete Media inventory export");
  const inventorySha256 = digest(
    stable({
      database: header.database,
      live: [...live.values()].sort(compareKey),
      pending: [...pending.values()].sort(compareKey),
    }),
  );
  return { live, pending, inventorySha256 };
}

function readPayload(root, key, expectedSize) {
  const file = join(root, key),
    info = stat(file);
  if (!info) {
    if (expectedSize !== undefined)
      throw new Error(`Missing live Media: ${key}`);
    return null; // A not-yet-written or already removed pending file is valid.
  }
  if (!info.isFile() || info.nlink !== 1 || info.size > maxBytes)
    throw new Error(`Unsafe Media file or size: ${key}`);
  const bytes = readFileSync(file);
  if (
    bytes.length !== info.size ||
    (expectedSize !== undefined && bytes.length !== expectedSize)
  )
    throw new Error(`Media size mismatch: ${key}`);
  return bytes;
}

function inspect(root, inventory) {
  const entries = [],
    absentPending = [],
    orphans = [];
  let unexpectedEntries = 0;
  const known = new Set([
    ...inventory.live.keys(),
    ...inventory.pending.keys(),
  ]);
  for (const key of [...known].sort()) {
    const live = inventory.live.get(key);
    const bytes = readPayload(root, key, live?.bytes);
    if (bytes === null) absentPending.push(key);
    else
      entries.push({
        key,
        bytes: bytes.length,
        sha256: digest(bytes),
        kind: live ? "live" : "pending",
      });
  }
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (known.has(entry.name)) continue;
    if (entry.isFile() && keyPattern.test(entry.name)) orphans.push(entry.name);
    else unexpectedEntries++;
  }
  return { entries, absentPending, orphans: orphans.sort(), unexpectedEntries };
}

function verifyAt(inventory, destination, manifest) {
  if (
    manifest?.version !== 1 ||
    manifest.inventorySha256 !== inventory.inventorySha256
  )
    throw new Error(
      "DB inventory changed or does not match the verified Media pair",
    );
  const found = inspect(destination, inventory);
  if (
    found.orphans.length ||
    found.unexpectedEntries ||
    stable(found.entries) !== stable(manifest.entries) ||
    stable(found.absentPending) !== stable(manifest.absentPending)
  )
    throw new Error(
      "Destination does not match the Media manifest (file set or SHA-256)",
    );
  return found.entries.length;
}

export function stage(inventory, sourcePath, destinationPath, manifestPath) {
  const source = realDirectory(sourcePath),
    destination = realDirectory(destinationPath);
  if (
    within(source, destination) ||
    within(destination, source) ||
    readdirSync(destination).length
  )
    throw new Error(
      "Source and destination must be disjoint and the destination empty",
    );
  if (!isAbsolute(manifestPath))
    throw new Error("Expected an absolute manifest path");
  const output = normalize(manifestPath);
  realDirectory(dirname(output));
  if (within(source, output) || within(destination, output) || stat(output))
    throw new Error(
      "Manifest must be a fresh file outside both Media directories",
    );

  const manifest = {
    version: 1,
    inventorySha256: inventory.inventorySha256,
    ...inspect(source, inventory),
  };
  for (const entry of manifest.entries) {
    const bytes = readPayload(source, entry.key, entry.bytes);
    if (digest(bytes) !== entry.sha256)
      throw new Error("Source changed during offline Media copy");
    writeFileSync(join(destination, entry.key), bytes, {
      flag: "wx",
      mode: 0o600,
      flush: true,
    });
  }
  verifyAt(inventory, destination, manifest);
  if (
    stable(inspect(source, inventory)) !==
    stable({
      entries: manifest.entries,
      absentPending: manifest.absentPending,
      orphans: manifest.orphans,
      unexpectedEntries: manifest.unexpectedEntries,
    })
  )
    throw new Error("Source changed during offline Media copy");
  // A failed copy may leave files in staging, but never a ready manifest. No auto-deletion or replay.
  writeFileSync(output, stable(manifest) + "\n", {
    flag: "wx",
    mode: 0o600,
    flush: true,
  });
  return manifest;
}

export function verify(inventory, destinationPath, manifest) {
  return verifyAt(inventory, realDirectory(destinationPath), manifest);
}

function main([action, confirmation, ...args]) {
  if (
    confirmation !== "--confirm=offline" ||
    !["stage", "verify"].includes(action) ||
    args.length !== (action === "stage" ? 4 : 3) ||
    !args.every(isAbsolute)
  )
    throw new Error(
      "Usage: relocate.mjs stage --confirm=offline <db.jsonl> <source> <empty-target> <new-manifest> | verify --confirm=offline <db.jsonl> <target> <manifest> (absolute paths)",
    );
  const [input, ...paths] = args;
  const inventory = parseInventory(readFileSync(input, "utf8"));
  if (action === "stage") {
    const out = stage(inventory, ...paths);
    console.log(
      `Staged ${out.entries.length} verified files; absent pending: ${out.absentPending.length}; excluded orphans: ${out.orphans.length}; unclassified: ${out.unexpectedEntries}`,
    );
  } else {
    const count = verify(
      inventory,
      paths[0],
      JSON.parse(readFileSync(paths[1], "utf8")),
    );
    console.log(`Verified DB fingerprint and ${count} files`);
  }
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(
      error instanceof SyntaxError
        ? "Invalid inventory or manifest JSON"
        : error.code
          ? `Media relocation I/O failed (${error.code})`
          : error.message,
    );
    process.exitCode = 1;
  }
}
