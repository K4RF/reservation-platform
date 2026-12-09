import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { localDirectory } from "./collect-raw.mjs";
import { digest, readRawRun, reviewedDirectory } from "./normalize-raw.mjs";
import { normalizeSynthetic } from "./normalize-rules.mjs";
import { CollectionError } from "./tourapi-client.mjs";

const safeId = (id) =>
  typeof id === "string" &&
  /^[a-z0-9][a-z0-9-]{0,39}$/.test(id) &&
  !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(id);
try {
  const [mode, outputId, ...rawIds] = process.argv.slice(2);
  if (
    mode !== "raw" ||
    !safeId(outputId) ||
    rawIds.length < 1 ||
    rawIds.length > 8 ||
    !rawIds.every(safeId) ||
    new Set(rawIds).size !== rawIds.length
  ) {
    throw new CollectionError(
      "Usage: node scripts/catalog/normalize.mjs raw <new-output-id> <completed-synthetic-raw-id> [...]",
    );
  }
  const repository = realpathSync(
    fileURLToPath(new URL("../../", import.meta.url)),
  );
  const local = reviewedDirectory(join(repository, ".local"));
  const rawRuns = reviewedDirectory(join(local, "catalog-raw"));
  const runs = rawIds.map((id) => readRawRun(join(rawRuns, id), id));
  const { report, ...dataset } = normalizeSynthetic({
    accommodations: runs.flatMap((run) => run.accommodations),
    rooms: runs.flatMap((run) => run.rooms),
  });
  const parent = localDirectory(join(local, "catalog-normalized"));
  const output = join(parent, outputId);
  try {
    mkdirSync(output, { mode: 0o700 });
  } catch (error) {
    if (error.code === "EEXIST")
      throw new CollectionError("output-exists-use-new-id");
    throw error;
  }
  const write = (file, content) => {
    const text = JSON.stringify(content, null, 2) + "\n";
    writeFileSync(join(output, file), text, {
      mode: 0o600,
      flag: "wx",
      flush: true,
    });
    return digest(text);
  };
  const normalizedSha256 = write("normalized.json", dataset);
  const reportSha256 = write("quality-report.json", report);
  const manifest = {
    version: 1,
    rulesVersion: dataset.rulesVersion,
    classification: "synthetic",
    publishable: false,
    inputs: runs.map((run) => run.input),
    normalizedSha256,
    reportSha256,
  };
  write("manifest.json", manifest); // Only present after both outputs are written.
  console.log(
    JSON.stringify(
      {
        output: `.local/catalog-normalized/${outputId}`,
        classification: manifest.classification,
        publishable: false,
        totals: report.total,
      },
      null,
      2,
    ),
  );
} catch (error) {
  console.error(
    error instanceof CollectionError
      ? error.code
      : "normalization-local-failure",
  );
  process.exitCode = 1;
}
