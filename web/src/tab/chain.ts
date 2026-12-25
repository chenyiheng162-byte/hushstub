// A private copy of BSC testnet inside this browser tab: a JavaScript EVM (ethereumjs) running the real contract
// code, one transaction per block, answering the JSON-RPC calls that viem and the Privacy Pools SDK make.
// Nothing here reaches a public chain, and closing the tab forgets it.
import { createCustomCommon, Hardfork, Mainnet } from "@ethereumjs/common";
import { createEVM, type EVM } from "@ethereumjs/evm";
import { Account, Address, bytesToHex, createAddressFromString, hexToBytes } from "@ethereumjs/util";
import { concat, keccak256, numberToHex, parseTransaction, recoverTransactionAddress, toHex } from "viem";
import type { Hex } from "../ticket.ts";
import { ForkState, type Rpc, type Snapshot } from "./state.ts";

interface Message { from?: string; to?: string; data?: Hex; input?: Hex; value?: string | bigint }
interface TabLog { address: string; topics: Hex[]; data: Hex; blockNumber: number; transactionHash: Hex; transactionIndex: number; logIndex: number }
const GAS = 60_000_000n, GAS_PRICE = 100_000_000n;
const ZERO = `0x${"0".repeat(40)}`, ZERO32 = `0x${"0".repeat(64)}` as Hex, BLOOM = `0x${"0".repeat(512)}`;
const blockHash = (n: number) => keccak256(toHex(`tab block ${n}`));

/** What a node sends back for a call that reverted. viem decodes `data`. */
export class Reverted extends Error {
  readonly code = 3;
  constructor(readonly data: Hex, reason: string) { super(`execution reverted${reason === "revert" ? "" : `: ${reason}`}`); }
}

export class TabChain {
  readonly txs = new Map<string, any>();
  readonly receipts = new Map<string, any>();
  private readonly blocks = new Map<number, { timestamp: number; tx: Hex }>();
  private readonly logs: TabLog[];
  private readonly nonces = new Map<string, number>();
  private head: number;
  private time: number;
  private queue: Promise<unknown> = Promise.resolve();
  private constructor(private readonly evm: EVM, readonly state: ForkState, readonly first: Snapshot) {
    this.head = first.block;
    this.time = first.timestamp;
    this.logs = first.logs.map((l) => ({ ...l, transactionIndex: 0 }));
  }

  static async open(rpc: Rpc, first: Snapshot) {
    const state = new ForkState(rpc, first);
    const common = createCustomCommon({ chainId: 97, name: "bsc-testnet-tab" }, Mainnet, { hardfork: Hardfork.Prague });
    return new TabChain(await createEVM({ common, stateManager: state }), state, first);
  }
  get height() { return this.head; }

  /** The EVM is one machine: calls that arrive together run one after the other. */
  private alone<T>(job: () => Promise<T>): Promise<T> {
    const run = this.queue.then(job, job);
    this.queue = run.catch(() => {});
    return run;
  }
  private async execute(m: Message, number: number, timestamp: number) {
    const caller = createAddressFromString(m.from ?? ZERO);
    const res = await this.evm.runCall({
      caller, origin: caller, to: m.to ? createAddressFromString(m.to) : undefined, data: hexToBytes(m.data ?? m.input ?? "0x"),
      value: BigInt(m.value ?? 0), gasLimit: GAS, gasPrice: GAS_PRICE,
      block: { header: { number: BigInt(number), timestamp: BigInt(timestamp), coinbase: new Address(new Uint8Array(20)), difficulty: 0n,
        prevRandao: new Uint8Array(32), gasLimit: GAS, baseFeePerGas: 0n, getBlobGasPrice: () => 1n } } as never,
    });
    await this.evm.journal.cleanup();
    this.evm.transientStorage.clear();
    return { ...res.execResult, returned: bytesToHex(res.execResult.returnValue) as Hex };
  }
  /** Run without keeping the result. */
  private simulate(m: Message) {
    return this.alone(async () => {
      await this.evm.journal.checkpoint();
      try {
        const r = await this.execute(m, this.head + 1, this.now());
        if (r.exceptionError) throw new Reverted(r.returned, r.exceptionError.error);
        return r;
      } finally { await this.evm.journal.revert(); }
    });
  }
  private now() { return Math.max(this.time + 1, Math.floor(Date.now() / 1000)); }

  /** Mine one transaction. `m.from` is taken as given: signatures are checked where a signed transaction comes in. */
  send(m: Message, hash?: Hex): Promise<Hex> {
    return this.alone(async () => {
      const from = (m.from ?? ZERO).toLowerCase(), nonce = this.nonces.get(from) ?? 0;
      const input = m.data ?? m.input ?? "0x", number = this.head + 1, timestamp = this.now();
      const id = hash ?? keccak256(concat([from as Hex, toHex(nonce, { size: 32 }), input, toHex(number)]));
      const r = await this.execute(m, number, timestamp);
      const ok = !r.exceptionError;
      this.head = number;
      this.time = timestamp;
      this.nonces.set(from, nonce + 1);
      this.blocks.set(number, { timestamp, tx: id });
      const logs = ok ? (r.logs ?? []).map(([a, topics, data], logIndex) => ({ address: bytesToHex(a), topics: topics.map((t) => bytesToHex(t) as Hex),
        data: bytesToHex(data) as Hex, blockNumber: number, transactionHash: id, transactionIndex: 0, logIndex })) : [];
      this.logs.push(...logs);
      const place = { blockHash: blockHash(number), blockNumber: toHex(number), transactionIndex: "0x0", from, to: m.to ?? null };
      this.txs.set(id, { ...place, hash: id, nonce: toHex(nonce), value: toHex(BigInt(m.value ?? 0)), input, gas: toHex(GAS), gasPrice: toHex(GAS_PRICE),
        type: "0x0", chainId: "0x61", v: "0x0", r: ZERO32, s: ZERO32 });
      this.receipts.set(id, { ...place, transactionHash: id, status: ok ? "0x1" : "0x0", gasUsed: toHex(r.executionGasUsed), cumulativeGasUsed: toHex(r.executionGasUsed),
        effectiveGasPrice: toHex(GAS_PRICE), contractAddress: null, logsBloom: BLOOM, type: "0x0", logs: logs.map((l) => this.wire(l)) });
      return id;
    });
  }
  /** Test money from nowhere, which only works because this chain is private. */
  give(address: string, wei: bigint) {
    return this.alone(async () => {
      const a = createAddressFromString(address), account = (await this.state.getAccount(a)) ?? new Account();
      account.balance = wei;
      await this.state.putAccount(a, account);
    });
  }

  private wire(l: TabLog) {
    return { ...l, blockNumber: toHex(l.blockNumber), logIndex: toHex(l.logIndex), transactionIndex: toHex(l.transactionIndex), blockHash: blockHash(l.blockNumber), removed: false };
  }
  private at(tag: unknown): number {
    if (tag === "earliest") return 0;
    return typeof tag === "string" && tag.startsWith("0x") ? Number(BigInt(tag)) : this.head;
  }
  private getLogs(f: { address?: string | string[]; topics?: (null | Hex | Hex[])[]; fromBlock?: string; toBlock?: string }) {
    const from = this.at(f.fromBlock), to = this.at(f.toBlock);
    const addresses = f.address && [f.address].flat().map((a) => a.toLowerCase());
    return this.logs.filter((l) => l.blockNumber >= from && l.blockNumber <= to && (!addresses || addresses.includes(l.address))
      && (f.topics ?? []).every((t, i) => t === null || (l.topics[i] !== undefined && [t].flat().some((x) => x.toLowerCase() === l.topics[i]))))
      .map((l) => this.wire(l));
  }
  private block(n: number) {
    if (n > this.head) return null;
    const b = this.blocks.get(n);
    return { number: toHex(n), hash: blockHash(n), parentHash: blockHash(n - 1), timestamp: toHex(b?.timestamp ?? this.first.timestamp),
      transactions: b ? [b.tx] : [], baseFeePerGas: "0x0", gasLimit: toHex(GAS), gasUsed: "0x0", difficulty: "0x0", totalDifficulty: "0x0", size: "0x0", nonce: "0x0000000000000000",
      extraData: "0x", logsBloom: BLOOM, miner: ZERO, mixHash: ZERO32, sha3Uncles: ZERO32, stateRoot: ZERO32, receiptsRoot: ZERO32, transactionsRoot: ZERO32, uncles: [] };
  }

  async request(method: string, params: any[] = []): Promise<unknown> {
    const p = params[0];
    switch (method) {
      case "eth_chainId": return "0x61";
      case "net_version": return "97";
      case "eth_blockNumber": return toHex(this.head);
      case "eth_gasPrice": return toHex(GAS_PRICE);
      case "eth_maxPriorityFeePerGas": return "0x0";
      case "eth_getTransactionCount": return toHex(this.nonces.get(String(p).toLowerCase()) ?? 0);
      case "eth_getBalance": return this.alone(async () => toHex((await this.state.getAccount(createAddressFromString(p)))?.balance ?? 0n));
      case "eth_getCode": return this.alone(async () => bytesToHex(await this.state.getCode(createAddressFromString(p))));
      case "eth_getStorageAt": return this.alone(async () => bytesToHex(await this.state.getStorage(createAddressFromString(p), hexToBytes(numberToHex(BigInt(params[1]), { size: 32 })))));
      case "eth_call": return (await this.simulate(p)).returned;
      // Execution gas plus the base cost and calldata at the highest rate, and a fifth on top.
      case "eth_estimateGas": return toHex(((await this.simulate(p)).executionGasUsed + 21_000n + 16n * BigInt(((p.data ?? p.input ?? "0x").length - 2) / 2)) * 12n / 10n);
      case "eth_getBlockByNumber": return this.block(this.at(p));
      case "eth_getLogs": return this.getLogs(p);
      case "eth_getTransactionByHash": return this.txs.get(p) ?? null;
      case "eth_getTransactionReceipt": return this.receipts.get(p) ?? null;
      case "eth_sendRawTransaction": {
        const tx = parseTransaction(p), from = (await recoverTransactionAddress({ serializedTransaction: p })).toLowerCase();
        if (tx.chainId !== 97) throw new Error("wrong chain");
        if ((tx.nonce ?? 0) !== (this.nonces.get(from) ?? 0)) throw new Error("nonce does not match");
        return this.send({ from, to: tx.to ?? undefined, data: tx.data, value: tx.value }, keccak256(p));
      }
      default: throw Object.assign(new Error(`the tab chain does not answer ${method}`), { code: -32601 });
    }
  }
}
