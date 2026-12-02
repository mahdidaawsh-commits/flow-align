import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { abi, createAccount, createClient } from "genlayer-js";
import { studionet } from "genlayer-js/chains";
import { keccak256 } from "viem";
import { canonical, expectedGate, firstStation, independentlyAlign, length, secondStation, sha, start } from "./hydrograph.mjs";

const verify = process.argv.includes("--verify");
const resume = process.argv.includes("--resume");
const path = verify ? "proofs/studionet.json" : "proofs/work/proof.json";
const endpoint = "https://studio.genlayer.com/api";
const client = createClient({ chain: studionet });
const code = await readFile("contracts/flow_align.py");
const sourceSha = sha(code);
const steps = [{ label: "deploy" }, { label: "compare-gauges", method: "compare" }];

async function rpc(method, params = []) {
  const response = await fetch(endpoint, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(22_000),
  });
  assert(response.ok, `RPC HTTP ${response.status}`);
  const result = await response.json();
  assert(!result.error, result.error?.message);
  return result.result;
}

async function read(operation) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      if (attempt === 3 || !/429|50[0234]|internal|timeout|fetch failed|temporarily|abort|timed out/i.test(String(error))) throw error;
      await sleep(3000 * (attempt + 1));
    }
  }
}

const expected = await read(independentlyAlign);
const sameDayBps = Number(BigInt(expected.lag_mass[0]) * 10_000n / BigInt(expected.mass_denominator));
assert(sameDayBps > 0 && sameDayBps < 10_000);
if (process.argv.includes("--preflight")) {
  console.log(JSON.stringify({ id: expected.id, dates: expected.dates.length, sameDayBps, moves: expected.moves.length }));
  process.exit(0);
}

async function finalized(hash) {
  for (let attempt = 0; attempt < 95; attempt++) {
    const receipt = await read(() => rpc("eth_getTransactionByHash", [hash]));
    const status = receipt?.status_name ?? receipt?.status;
    if (status === "FINALIZED") return receipt;
    assert.notEqual(status, "CANCELED");
    await sleep(5000);
  }
  throw new Error(`Finalization timed out for ${hash}`);
}

const prior = verify || resume ? JSON.parse(await readFile(path, "utf8")) : null;
const revision = prior?.revision ?? process.env.FLOW_ALIGN_REVISION;
assert.match(revision, /^[a-f0-9]{40}$/);
if (!verify) assert.equal(process.env.FLOW_ALIGN_REVISION, revision);
const journal = prior ?? { network: "studionet", revision, source_sha256: sourceSha, transactions: [] };
assert.equal(journal.network, "studionet");
assert.equal(journal.source_sha256, sourceSha);
assert.equal(await read(() => rpc("eth_chainId")), "0xf22f", "StudioNet only");
if (!verify) assert.equal(BigInt(await read(() => rpc("eth_gasPrice"))), 0n);
if (verify) assert.deepEqual(journal.transactions.map(entry => entry.label), steps.map(step => step.label));
const save = () => writeFile(path, JSON.stringify(journal, null, 2) + "\n");
if (!prior) {
  await mkdir("proofs/work", { recursive: true });
  await writeFile(path, JSON.stringify(journal, null, 2) + "\n", { flag: "wx" });
}

async function verifyReceipt(step, entry) {
  const receipt = await finalized(entry.hash);
  const recipient = receipt.to_address ?? receipt.recipient;
  assert.equal(receipt.hash ?? receipt.tx_id, entry.hash);
  assert.equal((receipt.from_address ?? receipt.sender).toLowerCase(), entry.sender.toLowerCase());
  const leader = receipt.consensus_data.leader_receipt[0];
  const votes = Object.values(receipt.consensus_data.votes);
  const agree = votes.filter(vote => vote === "agree").length;
  assert.equal(receipt.result_name ?? receipt.result, "MAJORITY_AGREE");
  assert(agree > votes.length / 2);
  assert(["SUCCESS", "FINISHED_WITH_RETURN"].includes(leader.execution_result));
  const checked = { status: "FINALIZED", execution: leader.execution_result, agree, votes: votes.length };
  if (!step.method) {
    if (journal.contract) assert.equal(journal.contract.toLowerCase(), recipient.toLowerCase());
    journal.contract = recipient;
    assert.deepEqual(Buffer.from(receipt.data.contract_code, "base64"), code);
    assert.equal(await read(() => client.getContractCode(recipient)), code.toString("utf8"));
  } else {
    assert.equal(recipient.toLowerCase(), journal.contract.toLowerCase());
    const result = Buffer.from(leader.result, "base64");
    assert.equal(result[0], 0);
    checked.record = canonical(abi.calldata.decode(result.subarray(1)));
    assert.deepEqual(checked.record, expected);
  }
  if (verify) {
    for (const [key, value] of Object.entries(checked)) assert.deepEqual(entry[key], value);
  } else {
    Object.assign(entry, checked);
    await save();
  }
  console.log("Finalized", entry.label, entry.hash, `${agree}/${votes.length}`);
}

async function send(step, entry) {
  const account = createAccount();
  entry.sender = account.address;
  const balance = () => read(() => rpc("eth_getBalance", [account.address, "latest"])).then(BigInt);
  const minimum = 1_000_000_000_000_000_000n;
  await read(async () => {
    if (await balance() < minimum) await rpc("sim_fundAccount", [account.address, 1e18]);
  });
  assert(await balance() >= minimum);
  const sender = createClient({ chain: studionet, account: {
    ...account,
    async signTransaction(tx) {
      assert.equal(tx.chainId, studionet.id);
      assert(BigInt(tx.value ?? 0) <= 250_000_000_000_000_000n);
      const signed = await account.signTransaction(tx);
      entry.evm_hash = keccak256(signed);
      await save();
      return signed;
    },
  } });
  const budget = step.method ? { executionBudgetPerRound: 125_000_000_000_000_000n } : {};
  const quote = await read(() => sender.estimateTransactionFees({
    leaderTimeunitsAllocation: 100n, validatorTimeunitsAllocation: 200n, rotations: [0], ...budget,
  }));
  assert(quote.feeValue <= 250_000_000_000_000_000n);
  entry.test_fee_deposit_wei = quote.feeValue.toString();
  await save();
  const options = { fees: { distribution: quote.distribution, feeValue: quote.feeValue }, consensusMaxRotations: 0 };
  entry.hash = step.method
    ? await sender.writeContract({ ...options, address: journal.contract, functionName: step.method,
      args: [firstStation, secondStation, start, BigInt(length)], value: 0n })
    : await sender.deployContract({ ...options, code, args: [] });
  assert.match(entry.hash, /^0x[\da-f]{64}$/i);
  await save();
  console.log("Submitted", entry.label, entry.hash);
}

for (const step of steps) {
  let entry = journal.transactions.find(item => item.label === step.label);
  if (entry?.evm_hash && !entry.hash) {
    const receipt = await read(() => rpc("eth_getTransactionReceipt", [entry.evm_hash]));
    assert.equal(receipt?.status, "0x1", `Inspect the previously signed transaction ${entry.evm_hash}`);
    entry.hash = entry.evm_hash;
    await save();
  }
  if (!entry?.hash) {
    assert(!verify, "Proof is missing a transaction");
    if (!entry) {
      entry = { label: step.label };
      journal.transactions.push(entry);
    }
    await send(step, entry);
  }
  await verifyReceipt(step, entry);
}

const view = (functionName, args) => read(() => client.readContract({ address: journal.contract, functionName, args })).then(canonical);
assert.deepEqual(await view("get_alignment", [expected.id]), expected);
const gates = [];
for (const [days, bps, accepted] of [[0, sameDayBps, true], [0, sameDayBps + 1, false], [31, 10_000, true]]) {
  const actual = await view("lag_gate", [expected.id, BigInt(days), BigInt(bps)]);
  assert.equal(actual.accepted, accepted);
  assert.deepEqual(actual, expectedGate(expected, days, bps));
  gates.push({ days, bps, actual });
}
const readback = { id: expected.id, dates: expected.dates.length, moves: expected.moves.length, gates };
if (verify) assert.deepEqual(journal.readback, readback);
else {
  journal.readback = readback;
  await save();
}
console.log("Verified", readback.id, readback.moves, "moves and adjacent gate thresholds", sameDayBps, sameDayBps + 1);
