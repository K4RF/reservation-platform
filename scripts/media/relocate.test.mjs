import { deepEqual, equal, throws } from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { parseInventory, stage, verify } from "./relocate.mjs";

const key = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}.png`;
const live = {
  kind: "live",
  key: key(1),
  bytes: 4,
  fingerprint: "a".repeat(64),
};
const pending = (n) => ({
  kind: "pending",
  key: key(n),
  fingerprint: "b".repeat(64),
});
const packet = (...rows) =>
  [
    {
      kind: "inventory",
      version: 1,
      database: "fixture",
      live: rows.filter((r) => r.kind === "live").length,
      pending: rows.filter((r) => r.kind === "pending").length,
    },
    ...rows,
  ]
    .map((row) => JSON.stringify(row))
    .join("\n");
const fixture = (t) => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "media-relocate-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, "source"),
    target = join(root, "target");
  mkdirSync(source);
  mkdirSync(target);
  return { root, source, target, manifestPath: join(root, "manifest.json") };
};

test("copies live and present pending exactly once, and leaves orphans and unclassified entries at source", (t) => {
  const { source, target, manifestPath } = fixture(t);
  writeFileSync(join(source, key(1)), "live");
  writeFileSync(join(source, key(2)), ""); // Unclaimed partial writes can be empty.
  writeFileSync(join(source, key(4)), "orphan");
  mkdirSync(join(source, "not-an-image"));
  const inventory = parseInventory(
    packet(live, pending(1), pending(2), pending(3)),
  );
  const manifest = stage(inventory, source, target, manifestPath);
  deepEqual(
    manifest.entries.map((e) => [e.key, e.kind, e.bytes]),
    [
      [key(1), "live", 4],
      [key(2), "pending", 0],
    ],
  );
  deepEqual(manifest.absentPending, [key(3)]);
  deepEqual(manifest.orphans, [key(4)]);
  equal(manifest.unexpectedEntries, 1);
  deepEqual(readdirSync(target).sort(), [key(1), key(2)]);
  equal(readFileSync(join(source, key(4)), "utf8"), "orphan");
  equal(
    verify(inventory, target, JSON.parse(readFileSync(manifestPath, "utf8"))),
    2,
  );
  throws(() => stage(inventory, source, target, manifestPath), /empty/);
});

test("rejects missing files, wrong lengths or non-files without publishing a manifest", (t) => {
  const { source, target, manifestPath } = fixture(t);
  const inventory = parseInventory(packet(live));
  throws(
    () => stage(inventory, source, target, manifestPath),
    /Missing live Media/,
  );
  writeFileSync(join(source, key(1)), "shorter-or-longer");
  throws(() => stage(inventory, source, target, manifestPath), /size mismatch/);
  rmSync(join(source, key(1)));
  mkdirSync(join(source, key(1)));
  throws(
    () => stage(inventory, source, target, manifestPath),
    /Unsafe Media file/,
  );
  equal(existsSync(manifestPath), false);
  deepEqual(readdirSync(target), []);
});

test("cuts over only with a fresh matching DB inventory and exact contents, not just file sizes", (t) => {
  const { source, target, manifestPath } = fixture(t);
  writeFileSync(join(source, key(1)), "live");
  const inventory = parseInventory(packet(live));
  const manifest = stage(inventory, source, target, manifestPath);
  throws(
    () =>
      verify(
        parseInventory(packet({ ...live, fingerprint: "c".repeat(64) })),
        target,
        manifest,
      ),
    /DB inventory changed/,
  );
  writeFileSync(join(target, key(2)), "extra");
  throws(() => verify(inventory, target, manifest), /file set or SHA-256/);
  rmSync(join(target, key(2)));
  writeFileSync(join(target, key(1)), "same");
  throws(() => verify(inventory, target, manifest), /file set or SHA-256/);
  equal(readFileSync(join(source, key(1)), "utf8"), "live");
});

test("guards roots, artifacts, path traversal, duplicates and explicit offline confirmation", (t) => {
  const { source, target, manifestPath, root } = fixture(t);
  const inventory = parseInventory(packet(live));
  mkdirSync(join(source, "nested"));
  throws(
    () => stage(inventory, source, join(source, "nested"), manifestPath),
    /disjoint/,
  );
  throws(
    () => stage(inventory, source, target, join(target, "ready.json")),
    /outside/,
  );
  throws(() => stage(inventory, source, target, root), /fresh file/);
  throws(
    () => parseInventory(packet({ ...live, key: "../outside.png" })),
    /Invalid Media/,
  );
  throws(() => parseInventory(packet(live, live)), /Duplicate Media/);
  throws(() => parseInventory(packet(live).split("\n")[0]), /Incomplete Media/);
  const cli = fileURLToPath(new URL("./relocate.mjs", import.meta.url));
  equal(
    spawnSync(process.execPath, [cli, "stage", "--confirm=online"], {
      encoding: "utf8",
    }).status,
    1,
  );
});
