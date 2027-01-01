/**
 * The simulated video tool. It moves a virtual camera over a prepared still of
 * a fictional performer and records a real video file. No AI video model runs.
 */
import type { UsageName } from "./lib/facefare";

export const WIDTH = 640;
export const HEIGHT = 360;

/** Politics has no scene because Mira's default terms refuse it. */
const STILLS: Record<UsageName, string> = {
  Ads: "/art/ads.webp",
  Film: "/art/film.webp",
  Social: "/art/social.webp",
  Politics: "/art/hero.webp",
};

/** A camera move: where it looks (0 to 1) and how close it is. */
export interface Shot {
  from: [x: number, y: number, zoom: number];
  to: [x: number, y: number, zoom: number];
  tint: string;
}

const between = (a: number, b: number) => a + Math.random() * (b - a);

export function randomShot(): Shot {
  const point = (): Shot["from"] => [between(0.1, 0.9), between(0.1, 0.9), between(1.1, 2)];
  return { from: point(), to: point(), tint: `hsl(${between(0, 360)} 80% 50% / 0.14)` };
}

export const STILL_SHOT: Shot = { from: [0.5, 0.5, 1], to: [0.5, 0.5, 1], tint: "transparent" };

const loaded = new Map<string, Promise<ImageBitmap>>();

export function still(usage: UsageName): Promise<ImageBitmap> {
  const url = STILLS[usage];
  let image = loaded.get(url);
  if (!image) {
    image = fetch(url).then(async (res) => {
      if (!res.ok || !res.headers.get("content-type")?.startsWith("image/")) throw new Error(`The scene ${url} is missing`);
      return createImageBitmap(await res.blob());
    });
    loaded.set(url, image);
  }
  return image;
}

/** Draw the moment `p` (0 to 1) of a shot. */
export function drawFrame(c: CanvasRenderingContext2D, image: ImageBitmap, shot: Shot, p: number, label = "") {
  const ease = p * p * (3 - 2 * p);
  const at = (i: 0 | 1 | 2) => shot.from[i] + (shot.to[i] - shot.from[i]) * ease;
  const fit = Math.min(image.width / WIDTH, image.height / HEIGHT) / at(2);
  const [w, h] = [WIDTH * fit, HEIGHT * fit];
  c.drawImage(image, (image.width - w) * at(0), (image.height - h) * at(1), w, h, 0, 0, WIDTH, HEIGHT);
  c.fillStyle = shot.tint;
  c.fillRect(0, 0, WIDTH, HEIGHT);
  if (!label) return;
  c.font = "600 13px 'Atkinson Hyperlegible Next Variable', sans-serif";
  c.fillStyle = "rgb(11 16 56 / 0.8)";
  c.fillRect(12, HEIGHT - 34, c.measureText(label).width + 16, 22);
  c.fillStyle = "#fff";
  c.fillText(label, 20, HEIGHT - 18);
}

/** Record `seconds` of video in real time. */
export async function recordClip(
  canvas: HTMLCanvasElement,
  usage: UsageName,
  seconds: number,
  onTick: (elapsed: number) => void,
  shot = randomShot(),
): Promise<Blob> {
  const c = canvas.getContext("2d")!;
  const image = await still(usage);
  const label = "AI-made performer, licensed by FaceFare";
  drawFrame(c, image, shot, 0, label);
  const stream = canvas.captureStream(25);
  const recorder = new MediaRecorder(stream, { videoBitsPerSecond: 1_500_000 });
  const parts: Blob[] = [];
  recorder.ondataavailable = (e) => parts.push(e.data);
  const stopped = new Promise((r) => recorder.addEventListener("stop", r, { once: true }));
  recorder.start();
  const began = performance.now();
  await new Promise<void>((done) => {
    const timer = setInterval(() => {
      const t = Math.min((performance.now() - began) / 1000, seconds);
      drawFrame(c, image, shot, t / seconds, label);
      onTick(t);
      if (t >= seconds) {
        clearInterval(timer);
        done();
      }
    }, 40);
  });
  recorder.stop();
  await stopped;
  for (const track of stream.getTracks()) track.stop();
  return new Blob(parts, { type: recorder.mimeType });
}
