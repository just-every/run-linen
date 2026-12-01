export async function scanAssetTag(
  video: HTMLVideoElement,
  signal: AbortSignal,
  onTag: (tag: string) => void,
  onUnavailable: () => void,
) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
  });
  const tracks = stream.getTracks();
  let timer: number | undefined;
  function close() {
    window.clearInterval(timer);
    for (const track of tracks) {
      track.removeEventListener("ended", onUnavailable);
      track.stop();
    }
    if (video.srcObject === stream) video.srcObject = null;
  }
  if (signal.aborted) {
    close();
    return;
  }
  signal.addEventListener("abort", close, { once: true });
  for (const track of tracks) track.addEventListener("ended", onUnavailable);
  video.srcObject = stream;
  const [{ BrowserMultiFormatReader }, { DecodeHintType, NotFoundException, ChecksumException, FormatException }] =
    await Promise.all([import("@zxing/browser"), import("@zxing/library"), video.play()]);
  if (signal.aborted) return;
  const reader = new BrowserMultiFormatReader(new Map([[DecodeHintType.TRY_HARDER, true]]));
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Camera preview cannot be read");

  timer = window.setInterval(() => {
    if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !video.videoWidth || !video.videoHeight) return;
    const scale = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight));
    const width = Math.round(video.videoWidth * scale), height = Math.round(video.videoHeight * scale);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    try {
      context.drawImage(video, 0, 0, width, height);
      const tag = reader.decodeFromCanvas(canvas).getText().trim();
      if (tag) onTag(tag);
    } catch (error) {
      if (error instanceof NotFoundException || error instanceof ChecksumException || error instanceof FormatException) return;
      onUnavailable();
    }
  }, 250);
}
