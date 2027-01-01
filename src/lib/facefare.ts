import { Keypair, contract } from "@stellar/stellar-sdk";
import { FRIENDBOT_URL, PASSPHRASE, RPC_URL } from "./network";
import { type Clip, type ToolKey, receiptMessage, signReceipt } from "./receipt";

export const USAGES = ["Ads", "Film", "Social", "Politics"] as const;
export type UsageName = (typeof USAGES)[number];

/** Same numbers as `Error` in contract/src/types.rs. */
const REASONS: Record<number, string> = {
  1: "No such face",
  2: "No such permit",
  3: "No such video tool",
  4: "The owner has withdrawn consent",
  5: "The owner's terms have expired",
  6: "The owner does not allow this kind of use",
  7: "The clip is longer than the owner allows",
  8: "Not enough paid seconds left",
  9: "This clip has already been paid for",
  10: "Amount must be above zero",
  11: "The owner has not approved this video tool",
  12: "The owner has not approved this campaign yet",
  13: "Name a brand and a country, 64 characters at most each",
};

export class Refused extends Error {
  constructor(readonly code: number) {
    super(REASONS[code] ?? `Contract error ${code}`);
  }
}

export interface Terms {
  pricePerSecond: bigint;
  maxClipSeconds: number;
  expiresAt: number;
  allowed: UsageName[];
  /** Ids of the video tools the owner trusts. */
  tools: number[];
}
export interface Face extends Terms {
  id: number;
  owner: string;
  label: string;
  active: boolean;
}
/** The one job a permit is for. Brand and country are public on Stellar. */
export interface Campaign {
  brand: string;
  country: string;
  /** SHA-256 of the script. The words themselves are never sent. */
  script: Uint8Array;
}
export interface Permit {
  buyer: string;
  face: number;
  tool: number;
  usage: UsageName;
  rate: bigint;
  secondsLeft: number;
  secondsUsed: number;
  campaign: Campaign;
  approved: boolean;
}
export interface Receipt {
  id: number;
  permit: number;
  face: number;
  tool: number;
  usage: UsageName;
  clip: Clip;
  paid: bigint;
  at: number;
}
export interface Sent<T> {
  value: T;
  hash: string;
}

/* The client builds its methods from the contract's own spec at run time. */
type Call = (args?: object) => Promise<contract.AssembledTransaction<any>>;
type Raw = Record<string, Call>;

/** One person (or program) talking to the contract with their own key. */
export class FaceFare {
  private constructor(
    readonly contractId: string,
    private readonly raw: Raw,
  ) {}

  /** Leave out the key to read only. Reading needs no account. */
  static async connect(contractId: string, keypair?: Keypair): Promise<FaceFare> {
    const client = await contract.Client.from<Raw>({
      contractId,
      rpcUrl: RPC_URL,
      networkPassphrase: PASSPHRASE,
      ...(keypair && { publicKey: keypair.publicKey(), ...contract.basicNodeSigner(keypair, PASSPHRASE) }),
    });
    return new FaceFare(contractId, client as unknown as Raw);
  }

  // Face owner
  listFace = (owner: string, label: string, terms: Terms) =>
    this.send<number>("list_face", { owner, label, terms: rawTerms(terms) });
  setConsent = (face: number, active: boolean) =>
    this.send<void>("set_consent", { face, active });
  approvePermit = (permit: number) => this.send<void>("approve_permit", { permit });

  // Video tool
  registerTool = (owner: string, name: string, key: ToolKey) =>
    this.send<number>("register_tool", { owner, name, key: key.publicKey });

  // Buyer
  buyPermit = (buyer: string, face: number, tool: number, usage: UsageName, seconds: number, campaign: Campaign) =>
    this.send<number>("buy_permit", { buyer, face, tool, usage: tag(usage), seconds, campaign });
  settle = (permit: number, clip: Clip, signature: Uint8Array) =>
    this.send<number>("settle", { permit, clip: rawClip(clip), signature: signature });
  refund = (permit: number) => this.send<bigint>("refund", { permit });

  /** Sign a clip the way its video tool would. */
  async signClip(permit: number, clip: Clip, key: ToolKey): Promise<Uint8Array> {
    return signReceipt(await receiptMessage(PASSPHRASE, this.contractId, permit, clip), key);
  }

  // Anyone. These are free: they only simulate.
  /** `null` when the clip may be made, otherwise the reason it may not. */
  async whyRefused(permit: number, seconds: number): Promise<string | null> {
    const code = await this.read<number | undefined>("why_refused", { permit, seconds });
    return code == null ? null : new Refused(code).message;
  }
  count = (of: "Faces" | "Tools" | "Permits" | "Receipts") =>
    this.read<number>("count", { of: tag(of) });

  async face(id: number): Promise<Face> {
    const f = await this.read<any>("face", { id });
    return {
      id,
      owner: f.owner,
      label: f.label,
      active: f.active,
      pricePerSecond: f.terms.price_per_second,
      maxClipSeconds: f.terms.max_clip_seconds,
      expiresAt: Number(f.terms.expires_at),
      allowed: f.terms.allowed.map((u: { tag: UsageName }) => u.tag),
      tools: f.terms.tools,
    };
  }
  async permit(id: number): Promise<Permit> {
    const p = await this.read<any>("permit", { id });
    return {
      buyer: p.buyer,
      face: p.face,
      tool: p.tool,
      usage: p.usage.tag,
      rate: p.rate,
      secondsLeft: p.seconds_left,
      secondsUsed: p.seconds_used,
      campaign: { ...p.campaign, script: new Uint8Array(p.campaign.script) },
      approved: p.approved,
    };
  }
  async receipt(id: number): Promise<Receipt | null> {
    const r = await this.read<any>("receipt", { id });
    if (!r) return null;
    const clip = { sha256: new Uint8Array(r.clip.sha256), look: BigInt(r.clip.look), seconds: r.clip.seconds };
    return { id, permit: r.permit, face: r.face, tool: r.tool, usage: r.usage.tag, clip, paid: r.paid, at: Number(r.at) };
  }
  async findClip(tool: number, sha256: Uint8Array): Promise<number | null> {
    return (await this.read<number | undefined>("find_clip", { tool, sha256 })) ?? null;
  }

  private async read<T>(method: string, args: object): Promise<T> {
    return (await this.call(method, args)).result as T;
  }

  private async send<T>(method: string, args: object): Promise<Sent<T>> {
    const tx = await this.call(method, args);
    const sent = await tx.signAndSend();
    const hash = sent.sendTransactionResponse?.hash;
    if (!hash) throw new Error(`${method} was not accepted by the network`);
    return { value: sent.result as T, hash };
  }

  private async call(method: string, args: object) {
    const fn = this.raw[method];
    if (!fn) throw new Error(`The contract has no method ${method}`);
    try {
      const tx = await fn(args);
      void tx.simulationData; // throws when the contract refused
      return tx;
    } catch (e) {
      const code = /Error\(Contract, #(\d+)\)/.exec(String(e))?.[1];
      throw code ? new Refused(Number(code)) : e;
    }
  }
}

/** A throwaway testnet account, funded by Friendbot. */
export async function newFundedKey(): Promise<Keypair> {
  const keypair = Keypair.random();
  const res = await fetch(`${FRIENDBOT_URL}?addr=${keypair.publicKey()}`);
  if (!res.ok) throw new Error(`Friendbot could not fund an account (HTTP ${res.status}). Try again in a minute.`);
  return keypair;
}

const tag = (name: string) => ({ tag: name, values: undefined });
const rawClip = (c: Clip) => ({ sha256: c.sha256, look: c.look, seconds: c.seconds });
const rawTerms = (t: Terms) => ({
  price_per_second: t.pricePerSecond,
  max_clip_seconds: t.maxClipSeconds,
  expires_at: BigInt(t.expiresAt),
  allowed: t.allowed.map(tag),
  tools: t.tools,
});
