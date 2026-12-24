// Thin layer over the official Privacy Pools v2 SDK. Runs in the browser and in Node tests.
import "./shims/buffer.ts";
import { createPublicClient, createWalletClient, defineChain, http, parseEther, toHex, type Address } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { x25519 } from "@noble/curves/ed25519.js";
import { DEFAULT_CIRCUIT_MANIFEST, PoolSessionBuilder, PoseidonHashService, ViemRPCInteractor } from "@0xbow/privacy-pools-v2-sdk";
import { COMMITMENTS_ABI, type DoorList, type Hex, type Ticket } from "./ticket.ts";

export const NATIVE = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee" as Hex;

export interface StackConfig {
  chainId: number; base: string; relayer: Address; deploymentBlock: number;
  poolAddress: Address; entrypointAddress: Address; keystoreAddress: Address; aspRegistryAddress: Address;
}
export interface Identity { walletKey: Hex; privateNullifyingKey: Hex; privateRevocableKey: Hex; viewingPrivateKey: Hex }
export interface Invite {
  v: 1; event: string; seat: number; chainId: number; poolVault: Hex;
  request: { noteAddressHashes: string[]; amount: Hex; tokenId: Hex } & Record<string, unknown>;
}

// SDK 1.1.0 ships the manifest's digests without "0x", but its config schema requires the prefix.
const MANIFEST = Object.fromEntries(Object.entries(DEFAULT_CIRCUIT_MANIFEST as Record<string, Record<string, string>>)
  .map(([name, c]) => [name, Object.fromEntries(Object.entries(c).map(([k, v]) => [k, k.endsWith("Sha256") && !v.startsWith("0x") ? `0x${v}` : v]))]));
const secret = (): Hex => toHex(crypto.getRandomValues(new Uint8Array(32)));
/** A fresh in-app test identity. Testnet/fork only. */
export const newIdentity = (): Identity => ({
  walletKey: generatePrivateKey(), privateNullifyingKey: secret(), privateRevocableKey: secret(), viewingPrivateKey: secret(),
});

const chainFor = (cfg: StackConfig) => defineChain({
  id: cfg.chainId, name: "BSC testnet (local fork)", nativeCurrency: { name: "tBNB", symbol: "tBNB", decimals: 18 },
  rpcUrls: { default: { http: [`${cfg.base}/rpc`] } },
});
export const publicClient = (cfg: StackConfig) =>
  createPublicClient({ chain: chainFor(cfg), transport: http(`${cfg.base}/rpc`), pollingInterval: 300 });

async function api<T>(cfg: StackConfig, path: string, body: unknown): Promise<T> {
  const r = await fetch(`${cfg.base}${path}`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify(body, (_k, v) => (typeof v === "bigint" ? v.toString() : v)) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error ?? `${path} failed`);
  return j as T;
}

export async function openSession(cfg: StackConfig, id: Identity, storagePrefix?: string) {
  const account = privateKeyToAccount(id.walletKey);
  const session = await PoolSessionBuilder.fromConfig({
    chainId: cfg.chainId, rpcUrl: `${cfg.base}/rpc`, aspUrl: `${cfg.base}/asp`, ownerAddress: account.address,
    protocolKeys: {
      privateNullifyingKey: id.privateNullifyingKey, privateRevocableKey: id.privateRevocableKey,
      viewingPrivateKey: id.viewingPrivateKey,
      revocableKeyIndex: "0x0",
      viewingPublicKey: toHex(x25519.getPublicKey(Uint8Array.from(id.viewingPrivateKey.slice(2).match(/../g)!, (h) => parseInt(h, 16)))),
    },
    relayers: [{ url: `${cfg.base}/relayer`, name: "local demo relayer", chainId: cfg.chainId, chainType: "evm", status: "active",
      address: cfg.relayer, processorAddress: cfg.relayer }],
    deployment: { poolAddress: cfg.poolAddress, entrypointAddress: cfg.entrypointAddress,
      keystoreAddress: cfg.keystoreAddress, aspRegistryAddress: cfg.aspRegistryAddress },
    walletInteractor: { type: "viem", walletClient: createWalletClient({ account, chain: chainFor(cfg), transport: http(`${cfg.base}/rpc`) }) },
    deploymentBlock: toHex(cfg.deploymentBlock),
    circuitGatewayUrls: [`${cfg.base}/ipfs`], circuitManifest: MANIFEST,
    ...(storagePrefix ? { persistentStorage: { type: "local", prefix: storagePrefix } } : {}),
  } as never)
    // Without a floor the SDK scans logs from block 0 (15,000 requests on BSC testnet).
    .withRpcInteractor(ViemRPCInteractor.create({ rpcUrl: `${cfg.base}/rpc`, minFromBlock: BigInt(cfg.deploymentBlock) } as never))
    .create();
  return { address: account.address, session: session as any, fromBlock: toHex(cfg.deploymentBlock) };
}
export type Session = Awaited<ReturnType<typeof openSession>>;

/** Host: one private payment request (one slot) per seat. */
export async function createEvent(cfg: StackConfig, host: Session, event: string, price: string, seats: number) {
  const value = parseEther(price);
  const door: DoorList = { v: 1, event, chainId: cfg.chainId, poolVault: cfg.poolAddress, tokenId: NATIVE, price: value.toString(), seats: [] };
  const invites: Invite[] = [];
  for (let seat = 1; seat <= seats; seat++) {
    const request = await host.session.generatePaymentRequest({ amount: toHex(value), tokenId: NATIVE, slots: 1 });
    door.seats.push({ seat, noteAddressHash: String(request.noteAddressHashes[0]) });
    invites.push({ v: 1, event, seat, chainId: cfg.chainId, poolVault: cfg.poolAddress, request });
  }
  return { door, invites };
}

/** Guest: fund the in-app wallet (fork faucet), join the pool and wait for the mock ASP. */
export async function topUp(cfg: StackConfig, guest: Session, amount: string, say: (s: string) => void) {
  say("Funding the in-app test wallet (local fork faucet)");
  await api(cfg, "/faucet", { address: guest.address });
  say("Registering keys in the Keystore");
  await guest.session.registerKeystore();
  say(`Depositing ${amount} tBNB into the pool (first run downloads the circuits)`);
  const dep = await guest.session.prepareDeposit({ tokenId: NATIVE, value: toHex(parseEther(amount)) });
  await guest.session.executeDeposit(dep);
  say("Mock ASP screening (stand-in: approves every deposit)");
  await api(cfg, "/approve", { label: String(dep.pendingNote.label) });
  say("Reading your shielded balance");
  await guest.session.discoverNotes({ fromBlock: guest.fromBlock });
  return { commitment: String(dep.pendingNote.commitment), label: String(dep.pendingNote.label) };
}

/** Guest: pay an invite privately. The relayer submits, so the guest wallet never appears in this tx. */
export async function payInvite(cfg: StackConfig, guest: Session, invite: Invite, inputCommitment: string, say: (s: string) => void) {
  if (invite.chainId !== cfg.chainId || invite.poolVault.toLowerCase() !== cfg.poolAddress.toLowerCase())
    throw new Error("This invite is for another chain or pool");
  say("Building the zero-knowledge transfer proof in this browser");
  const prepared = await guest.session.prepareFulfillPaymentRequest({
    paymentRequest: invite.request, inputCommitments: [inputCommitment],
    relayAddress: cfg.relayer, processorAddress: cfg.relayer, feeAmount: "0x0",
  });
  const note = prepared.executeOptions.recipientPendingNotes[0];
  const change = prepared.executeOptions.changePendingNotes[0];
  const ticket: Ticket = {
    v: 1, chainId: cfg.chainId, poolVault: cfg.poolAddress, seat: invite.seat,
    noteAddressHash: String(note.noteAddressHash), tokenId: NATIVE, value: BigInt(note.value).toString(),
    label: String(note.label), commitment: String(note.commitment),
  };
  say("Sending through the relayer");
  const { hash } = await api<{ hash: Hex }>(cfg, "/relay", { tx: prepared.executeOptions.transactTx });
  await guest.session.discoverNotes({ fromBlock: guest.fromBlock });
  return { ticket, hash, changeCommitment: change ? String(change.commitment) : undefined };
}

/**
 * Host: withdraw one received ticket note to the host wallet. Self-submitted, so the amount and the
 * host address become public at this step (the link to a guest does not).
 */
export async function cashOut(cfg: StackConfig, host: Session, door: DoorList, say: (s: string) => void) {
  say("Scanning for unspent ticket notes");
  await host.session.discoverNotes({ fromBlock: host.fromBlock });
  const account = await host.session.exportAccount();
  const slots = new Set(door.seats.map((s) => BigInt(s.noteAddressHash)));
  const note = account.notes.find((n: any) => slots.has(BigInt(n.noteAddressHash)) && !/spent/i.test(String(n.status)));
  if (!note) throw new Error("Nothing to cash out");
  await api(cfg, "/faucet", { address: host.address }); // gas only, fork faucet
  say("Registering the host's keys (needed to spend, not to receive)");
  await host.session.registerKeystore().catch((e: Error) => { if (!/already/i.test(`${e.name} ${e.message}`)) throw e; });
  say("Proving and withdrawing one ticket to the host wallet");
  await host.session.withdraw({ inputCommitments: [note.commitment], amount: toHex(BigInt(note.value)), tokenId: NATIVE, recipientAddress: host.address,
    processorAddress: host.address, relayAddress: host.address, feeAmount: "0x0" }); // self-submitted: processor = sender
  return BigInt(note.value);
}

export async function poseidon() {
  const h = (await PoseidonHashService.create()) as any;
  return (inputs: (string | bigint)[]) => h.hash(inputs.map((v) => toHex(BigInt(v))));
}
export const chainLookup = (cfg: StackConfig) => (poolVault: Hex, c: bigint) =>
  publicClient(cfg).readContract({ address: poolVault, abi: COMMITMENTS_ABI, functionName: "commitments", args: [c] }) as Promise<bigint>;
