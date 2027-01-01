/** The whole story on testnet with throwaway accounts: npm run demo */
import { randomBytes } from "node:crypto";
import deployment from "../src/deployment.json" with { type: "json" };
import { type Campaign, FaceFare, Refused, newFundedKey } from "../src/lib/facefare";
import { UNITS, contractUrl, formatXlm, txUrl } from "../src/lib/network";
import { type Clip, newToolKey, sha256 } from "../src/lib/receipt";

const say = (text: string, hash?: string) => console.log(`  ${text}${hash ? `\n    ${txUrl(hash)}` : ""}`);
const step = (text: string) => console.log(`\n${text}`);

/** Run something that must be refused, and fail the demo if it is not. */
async function mustFail(what: string, run: () => Promise<unknown>, code?: number) {
  try {
    await run();
  } catch (e) {
    const expected = code === undefined ? /InvalidInput|Crypto|failed/i.test(String(e)) : e instanceof Refused && e.code === code;
    if (!expected) throw e;
    return say(`Refused, as it should be: ${what}. ${e instanceof Refused ? e.message : "Signature check failed"}`);
  }
  throw new Error(`Should have been refused: ${what}`);
}

/** Stand-in for a generated file. The web page makes a real video instead. */
const makeClip = async (seconds: number): Promise<Clip> => ({
  sha256: await sha256(new Uint8Array(randomBytes(64))),
  look: randomBytes(8).readBigUInt64BE(),
  seconds,
});

console.log(`FaceFare on testnet: ${contractUrl(deployment.contractId)}`);
step("Making three throwaway accounts");
const [ownerKey, buyerKey, studioKey] = await Promise.all([newFundedKey(), newFundedKey(), newFundedKey()]);
const [owner, buyer, studio] = await Promise.all(
  [ownerKey, buyerKey, studioKey].map((k) => FaceFare.connect(deployment.contractId, k)),
) as [FaceFare, FaceFare, FaceFare];
const toolKey = newToolKey();

step("1. A video tool registers its quantum-safe signing key");
const tool = await studio.registerTool(studioKey.publicKey(), "Demo Studio", toolKey);
say(`Tool #${tool.value}`, tool.hash);

step("2. A face owner sets a fare: 0.5 XLM a second, ads and film only, this tool only");
const face = await owner.listFace(ownerKey.publicKey(), "Mira (fictional)", {
  pricePerSecond: UNITS / 2n,
  maxClipSeconds: 15,
  expiresAt: Math.floor(Date.now() / 1000) + 30 * 86_400,
  allowed: ["Ads", "Film"],
  tools: [tool.value],
});
say(`Face #${face.value}`, face.hash);

step("3. A buyer describes one campaign and locks 20 seconds for it");
const campaign: Campaign = {
  brand: "Example Perfume",
  country: "France",
  script: await sha256(new TextEncoder().encode("Golden hour. One spray, and out of the door.")),
};
await mustFail("politics", () => buyer.buyPermit(buyerKey.publicKey(), face.value, tool.value, "Politics", 20, campaign), 6);
const permit = await buyer.buyPermit(buyerKey.publicKey(), face.value, tool.value, "Ads", 20, campaign);
say(`Permit #${permit.value}, 10 XLM locked`, permit.hash);

step("4. Nothing can be made until the face owner approves the campaign");
if (!(await studio.whyRefused(permit.value, 6))) throw new Error("The tool should have been told to wait");
const early = await makeClip(6);
const earlySignature = await studio.signClip(permit.value, early, toolKey);
await mustFail("a clip before approval", () => buyer.settle(permit.value, early, earlySignature), 12);
const yes = await owner.approvePermit(permit.value);
say(`Approved: ${campaign.brand}, ${campaign.country}`, yes.hash);

step("5. The tool makes a 6 second clip, signs the receipt, and the buyer pays");
if ((await studio.whyRefused(permit.value, 6)) !== null) throw new Error("The tool should be allowed to make this clip");
say("The tool asked first: allowed");
const clip = await makeClip(6);
const signature = await studio.signClip(permit.value, clip, toolKey);
await mustFail("a receipt altered to say 1 second", () => buyer.settle(permit.value, { ...clip, seconds: 1 }, signature));
const receipt = await buyer.settle(permit.value, clip, signature);
const saved = await buyer.receipt(receipt.value);
if (!saved || saved.paid !== 3n * UNITS) throw new Error("The receipt does not show 3 XLM");
say(`Receipt #${receipt.value}: ${formatXlm(saved.paid)} XLM went to the face owner`, receipt.hash);

step("6. Anyone can look the file up");
const found = await buyer.findClip(tool.value, clip.sha256);
if (found !== receipt.value) throw new Error("The clip was not found");
say(`This file matches receipt #${found}`);

step("7. The owner withdraws consent");
const off = await owner.setConsent(face.value, false);
say("Face switched off", off.hash);
const reason = await studio.whyRefused(permit.value, 4);
if (!reason) throw new Error("The tool should have been told no");
say(`The tool asked first: no. ${reason}`);
const next = await makeClip(4);
const nextSignature = await studio.signClip(permit.value, next, toolKey);
await mustFail("another clip", () => buyer.settle(permit.value, next, nextSignature), 4);

step("8. The buyer takes back the unused 14 seconds");
const back = await buyer.refund(permit.value);
if (back.value !== 7n * UNITS) throw new Error("The refund is not 7 XLM");
say(`${formatXlm(back.value)} XLM returned`, back.hash);
console.log("\nEvery check passed.");
