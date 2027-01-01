import "@fontsource-variable/fraunces/opsz.css";
import "@fontsource-variable/atkinson-hyperlegible-next/wght.css";
import "./style.css";
import type { Keypair } from "@stellar/stellar-sdk";
import { distance, lookOf, looksNearMiddle } from "./lib/look";
import deployment from "./deployment.json";
import { type Campaign, FaceFare, type Receipt, Refused, type Sent, type UsageName, newFundedKey } from "./lib/facefare";
import { UNITS, contractUrl, formatXlm, txUrl } from "./lib/network";
import { type Clip, type ToolKey, newToolKey, sha256 } from "./lib/receipt";
import { STILL_SHOT, drawFrame, recordClip, still } from "./studio";

/** At most this many of 64 bits may differ for a "similar" match. */
const SIMILAR = 6;
const RECENT = 30;
/** `ClipAlreadyPaid` in contract/src/types.rs. */
const ALREADY_PAID = 9;

interface Session {
  owner: { key: Keypair; app: FaceFare };
  buyer: { key: Keypair; app: FaceFare };
  tool: { id: number; key: ToolKey };
  face: number | null;
  consent: boolean;
  permit: number | null;
  campaign: Campaign | null;
  approved: boolean;
  left: number;
  rate: bigint;
  usage: UsageName;
  scene: string;
  earned: bigint;
  pending: { clip: Clip; file: Blob; signature: Uint8Array } | null;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const button = (id: string) => $<HTMLButtonElement>(id);
const text = (id: string) => $<HTMLInputElement>(id).value.trim();
const number = (id: string) => $<HTMLInputElement>(id).valueAsNumber;
const stage = $<HTMLCanvasElement>("stage");
const picked = () => document.querySelector<HTMLInputElement>("input[name=usage]:checked")!;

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

/** The meter when nothing is being recorded or waiting for payment. */
function showIdle(s: Session) {
  if (!s.pending) meter(0, 0n, s.consent ? "For hire" : "Switched off");
}

function refresh() {
  const s = session;
  const on = (id: string, ok: unknown) => (button(id).disabled = busy || !ok);
  on("start", !s);
  on("list", s && s.face === null);
  for (const i of document.querySelectorAll<HTMLInputElement>("#owner input")) i.disabled = !!s?.face;
  on("consent", s?.face);
  on("approve", s?.permit && !s.approved);
  on("buy", s?.face && s.left === 0 && !s.pending);
  on("make", s?.permit && s.left > 0 && !s.pending);
  on("pay", s?.pending);
  on("refund", s?.permit && s.left > 0);
  $("lock").hidden = !s?.pending;
  $("request").hidden = !s?.campaign;
  if (!s) return;
  for (const id of ["list", "consent", "approve", "buy", "make", "pay"]) button(id).classList.toggle("fare", !busy && id === nextButton(s));
  $("earned").textContent = formatXlm(s.earned);
  $("left").textContent = String(s.left);
  $("consent").textContent = s.consent ? "Switch my face off" : "Switch my face back on";
}

/** The button that moves the story on. It is shown in yellow. */
function nextButton(s: Session): string {
  if (s.face === null) return "list";
  if (!s.consent) return "consent";
  if (s.pending) return "pay";
  if (s.permit && !s.approved) return "approve";
  return s.left > 0 ? "make" : "buy";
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
      face: null, consent: true, permit: null, campaign: null, approved: false, left: 0, rate: 0n, usage: "Ads", scene: "ads", earned: 0n, pending: null,
    };
    button("start").hidden = true;
    $("price").focus({ preventScroll: true });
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
    if (!allowed.length) throw new Error("Tick at least one use before you publish.");
    const pricePerSecond = BigInt(Math.round(number("price") * Number(UNITS)));
    const sent = await s.owner.app.listFace(s.owner.key.publicKey(), "Mira (fictional)", {
      pricePerSecond,
      maxClipSeconds: 15,
      expiresAt: Math.floor(Date.now() / 1000) + 30 * 86_400,
      allowed,
      tools: [s.tool.id],
    });
    s.face = log("Face listed.", sent);
    s.rate = pricePerSecond;
    return "Your terms are public for 30 days. Now describe a campaign as the video maker and lock the fare.";
  });
});

$("consent").addEventListener("click", () =>
  step("Updating your consent…", async (s) => {
    log(s.consent ? "Consent withdrawn." : "Consent restored.", await s.owner.app.setConsent(s.face!, !s.consent));
    s.consent = !s.consent;
    showIdle(s);
    return s.consent ? "Your face is for hire again." : "Your face is off. Try making or paying for a clip: it will be refused.";
  }),
);

$("approve").addEventListener("click", () =>
  step("Approving this campaign…", async (s) => {
    log(`Campaign approved: ${s.campaign!.brand}, ${s.campaign!.country}.`, await s.owner.app.approvePermit(s.permit!));
    s.approved = true;
    $("request-state").textContent = "Approved, for this campaign only.";
    return "Mira has approved this campaign. The video tool can now make a clip.";
  }),
);

$("buyer").addEventListener("submit", (event) => {
  event.preventDefault();
  void step("Locking the fare…", async (s) => {
    const seconds = number("buy-secs");
    const script = text("script");
    const campaign = {
      brand: text("brand"),
      country: text("country"),
      script: await sha256(new TextEncoder().encode(script)),
    };
    s.usage = picked().value as UsageName;
    s.scene = picked().dataset.scene!;
    const sent = await s.buyer.app.buyPermit(s.buyer.key.publicKey(), s.face!, s.tool.id, s.usage, seconds, campaign);
    s.permit = log(`${seconds} seconds locked for ${campaign.brand}.`, sent);
    Object.assign(s, { campaign, approved: false });
    $("request-text").textContent = `${campaign.brand}, ${campaign.country}. ${s.usage}, ${seconds} seconds. Script: “${script}”`;
    $("request-state").textContent = "Waiting for Mira. No clip can be made yet.";
    s.left = seconds;
    return "The fare is locked. Mira must approve this campaign before any clip is made.";
  });
});

$("make").addEventListener("click", () => {
  if (!$<HTMLInputElement>("clip-secs").reportValidity()) return;
  void step("The video tool is asking the contract for permission…", async (s) => {
    const seconds = number("clip-secs");
    if (!Number.isInteger(seconds)) throw new Error("Use a whole number of seconds");
    const refused = await s.buyer.app.whyRefused(s.permit!, seconds);
    if (refused) throw new Error(`The tool will not make this clip. ${refused}.`);
    $("download").hidden = true;
    $("save-receipt").hidden = true;
    say("Allowed. Recording…");
    const file = await recordClip(stage, s.scene, seconds, (t) => meter(t, s.rate, "Running"));
    meter(seconds, s.rate, "To pay");
    const clip = { sha256: await sha256(new Uint8Array(await file.arrayBuffer())), look: await lookOf(file), seconds };
    s.pending = { clip, file, signature: await s.buyer.app.signClip(s.permit!, clip, s.tool.key) };
    return "The clip is ready and its receipt is signed. Pay to release it.";
  });
});

$("pay").addEventListener("click", () =>
  step("Paying the face owner…", async (s) => {
    const { clip, file, signature } = s.pending!;
    let id: number;
    let hash: string | null = null;
    try {
      const sent = await s.buyer.app.settle(s.permit!, clip, signature);
      id = log(`Receipt paid for a ${clip.seconds} second clip.`, sent);
      hash = sent.hash;
    } catch (e) {
      // An earlier try may have been paid even though its reply was lost.
      const paidBefore = e instanceof Refused && e.code === ALREADY_PAID && (await s.buyer.app.findClip(s.tool.id, clip.sha256));
      if (!paidBefore) throw e;
      id = paidBefore;
    }
    // Paid. Hand the clip over before anything else can fail.
    const paid = s.rate * BigInt(clip.seconds);
    s.pending = null;
    s.left -= clip.seconds;
    s.earned += paid;
    offer("download", `facefare-clip-${id}.${file.type.includes("mp4") ? "mp4" : "webm"}`, file);
    offer("save-receipt", `facefare-receipt-${id}.json`, receiptFile(id, clip, signature, s, paid, hash));
    meter(clip.seconds, s.rate, "Paid");
    loadReceipts().catch(() => undefined);
    return `Paid ${formatXlm(paid)} XLM. Save the clip, then choose it in the checker below.`;
  }),
);

$("refund").addEventListener("click", () =>
  step("Refunding unused seconds…", async (s) => {
    const back = log("Unused seconds refunded.", await s.buyer.app.refund(s.permit!));
    Object.assign(s, { left: 0, permit: null, campaign: null, approved: false, pending: null });
    showIdle(s);
    return `${formatXlm(back)} XLM came back to the video maker.`;
  }),
);

// ---- Public ledger and checker: these work before any account exists --------

let readerApp: Promise<FaceFare> | null = null;
const reader = () => (readerApp ??= FaceFare.connect(deployment.contractId));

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
  `receipt #${r.id}: ${r.clip.seconds} seconds for ${r.usage.toLowerCase()}, ${formatXlm(r.paid)} XLM.`;

/** Anyone can list a face, so always show who was paid, and where consent stands now. */
async function background(r: Receipt): Promise<string> {
  const app = await reader();
  const [face, { campaign }] = await Promise.all([app.face(r.face), app.permit(r.permit)]);
  const day = new Date(r.at * 1000).toLocaleDateString(undefined, { dateStyle: "medium" });
  const now = !face.active
    ? "Consent is switched off now, but it was on when this clip was paid for."
    : face.expiresAt * 1000 <= Date.now()
      ? "The terms have since expired."
      : "The face is still for hire.";
  return ` Approved for ${campaign.brand}, ${campaign.country}. Paid on ${day} to ${face.owner.slice(0, 6)}…${face.owner.slice(-4)}, who listed face ${r.face} as "${face.label}". ${now} FaceFare has not checked that they own this face.`;
}

const hex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");

/** A receipt the video maker can keep next to the clip. */
function receiptFile(id: number, clip: Clip, signature: Uint8Array, s: Session, paid: bigint, tx: string | null): Blob {
  const receipt = {
    notice: `AI-generated. Licensed likeness, FaceFare receipt #${id}.`,
    network: deployment.network,
    contract: deployment.contractId,
    receipt: id,
    permit: s.permit,
    tool: s.tool.id,
    face: s.face,
    use: s.usage,
    brand: s.campaign?.brand,
    country: s.campaign?.country,
    scriptSha256: s.campaign && hex(s.campaign.script),
    seconds: clip.seconds,
    paidXlm: formatXlm(paid),
    sha256: hex(clip.sha256),
    look: clip.look.toString(),
    transaction: tx && txUrl(tx),
    toolPublicKey: hex(s.tool.key.publicKey),
    mlDsa65Signature: hex(signature),
  };
  return new Blob([`${JSON.stringify(receipt, null, 2)}\n`], { type: "application/json" });
}

function offer(id: string, name: string, file: Blob) {
  const link = $<HTMLAnchorElement>(id);
  URL.revokeObjectURL(link.href);
  link.href = URL.createObjectURL(file);
  link.download = name;
  link.hidden = false;
}

const drop = document.querySelector<HTMLElement>(".drop")!;
drop.addEventListener("dragover", (e) => e.preventDefault());
drop.addEventListener("drop", (e) => {
  e.preventDefault();
  const file = e.dataTransfer?.files[0];
  if (file) void check(file);
});
$("file").addEventListener("change", () => {
  const file = $<HTMLInputElement>("file").files?.[0];
  if (file) void check(file);
});

async function check(file: File) {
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
    if (exact) return tell(`This exact file has ${receiptLine(exact)}${await background(exact)}`, "good");
    const looks = await looksNearMiddle(file);
    const [near] = receipts
      .map((r) => ({ r, bits: Math.min(...looks.map((l) => distance(r.clip.look, l))) }))
      .filter((m) => m.bits <= SIMILAR)
      .sort((a, b) => a.bits - b.bits);
    if (near) return tell(`Possibly. It looks like a changed copy (${near.bits} of 64 bits differ) of the clip on ${receiptLine(near.r)}${await background(near.r)}`, "warn");
    tell(`No match in the latest ${receipts.length} receipts.`, "bad");
  } catch (e) {
    tell(e instanceof Error ? e.message : String(e), "bad");
  }
}

$<HTMLAnchorElement>("contract").href = contractUrl(deployment.contractId);

async function preview() {
  if (busy || session?.pending) return;
  drawFrame(stage.getContext("2d")!, await still(picked().dataset.scene!), STILL_SHOT, 0);
}
for (const input of document.querySelectorAll("input[name=usage]")) {
  input.addEventListener("change", () => {
    // Suggest a matching campaign. This leaves anything the person typed alone.
    $<HTMLInputElement>("brand").defaultValue = picked().dataset.brand!;
    $<HTMLTextAreaElement>("script").defaultValue = picked().dataset.script!;
    preview().catch((e: Error) => say(e.message, "bad"));
  });
}
preview().catch((e: Error) => say(e.message, "bad"));
refresh();
loadReceipts().catch(() => undefined);
