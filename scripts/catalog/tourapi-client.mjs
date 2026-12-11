// KorService2 wire contract; transport is explicit.
export const provider = "tourapi-korservice2";
export const contractVersion = "documented-preview-v1";
export const detailEndpoints = [
  "detailCommon2",
  "detailIntro2",
  "detailInfo2",
  "detailImage2",
];
const base = "https://apis.data.go.kr/B551011/KorService2/";
const maxResponseBytes = 1024 * 1024;

export class CollectionError extends Error {
  constructor(code, { retryable = false, retryAt = null } = {}) {
    super(code); // No upstream bodies, URLs with credentials, headers or exception causes.
    this.code = code;
    this.retryable = retryable;
    this.retryAt = retryAt;
  }
}

function check(ok, code = "response-contract") {
  if (!ok) throw new CollectionError(code);
}

export function sourceUrl(
  { endpoint, page, region, district, contentId },
  pageSize,
) {
  check(
    Number.isSafeInteger(page) &&
      page > 0 &&
      page <= 1000 &&
      Number.isSafeInteger(pageSize) &&
      pageSize > 0 &&
      pageSize <= 20,
    "request-contract",
  );
  check(
    endpoint === "searchStay2" || detailEndpoints.includes(endpoint),
    "request-contract",
  );
  const url = new URL(endpoint, base);
  url.search = new URLSearchParams({
    MobileOS: "ETC",
    MobileApp: "ReservationPlatform",
    _type: "json",
    pageNo: String(page),
    numOfRows: String(pageSize),
  });
  if (endpoint === "searchStay2") {
    check(
      typeof region === "string" &&
        /^\d{2}$/.test(region) &&
        contentId === undefined,
      "request-contract",
    );
    url.searchParams.set("lDongRegnCd", region);
    if (district !== undefined) {
      check(
        typeof district === "string" && /^\d{3}$/.test(district),
        "request-contract",
      );
      url.searchParams.set("lDongSignguCd", district);
    }
    url.searchParams.set("arrange", "A"); // Do not select only results with images.
  } else {
    check(region === undefined && district === undefined, "request-contract");
    url.searchParams.set(
      "contentId",
      positiveId(contentId, "request-contract"),
    );
    if (["detailIntro2", "detailInfo2"].includes(endpoint))
      url.searchParams.set("contentTypeId", "32");
    if (endpoint === "detailImage2") url.searchParams.set("imageYN", "Y");
  }
  return url.href;
}

function positiveId(input, code = "response-contract") {
  const value =
    typeof input === "number" && Number.isSafeInteger(input)
      ? String(input)
      : input;
  check(typeof value === "string" && /^[1-9]\d{0,17}$/.test(value), code);
  return value;
}

function ordinal(input) {
  const value =
    typeof input === "string" && /^\d{1,5}$/.test(input)
      ? Number(input)
      : input;
  check(Number.isSafeInteger(value) && value >= 0 && value <= 1000);
  return value;
}

function providerFailure(code) {
  if (code === "22") throw new CollectionError("provider-quota");
  if (["04", "05"].includes(code))
    throw new CollectionError("provider-transient", { retryable: true });
  if (["20", "21", "30", "31", "32", "33"].includes(code))
    throw new CollectionError("provider-auth");
  throw new CollectionError("provider-rejected");
}

export function parsePage(
  text,
  job,
  pageSize,
  { skipMissingRoomIds = false } = {},
) {
  let root;
  try {
    root = JSON.parse(text);
  } catch {
    // Inspect only a whitelisted gateway code; never parse arbitrary XML or save an error body.
    const gateway =
      /^\s*(?:<\?xml[^>]*\?>\s*)?<OpenAPI_ServiceResponse>[\s\S]*?<returnReasonCode>(\d{2})<\/returnReasonCode>/u.exec(
        text,
      );
    if (gateway) providerFailure(gateway[1]);
    throw new CollectionError("response-format");
  }
  const response = root?.response;
  const code = response?.header?.resultCode;
  check(typeof code === "string" && /^(?:\d{2}|\d{4})$/.test(code));
  if (code !== "00" && code !== "0000") providerFailure(code);
  const body = response.body;
  check(body && ordinal(body.pageNo) === job.page);
  const total = ordinal(body.totalCount);
  const item = body.items === "" ? [] : body.items?.item;
  const expected = Math.min(
    pageSize,
    Math.max(total - (job.page - 1) * pageSize, 0),
  );
  // The gateway can report the actual row count on short pages, including zero.
  const reportedSize = ordinal(body.numOfRows);
  check(reportedSize === pageSize || reportedSize === expected);
  check(
    Array.isArray(item) &&
      item.length === expected &&
      (total === 0 ? job.page === 1 : expected > 0),
    "page-incomplete",
  );
  const rows = [],
    items = [],
    omissions = [];
  for (const [index, row] of item.entries()) {
    check(row && typeof row === "object" && !Array.isArray(row));
    const contentId = positiveId(row.contentid);
    check(
      job.contentId === undefined || contentId === job.contentId,
      "content-mismatch",
    );
    if (row.contenttypeid !== undefined)
      check(positiveId(row.contenttypeid) === "32", "content-mismatch");
    let rowId = contentId;
    // Provisional detail identities; unknown forms must fail, never use position as identity.
    if (job.endpoint === "detailInfo2") {
      if (
        skipMissingRoomIds &&
        (row.roomcode == null ||
          (typeof row.roomcode === "string" && row.roomcode.trim() === ""))
      ) {
        omissions.push({
          position: index + 1,
          reason: "room-identity-missing",
        });
        continue;
      }
      check(
        row.roomcode != null && row.roomcode !== "",
        "room-identity-missing",
      );
      rowId = positiveId(row.roomcode);
    }
    if (job.endpoint === "detailImage2") {
      check(
        typeof row.serialnum === "string" &&
          /^[a-zA-Z0-9_-]{1,64}$/.test(row.serialnum),
      );
      rowId = row.serialnum;
    }
    const modifiedAt = row.modifiedtime ?? null;
    check(
      modifiedAt === null ||
        modifiedAt === "" ||
        (typeof modifiedAt === "string" && /^\d{14}$/.test(modifiedAt)),
    );
    rows.push({
      contentId,
      rowId,
      sourceModifiedTime: modifiedAt || null,
      excludedFromMedia:
        job.endpoint === "detailImage2" && row.cpyrhtDivCd !== "Type1",
    });
    items.push(row);
  }
  return { total, rows, items, omissions };
}

function retryDeadline(header, now) {
  if (header === null || header === undefined) return null;
  if (/^\d{1,9}$/.test(header)) return now + 1000 * Number(header);
  const time = Date.parse(header);
  return Number.isFinite(time) ? Math.max(now, time) : null;
}

export function createTourApiClient({
  transport,
  serviceKey,
  now = Date.now,
  timeoutMs = 5000,
  skipMissingRoomIds = false,
}) {
  check(
    typeof transport === "function" &&
      typeof serviceKey === "string" &&
      serviceKey.length > 0 &&
      serviceKey.length <= 512 &&
      !/[%\s]/.test(serviceKey),
    "credentials-or-transport-required",
  );
  check(
    Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 10000,
    "request-contract",
  );
  return async (job, pageSize) => {
    const source = sourceUrl(job, pageSize);
    const request = new URL(source);
    request.searchParams.set("serviceKey", serviceKey); // Decoded credential, encoded once.
    const signal = AbortSignal.timeout(timeoutMs);
    let bytes;
    try {
      const response = await transport(request, {
        redirect: "manual",
        headers: { Accept: "application/json" },
        signal,
      });
      const retryAt = () =>
        retryDeadline(response.headers.get("retry-after"), now());
      if (response.status === 429) {
        await response.body?.cancel();
        throw new CollectionError("provider-quota", { retryAt: retryAt() });
      }
      if ([408, 500, 502, 503, 504].includes(response.status)) {
        await response.body?.cancel();
        throw new CollectionError("http-transient", {
          retryable: true,
          retryAt: retryAt(),
        });
      }
      if (response.status !== 200) {
        await response.body?.cancel();
        throw new CollectionError(
          [401, 403].includes(response.status)
            ? "provider-auth"
            : "http-rejected",
        );
      }
      check(response.body, "response-format");
      const chunks = [];
      let length = 0;
      for await (const chunk of response.body) {
        length += chunk.length;
        check(length <= maxResponseBytes, "response-too-large");
        chunks.push(Buffer.from(chunk));
      }
      bytes = Buffer.concat(chunks);
    } catch (error) {
      if (error instanceof CollectionError) throw error;
      throw new CollectionError(signal.aborted ? "timeout" : "transport", {
        retryable: true,
      });
    }
    // A success body is not permitted to echo even the synthetic/request credential.
    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      throw new CollectionError("response-format");
    }
    check(
      !text.includes(serviceKey) &&
        !text.includes(
          request.searchParams.toString().split("serviceKey=").at(-1),
        ) &&
        !/servicekey/i.test(text),
      "credential-in-response",
    );
    const parsed = parsePage(text, job, pageSize, { skipMissingRoomIds });
    const decoded = JSON.stringify(parsed.items);
    check(
      !decoded.includes(serviceKey) && !/servicekey/i.test(decoded),
      "credential-in-response",
    );
    return { ...parsed, source, bytes };
  };
}
