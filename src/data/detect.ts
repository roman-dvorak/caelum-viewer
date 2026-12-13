import { cameraBaseUrl } from "./caelumApi";
import { isLocalHost, localNetworkHint, withTrailingSlash } from "./fetch";
import { parseHtmlListing, parseJsonListing } from "./httpIndex";
import { readParams, type ViewParams } from "../lib/urlState";

/**
 * Works out what kind of source a pasted address is — a catalog, a camera's
 * own API, a directory with the caelum uploader's manifest, an S3 bucket or a
 * plain directory listing — by asking the server, so the start screen needs
 * just one field. Every probe runs at once; the most specific hit wins.
 */

export type DetectedKind = "catalog" | "caelum" | "caelum-manifest" | "s3" | "http-index";

export interface Detected {
  kind: DetectedKind;
  params: ViewParams;
}

export class DetectError extends Error {
  constructor(
    message: string,
    /** Every probe failed to reach the server at all (CORS / offline), not just found nothing. */
    public readonly unreachable: boolean,
  ) {
    super(message);
  }
}

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

const TIMEOUT_MS = 10_000;

/** What a viewer address of its own (`…/caelum-viewer/?catalog=…`) already says. */
export function fromViewerLink(input: string): ViewParams | undefined {
  let u: URL;
  try {
    u = new URL(input);
  } catch {
    return undefined;
  }
  const p = readParams(u.search);
  if (p.catalog) return { catalog: p.catalog, camera: p.camera };
  if (p.type && (p.source || p.endpoint)) {
    const { type, source, endpoint, bucket, prefix, style, name, link, thumbnails, raw } = p;
    return { type, source, endpoint, bucket, prefix, style, name, link, thumbnails, raw };
  }
  return undefined;
}

/**
 * `192.168.1.50`, `allsky.local:8000`, `cam` — an address with no scheme and
 * no path that can only mean a camera on the local network. Anything else is
 * taken as a web address and probed.
 */
export function looksLikeCamera(input: string): boolean {
  const a = input.trim().replace(/\/$/, "");
  if (!a || /^[a-z][a-z0-9+.-]*:\/\//i.test(a) || /[/?#]/.test(a)) return false;
  const host = a.startsWith("[") ? a.replace(/\](:\d+)?$/, "]") : a.replace(/:\d+$/, "");
  return isLocalHost(host) || isIPv4(host) || host.startsWith("[") || !host.includes(".");
}

/** The address as an absolute URL; without a scheme, http:// for a local host and https:// otherwise. */
export function normalizeUrl(input: string): string {
  const a = input.trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(a)) return a;
  const host = a.replace(/[/?#].*$/, "").replace(/:\d+$/, "");
  return `${isLocalHost(host) || isIPv4(host) ? "http" : "https"}://${a}`;
}

function isIPv4(host: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
}

export async function detectSource(input: string, fetcher: Fetcher = fetch): Promise<Detected> {
  const raw = input.trim();
  const linked = fromViewerLink(raw);
  if (linked) return { kind: linked.catalog ? "catalog" : (linked.type as DetectedKind), params: linked };
  if (looksLikeCamera(raw)) return { kind: "caelum", params: { type: "caelum", source: raw } };

  const url = normalizeUrl(raw);
  let unreachable = 0;
  let probes = 0;
  const get = async (target: string, accept: string): Promise<{ res: Response; text: string } | undefined> => {
    probes++;
    try {
      const res = await fetcher(target, { ...localNetworkHint(target), headers: { Accept: accept }, signal: timeout() });
      if (!res.ok) return undefined;
      return { res, text: await res.text() };
    } catch {
      unreachable++;
      return undefined;
    }
  };
  const json = async (target: string): Promise<Record<string, unknown> | undefined> => {
    const r = await get(target, "application/json");
    if (!r) return undefined;
    try {
      const data: unknown = JSON.parse(r.text);
      return data && typeof data === "object" ? (data as Record<string, unknown>) : undefined;
    } catch {
      return undefined;
    }
  };
  const isCatalog = (d?: Record<string, unknown>) => Array.isArray(d?.cameras);
  const isManifest = (d?: Record<string, unknown>) => Array.isArray(d?.dates);

  const u = new URL(url);
  // A JSON file is either a catalog or a camera's manifest — nothing else to try.
  if (/\.json$/i.test(u.pathname)) {
    const data = await json(url);
    if (isCatalog(data)) return { kind: "catalog", params: { catalog: url } };
    if (isManifest(data)) return { kind: "caelum-manifest", params: { type: "caelum-manifest", source: url } };
    throw new DetectError(data ? "unknownJson" : "notFound", probes > 0 && unreachable === probes);
  }

  const dir = withTrailingSlash(`${u.origin}${u.pathname}`);
  const [camera, manifest, cameras, s3, listing] = await Promise.all([
    probeCamera(url, json),
    json(`${dir}manifest.json`),
    json(`${dir}cameras.json`),
    probeS3(u, get),
    get(dir, "application/json, text/html;q=0.9"),
  ]);

  if (camera) return { kind: "caelum", params: { type: "caelum", source: url } };
  if (isManifest(manifest)) return { kind: "caelum-manifest", params: { type: "caelum-manifest", source: dir } };
  if (isCatalog(cameras)) return { kind: "catalog", params: { catalog: `${dir}cameras.json` } };
  if (s3) return { kind: "s3", params: { type: "s3", source: s3.bucketUrl, prefix: s3.prefix || undefined } };
  if (listing) {
    const text = listing.text.trimStart();
    if (text.startsWith("{") || text.startsWith("[")) {
      try {
        const data = JSON.parse(text) as Record<string, unknown>;
        if (isCatalog(data)) return { kind: "catalog", params: { catalog: url } };
        if (isManifest(data)) return { kind: "caelum-manifest", params: { type: "caelum-manifest", source: dir } };
        parseJsonListing(text);
        return { kind: "http-index", params: { type: "http-index", source: dir } };
      } catch {
        /* not a listing */
      }
    } else if (/<html|<a\s/i.test(text) && parseHtmlListing(text, listing.res.url || dir).length) {
      return { kind: "http-index", params: { type: "http-index", source: dir } };
    }
  }
  throw new DetectError(listing ? "unknownContent" : "notFound", probes > 0 && unreachable === probes);
}

/** A caelum camera answers `/api/files` with `{entries: [...]}`. Only tried
 *  where a camera can be: a local address or an explicit port. */
async function probeCamera(url: string, json: (u: string) => Promise<Record<string, unknown> | undefined>): Promise<boolean> {
  const u = new URL(url);
  if (!isLocalHost(u.hostname) && !u.port && !isIPv4(u.hostname)) return false;
  const base = withTrailingSlash(cameraBaseUrl(url));
  const data = await json(`${base}api/files?path=`);
  return Array.isArray(data?.entries);
}

/**
 * Public S3 answers ListObjectsV2 on the bucket's URL. The bucket is either
 * the host itself (virtual-hosted, or a bucket URL) or the first path
 * segment (path-style); the rest of the path is the prefix.
 */
async function probeS3(
  u: URL,
  get: (u: string, accept: string) => Promise<{ text: string } | undefined>,
): Promise<{ bucketUrl: string; prefix: string } | undefined> {
  const segments = u.pathname.split("/").filter(Boolean);
  const candidates: { bucketUrl: string; prefix: string }[] = [];
  if (segments.length) candidates.push({ bucketUrl: `${u.origin}/${segments[0]}/`, prefix: segments.slice(1).join("/") });
  candidates.push({ bucketUrl: `${u.origin}/`, prefix: segments.join("/") });
  const results = await Promise.all(
    candidates.map(async (c) => {
      const prefix = c.prefix ? withTrailingSlash(decodeURIComponent(c.prefix)) : "";
      const q = new URLSearchParams({ "list-type": "2", delimiter: "/", "max-keys": "1", prefix });
      const r = await get(`${c.bucketUrl}?${q}`, "application/xml");
      return r && /<ListBucketResult[\s>]/.test(r.text) ? { bucketUrl: c.bucketUrl, prefix } : undefined;
    }),
  );
  return results.find(Boolean);
}

function timeout(): AbortSignal | undefined {
  return typeof AbortSignal !== "undefined" && "timeout" in AbortSignal ? AbortSignal.timeout(TIMEOUT_MS) : undefined;
}
