import { useEffect, useRef, useState } from "react";
import { request } from "./api";
import { scanAssetTag } from "./asset-tag-camera";
import { ErrorNotice, Notice } from "./primitives";

export function AssetTagLookup() {
  const [tag, setTag] = useState("");
  const [activity, setActivity] = useState<"camera" | "lookup" | null>(null);
  const [cameraUnavailable, setCameraUnavailable] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const operation = useRef<AbortController | null>(null);
  const preview = useRef<HTMLVideoElement>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => () => operation.current?.abort(), []);

  async function findTag(value: string) {
    operation.current?.abort();
    const controller = new AbortController();
    operation.current = controller;
    setActivity("lookup");
    setTag(value);
    setError(null);
    try {
      const query = new URLSearchParams({ tag: value });
      const result = await request<{ id: string }>(`/assets/lookup?${query}`, { signal: controller.signal });
      if (!controller.signal.aborted) location.hash = `/assets/${result.id}`;
    } catch (error) {
      if (!controller.signal.aborted) setError(error);
    } finally {
      if (!controller.signal.aborted) setActivity(null);
    }
  }

  function startCamera() {
    const video = preview.current;
    if (!video) return;
    const controller = new AbortController();
    operation.current?.abort();
    operation.current = controller;
    setCameraUnavailable(false);
    setError(null);
    setActivity("camera");
    const unavailable = () => {
      if (controller.signal.aborted) return;
      controller.abort();
      setActivity(null);
      setCameraUnavailable(true);
      input.current?.focus();
    };
    void scanAssetTag(video, controller.signal, findTag, unavailable).catch(unavailable);
  }

  return (
    <form className="inline-form" aria-labelledby="asset-tag-lookup" onSubmit={event => {
      event.preventDefault();
      if (tag.trim() && activity !== "lookup") void findTag(tag.trim());
    }}>
      <h2 id="asset-tag-lookup">Find a device by asset tag</h2>
      <label>
        Asset tag
        <input ref={input} value={tag} onChange={event => setTag(event.target.value)}
          maxLength={200} autoComplete="off" autoCapitalize="off" spellCheck={false} />
      </label>
      <video ref={preview} className="asset-tag-preview" aria-label="Asset tag camera preview"
        muted playsInline hidden={activity !== "camera"} />
      <div className="button-row">
        <button className="action primary" disabled={!tag.trim() || activity === "lookup"}>Open device</button>
        {activity === "camera" ? (
          <button className="action" type="button" onClick={() => {
            operation.current?.abort();
            setActivity(null);
            input.current?.focus();
          }}>Stop camera</button>
        ) : (
          <button className="action" type="button" disabled={activity === "lookup"} onClick={startCamera}>Scan with camera</button>
        )}
      </div>
      {activity === "camera" && <Notice>Point your camera at the barcode or QR code on the device.</Notice>}
      {activity === "lookup" && <Notice>Looking up the asset tag…</Notice>}
      {cameraUnavailable && <Notice>Camera unavailable. Enter the asset tag to open the device.</Notice>}
      <ErrorNotice error={error} />
    </form>
  );
}
