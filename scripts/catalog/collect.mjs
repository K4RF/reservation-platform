import { realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { collectSynthetic, localDirectory } from "./collect-raw.mjs";
import { CollectionError, createTourApiClient } from "./tourapi-client.mjs";
import { fixtureTransport } from "./raw-fixture.mjs";
import { localProbeClient, probeTourApi } from "./probe-tourapi.mjs";
import { collectLive } from "./catalog-live.mjs";

const usage =
  "Usage: node scripts/catalog/collect.mjs demo <run-id> [--max-requests=N] | probe [--detail-index=N] | live <run-id> --confirm=local-raw [--max-requests=N (1–20)]";
const safeRun = (id) =>
  typeof id === "string" &&
  /^[a-z0-9][a-z0-9-]{0,39}$/.test(id) &&
  !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(id);
try {
  const args = process.argv.slice(2);
  const [mode, id, budget = "--max-requests=100", ...rest] = args;
  const root = realpathSync(fileURLToPath(new URL("../../", import.meta.url)));
  const keyFile = join(root, ".local", "catalog-credentials", "tourapi.key");
  const match = /^--max-requests=([1-9]\d{0,2})$/.exec(budget);
  const index = /^--detail-index=([1-4])$/.exec(id ?? "");
  if (mode === "live") {
    const limit = /^--max-requests=([1-9]|1\d|20)$/.exec(
      rest[0] ?? "--max-requests=12",
    );
    if (
      !safeRun(id) ||
      budget !== "--confirm=local-raw" ||
      rest.length > 1 ||
      !limit
    )
      throw new CollectionError("live-explicit-confirmation-required");
    const client = localProbeClient(keyFile, { skipMissingRoomIds: true });
    const local = localDirectory(join(root, ".local"));
    const result = await collectLive({
      directory: join(local, "catalog-live"),
      runId: id,
      client,
      invocationLimit: Number(limit[1]),
    });
    console.log(
      JSON.stringify(
        {
          status: result.status,
          classification: result.classification,
          publishable: false,
          manifest: `.local/catalog-live/${id}/manifest.json`,
          summary: result.summary,
          lastError: result.lastError?.code ?? null,
        },
        null,
        2,
      ),
    );
    if (result.status !== "complete")
      process.exitCode = result.status === "paused" ? 2 : 1;
  } else if (
    mode === "probe" &&
    (args.length === 1 || (args.length === 2 && index))
  ) {
    const client = localProbeClient(keyFile);
    const report = await probeTourApi({
      client,
      detailIndex: index ? Number(index[1]) : undefined,
    });
    console.log(JSON.stringify(report, null, 2));
    if (report.status === "partial") process.exitCode = 2;
  } else if (
    mode !== "demo" ||
    !safeRun(id) ||
    !match ||
    Number(match[1]) > 100 ||
    rest.length
  ) {
    console.error(usage);
    process.exitCode = 1;
  } else {
    const local = localDirectory(join(root, ".local"));
    const runs = localDirectory(join(local, "catalog-raw"));
    const client = createTourApiClient({
      serviceKey: "synthetic-placeholder-not-a-key",
      transport: fixtureTransport, // No network and no user-supplied files or API credentials.
    });
    const result = await collectSynthetic({
      directory: join(runs, id),
      client,
      invocationLimit: Number(match[1]),
    });
    console.log(
      JSON.stringify(
        {
          status: result.status,
          classification: result.classification,
          manifest: `.local/catalog-raw/${id}/manifest.json`,
          summary: result.summary,
          lastError: result.lastError,
        },
        null,
        2,
      ),
    );
    if (result.status !== "complete")
      process.exitCode = result.status === "paused" ? 2 : 1;
  }
} catch (error) {
  console.error(
    error instanceof CollectionError ? error.code : "collector-local-failure",
  );
  process.exitCode = 1;
}
