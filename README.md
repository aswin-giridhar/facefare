# FaceFare

**A pay-per-second meter for using someone's face in AI video, on Stellar.**

A performer sets a price per second and says which uses are allowed. A video maker locks the fare up front. The video tool asks the contract before it makes anything, and an approved tool releases each clip only after the performer has been paid. The performer can switch their face off at any time, and unused seconds can be refunded.

**[Try it live](https://facefare.vercel.app)**, with no wallet and nothing to install.

Built for Stellar Hacks: Full Orbit. It runs on **testnet only**, and XLM there has no cash value.

## Who it is for

Performers and the agencies that represent them, starting with commercial and voice talent who already license their image by the job. A licence on paper does not tell a video tool, or a viewer, whether a given clip is covered. FaceFare turns the licence into something a video tool can check in one call and anyone can look up later.

## How to run

You need [Node.js](https://nodejs.org) 22.12 or newer. You do not need a wallet, an API key, Rust or any environment variables.

```sh
npm ci
npm run demo   # the whole story on testnet in the terminal, about a minute
npm start      # the web page, at http://localhost:5173
```

`npm run demo` makes throwaway accounts, pays for a clip, and prints a link to every transaction. It also tries three things that must fail (a banned use, a receipt altered to say 1 second, and a clip after consent is withdrawn) and stops with an error if any of them succeeds.

Other commands: `npm test` (needs internet for one testnet check), `npm run test:contract` (needs Rust 1.92), `npm run build`.

## Check it on chain

Contract: [`CAQK4KWV4LRBGRUFKQ75ZLSG4XG5Q6N4GASQPLATWEE2S3ZFFRBC4HDK`](https://stellar.expert/explorer/testnet/contract/CAQK4KWV4LRBGRUFKQ75ZLSG4XG5Q6N4GASQPLATWEE2S3ZFFRBC4HDK)

| Step from a real run | Transaction |
| --- | --- |
| Lock 10 XLM for 20 seconds | [95326673…](https://stellar.expert/explorer/testnet/tx/95326673be252f4770a59d12d259a145420684890c37a4aa4a1faf8b3d7f3020) |
| Pay 3 XLM for a 6 second clip, with its ML-DSA receipt | [c606ea77…](https://stellar.expert/explorer/testnet/tx/c606ea77cd2d50c62f1dcc9c5228dd08e065ea34aace55cf906c94140f4d8abb) |
| Withdraw consent | [ef28348c…](https://stellar.expert/explorer/testnet/tx/ef28348cad5ada32497e60550289e4305ce9977dce01309adaf7d8ef9f838d28) |
| Refund 7 XLM for 14 unused seconds | [2d180206…](https://stellar.expert/explorer/testnet/tx/2d180206a8b30a28f12cc85cbea2c4ce10d06a26963115bdb799202a09557dff) |

The deployed Wasm is [`contract/facefare.wasm`](contract/facefare.wasm), SHA-256 `f04b75e5479513d005ca340bbb2179bc09cd1b5c9e3144f98af6dd05014ded2e`.

## How it works

1. **Terms.** `list_face` stores the price, allowed uses, longest clip, expiry date and the video tools the owner trusts.
2. **Permit.** `buy_permit` locks the full fare and copies the price, so a later increase cannot touch it.
3. **Ask first.** `why_refused` tells a tool, for free, whether a clip may be made and why not.
4. **Receipt.** The tool signs the clip's hash, length and permit with **ML-DSA-65**, the post-quantum signature Stellar added in Protocol 30. A licence dispute can surface years later, so the approval is checked with a scheme meant to outlast today's signatures.
5. **Settle.** `settle` needs the buyer's approval and the tool's signature. It pays the owner and records the clip.
6. **Look up.** Anyone can check a file by its exact hash, or by a 64-bit fingerprint of its middle frame that often survives re-encoding.

Why both signatures? The tool alone cannot spend the buyer's money, and the buyer alone cannot under-report the seconds.

## What is real and what is simulated

| Real | Simulated or not proven |
| --- | --- |
| The contract, payments, refusals, refunds and receipts, all on testnet | The video tool. It moves a camera over prepared stills, and no AI video model runs |
| ML-DSA-65 signing in the browser and checking on chain | Mira. She is fictional, and her four images were made with AI models (FLUX.2 and Nano Banana 2, through Runware) |
| Exact and similar-looking file matching | That whoever lists a face owns it. A real launch needs identity checks |

Known limits:

- A tool that never asks the contract cannot be stopped. Owners choose which tools to trust.
- An approved tool must hold a clip back until it sees the receipt. The contract cannot enforce that.
- Payment is settled per clip and priced by the second. It is not a live payment stream.
- Only the tool's receipt signature is quantum-safe. It is checked when a clip is settled and kept in that transaction, not in contract storage. Stellar accounts and payments use their normal signatures.
- The page searches the latest 30 receipts. A similar-looking match is a hint, not proof. In one test of 24 simulated clips, shrunk and re-encoded in Chrome, it recognised 15 copies. It wrongly matched 3 of 168 pairs of different clips of the same scene, and 0 of 384 pairs of different scenes.
- The contract has not been audited.

## What comes next

- **Voices, then movement.** The contract stores a price, uses, seconds and a file hash, none of which are specific to faces. A voice licence needs an audio fingerprint for recognising copies, and labels that say "voice".
- **Consent for one campaign.** Brand, country, script and the performer's approval for each permit, in place of four broad uses.
- **Proof of identity**, so a listing shows that the owner was checked, and agents can act for performers.
- **Live avatars paid by the second** over a Stellar payment channel, with consent checked as the stream runs.

None of this is built yet.

## Where things are

- `contract/src/lib.rs`: the rules. `types.rs`: stored data and errors. `test.rs`: contract tests.
- `src/lib/`: a small client that any video tool could reuse. `receipt.ts` builds and signs receipts, `look.ts` makes fingerprints.
- `src/main.ts` and `src/studio.ts`: the web page and the simulated video tool.
- `scripts/demo.ts` and `scripts/deploy.ts`: the testnet demo and the deployment.

To deploy your own copy: `stellar contract build --manifest-path contract/Cargo.toml --out-dir contract`, then `npx tsx scripts/deploy.ts`.

## Licence and credits

The code is under the [MIT licence](LICENSE). Bodoni Moda and Hanken Grotesk come from Fontsource under the SIL Open Font License. It is built with the Stellar JS SDK, soroban-sdk and noble-post-quantum.
