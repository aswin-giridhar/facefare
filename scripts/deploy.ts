/** Deploys contract/facefare.wasm to testnet and writes src/deployment.json. */
import { readFile, writeFile } from "node:fs/promises";
import { Asset, Operation, TransactionBuilder, contract, rpc } from "@stellar/stellar-sdk";
import { newFundedKey } from "../src/lib/facefare";
import { PASSPHRASE, RPC_URL, contractUrl } from "../src/lib/network";
import { sha256 } from "../src/lib/receipt";

const wasm = new Uint8Array(await readFile("contract/facefare.wasm"));
const wasmHash = Buffer.from(await sha256(wasm)).toString("hex");
const deployer = await newFundedKey();
const server = new rpc.Server(RPC_URL);

const upload = await server.prepareTransaction(
  new TransactionBuilder(await server.getAccount(deployer.publicKey()), { fee: "1000", networkPassphrase: PASSPHRASE })
    .addOperation(Operation.uploadContractWasm({ wasm: Buffer.from(wasm) }))
    .setTimeout(60)
    .build(),
);
upload.sign(deployer);
const { hash: uploadTx } = await server.sendTransaction(upload);
const done = await server.pollTransaction(uploadTx, { attempts: 30 });
if (done.status !== "SUCCESS") throw new Error(`Upload ${uploadTx} ended as ${done.status}`);

const deploy = await contract.Client.deploy(
  { token: Asset.native().contractId(PASSPHRASE) },
  {
    wasmHash,
    rpcUrl: RPC_URL,
    networkPassphrase: PASSPHRASE,
    publicKey: deployer.publicKey(),
    ...contract.basicNodeSigner(deployer, PASSPHRASE),
  },
);
const sent = await deploy.signAndSend();
const contractId = sent.result.options.contractId;
const deployTx = sent.sendTransactionResponse?.hash;
await writeFile(
  "src/deployment.json",
  `${JSON.stringify({ network: "testnet", contractId, wasmHash, uploadTx, deployTx }, null, 2)}\n`,
);
console.log(`Deployed ${contractUrl(contractId)}`);
