// Thin layer over the official Privacy Pools v2 SDK. Runs in the browser and in Node tests.
import "./shims/buffer.ts";
import { createPublicClient, createWalletClient, defineChain, http, formatEther, toHex, parseEther, type Address } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { x25519 } from "@noble/curves/ed25519.js";
import { DEFAULT_CIRCUIT_MANIFEST, PoolSessionBuilder, PoseidonHashService, ViemRPCInteractor } from "@0xbow/privacy-pools-v2-sdk";
import { COMMITMENTS_ABI, paymentsBySeat, type DoorList, type Hex, type Seat, type Ticket } from "./ticket.ts";

export const NATIVE = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee" as Hex;

export interface StackConfig {
  chainId: number; base: string; relayer: Address; deploymentBlock: number;
  poolAddress: Address; entrypointAddress: Address; keystoreAddress: Address; aspRegistryAddress: Address;
  /** "testnet" means the public chain 97 with a fixed self-deployment; "tab" a private copy inside this browser tab; otherwise a local fork. */
  network?: "fork" | "testnet" | "tab";
  /** Fetch circuit files before a proof needs them. Only the tab has this; the local stack fetches them when it starts. */
  warm?(circuits: string[], say: (s: string) => void): Promise<void>;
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
  id: cfg.chainId, name: cfg.network === "testnet" ? "BSC testnet" : cfg.network === "tab" ? "BSC testnet (copy in this tab)" : "BSC testnet (local fork)", nativeCurrency: { name: "tBNB", symbol: "tBNB", decimals: 18 },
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
    const { slot, invite } = await issueSeat(cfg, host, door, seat);
    door.seats.push(slot);
    invites.push(invite);
  }
  return { door, invites };
}

/** A new request for one seat. Also used to replace an invite that expired unpaid. */
export async function issueSeat(cfg: StackConfig, host: Session, door: DoorList, seat: number) {
  const request = await host.session.generatePaymentRequest({ amount: toHex(BigInt(door.price)), tokenId: NATIVE, slots: 1 });
  const slot: Seat = { seat, noteAddressHash: String(request.noteAddressHashes[0]), expiresAt: String(request.expiresAt) };
  const invite: Invite = { v: 1, event: door.event, seat, chainId: cfg.chainId, poolVault: cfg.poolAddress, request };
  return { slot, invite };
}

/** What is needed to finish a top-up that stopped part way. No secret: the SDK finds the note again with the guest's keys. */
export interface Deposit { commitment: string; label: string; value: string }

/**
 * Guest: fund the in-app wallet (fork faucet), join the pool and wait for the mock ASP. `keep` is told what is
 * about to be deposited before it is sent. Pass it back as `earlier` after a failure: if the pool has it, the
 * remaining steps are finished and nothing is deposited a second time.
 */
export async function topUp(cfg: StackConfig, guest: Session, amount: bigint, say: (s: string) => void,
  keep?: (d: Deposit) => void, earlier?: Deposit): Promise<Deposit> {
  // A lookup that gets no answer throws: better to stop than to deposit twice.
  let done = earlier && (await chainLookup(cfg)(cfg.poolAddress, BigInt(earlier.commitment))) > 0n ? earlier : undefined;
  if (!done) {
    say("Funding the in-app test wallet (demo faucet)");
    await api(cfg, "/faucet", { address: guest.address, amount });
    say("Registering keys in the Keystore");
    await guest.session.registerKeystore().catch((e: Error) => { if (!/already/i.test(`${e.name} ${e.message}`)) throw e; });
    await cfg.warm?.(["deposit"], say);
    say(`Depositing ${formatEther(amount)} tBNB into the pool (first run downloads the circuits)`);
    const dep = await guest.session.prepareDeposit({ tokenId: NATIVE, value: toHex(amount) });
    done = { commitment: String(dep.pendingNote.commitment), label: String(dep.pendingNote.label), value: amount.toString() };
    keep?.(done);
    const receipt = await guest.session.executeDeposit(dep);
    if (receipt && !receipt.status) throw new Error("The deposit transaction reverted: nothing was added to the pool");
  } else say("Your earlier deposit is in the pool: finishing it, nothing new is deposited");
  say("Mock ASP screening (stand-in: approves every deposit)");
  await api(cfg, "/approve", { label: done.label });
  say("Reading your shielded balance");
  await guest.session.discoverNotes({ fromBlock: guest.fromBlock });
  return done;
}

/** Guest: pay an invite privately. The relayer submits, so the guest wallet never appears in this tx. */
export async function payInvite(cfg: StackConfig, guest: Session, invite: Invite, inputCommitment: string, say: (s: string) => void,
  keep?: (ticket: Ticket, change?: { commitment: string; value: string }) => void) {
  if (invite.chainId !== cfg.chainId || invite.poolVault.toLowerCase() !== cfg.poolAddress.toLowerCase())
    throw new Error("This invite is for another chain or pool");
  await cfg.warm?.(["transact_1x2"], say); // one note in; the price and the change out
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
  const left = change ? { commitment: String(change.commitment), value: BigInt(change.value).toString() } : undefined;
  keep?.(ticket, left); // before anything is sent: once the payment is in the pool, this is the only receipt
  say("Sending through the relayer");
  let hash: Hex | undefined;
  try {
    ({ hash } = await api<{ hash: Hex }>(cfg, "/relay", { tx: prepared.executeOptions.transactTx }));
  } catch (e) {
    // The relayer can fail after sending (a slow receipt, a dropped connection). The pool knows whether it landed.
    const at = await chainLookup(cfg)(cfg.poolAddress, BigInt(ticket.commitment)).catch(() => 0n);
    if (at === 0n) throw e;
  }
  // Only a refresh of the local balance: the payment stands whether or not it works.
  await guest.session.discoverNotes({ fromBlock: guest.fromBlock }).catch((e: unknown) => console.warn(e));
  return { ticket, hash, change: left };
}

/**
 * Host: withdraw received ticket notes (up to 5, the SDK's input limit) to the host wallet in one transaction.
 * Self-submitted, so the total and the host address become public here (the link to a guest does not).
 */
export async function cashOut(cfg: StackConfig, host: Session, door: DoorList, say: (s: string) => void) {
  say("Scanning for unspent ticket notes");
  await host.session.discoverNotes({ fromBlock: host.fromBlock });
  const account = await host.session.exportAccount();
  const slots = new Map(door.seats.map((s) => [BigInt(s.noteAddressHash), s.seat]));
  const unspent = account.notes.filter((n: any) => slots.has(BigInt(n.noteAddressHash)) && !/spent|exited/i.test(String(n.status)));
  const notes = unspent.slice(0, 5);
  if (!notes.length) throw new Error("Nothing to cash out");
  const total: bigint = notes.reduce((sum: bigint, n: any) => sum + BigInt(n.value), 0n);
  await api(cfg, "/faucet", { address: host.address, amount: 0n }); // gas only
  say("Registering the host's keys (needed to spend, not to receive)");
  await host.session.registerKeystore().catch((e: Error) => { if (!/already/i.test(`${e.name} ${e.message}`)) throw e; });
  await cfg.warm?.([`transact_${notes.length}x1`], say);
  say(`Proving and withdrawing ${notes.length} ticket note(s) in one transaction`);
  const receipt = await host.session.withdraw({ inputCommitments: notes.map((n: any) => n.commitment), amount: toHex(total), tokenId: NATIVE,
    recipientAddress: host.address, processorAddress: host.address, relayAddress: host.address, feeAmount: "0x0" }); // self-submitted: processor = sender
  if (receipt && !receipt.status) throw new Error("The withdrawal transaction reverted: nothing was withdrawn. Check payments, then try again.");
  return { value: total, count: notes.length, left: unspent.length - notes.length,
    paid: paymentsBySeat(door, account.notes), // the scan above also says which seats were paid
    seats: notes.map((n: any) => slots.get(BigInt(n.noteAddressHash))!) };
}

export async function poseidon() {
  const h = (await PoseidonHashService.create()) as any;
  return (inputs: (string | bigint)[]) => h.hash(inputs.map((v) => toHex(BigInt(v))));
}
export const chainLookup = (cfg: StackConfig) => (poolVault: Hex, c: bigint) =>
  publicClient(cfg).readContract({ address: poolVault, abi: COMMITMENTS_ABI, functionName: "commitments", args: [c] }) as Promise<bigint>;
