import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { get } from "node:https";
import { BlockList, isIP } from "node:net";

const maximum = 10 * 1024 * 1024;
const redirects = [301, 302, 303, 307, 308];
const assetHosts = {
  KOGL_1: "tong.visitkorea.or.kr",
  CC_BY_4_0: "upload.wikimedia.org",
};
const denied = new BlockList();
for (const [network, length] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
])
  denied.addSubnet(network, length);

export const sha256 = (bytes) =>
  createHash("sha256").update(bytes).digest("hex");
export class MediaIntakeError extends Error {}
export function requireMedia(ok, code) {
  if (!ok) throw new MediaIntakeError(code);
}

export function assetUrl(value, license, base) {
  let url;
  try {
    url = new URL(value, base);
  } catch {
    throw new MediaIntakeError("asset-url");
  }
  requireMedia(
    Object.hasOwn(assetHosts, license) &&
      url.protocol === "https:" &&
      url.hostname === assetHosts[license] &&
      !url.username &&
      !url.password &&
      !url.port &&
      !url.search &&
      !url.hash &&
      (license !== "CC_BY_4_0" ||
        url.pathname.startsWith("/wikipedia/commons/")) &&
      /\.(?:jpe?g|png)$/i.test(url.pathname),
    "asset-url",
  );
  return url;
}

function bounded(promise, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    Promise.resolve(promise).then(
      (result) => {
        signal.removeEventListener("abort", abort);
        resolve(result);
      },
      (error) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
  });
}

function pinnedHttps(url, address, signal) {
  return new Promise((resolve, reject) => {
    // The socket only sees the checked address; TLS hostname verification stays enabled.
    get(
      url,
      {
        signal,
        family: 4,
        autoSelectFamily: false,
        rejectUnauthorized: true,
        agent: false,
        lookup: (_hostname, _options, done) => done(null, address, 4),
        headers: {
          Accept: "image/jpeg, image/png",
          "Accept-Encoding": "identity",
          "User-Agent": "ReservationPlatform-MediaIntake/1.0",
        },
      },
      resolve,
    ).on("error", reject);
  });
}

function dimensions(bytes, mime) {
  if (mime === "image/png") {
    requireMedia(
      bytes.length >= 33 &&
        bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" &&
        bytes.readUInt32BE(8) === 13 &&
        bytes.toString("ascii", 12, 16) === "IHDR",
      "image-signature",
    );
    return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  }
  requireMedia(bytes[0] === 0xff && bytes[1] === 0xd8, "image-signature");
  const sof = new Set([
    0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce,
    0xcf,
  ]);
  for (let position = 2; position + 4 < bytes.length;) {
    requireMedia(bytes[position++] === 0xff, "image-signature");
    while (bytes[position] === 0xff) position++;
    const marker = bytes[position++];
    requireMedia(
      marker !== 0xda && marker !== 0xd9 && position + 2 <= bytes.length,
      "image-signature",
    );
    const size = bytes.readUInt16BE(position);
    requireMedia(
      size >= 2 && position + size <= bytes.length,
      "image-signature",
    );
    if (sof.has(marker)) {
      requireMedia(size >= 8, "image-signature");
      return [
        bytes.readUInt16BE(position + 5),
        bytes.readUInt16BE(position + 3),
      ];
    }
    position += size;
  }
  throw new MediaIntakeError("image-signature");
}

// Isolated/testable adapter only. There is intentionally no live CLI or web fetch endpoint.
export async function downloadReviewed(
  asset,
  {
    resolve = (host) => lookup(host, { all: true, family: 4 }),
    fetchPinned = pinnedHttps,
    timeoutMs = 5000,
  } = {},
) {
  requireMedia(
    Number.isInteger(timeoutMs) &&
      timeoutMs > 0 &&
      timeoutMs <= 5000 &&
      typeof asset.sha256 === "string" &&
      /^[a-f0-9]{64}$/.test(asset.sha256),
    "download-contract",
  );
  const signal = AbortSignal.timeout(timeoutMs);
  let url = assetUrl(asset.downloadUrl, asset.license);
  try {
    for (let hop = 0; hop <= 2; hop++) {
      const answers = await bounded(resolve(url.hostname), signal);
      requireMedia(
        Array.isArray(answers) &&
          answers.length > 0 &&
          answers.every(
            ({ address }) => isIP(address) === 4 && !denied.check(address),
          ),
        "asset-address",
      );
      const response = await bounded(
        fetchPinned(url, answers[0].address, signal),
        signal,
      );
      try {
        if (redirects.includes(response.statusCode)) {
          requireMedia(
            hop < 2 && typeof response.headers.location === "string",
            "asset-redirect",
          );
          url = assetUrl(response.headers.location, asset.license, url.href);
          continue;
        }
        requireMedia(response.statusCode === 200, "asset-status");
        const mime = response.headers["content-type"]
          ?.split(";")[0]
          .trim()
          .toLowerCase();
        requireMedia(
          ["image/jpeg", "image/png"].includes(mime) &&
            [undefined, "identity"].includes(
              response.headers["content-encoding"],
            ),
          "asset-type",
        );
        const length = response.headers["content-length"];
        requireMedia(
          length === undefined ||
            (/^[0-9]{1,8}$/.test(length) &&
              Number(length) > 0 &&
              Number(length) <= maximum),
          "asset-size",
        );
        const chunks = [];
        let size = 0;
        const iterator = response[Symbol.asyncIterator]();
        for (;;) {
          const { done, value } = await bounded(iterator.next(), signal);
          if (done) break;
          size += value.length;
          requireMedia(size <= maximum, "asset-size");
          chunks.push(Buffer.from(value));
        }
        requireMedia(
          size > 0 && (length === undefined || size === Number(length)),
          "asset-size",
        );
        const bytes = Buffer.concat(chunks);
        const [width, height] = dimensions(bytes, mime);
        requireMedia(
          width > 0 &&
            height > 0 &&
            width <= 8192 &&
            height <= 8192 &&
            width * height <= 16_000_000,
          "asset-pixels",
        );
        requireMedia(asset.sha256 === sha256(bytes), "asset-digest");
        return { bytes, mime, width, height };
      } finally {
        response.destroy();
      }
    }
  } catch (error) {
    if (error instanceof MediaIntakeError) throw error;
    throw new MediaIntakeError(
      signal.aborted ? "asset-timeout" : "asset-transport",
    );
  }
  throw new MediaIntakeError("asset-redirect");
}
