import { deepEqual, equal, throws } from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { argumentsFor, checkManifest, projectOf } from "./config.mjs";
import { fixtureRequestKey } from "./k6/lifecycle-cases.js";
import { verifyRequestClaims } from "./request-key-verification.mjs";

const id = "abcdef1234567890abcdef12";
const settings = () => ["prepare", "--confirm=isolated", "--seed=347", "--cache=off",
  "--stay=" + new Date(Date.now() + 35 * 86400000).toISOString().slice(0, 10)];

test("keyed benchmark is an explicit prepare setting for the fixed lifecycle-write only", () => {
  const args = [...settings(), "--profile=lifecycle-write"];
  equal(argumentsFor(args).requestKey, undefined);
  const { action, ...inputs } = argumentsFor([...args, "--request-key=on"]);
  const manifest = { ...inputs, schema: 1, id, project: projectOf(id), engine: "local", state: "prepared",
    source: "a".repeat(40), jarSha256: "a".repeat(64) };
  equal(action, "prepare");
  equal(checkManifest(manifest, id, "local", false).requestKey, "on");
  throws(() => checkManifest({ ...manifest, requestKey: "auto" }, id, "local", false));
  throws(() => argumentsFor([...settings(), "--profile=lifecycle-broker-down", "--request-key=on"]));
  throws(() => argumentsFor(["run", id, "--confirm=" + id, "--request-key=on"]));
});

test("a synthetic UUID v4 is stable for one ordinal and distinct across iterations", () => {
  const key = fixtureRequestKey(id, 21);
  equal(key, fixtureRequestKey(id, 21));
  equal(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-8[a-f0-9]{3}-[a-f0-9]{12}$/.test(key), true);
  equal(new Set([1, 2, 101, 201, 999].map(i => fixtureRequestKey(id, i))).size, 5);
  throws(() => fixtureRequestKey("foreign", 21));
  throws(() => fixtureRequestKey(id, 0));
});

test("claim verification requires one live hashed key for each specific owner and reservation", () => {
  const records = [{ id: 8, ordinal: 21, ownerIndex: 0 }], accounts = [{ memberId: 5 }];
  const claim = { reservationId: 8, memberId: 5, active: 1,
    keyHash: createHash("sha256").update(Buffer.from("abcdef12345648908bcdef1200000015", "hex")).digest("hex") };
  deepEqual(verifyRequestClaims(id, records, accounts, [claim]), { committedClaims: 1, httpCreates: 1 });
  throws(() => verifyRequestClaims(id, records, accounts, []));
  throws(() => verifyRequestClaims(id, records, accounts, [claim, claim]));
  for (const invalid of [{ memberId: 7 }, { reservationId: 9 }, { active: 0 }, { keyHash: "wrong" }])
    throws(() => verifyRequestClaims(id, records, accounts, [{ ...claim, ...invalid }]));
});
