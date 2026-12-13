import { describe, expect, it } from "vitest";
import { detectSource, fromViewerLink, looksLikeCamera, normalizeUrl } from "../data/detect";
import { guessParams } from "../components/OpenSource";

/** A fake server: path+query → body (JSON objects are serialised); anything else is a 404. */
function server(routes: Record<string, unknown>, opts: { unreachable?: boolean } = {}) {
  const seen: string[] = [];
  const fetcher = async (url: string) => {
    seen.push(url);
    if (opts.unreachable) throw new TypeError("Failed to fetch");
    const body = routes[url];
    if (body === undefined) return new Response("not found", { status: 404 });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status: 200 });
  };
  return { fetcher, seen };
}

const LISTING = `<html><body><a href="../">../</a><a href="thumbnails/">thumbnails/</a></body></html>`;
const S3_EMPTY = `<?xml version="1.0"?><ListBucketResult><Name>allsky</Name></ListBucketResult>`;

describe("source detection", () => {
  it("knows a camera address without asking", async () => {
    for (const a of ["192.168.1.50", "192.168.1.50:8000", "allsky.local", "allsky", "[fd00::5]:8000"]) {
      expect(looksLikeCamera(a), a).toBe(true);
      const s = server({});
      expect(await detectSource(a, s.fetcher)).toEqual({ kind: "caelum", params: { type: "caelum", source: a } });
      expect(s.seen).toEqual([]);
    }
    for (const a of ["data.example.org/cam/", "https://192.168.1.50/", "192.168.1.50/data/"]) expect(looksLikeCamera(a), a).toBe(false);
  });

  it("adds a scheme", () => {
    expect(normalizeUrl("data.example.org/cam/")).toBe("https://data.example.org/cam/");
    expect(normalizeUrl("192.168.1.5/data/")).toBe("http://192.168.1.5/data/");
  });

  it("takes a viewer link as it is", async () => {
    expect(fromViewerLink("https://x.github.io/caelum-viewer/?catalog=https://e.org/c.json&date=2026-01-01")).toEqual({ catalog: "https://e.org/c.json" });
    const d = await detectSource("https://x.github.io/caelum-viewer/?type=caelum&source=10.0.0.2", server({}).fetcher);
    expect(d).toMatchObject({ kind: "caelum", params: { type: "caelum", source: "10.0.0.2" } });
  });

  it("tells a catalog from a manifest by its JSON", async () => {
    const s = server({ "https://e.org/cameras.json": { cameras: [] }, "https://e.org/cam/manifest.json": { dates: [] } });
    expect(await detectSource("https://e.org/cameras.json", s.fetcher)).toEqual({ kind: "catalog", params: { catalog: "https://e.org/cameras.json" } });
    expect(await detectSource("e.org/cam/manifest.json", s.fetcher)).toMatchObject({ kind: "caelum-manifest", params: { source: "https://e.org/cam/manifest.json" } });
  });

  it("prefers the uploader's manifest over a plain listing", async () => {
    const s = server({ "https://e.org/cam/": LISTING, "https://e.org/cam/manifest.json": { dates: [] } });
    expect(await detectSource("https://e.org/cam", s.fetcher)).toEqual({ kind: "caelum-manifest", params: { type: "caelum-manifest", source: "https://e.org/cam/" } });
  });

  it("finds cameras.json in a directory", async () => {
    const s = server({ "https://e.org/all/cameras.json": { cameras: [] } });
    expect(await detectSource("https://e.org/all/", s.fetcher)).toEqual({ kind: "catalog", params: { catalog: "https://e.org/all/cameras.json" } });
  });

  it("falls back to a directory listing", async () => {
    const s = server({ "https://e.org/cam/": LISTING });
    expect(await detectSource("https://e.org/cam/", s.fetcher)).toEqual({ kind: "http-index", params: { type: "http-index", source: "https://e.org/cam/" } });
    const j = server({ "https://e.org/cam/": [{ name: "thumbnails", type: "directory" }] });
    expect((await detectSource("https://e.org/cam/", j.fetcher)).kind).toBe("http-index");
  });

  it("recognises a path-style S3 bucket and its prefix", async () => {
    const q = new URLSearchParams({ "list-type": "2", delimiter: "/", "max-keys": "1", prefix: "camera01/" });
    const s = server({ [`https://s3.e.org/allsky/?${q}`]: S3_EMPTY });
    expect(await detectSource("https://s3.e.org/allsky/camera01", s.fetcher)).toEqual({
      kind: "s3",
      params: { type: "s3", source: "https://s3.e.org/allsky/", prefix: "camera01/" },
    });
  });

  it("asks a camera's API on a local address with a path or port", async () => {
    const s = server({ "http://10.0.0.2:8000/api/files?path=": { entries: [] } });
    expect(await detectSource("http://10.0.0.2:8000/", s.fetcher)).toMatchObject({ kind: "caelum" });
  });

  it("says whether the server answered at all", async () => {
    await expect(detectSource("https://e.org/cam/", server({}, { unreachable: true }).fetcher)).rejects.toMatchObject({ unreachable: true });
    await expect(detectSource("https://e.org/cam/", server({ "https://e.org/cam/": "hello" }).fetcher)).rejects.toMatchObject({
      unreachable: false,
      message: "unknownContent",
    });
  });

  it("guesses the manual dialog's type from the field", () => {
    expect(guessParams("192.168.1.50")).toEqual({ type: "caelum", source: "192.168.1.50" });
    expect(guessParams("e.org/cameras.json")).toEqual({ catalog: "https://e.org/cameras.json" });
    expect(guessParams("https://e.org/cam/")).toEqual({ type: "http-index", source: "https://e.org/cam/" });
  });
});
