import assert from "node:assert/strict";
import test from "node:test";
import { reviewRegionalSample } from "./review-regional-sample.mjs";
import { CollectionError, createTourApiClient } from "./tourapi-client.mjs";

test("regional review checks each first-listed stay and reports only coverage", async () => {
  const calls = [];
  const client = createTourApiClient({
    serviceKey: "synthetic-region-test-key",
    skipMissingRoomIds: true,
    transport: (url) => {
      const endpoint = url.pathname.split("/").at(-1);
      const region = url.searchParams.get("lDongRegnCd");
      const row = {
        contentid: "830942",
        contenttypeid: "32",
        title: "unshared-name",
      };
      calls.push([endpoint, region, url.searchParams.get("pageNo")]);
      if (endpoint === "searchStay2") row.lDongRegnCd = region;
      if (endpoint === "detailInfo2") row.roomcode = "";
      if (endpoint === "detailImage2")
        Object.assign(row, {
          serialnum: "u-private",
          originimgurl: "https://example.test/photo",
          cpyrhtDivCd: "Type1",
        });
      return Response.json({
        response: {
          header: { resultCode: "0000" },
          body: {
            pageNo: 1,
            totalCount: 1,
            numOfRows: 1,
            items: { item: [row] },
          },
        },
      });
    },
  });
  const report = await reviewRegionalSample(client);
  assert.equal(report.status, "complete");
  assert.equal(calls.length, 25);
  assert.deepEqual(
    calls
      .filter(([name]) => name === "searchStay2")
      .map(([, region]) => region),
    ["26", "50", "28", "51", "47"],
  );
  assert.ok(calls.every(([, , page]) => page === "1"));
  for (const { pages } of report.samples) {
    assert.equal(pages[3].rows, 0);
    assert.equal(pages[3].omissions, 1);
    assert.equal(pages[4].type1, 1);
  }
  assert.doesNotMatch(
    JSON.stringify(report),
    /830942|unshared-name|u-private|example\.test|synthetic-region-test-key/,
  );
});

test("regional review stops on quota errors; city coverage requires exact district", async () => {
  const paused = await reviewRegionalSample(
    async () => {
      throw new CollectionError("provider-quota");
    },
    { fromRegion: "50" },
  );
  assert.equal(paused.reason, "provider-quota");
  assert.equal(paused.stepsTried, 1);
  assert.equal(paused.samples[0].region, "50");
  const checked = await reviewRegionalSample(
    async (job) => {
      assert.equal(job.endpoint, "searchStay2");
      assert.equal(job.district, "150");
      return {
        total: 1,
        rows: [{ contentId: "5", rowId: "5" }],
        items: [{ lDongRegnCd: "51", lDongSignguCd: "110" }],
        omissions: [],
      };
    },
    { checkCityRooms: true },
  );
  assert.equal(checked.reason, "region-mismatch");
  assert.equal(checked.stepsTried, 1);
});
