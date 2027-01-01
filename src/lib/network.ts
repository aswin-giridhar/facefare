export const RPC_URL = "https://soroban-testnet.stellar.org";
export const FRIENDBOT_URL = "https://friendbot.stellar.org";
export const PASSPHRASE = "Test SDF Network ; September 2015";
const EXPLORER = "https://stellar.expert/explorer/testnet";

export const txUrl = (hash: string) => `${EXPLORER}/tx/${hash}`;
export const contractUrl = (id: string) => `${EXPLORER}/contract/${id}`;

/** Testnet XLM has 7 decimals and no cash value. */
export const UNITS = 10_000_000n;

export function formatXlm(units: bigint): string {
  const whole = units / UNITS;
  const part = (units % UNITS).toString().padStart(7, "0").replace(/0+$/, "");
  return part ? `${whole}.${part}` : `${whole}`;
}
