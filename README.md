<img src="public/art/logo-readme.webp" alt="FaceFare logo: a face in profile that is also a taxi meter" width="120" />

# FaceFare

**A pay-per-second meter for using someone's face in AI video, on Stellar.**

**[Try it live](https://facefare.vercel.app)**, with no wallet and nothing to install.

Built for Stellar Hacks: Full Orbit. It runs on **testnet only**, and XLM there has no cash value.

## The problem

AI can put anyone on screen. A performer's licence is usually a document, and a document cannot tell a video tool whether a clip is allowed, count the seconds used, or pay anyone. Performers need to approve each campaign, get paid for what is really used, and be able to stop.

FaceFare is for performers and the agencies that represent them, starting with commercial and voice talent who already license their image by the job.

## What FaceFare does

A performer sets a price per second and says which uses are allowed. A video maker describes one campaign (brand, country and script) and locks the fare. No clip can be paid for until the performer approves that campaign. The video tool asks the contract before it makes anything, and an approved tool releases each clip only after the performer has been paid. The performer can switch their face off at any time, and unused seconds can be refunded.

## How to run

You need [Node.js](https://nodejs.org) 22.12 or newer. You do not need a wallet, an API key, Rust or any environment variables.

```sh
npm ci
npm run demo   # the whole story on testnet in the terminal, about a minute
npm start      # the web page, at http://localhost:5173
```

`npm run demo` makes throwaway accounts, pays for a clip, and prints a link to every transaction. It also tries four things that must fail (a banned use, a clip before the performer approves, a receipt altered to say 1 second, and a clip after consent is withdrawn) and stops with an error if any of them succeeds.

Other commands: `npm test` (needs internet for one testnet check), `npm run test:contract` (needs Rust 1.92), `npm run build`.

## Check it on chain

Contract: [`CBKJ2UKFORT67VB6C7CGIIMKBQKYSCMIV2NOJGL5DKWKLAVS2MPHA2VT`](https://stellar.expert/explorer/testnet/contract/CBKJ2UKFORT67VB6C7CGIIMKBQKYSCMIV2NOJGL5DKWKLAVS2MPHA2VT)

| Step from a real run | Transaction |
| --- | --- |
| Lock 10 XLM for 20 seconds | [bb6ba83a…](https://stellar.expert/explorer/testnet/tx/bb6ba83afc94339889e960f01a5362f67f80d51e4b1fc7a2150d353f073e1bb9) |
| The owner approves the campaign | [edda5507…](https://stellar.expert/explorer/testnet/tx/edda5507dd7006b39f1d77cd1a144fd67cca8f7bde5cabc048f22d65a9ec329e) |
| Pay 3 XLM for a 6 second clip, with its ML-DSA receipt | [564889a6…](https://stellar.expert/explorer/testnet/tx/564889a6b795321e7bec67e50e3435b6005e673a82d415f8c37c5c0a09467149) |
| Withdraw consent | [d06b8af0…](https://stellar.expert/explorer/testnet/tx/d06b8af054e3faf7389e7331067bddac25f7c5a5cc51d9290a93e366a1154fd5) |
| Refund 7 XLM for 14 unused seconds | [1be74491…](https://stellar.expert/explorer/testnet/tx/1be744914918cb8c2c526b2fc967aca3bd88cb8f96415df0d29c0ff30debd7bd) |

The deployed Wasm is [`contract/facefare.wasm`](contract/facefare.wasm), SHA-256 `20e81c197d582794aa9d76b70a664bbaa58726e3d68193d88cde636ea6dde2b1`.

## How it works

1. **Terms.** `list_face` stores the price, allowed uses, longest clip, expiry date and the video tools the owner trusts.
2. **Permit.** `buy_permit` locks the full fare and copies the price, so a later increase cannot touch it. It names the campaign's brand, country and a SHA-256 of the script.
3. **Approval.** `approve_permit` is the owner's yes to that one campaign. Before it, `why_refused` tells the tool no, no clip can be paid for, and the buyer can take the money back.
4. **Ask first.** `why_refused` tells a tool, for free, whether a clip may be made and why not.
5. **Receipt.** The tool signs the clip's hash, length and permit with **ML-DSA-65**, the post-quantum signature Stellar added in Protocol 30. The saved receipt file holds the signature and the tool's public key, so it can be checked later without this website.
6. **Settle.** `settle` needs the buyer's approval and the tool's signature. It pays the owner and records the clip.
7. **Look up.** Anyone can check a file by its exact hash, or by a 64-bit fingerprint of its middle frame that often survives re-encoding.

| Call | Who signs |
| --- | --- |
| `register_tool` | Video tool |
| `list_face`, `set_terms`, `set_consent`, `approve_permit` | Performer |
| `buy_permit`, `settle`, `refund` | Video maker |
| `why_refused`, `find_clip`, `face`, `permit`, `receipt`, `count` | Nobody. They are free to read |

Why both signatures? The tool alone cannot spend the buyer's money, and the buyer alone cannot under-report the seconds.

### Stellar features used

- **Soroban smart contract** in Rust, 18 KB of Wasm. It has no admin and no upgrade function, so nobody can change the rules or take locked money.
- **Stellar Asset Contract** for XLM: fares are locked, paid and refunded in the contract.
- **Authorization** (`require_auth`): only the performer can approve, only the video maker can pay or refund.
- **ML-DSA-65 verification** from Protocol 30, run by the network in `settle`.
- **Simulation**: `why_refused` answers a tool without sending a transaction.
- **Events and persistent storage** for listings, approvals and receipts.

## What is real and what is simulated

| Real | Simulated or not proven |
| --- | --- |
| The contract, payments, refusals, refunds and receipts, all on testnet | The video tool. It moves a camera over prepared stills, and no AI video model runs |
| ML-DSA-65 signing in the browser and checking on chain | Mira. She is fictional, and her six pictures and the logo were made with AI models (FLUX.2 and Nano Banana 2, through Runware) |
| Exact and similar-looking file matching | That whoever lists a face owns it. A real launch needs identity checks |

Known limits:

- A tool that never asks the contract cannot be stopped. Owners choose which tools to trust.
- An approved tool must hold a clip back until it sees the receipt. The contract cannot enforce that.
- Payment is settled per clip and priced by the second. It is not a live payment stream.
- Only the tool's receipt signature is quantum-safe. It is checked when a clip is settled and kept in that transaction, not in contract storage. Stellar accounts and payments use their normal signatures.
- The page searches the latest 30 receipts. A similar-looking match is a hint, not proof. In one manual test of 24 simulated clips (not scripted in this repo), shrunk and re-encoded in Chrome, it recognised 15 copies. It wrongly matched 3 of 168 pairs of different clips of the same scene, and 0 of 384 pairs of different scenes.
- An approval cannot be taken back for one campaign alone. The owner would switch the whole face off.
- Contract records expire on Stellar unless someone extends them. The contract extends a record only when it is written, so keep the receipt file.
- The script's fingerprint is public. Someone who can guess the exact script can confirm the guess.
- The contract has not been audited.

## What comes next

- **Voices, then movement.** The contract stores a price, uses, seconds and a file hash, none of which are specific to faces. A voice licence needs an audio fingerprint for recognising copies, and labels that say "voice".
- **Proof of identity**, so a listing shows that the owner was checked, and agents can act for performers.
- **Live avatars paid by the second** over a Stellar payment channel, with consent checked as the stream runs.

None of this is built yet.

## On the web page

- **Studio:** run one clip from consent to payment. Pick from five scenes (two ads, two films and a social clip), or try politics and see it refused. The next step is always the yellow button.
- **Check a clip:** drop in a video to find its receipt, who was paid, and whether consent is still on.
- **On Stellar:** who signs each contract call, and which Stellar features do the work.

The logo is a face in profile that is also a taxi meter: the needle counts the seconds a face is used.

## Where things are

- `contract/src/lib.rs`: the rules. `types.rs`: stored data and errors. `test.rs`: contract tests.
- `src/lib/`: a small client that any video tool could reuse. `receipt.ts` builds and signs receipts, `look.ts` makes fingerprints.
- `src/main.ts` and `src/studio.ts`: the web page and the simulated video tool.
- `public/art/`: the pictures of Mira and the logo.
- `scripts/demo.ts` and `scripts/deploy.ts`: the testnet demo and the deployment.

To deploy your own copy: `stellar contract build --manifest-path contract/Cargo.toml --out-dir contract`, then `npx tsx scripts/deploy.ts`.

## Licence and credits

The code is under the [MIT licence](LICENSE). Fraunces and Atkinson Hyperlegible Next come from Fontsource under the SIL Open Font License. It is built with the Stellar JS SDK, soroban-sdk and noble-post-quantum.
