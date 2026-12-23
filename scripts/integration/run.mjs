import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  realpathSync,
  rmSync,
  rmdirSync,
  unlinkSync,
} from "node:fs";
import { createServer } from "node:net";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { createInterface } from "node:readline/promises";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { verifyContract } from "./smoke.mjs";

const root = realpathSync(fileURLToPath(new URL("../../", import.meta.url)));
const frontend = join(root, "frontend");
const apiOrigin = "http://127.0.0.1:18099";
const webOrigin = "http://127.0.0.1:15199";
const mysqlPort = process.env.INTEGRATION_MYSQL_PORT ?? "53399";
const hold = process.argv.slice(2).includes("--hold");
const auth = process.argv.slice(2).includes("--auth");
const booking = process.argv.slice(2).includes("--booking");
const management = process.argv.slice(2).includes("--management");
const admin = process.argv.slice(2).includes("--admin");
const recovery = process.argv.slice(2).includes("--recovery");
const locations = process.argv.slice(2).includes("--locations");
const mediaRelocation = process.argv.slice(2).includes("--media-relocation");
const backupRestore = process.argv.slice(2).includes("--backup-restore");
const portfolioDemo = process.argv
  .slice(2)
  .includes("--catalog-portfolio-demo");
const pilotArg = process.argv
  .slice(2)
  .find((arg) =>
    /^--catalog-liteapi-(?:pilot|verify)=pilot-[A-Za-z0-9]{6}$/.test(arg),
  );
const benchmarkArg = process.argv
  .slice(2)
  .find((arg) =>
    /^--catalog-liteapi-performance=liteapi-backup-[A-Za-z0-9]{6}$/.test(arg),
  );
const demoMediaArg = process.argv
  .slice(2)
  .find((arg) =>
    /^--catalog-demo-media=liteapi-backup-[A-Za-z0-9]{6}$/.test(arg),
  );
const catalogImport =
  process.argv.slice(2).includes("--catalog-import") ||
  Boolean(pilotArg || benchmarkArg || demoMediaArg || portfolioDemo);
const allowedArgs = new Set([
  "--hold",
  "--auth",
  "--booking",
  "--management",
  "--admin",
  "--recovery",
  "--locations",
  "--media-relocation",
  "--backup-restore",
  "--catalog-import",
  "--catalog-portfolio-demo",
  ...(pilotArg ? [pilotArg] : []),
  ...(benchmarkArg ? [benchmarkArg] : []),
  ...(demoMediaArg ? [demoMediaArg] : []),
]);
const allowedEnv =
  /^(path|pathext|systemroot|systemdrive|windir|comspec|home|homedrive|homepath|userprofile|appdata|localappdata|programdata|programfiles(?:\(x86\))?|programw6432|temp|tmp|tmpdir|lang)$/i;
const hostEnv = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => allowedEnv.test(key)),
);
const project = `reservation-integration-${randomBytes(6).toString("hex")}`;
const newCredentials = () => ({
  MYSQL_DATABASE: "reservation_integration",
  MYSQL_USER: "reservation_integration",
  MYSQL_PASSWORD: randomBytes(24).toString("hex"),
  MYSQL_ROOT_PASSWORD: randomBytes(24).toString("hex"),
});
let activeProject = project;
const projects = new Map([[project, newCredentials()]]);
const composeArgs = (name) => [
  "compose",
  "--project-name",
  name,
  "--env-file",
  join(root, ".env_sample"),
  "--file",
  join(root, "infra/integration/compose.yaml"),
];
const children = [];
let scratch;
let started = false;

function docker(args, options = {}) {
  const credentials = projects.get(activeProject);
  const result = spawnSync("docker", args, {
    cwd: root,
    env: { ...hostEnv, ...credentials, INTEGRATION_MYSQL_PORT: mysqlPort },
    encoding: "utf8",
    timeout: 180_000,
    windowsHide: true,
    ...options,
  });
  if (result.status !== 0) {
    let detail = (result.stderr ?? "").trim();
    for (const key of ["MYSQL_PASSWORD", "MYSQL_ROOT_PASSWORD"])
      detail = detail.replaceAll(credentials[key], "[redacted]");
    // SQL errors can include input values; report only the Docker exit status for those.
    if (options.input) detail = "";
    throw new Error(
      `Docker ${args[0]} failed (${result.error?.code ?? result.status})${detail ? ": " + detail.slice(-500) : ""}`,
    );
  }
  return result.stdout.trim();
}

function compose(args, options) {
  return docker([...composeArgs(activeProject), ...args], options);
}

function sql(statement) {
  return compose(
    [
      "exec",
      "-T",
      "mysql",
      "sh",
      "-c",
      'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql --default-character-set=utf8mb4 -u root -N -B "$MYSQL_DATABASE"',
    ],
    { input: statement },
  );
}

function seedLoginCode(code, memberId, ttlMs) {
  if (
    !/^[A-Za-z0-9_-]{43}$/.test(code) ||
    !Number.isSafeInteger(memberId) ||
    memberId <= 0 ||
    ![250, 30_000].includes(ttlMs)
  )
    throw new Error("Invalid isolated login code fixture");
  const args = [
    "SET",
    "oauth2:login-code:" + code,
    memberId + ":USER",
    "PX",
    String(ttlMs),
  ];
  const input =
    "*5\r\n" +
    args.map((arg) => `$${Buffer.byteLength(arg)}\r\n${arg}\r\n`).join("");
  const result = compose(
    ["exec", "-T", "redis", "redis-cli", "--pipe", "--pipe-timeout", "5"],
    { input },
  );
  if (!result.includes("errors: 0, replies: 1"))
    throw new Error("Could not seed an isolated Redis code");
}

function launch(command, args, cwd, env, name) {
  const file = openSync(join(scratch, `${name}.log`), "wx");
  try {
    const child = spawn(command, args, {
      cwd,
      env: { ...hostEnv, ...env },
      stdio: ["ignore", file, file],
      windowsHide: true,
    });
    const stopped = new Promise((resolve) => {
      child.once("error", resolve);
      child.once("exit", resolve);
    });
    children.push({ child, stopped });
    return child;
  } finally {
    closeSync(file);
  }
}

async function ready(child, url) {
  for (let attempt = 0; attempt < 90; attempt++) {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null)
      throw new Error("Application process exited before readiness");
    const response = await fetch(url, {
      signal: AbortSignal.timeout(2000),
    }).catch(() => null);
    if (response?.ok) {
      await response.body?.cancel();
      return;
    }
    await response?.body?.cancel();
    await delay(1000);
  }
  throw new Error("Application readiness timed out");
}

async function startFrontend() {
  const vite = launch(
    process.execPath,
    [
      join(frontend, "node_modules/vite/bin/vite.js"),
      "--host",
      "127.0.0.1",
      "--port",
      "15199",
      "--strictPort",
    ],
    frontend,
    {
      VITE_API_BASE_URL: "/api/v1",
      API_PROXY_TARGET: apiOrigin,
      VITE_OAUTH2_BACKEND_URL: apiOrigin,
    },
    "vite",
  );
  await ready(vite, `${webOrigin}/api/v1/accommodations`);
}

async function holdForBrowser(onFinish) {
  console.log(`Browser: ${webOrigin}/   Swagger: ${apiOrigin}/swagger-ui.html`);
  console.log(
    "Press Enter when finished; only this run's resources will be removed.",
  );
  const input = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    await input.question("");
    onFinish?.();
  } finally {
    input.close();
  }
}

async function freePort(port) {
  const listener = createServer();
  await new Promise((resolve, reject) => {
    listener.once("error", () =>
      reject(new Error(`Port ${port} is unavailable`)),
    );
    listener.listen(port, "127.0.0.1", () => listener.close(resolve));
  });
}

async function removeDirectory(path) {
  for (let attempt = 0; ; attempt++) {
    try {
      rmdirSync(path);
      return;
    } catch (error) {
      // Windows may release a stopped process's working directory asynchronously.
      if (!["EBUSY", "EPERM"].includes(error.code) || attempt >= 20)
        throw error;
      await delay(250);
    }
  }
}

function inside(parent, path) {
  const pathFromParent = relative(parent, path);
  return (
    pathFromParent &&
    !isAbsolute(pathFromParent) &&
    !pathFromParent.startsWith("..")
  );
}

let passed = false;
try {
  if (process.argv.slice(2).some((arg) => !allowedArgs.has(arg)))
    throw new Error(
      "Usage: node scripts/integration/run.mjs [--auth] [--booking] [--management] [--admin] [--recovery] [--locations] [--hold] | --media-relocation | --backup-restore | --catalog-import | --catalog-portfolio-demo | --catalog-liteapi-pilot=pilot-XXXXXX | --catalog-liteapi-verify=pilot-XXXXXX | --catalog-liteapi-performance=liteapi-backup-XXXXXX | --catalog-demo-media=liteapi-backup-XXXXXX [--hold]",
    );
  if (
    (mediaRelocation || backupRestore || catalogImport) &&
    (demoMediaArg && hold
      ? process.argv.length !== 4
      : process.argv.length !== 3)
  )
    throw new Error(
      "Media relocation, backup restore or catalog import must run on its own isolated stack",
    );
  const fixturePassword = process.env.INTEGRATION_FIXTURE_PASSWORD || undefined;
  const passwordBytes = Buffer.byteLength(fixturePassword ?? "");
  if (
    fixturePassword &&
    (!hold || demoMediaArg || passwordBytes > 72 || passwordBytes < 12)
  )
    throw new Error("Manual fixture password requires --hold and 12–72 bytes");
  if (
    !/^[1-9][0-9]{3,4}$/.test(mysqlPort) ||
    Number(mysqlPort) < 1024 ||
    Number(mysqlPort) > 65535
  )
    throw new Error(
      "INTEGRATION_MYSQL_PORT must be a port between 1024 and 65535",
    );
  const ports = [15199, 18099, Number(mysqlPort), 56399, 59399];
  if (new Set(ports).size !== ports.length)
    throw new Error(
      "INTEGRATION_MYSQL_PORT conflicts with another isolated service",
    );
  const java = spawnSync("java", ["-XshowSettings:properties", "-version"], {
    env: hostEnv,
    encoding: "utf8",
    windowsHide: true,
    timeout: 15_000,
  });
  const javaHome = java.stderr?.match(/^\s*java\.home = (.+)$/m)?.[1]?.trim();
  if (
    java.status !== 0 ||
    !javaHome ||
    !/version "21(?:\.|")/.test(java.stderr)
  )
    throw new Error("Java 21 must be on PATH");
  const javaExecutable = join(
    javaHome,
    "bin",
    process.platform === "win32" ? "java.exe" : "java",
  );
  const jars = join(root, "backend/build/libs");
  const artifacts = readdirSync(jars).filter(
    (name) => name.endsWith(".jar") && !name.endsWith("-plain.jar"),
  );
  if (artifacts.length !== 1)
    throw new Error(
      "Build exactly one Boot JAR with the checked-in Gradle Wrapper",
    );
  const endpoint = docker([
    "context",
    "inspect",
    "--format",
    "{{.Endpoints.docker.Host}}",
  ]);
  if (!/^(npipe:\/\/|unix:\/\/)/.test(endpoint))
    throw new Error(
      "A local Docker daemon is required; remote contexts are refused",
    );
  if (
    docker([
      "ps",
      "-aq",
      "--filter",
      `label=com.docker.compose.project=${project}`,
    ]) ||
    docker([
      "volume",
      "ls",
      "-q",
      "--filter",
      `label=com.docker.compose.project=${project}`,
    ]) ||
    docker([
      "network",
      "ls",
      "-q",
      "--filter",
      `label=com.docker.compose.project=${project}`,
    ])
  )
    throw new Error("The generated Compose project is not empty");
  await Promise.all(
    ((mediaRelocation || backupRestore || catalogImport) &&
    !(demoMediaArg && hold)
      ? ports.slice(1)
      : ports
    ).map(freePort),
  );
  const local = join(root, ".local");
  mkdirSync(local, { recursive: true });
  if (!inside(root, realpathSync(local)))
    throw new Error("The local scratch root is outside the repository");
  let pilot;
  let benchmarkBackup;
  if (benchmarkArg || demoMediaArg) {
    const { readDemoBenchmarkBackup } =
      await import("./liteapi-catalog-performance.mjs");
    benchmarkBackup = readDemoBenchmarkBackup(
      realpathSync(local),
      (benchmarkArg ?? demoMediaArg).split("=")[1],
    );
  }
  if (pilotArg) {
    const { readLiteApiPilot } = await import("./catalog-liteapi-pilot.mjs");
    pilot = readLiteApiPilot(realpathSync(local), pilotArg.split("=")[1]);
  }
  scratch = mkdtempSync(join(local, "integration-"));
  const backendCwd = join(scratch, "backend");
  mkdirSync(backendCwd);
  console.log(
    `Starting isolated Docker project ${project} and scratch ${basename(scratch)}`,
  );
  started = true;
  compose(["up", "-d", "--wait", "--wait-timeout", "150"]);
  console.log("MySQL 8.4, Redis 7.4, Kafka 4.3.1 healthy");
  const backendEnv = {
    DB_URL: `jdbc:mysql://127.0.0.1:${mysqlPort}/reservation_integration`,
    REDIS_HOST: "127.0.0.1",
    REDIS_PORT: "56399",
    KAFKA_BOOTSTRAP_SERVERS: "127.0.0.1:59399",
    JWT_SECRET: randomBytes(32).toString("base64"),
    JWT_ISSUER: project,
    ...(auth ? { JWT_ACCESS_TOKEN_EXPIRATION: "12s" } : {}),
    GOOGLE_CLIENT_ID: "integration-placeholder",
    GOOGLE_CLIENT_SECRET: "integration-placeholder",
    OAUTH2_FRONTEND_BASE_URL: webOrigin,
  };
  let backendRuns = 0;
  let currentBackend;
  const startBackend = async (mediaRoot, restore = false) => {
    if (currentBackend)
      throw new Error(
        "Stop the current Backend before changing the Media mount",
      );
    const name = backendRuns === 0 ? "backend" : `backend-${backendRuns + 1}`;
    backendRuns++;
    launch(
      javaExecutable,
      [
        "-jar",
        join(jars, artifacts[0]),
        "--server.address=127.0.0.1",
        "--server.port=18099",
      ],
      backendCwd,
      {
        ...backendEnv,
        MYSQL_USER: projects.get(activeProject).MYSQL_USER,
        MYSQL_PASSWORD: projects.get(activeProject).MYSQL_PASSWORD,
        MEDIA_STORAGE_ROOT: mediaRoot,
        ...((mediaRelocation || backupRestore || catalogImport) && {
          MEDIA_CLEANUP_SCHEDULING_ENABLED: "false",
        }),
        ...((backupRestore || catalogImport) && {
          SPRING_PROFILES_ACTIVE: "schema-managed",
          KAFKA_CONSUMER_GROUP_ID: "reservation-backup-drill",
          RESERVATION_IDEMPOTENCY_CLEANUP_ENABLED: "false",
        }),
        ...(restore && {
          RESERVATION_KAFKA_ENABLED: "false",
          RESERVATION_KAFKA_OUTBOX_ENABLED: "false",
        }),
      },
      name,
    );
    currentBackend = children.at(-1);
    await ready(currentBackend.child, `${apiOrigin}/v3/api-docs`);
  };
  const stopBackend = async () => {
    if (!currentBackend) throw new Error("No owned Backend process to stop");
    currentBackend.child.kill();
    await currentBackend.stopped;
    currentBackend = undefined;
    await freePort(18099);
  };
  const jarPath = join(jars, artifacts[0]);
  const launcherArgs = (main, args) => [
    "-Dloader.main=" + main,
    "-cp",
    jarPath,
    "org.springframework.boot.loader.launch.PropertiesLauncher",
    ...args,
  ];
  const schema = (action) => {
    if (!["migrate", "inspect"].includes(action))
      throw new Error("Unexpected schema command");
    const creds = projects.get(activeProject);
    const result = spawnSync(
      javaExecutable,
      launcherArgs("junsik.reservation.migration.SchemaMigration", [action]),
      {
        env: {
          ...hostEnv,
          MIGRATION_DB_URL: backendEnv.DB_URL,
          MIGRATION_EXPECTED_SCHEMA: creds.MYSQL_DATABASE,
          MIGRATION_DB_USER: creds.MYSQL_USER,
          MIGRATION_DB_PASSWORD: creds.MYSQL_PASSWORD,
        },
        cwd: backendCwd,
        timeout: 50_000,
        encoding: "utf8",
        windowsHide: true,
      },
    );
    if (
      result.status !== 0 ||
      result.stdout.trim().split(/\r?\n/).at(-1) !== "MANAGED_V6"
    )
      throw new Error(`Isolated schema ${action} failed`);
  };
  const newRestoreEnvironment = (slot) => {
    if (
      currentBackend ||
      !["early", "late", "liteapi", "portfolio430"].includes(slot) ||
      projects.has(`${project}-${slot}`)
    )
      throw new Error("Expected stopped Backend and fresh restore namespace");
    compose(["stop"]);
    activeProject = `${project}-${slot}`;
    projects.set(activeProject, newCredentials());
    for (const kind of ["container", "volume", "network"]) {
      if (
        docker([
          kind,
          "ls",
          ...(kind === "container" ? ["-a"] : []),
          "-q",
          "--filter",
          `label=com.docker.compose.project=${activeProject}`,
        ])
      )
        throw new Error("Restore project is not empty");
    }
    console.log(`Provisioning fresh isolated restore project ${activeProject}`);
    compose(["up", "-d", "--wait", "--wait-timeout", "150", "mysql", "redis"]);
  };
  if (backupRestore) {
    const { verifyBackupRestore } = await import("./backup-restore.mjs");
    await verifyBackupRestore({
      apiOrigin,
      sql,
      compose,
      scratch,
      startBackend,
      stopBackend,
      newRestoreEnvironment,
      schema,
    });
  } else if (demoMediaArg) {
    const { seedGeneratedDemoMedia, verifyDemoMediaPreview } =
      await import("./liteapi-demo-media.mjs");
    const preview = await seedGeneratedDemoMedia({
      backup: benchmarkBackup,
      sql,
      compose,
      schema,
      apiOrigin,
      local: realpathSync(local),
      startBackend,
      stopBackend,
      previewRoot: hold ? scratch : undefined,
    });
    if (preview) {
      await startBackend(preview.mediaRoot, true);
      await startFrontend();
      await verifyDemoMediaPreview({ webOrigin, ...preview });
      console.log(
        `Verified demo preview: 1 accommodation and ${preview.rooms.length} rooms with covers`,
      );
      await holdForBrowser();
    }
  } else if (benchmarkBackup) {
    const { benchmarkRestoredDemo } =
      await import("./liteapi-catalog-performance.mjs");
    await benchmarkRestoredDemo({
      backup: benchmarkBackup,
      sql,
      compose,
      schema,
      scratch,
      apiOrigin,
      startBackend,
    });
  } else if (catalogImport) {
    schema("migrate");
    const token = randomBytes(16).toString("hex");
    sql(
      `INSERT INTO catalog_import_guard (id, fixture_token) VALUES (1,'${token}');`,
    );
    const mediaRoot = join(scratch, "media");
    mkdirSync(mediaRoot);
    await startBackend(mediaRoot, true);
    const runCatalogCommand = (
      main,
      args,
      scope = token,
      targetMedia = mediaRoot,
    ) =>
      new Promise((resolve, reject) => {
        const creds = projects.get(activeProject);
        const child = spawn(
          javaExecutable,
          launcherArgs(
            "junsik.reservation.service.catalogimport." + main,
            args,
          ),
          {
            env: {
              ...hostEnv,
              ...backendEnv,
              MYSQL_USER: creds.MYSQL_USER,
              MYSQL_PASSWORD: creds.MYSQL_PASSWORD,
              MEDIA_STORAGE_ROOT: targetMedia,
              CATALOG_IMPORT_FIXTURE_TOKEN: scope,
              ...(pilot && { CATALOG_LITEAPI_PILOT_SHA256: pilot.datasetHash }),
              RESERVATION_IDEMPOTENCY_CLEANUP_ENABLED: "false",
            },
            cwd: backendCwd,
            windowsHide: true,
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
        const timer = setTimeout(() => child.kill(), 90000);
        let stdout = "",
          stderr = "";
        child.stdout.on("data", (chunk) => {
          stdout += chunk;
        });
        child.stderr.on("data", (chunk) => {
          stderr += chunk;
        });
        child.on("error", reject);
        child.on("close", (code) => {
          clearTimeout(timer);
          let value;
          try {
            value = JSON.parse(stdout.trim().split(/\r?\n/).at(-1));
          } catch {
            /* sanitized below */
          }
          const error = stderr.trim().split(/\r?\n/).at(-1);
          resolve({
            code,
            value,
            error: /^[a-z-]{1,50}$/.test(error) ? error : "cli-failure",
          });
        });
      });
    if (pilot) {
      const { verifyLiteApiPilot } =
        await import("./catalog-liteapi-pilot.mjs");
      await verifyLiteApiPilot({
        pilot,
        sql,
        compose,
        schema,
        local,
        mediaRoot,
        apiOrigin,
        startBackend,
        stopBackend,
        newRestoreEnvironment,
        seedGuard: () =>
          sql(
            `INSERT INTO catalog_import_guard (id, fixture_token) VALUES (1,'${token}');`,
          ),
        cli: (args, target) =>
          runCatalogCommand("CatalogImportCli", args, token, target),
        demo: (args, target) =>
          runCatalogCommand("CatalogDemoCli", args, token, target),
        scratch,
        independent: pilotArg.startsWith("--catalog-liteapi-verify="),
      });
    } else if (portfolioDemo) {
      const { verifyPortfolioDemo } =
        await import("./catalog-portfolio-demo.mjs");
      await verifyPortfolioDemo({
        sql,
        compose,
        schema,
        local,
        scratch,
        mediaRoot,
        apiOrigin,
        startBackend,
        stopBackend,
        newRestoreEnvironment,
        seedGuard: () =>
          sql(
            `INSERT INTO catalog_import_guard (id, fixture_token) VALUES (1,'${token}');`,
          ),
        cli: (args, target) =>
          runCatalogCommand("CatalogImportCli", args, token, target),
        demo: (args, target) =>
          runCatalogCommand("CatalogDemoCli", args, token, target),
      });
    } else {
      const { verifyCatalogImport } = await import("./catalog-import.mjs");
      await verifyCatalogImport({
        cli: (args, scope) =>
          runCatalogCommand("CatalogImportCli", args, scope),
        demo: (args, scope) => runCatalogCommand("CatalogDemoCli", args, scope),
        sql,
        apiOrigin,
        scratch,
        mediaRoot,
      });
    }
  } else if (mediaRelocation) {
    const { verifyMediaRelocation } = await import("./media-relocation.mjs");
    await verifyMediaRelocation({
      apiOrigin,
      sql,
      scratch,
      startBackend,
      stopBackend,
    });
  } else {
    await startBackend(join(scratch, "media"));
    await startFrontend();
    const fixtures = await verifyContract({
      apiOrigin,
      webOrigin,
      sql,
      fixturePassword,
      booking,
      management,
      locations,
      adminVerification: admin
        ? { mediaFiles: () => readdirSync(join(scratch, "media")).sort() }
        : undefined,
      recovery: recovery
        ? {
            seedLockFault: (roomId) => {
              if (!Number.isSafeInteger(roomId) || roomId < 1)
                throw new Error("Expected positive fixture room ID");
              // Compose targets only this run's Redis. NX and TTL never overwrite a lock.
              return compose([
                "exec",
                "-T",
                "redis",
                "redis-cli",
                "--raw",
                "SET",
                `reservation:lock:room:{${roomId}}`,
                "fixture-wrong-type",
                "NX",
                "EX",
                "30",
              ]);
            },
          }
        : undefined,
    });
    if (auth) {
      const { verifyAuth } =
        await import("../../frontend/scripts/auth-integration.mjs");
      await verifyAuth({ webOrigin, fixtures, seedLoginCode });
    }
    if (hold) {
      await holdForBrowser(() => {
        fixtures.inspectBrowserBooking?.();
        fixtures.inspectBrowserManagement?.();
      });
    }
  }
  passed = true;
} catch (error) {
  // Do not print responses, request data, tokens or inherited subprocess error objects.
  console.error(error.message);
  if (scratch)
    console.error(
      `Inspect the isolated logs locally: .local/${basename(scratch)}`,
    );
  process.exitCode = 1;
} finally {
  for (const { child } of children) child.kill();
  await Promise.all(children.map(({ stopped }) => stopped));
  if (started && passed) {
    try {
      for (activeProject of projects.keys()) compose(["down", "--volumes"]);
      const resolved = realpathSync(scratch);
      const resolvedParent = realpathSync(dirname(scratch));
      if (
        !inside(root, resolvedParent) ||
        dirname(resolved) !== resolvedParent ||
        !/^integration-[A-Za-z0-9]+$/.test(basename(resolved))
      )
        throw new Error("Refusing to delete an unexpected scratch path");
      if (backupRestore || catalogImport) {
        // Exactly the canonical mkdtemp path created by this run; no foreign stack or artifact.
        rmSync(resolved, { recursive: true });
      } else {
        for (const name of mediaRelocation
          ? ["media", "media-target", "media-hold"]
          : ["media"]) {
          const mediaRoot = join(resolved, name);
          if (realpathSync(mediaRoot) !== mediaRoot)
            throw new Error("Refusing to clean an unexpected Media directory");
          const files = readdirSync(mediaRoot, { withFileTypes: true });
          if (
            files.some(
              (entry) =>
                !entry.isFile() ||
                !/^[a-f0-9-]{36}\.(png|jpg|jpeg|webp)$/.test(entry.name),
            )
          )
            throw new Error(
              "Unexpected Media contents; inspect the isolated scratch path",
            );
          for (const file of files) unlinkSync(join(mediaRoot, file.name));
          await removeDirectory(mediaRoot);
        }
        await removeDirectory(join(resolved, "backend"));
        for (const name of mediaRelocation
          ? [
              "backend.log",
              "backend-2.log",
              "backend-3.log",
              "media-manifest.json",
            ]
          : ["backend.log", "vite.log"])
          unlinkSync(join(resolved, name));
        await removeDirectory(resolved);
      }
      console.log(
        "Removed only the isolated project, its volumes and scratch files",
      );
    } catch (error) {
      console.error(error.message);
      console.error(
        `Check scoped cleanup for ${project} and .local/${basename(scratch)}`,
      );
      process.exitCode = 1;
    }
  } else if (started) {
    console.error(
      `Isolation preserved for inspection: ${[...projects.keys()].join(", ")}; see the runbook for scoped cleanup`,
    );
  }
}
