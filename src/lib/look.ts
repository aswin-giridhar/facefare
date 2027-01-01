/** Perceptual fingerprints ("difference hashes") of video frames. */

const W = 9;
const H = 8;

/** Each bit says whether a pixel is brighter than its right-hand neighbour. */
export function hashPixels(rgba: Uint8ClampedArray): bigint {
  const grey = (x: number, y: number) => {
    const i = (y * W + x) * 4;
    return 0.299 * rgba[i]! + 0.587 * rgba[i + 1]! + 0.114 * rgba[i + 2]!;
  };
  let bits = 0n;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W - 1; x++) bits = (bits << 1n) | (grey(x, y) > grey(x + 1, y) ? 1n : 0n);
  }
  return bits;
}

/** How many of the 64 bits differ. */
export function distance(a: bigint, b: bigint): number {
  let d = 0;
  for (let x = a ^ b; x; x &= x - 1n) d++;
  return d;
}

/** The fingerprint stored in a receipt: the middle frame. */
export const lookOf = async (file: Blob): Promise<bigint> => (await looksAt(file, [0.5]))[0]!;

/**
 * Fingerprints to search with. Re-encoding can shift a clip by a few frames,
 * so a moving picture is sampled on both sides of the middle as well.
 */
export const looksNearMiddle = (file: Blob) => looksAt(file, [0.5, 0.47, 0.53, 0.44, 0.56]);

async function looksAt(file: Blob, points: number[]): Promise<bigint[]> {
  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.muted = true;
  video.preload = "auto";
  try {
    await wait(video, "loadeddata", () => (video.src = url));
    // Recorded WebM files have no length until the player is sent to the end.
    if (!Number.isFinite(video.duration)) {
      await wait(video, "durationchange", () => (video.currentTime = 1e7));
    }
    const canvas = new OffscreenCanvas(W, H);
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    ctx.imageSmoothingQuality = "high";
    const looks: bigint[] = [];
    for (const point of points) {
      await wait(video, "seeked", () => (video.currentTime = video.duration * point));
      ctx.drawImage(video, 0, 0, W, H);
      looks.push(hashPixels(ctx.getImageData(0, 0, W, H).data));
    }
    return looks;
  } finally {
    video.removeAttribute("src");
    URL.revokeObjectURL(url);
  }
}

function wait(video: HTMLVideoElement, event: string, start: () => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("This video could not be read in time")), 10_000);
    const done = (finish: () => void) => () => {
      clearTimeout(timer);
      finish();
    };
    video.addEventListener(event, done(resolve), { once: true });
    video.addEventListener("error", done(() => reject(new Error("This file is not a video the browser can read"))), { once: true });
    start();
  });
}
