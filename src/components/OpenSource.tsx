import { useEffect, useRef, useState } from "react";
import { DetectError, detectSource, fromViewerLink, looksLikeCamera, normalizeUrl } from "../data/detect";
import { SOURCE_TYPES } from "../data/factory";
import { t } from "../lib/i18n";
import { buildSearch, type ViewParams } from "../lib/urlState";
import { Icon } from "./Icon";

/**
 * The start screen's "open a source": one address field whose kind of source
 * is recognised by asking the server; the gear opens a dialog where the type
 * and every field are set by hand.
 */
export function OpenSource({ title }: { title: string }) {
  const [address, setAddress] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [manual, setManual] = useState<ViewParams>();
  const pending = useRef(0);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const value = address.trim();
    if (!value) return;
    const run = ++pending.current;
    setBusy(true);
    setError(undefined);
    try {
      const found = await detectSource(value);
      if (run === pending.current) location.search = buildSearch(found.params);
    } catch (err) {
      if (run !== pending.current) return;
      const url = looksLikeCamera(value) ? value : normalizeUrl(value);
      const reason = err instanceof DetectError ? (err.unreachable ? "unreachable" : err.message) : "notFound";
      setError(t(`detect.${reason as "notFound" | "unknownJson" | "unknownContent" | "unreachable"}`, { url }));
      setBusy(false);
    }
  };

  return (
    <>
      <form onSubmit={submit} className="panel open-form">
        <h2>{title}</h2>
        <div className="field">
          <label htmlFor="source-address">{t("start.address")}</label>
          <div className="address-row">
            <input
              id="source-address"
              required
              type="text"
              inputMode="url"
              autoComplete="url"
              spellCheck={false}
              placeholder={t("start.addressPlaceholder")}
              value={address}
              onChange={(e) => {
                setAddress(e.target.value);
                setError(undefined);
              }}
            />
            <button type="button" className="gear" title={t("start.manual")} aria-label={t("start.manual")} onClick={() => setManual(guessParams(address))}>
              <Icon name="gear" />
            </button>
          </div>
          <span className="hint">
            {t("start.addressHint")} <a href="./examples/cameras.json">{t("start.catalogExample")}</a>
          </span>
        </div>
        {error && (
          <div className="error detect-error">
            <span>{error}</span>
            <button type="button" className="link" onClick={() => setManual(guessParams(address))}>
              {t("detect.tryManual")}
            </button>
          </div>
        )}
        <div className="form-foot">
          <span className="hint">{t("start.cors")}</span>
          <button className="btn primary" type="submit" disabled={busy}>
            {busy ? t("start.detecting") : t("start.submit")}
          </button>
        </div>
      </form>
      {manual && <SourceDialog initial={manual} onClose={() => setManual(undefined)} />}
    </>
  );
}

type ManualType = "catalog" | (typeof SOURCE_TYPES)[number]["value"];

/** A first guess for the dialog from whatever is typed in the field — no network. */
export function guessParams(input: string): ViewParams {
  const a = input.trim();
  if (!a) return { type: "http-index" };
  const linked = fromViewerLink(a);
  if (linked) return linked;
  if (looksLikeCamera(a)) return { type: "caelum", source: a };
  const url = normalizeUrl(a);
  if (/\.json(\?|#|$)/i.test(url)) return /manifest\.json/i.test(url) ? { type: "caelum-manifest", source: url } : { catalog: url };
  return { type: "http-index", source: url };
}

function SourceDialog({ initial, onClose }: { initial: ViewParams; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [type, setType] = useState<ManualType>(initial.catalog ? "catalog" : ((initial.type ?? "http-index") as ManualType));
  const [p, setP] = useState<ViewParams>(initial);
  const set = (patch: Partial<ViewParams>) => setP((x) => ({ ...x, ...patch }));
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal?.();
  }, []);

  /** The address typed under one type carries over to the next. */
  const address = type === "catalog" ? p.catalog : p.source;
  const choose = (next: ManualType) => {
    if (next === "catalog") set({ catalog: p.catalog ?? (address && !looksLikeCamera(address) ? normalizeUrl(address) : undefined) });
    else set({ source: p.source ?? p.catalog });
    setType(next);
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const params: ViewParams =
      type === "catalog"
        ? { catalog: p.catalog }
        : type === "s3"
          ? { type, source: p.endpoint ? undefined : p.source, endpoint: p.endpoint || undefined, bucket: p.endpoint ? p.bucket : undefined, prefix: p.prefix, name: p.name, link: p.link }
          : { type, source: p.source, name: p.name, link: p.link };
    location.search = buildSearch(params);
  };

  const types: ManualType[] = ["catalog", ...SOURCE_TYPES.map((s) => s.value)];
  return (
    <dialog
      ref={ref}
      className="about source-dialog"
      aria-labelledby="source-dialog-title"
      onClose={onClose}
      onClick={(e) => e.target === e.currentTarget && ref.current?.close()}
    >
      <form className="about-body open-form" onSubmit={submit}>
        <h2 id="source-dialog-title">{t("start.manualTitle")}</h2>
        <p className="hint">{t("start.manualText")}</p>
        <fieldset className="source-types">
          <legend>{t("start.sourceType")}</legend>
          {types.map((v) => (
            <label key={v} className={`source-type${type === v ? " on" : ""}`}>
              <input type="radio" name="source-type" value={v} checked={type === v} onChange={() => choose(v)} />
              <span className="source-type-label">{t(`source.${v}`)}</span>
              <span className="hint">{t(`source.${v}.hint`)}</span>
            </label>
          ))}
        </fieldset>

        {type === "catalog" ? (
          <label>
            {t("start.catalogUrl")}
            <input required type="url" placeholder="https://example.org/cameras.json" value={p.catalog ?? ""} onChange={(e) => set({ catalog: e.target.value })} />
          </label>
        ) : type === "s3" ? (
          <div className="field-grid">
            <label className="span-2">
              {t("start.s3BucketUrl")}
              <input type="url" placeholder="https://s3.example.org/allsky/" value={p.endpoint ? "" : (p.source ?? "")} disabled={!!p.endpoint} required={!p.endpoint} onChange={(e) => set({ source: e.target.value })} />
            </label>
            <label>
              <span>
                {t("start.endpoint")} <span className="optional">· {t("start.s3Or")}</span>
              </span>
              <input type="url" placeholder="https://s3.example.org" value={p.endpoint ?? ""} onChange={(e) => set({ endpoint: e.target.value })} />
            </label>
            <label>
              {t("start.bucket")}
              <input placeholder="allsky" value={p.bucket ?? ""} required={!!p.endpoint} disabled={!p.endpoint} onChange={(e) => set({ bucket: e.target.value })} />
            </label>
            <label className="span-2">
              <span>
                {t("start.prefix")} <span className="optional">· {t("start.optional")}</span>
              </span>
              <input placeholder="camera01/" value={p.prefix ?? ""} onChange={(e) => set({ prefix: e.target.value })} />
            </label>
          </div>
        ) : (
          <label>
            {type === "caelum" ? t("start.cameraIp") : t("start.directoryUrl")}
            <input
              required
              type={type === "caelum" ? "text" : "url"}
              placeholder={type === "caelum" ? "192.168.1.50" : "https://data.example.org/camera01/"}
              value={p.source ?? ""}
              onChange={(e) => set({ source: e.target.value })}
            />
          </label>
        )}

        {type !== "catalog" && (
          <div className="field-grid">
            <label>
              <span>
                {t("start.name")} <span className="optional">· {t("start.optional")}</span>
              </span>
              <input value={p.name ?? ""} onChange={(e) => set({ name: e.target.value })} />
            </label>
            <label>
              <span>
                {t("start.cameraLink")} <span className="optional">· {t("start.optional")}</span>
              </span>
              <input type="url" placeholder="http://allsky.local:8000/" value={p.link ?? ""} onChange={(e) => set({ link: e.target.value })} />
            </label>
          </div>
        )}

        <div className="dialog-foot">
          <button type="button" className="btn" onClick={() => ref.current?.close()}>
            {t("start.cancel")}
          </button>
          <button className="btn primary" type="submit">
            {t("start.submit")}
          </button>
        </div>
      </form>
    </dialog>
  );
}
