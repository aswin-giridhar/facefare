import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { Account, Contract, TransactionBuilder, nativeToScVal, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import deployment from "../src/deployment.json";
import { distance, hashPixels } from "../src/lib/look";
import { PASSPHRASE, RPC_URL, UNITS, formatXlm } from "../src/lib/network";
import { type Clip, newToolKey, receiptMessage, signReceipt } from "../src/lib/receipt";

const clip: Clip = { sha256: new Uint8Array(32).fill(5), look: 0xfedcba9876543210n, seconds: 6 };

describe("receipt", () => {
  it("binds the permit, the seconds and the file", async () => {
    const base = await receiptMessage(PASSPHRASE, deployment.contractId, 1, clip);
    expect(base.length).toBe(120);
    const others = await Promise.all([
      receiptMessage(PASSPHRASE, deployment.contractId, 2, clip),
      receiptMessage(PASSPHRASE, deployment.contractId, 1, { ...clip, seconds: 1 }),
      receiptMessage(PASSPHRASE, deployment.contractId, 1, { ...clip, sha256: new Uint8Array(32) }),
      receiptMessage("another network", deployment.contractId, 1, clip),
    ]);
    for (const o of others) expect(o).not.toEqual(base);
  });

  it("only verifies under the FaceFare context", () => {
    const key = newToolKey(new Uint8Array(32).fill(1));
    const message = new Uint8Array([1, 2, 3]);
    const signature = signReceipt(message, key);
    const context = new TextEncoder().encode("facefare-receipt-v1");
    expect(ml_dsa65.verify(signature, message, key.publicKey, { context })).toBe(true);
    expect(ml_dsa65.verify(signature, message, key.publicKey)).toBe(false);
  });

  it("builds the same bytes as the deployed contract (needs testnet)", async () => {
    const entry = (key: string, val: xdr.ScVal) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val });
    const arg = xdr.ScVal.scvMap([
      entry("look", nativeToScVal(clip.look, { type: "u64" })),
      entry("seconds", nativeToScVal(clip.seconds, { type: "u32" })),
      entry("sha256", nativeToScVal(clip.sha256)),
    ]);
    const source = new Account("GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF", "0");
    const tx = new TransactionBuilder(source, { fee: "100", networkPassphrase: PASSPHRASE })
      .addOperation(new Contract(deployment.contractId).call("receipt_message", nativeToScVal(7, { type: "u32" }), arg))
      .setTimeout(30)
      .build();
    const sim = await new rpc.Server(RPC_URL).simulateTransaction(tx);
    if (!rpc.Api.isSimulationSuccess(sim)) throw new Error(sim.error);
    const mine = await receiptMessage(PASSPHRASE, deployment.contractId, 7, clip);
    expect(Uint8Array.from(scValToNative(sim.result!.retval))).toEqual(Uint8Array.from(mine));
  }, 30_000);
});

describe("look", () => {
  const picture = (f: (x: number, y: number) => number) =>
    new Uint8ClampedArray(Array.from({ length: 72 }, (_, i) => f(i % 9, Math.floor(i / 9))).flatMap((v) => [v, v, v, 255]));

  it("ignores an overall brightness change", () => {
    const f = (x: number, y: number) => ((x * 37 + y * 11) % 90) + 40;
    expect(distance(hashPixels(picture(f)), hashPixels(picture((x, y) => f(x, y) + 30)))).toBe(0);
  });
  it("counts differing bits", () => {
    expect(distance(0b1011n, 0b0010n)).toBe(2);
    expect(hashPixels(picture((x) => 200 - x * 10))).toBe(2n ** 64n - 1n);
  });
});

it("formats XLM without rounding", () => {
  expect(formatXlm(3n * UNITS)).toBe("3");
  expect(formatXlm(5_000_001n)).toBe("0.5000001");
});
