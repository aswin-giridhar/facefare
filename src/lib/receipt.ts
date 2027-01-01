import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { Address } from "@stellar/stellar-sdk";

export interface Clip {
  sha256: Uint8Array;
  /** 64-bit perceptual hash of the middle frame. */
  look: bigint;
  seconds: number;
}

export interface ToolKey {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
}

const CONTEXT = new TextEncoder().encode("facefare-receipt-v1");

export const newToolKey = (seed?: Uint8Array): ToolKey => ml_dsa65.keygen(seed);

export async function sha256(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", data));
}

/**
 * The bytes a tool signs. Must match `message()` in contract/src/lib.rs:
 * network id | contract address XDR | permit | seconds | sha256 | look
 */
export async function receiptMessage(
  passphrase: string,
  contractId: string,
  permit: number,
  clip: Clip,
): Promise<Uint8Array> {
  const network = await sha256(new TextEncoder().encode(passphrase));
  const contract = Uint8Array.from(new Address(contractId).toScVal().toXDR());
  const out = new Uint8Array(network.length + contract.length + 4 + 4 + 32 + 8);
  const view = new DataView(out.buffer);
  let at = 0;
  const add = (b: Uint8Array) => {
    out.set(b, at);
    at += b.length;
  };
  add(network);
  add(contract);
  view.setUint32(at, permit);
  view.setUint32(at + 4, clip.seconds);
  at += 8;
  add(clip.sha256);
  view.setBigUint64(at, clip.look);
  return out;
}

/** Sign as the video tool with ML-DSA-65 (FIPS 204), a post-quantum scheme. */
export const signReceipt = (message: Uint8Array, key: ToolKey): Uint8Array =>
  ml_dsa65.sign(message, key.secretKey, { context: CONTEXT });
