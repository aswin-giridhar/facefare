import "@fontsource-variable/bodoni-moda/opsz.css";
import "@fontsource-variable/hanken-grotesk/wght.css";
import "./style.css";
import type { Keypair } from "@stellar/stellar-sdk";
import { distance, lookOf, looksNearMiddle } from "./lib/look";
import deployment from "./deployment.json";
import { FaceFare, type Receipt, type Sent, type UsageName, newFundedKey } from "./lib/facefare";
import { UNITS, contractUrl, formatXlm, txUrl } from "./lib/network";
import { type Clip, type ToolKey, newToolKey, sha256 } from "./lib/receipt";
import { STILL_SHOT, drawFrame, recordClip, still } from "./studio";

/** At most this many of 64 bits may differ for a "similar" match. See README. */
const SIMILAR = 6;
const RECENT = 30;

interface Session {
  owner: { key: Keypair; app: FaceFare };
  buyer: { key: Keypair; app: FaceFare };
  tool: { id: number; key: ToolKey };
  face: number | null;
  consent: boolean;
  permit: number | null;
  left: number;
  rate: bigint;
  usage: UsageName;
  earned: bigint;
  pending: { clip: Clip; file: Blob; signature: Uint8Array } | null;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const button = (id: string) => $<HTMLButtonElement>(id);
const number = (id: string) => $<HTMLInputElement>(id).valueAsNumber;
const stage = $<HTMLCanvasElement>("stage");
const usage = () => document.querySelector<HTMLInputElement>("input[name=usage]:checked")!.value as UsageName;

let session: Session | null = null;
let busy = false;
let receipts: Receipt[] = [];

function say(text: string, tone: "info" | "good" | "bad" = "info") {
  $("status").textContent = text;
  $("status").dataset.tone = tone;
}

function meter(seconds: number, rate: bigint, flag: string) {
  $("m-secs").textContent = seconds.toFixed(1);
  $("m-fare").textContent = ((seconds * Number(rate)) / Number(UNITS)).toFixed(2);
  $("m-flag").textContent = flag;
}

function refresh() {
  const s = session;
  const on = (id: string, ok: unknown) => (button(id).disabled = busy || !ok);
  on("start", !s);
  on("list", s && s.face === null);
  on("consent", s?.face);
  on("buy", s?.face && s.left === 0 && !s.pending);
  on("make", s?.permit && s.left > 0 && !s.pending);
  on("pay", s?.pending);
  on("refund", s?.permit && s.left > 0);
  $("lock").hidden = !s?.pending;
  if (!s) return;
  $("earned").textContent = formatXlm(s.earned);
  $("left").textContent = String(s.left);
  $("consent").textContent = s.consent ? "Switch my face off" : "Switch my face back on";
}

/** Run one step at a time, and always tell the person how it ended. */
async function step(doing: string, run: (s: Session) => Promise<string>) {
  if (busy || !session) return;
  busy = true;
  refresh();
  say(doing);
  try {
    say(await run(session), "good");
  } catch (e) {
    say(e instanceof Error ? e.message : String(e), "bad");
  } finally {
    busy = false;
    refresh();
  }
}

function log<T>(text: string, sent: Sent<T>): T {
  $("log").querySelector(".empty")?.remove();
  const a = Object.assign(document.createElement("a"), {
    href: txUrl(sent.hash), target: "_blank", rel: "noreferrer", textContent: `${sent.hash.slice(0, 10)}…`,
  });
  const li = document.createElement("li");
  li.append(text, " ", a);
  $("log").prepend(li);
  return sent.value;
}

async function start() {
  if (busy || session) return;
  busy = true;
  refresh();
  say("Making test accounts and registering the video tool. This takes about ten seconds.");
  try {
    const [ownerKey, buyerKey, studioKey] = await Promise.all([newFundedKey(), newFundedKey(), newFundedKey()]);
    const connect = (k: Keypair) => FaceFare.connect(deployment.contractId, k);
    const [owner, buyer, studio] = await Promise.all([connect(ownerKey), connect(buyerKey), connect(studioKey)]);
    const key = newToolKey();
    const id = log("Video tool registered with its ML-DSA-65 key.", await studio.registerTool(studioKey.publicKey(), "FaceFare simulated studio", key));
    session = {
      owner: { key: ownerKey, app: owner },
      buyer: { key: buyerKey, app: buyer },
      tool: { id, key },
      face: null, consent: true, permit: null, left: 0, rate: 0n, usage: "Ads", earned: 0n, pending: null,
    };
    button("start").hidden = true;
    say("Ready. First, set your price and publish your terms.", "good");
  } catch (e) {
    say(`${e instanceof Error ? e.message : e}`, "bad");
  } finally {
    busy = false;
    refresh();
  }
}

$("start").addEventListener("click", start);

$("owner").addEventListener("submit", (event) => {
  event.preventDefault();
  void step("Publishing your terms…", async (s) => {
    const allowed = [...document.querySelectorAll<HTMLInputElement>("input[name=use]:checked")].map((i) => i.value as UsageName);
    const sent = await s.owner.app.listFace(s.owner.key.publicKey(), "Mira (fictional)", {
      pricePerSecond: BigInt(Math.round(number("price") * Number(UNITS))),
      maxClipSeconds: 15,
      expiresAt: Math.floor(Date.now() / 1000) + 30 * 86_400,
      allowed,
      tools: [s.tool.id],
    });
    s.face = log("Face listed.", sent);
    return "Your terms are public for 30 days. Now lock a fare as the video maker.";
  });
});

$("consent").addEventListener("click", () =>
  step("Updating your consent…", async (s) => {
    log(s.consent ? "Consent withdrawn." : "Consent restored.", await s.owner.app.setConsent(s.face!, !s.consent));
    s.consent = !s.consent;
    meter(0, 0n, s.consent ? "For hire" : "Switched off");
    return s.consent ? "Your face is for hire again." : "Your face is off. Try making or paying for a clip: it will be refused.";
  }),
);

$("buyer").addEventListener("submit", (event) => {
  event.preventDefault();
  void step("Locking the fare…", async (s) => {
    const seconds = number("buy-secs");
    s.usage = usage();
    const sent = await s.buyer.app.buyPermit(s.buyer.key.publicKey(), s.face!, s.tool.id, s.usage, seconds);
    s.permit = log(`${seconds} seconds locked for ${s.usage.toLowerCase()}.`, sent);
    const permit = await s.buyer.app.permit(s.permit);
    s.left = permit.secondsLeft;
    s.rate = permit.rate;
    return "The fare is locked in the contract. Now make a clip.";
  });
});

$("make").addEventListener("click", () =>
  step("The video tool is asking the contract for permission…", async (s) => {
    const seconds = number("clip-secs");
    if (!Number.isInteger(seconds)) throw new Error("Use a whole number of seconds");
    const refused = await s.buyer.app.whyRefused(s.permit!, seconds);
    if (refused) throw new Error(`The tool will not make this clip. ${refused}.`);
    $("download").hidden = true;
    say("Allowed. Recording…");
    const file = await recordClip(stage, s.usage, seconds, (t) => meter(t, s.rate, "Running"));
    meter(seconds, s.rate, "To pay");
    const clip = { sha256: await sha256(new Uint8Array(await file.arrayBuffer())), look: await lookOf(file), seconds };
    s.pending = { clip, file, signature: await s.buyer.app.signClip(s.permit!, clip, s.tool.key) };
    return "The clip is ready and its receipt is signed. Pay to release it.";
  }),
);

$("pay").addEventListener("click", () =>
  step("Paying the face owner…", async (s) => {
    const { clip, file, signature } = s.pending!;
    const id = log(`Receipt paid for a ${clip.seconds} second clip.`, await s.buyer.app.settle(s.permit!, clip, signature));
    const receipt = await s.buyer.app.receipt(id);
    if (!receipt) throw new Error("Paid, but the receipt is not visible yet. Wait a moment and reload.");
    s.pending = null;
    s.left = (await s.buyer.app.permit(s.permit!)).secondsLeft;
    s.earned += receipt.paid;
    const link = $<HTMLAnchorElement>("download");
    URL.revokeObjectURL(link.href);
    link.href = URL.createObjectURL(file);
    link.download = `facefare-clip-${id}.${file.type.includes("mp4") ? "mp4" : "webm"}`;
    link.hidden = false;
    meter(clip.seconds, s.rate, "Paid");
    await loadReceipts();
    return `Paid ${formatXlm(receipt.paid)} XLM. Save the clip, then drop it into the checker.`;
  }),
);

$("refund").addEventListener("click", () =>
  step("Refunding unused seconds…", async (s) => {
    const back = log("Unused seconds refunded.", await s.buyer.app.refund(s.permit!));
    Object.assign(s, { left: 0, permit: null, pending: null });
    return `${formatXlm(back)} XLM came back to the video maker.`;
  }),
);

// ---- Public ledger and checker: these work before any account exists --------

let readerApp: Promise<FaceFare> | null = null;
const reader = () => (readerApp ??= newFundedKey().then((k) => FaceFare.connect(deployment.contractId, k)));

async function loadReceipts() {
  const list = $("receipts");
  try {
    const app = session?.buyer.app ?? (await reader());
    const total = await app.count("Receipts");
    const ids = Array.from({ length: Math.min(total, RECENT) }, (_, i) => total - i);
    receipts = (await Promise.all(ids.map((id) => app.receipt(id)))).filter((r) => r !== null);
    list.replaceChildren(
      ...receipts.slice(0, 5).map((r) => {
        const li = document.createElement("li");
        li.textContent = `#${r.id}: face ${r.face}, ${r.clip.seconds} s for ${r.usage.toLowerCase()}, ${formatXlm(r.paid)} XLM`;
        return li;
      }),
    );
    if (!receipts.length) list.innerHTML = "<li>No clips have been paid for yet.</li>";
  } catch {
    readerApp = null;
    list.innerHTML = "<li>Receipts could not be loaded from testnet. Reload to try again.</li>";
    throw new Error("Receipts could not be loaded from testnet");
  }
}

const receiptLine = (r: Receipt) =>
  `receipt #${r.id}: ${r.clip.seconds} seconds for ${r.usage.toLowerCase()}, ${formatXlm(r.paid)} XLM paid to face ${r.face}.`;

$("file").addEventListener("change", async () => {
  const file = $<HTMLInputElement>("file").files?.[0];
  if (!file) return;
  const verdict = $("verdict");
  const tell = (text: string, tone: string) => {
    verdict.textContent = text;
    verdict.dataset.tone = tone;
  };
  tell("Checking…", "info");
  try {
    await loadReceipts();
    const hash = (await sha256(new Uint8Array(await file.arrayBuffer()))).join();
    const exact = receipts.find((r) => r.clip.sha256.join() === hash);
    if (exact) return tell(`Yes. This exact file matches ${receiptLine(exact)}`, "good");
    const looks = await looksNearMiddle(file);
    const [near] = receipts
      .map((r) => ({ r, bits: Math.min(...looks.map((l) => distance(r.clip.look, l))) }))
      .filter((m) => m.bits <= SIMILAR)
      .sort((a, b) => a.bits - b.bits);
    if (near) return tell(`Possibly. It looks like a changed copy (${near.bits} of 64 bits differ) of ${receiptLine(near.r)}`, "warn");
    tell(`No match in the latest ${receipts.length} receipts.`, "bad");
  } catch (e) {
    tell(e instanceof Error ? e.message : String(e), "bad");
  }
});

$<HTMLAnchorElement>("contract").href = contractUrl(deployment.contractId);

async function preview() {
  if (busy || session?.pending) return;
  drawFrame(stage.getContext("2d")!, await still(usage()), STILL_SHOT, 0);
}
for (const input of document.querySelectorAll("input[name=usage]")) {
  input.addEventListener("change", () => preview().catch((e: Error) => say(e.message, "bad")));
}
preview().catch((e: Error) => say(e.message, "bad"));
refresh();
loadReceipts().catch(() => undefined);
