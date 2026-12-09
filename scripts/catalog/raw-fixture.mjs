// First-party synthetic rows only. No vendor payload, credential or actual media.
const stayIds = ["9000001", "9000002", "9000003"];
export const mockModifiedTime = "20261205090000";

export function fixtureEnvelope(rows, page, size, total = rows.length) {
  return {
    response: {
      header: { resultCode: "00", resultMsg: "SYNTHETIC" },
      body: {
        pageNo: page,
        numOfRows: size,
        totalCount: total,
        items: rows.length ? { item: rows } : "",
      },
    },
  };
}

export function fixtureTransport(url) {
  const endpoint = url.pathname.split("/").at(-1);
  const contentid = url.searchParams.get("contentId");
  const stay = (id) => ({
    contentid: id,
    contenttypeid: "32",
    title: "Synthetic collector stay " + id,
    modifiedtime: mockModifiedTime,
  });
  let rows;
  switch (endpoint) {
    case "searchStay2":
      rows = stayIds.map(stay);
      break;
    case "detailCommon2":
      rows = [stay(contentid)];
      break;
    case "detailIntro2":
      rows =
        contentid === stayIds[2] ? [] : [{ contentid, checkintime: "15:00" }];
      break;
    case "detailInfo2":
      rows =
        contentid === stayIds[0]
          ? ["110", "120", "130"].map((roomcode) => ({ contentid, roomcode }))
          : [];
      break;
    case "detailImage2":
      rows =
        contentid === stayIds[0]
          ? [
              { contentid, serialnum: "synthetic-01", cpyrhtDivCd: "Type1" },
              { contentid, serialnum: "synthetic-02", cpyrhtDivCd: "Type3" },
              { contentid, serialnum: "synthetic-03" },
            ]
          : [];
      break;
    default:
      throw new Error("Unsupported synthetic endpoint");
  }
  const page = Number(url.searchParams.get("pageNo"));
  const size = Number(url.searchParams.get("numOfRows"));
  return Response.json(
    fixtureEnvelope(
      rows.slice((page - 1) * size, page * size),
      page,
      size,
      rows.length,
    ),
  );
}
