// EVM state that starts as a copy of public BSC testnet: whatever the tab has not written is read from a public RPC.
import { SimpleStateManager } from "@ethereumjs/statemanager";
import { Account, bytesToHex, hexToBytes, type Address } from "@ethereumjs/util";
import { keccak256 } from "viem";
import type { Hex } from "../ticket.ts";

export type Rpc = (method: string, params: unknown[]) => Promise<any>;
/** The four contracts of our deployment as they were at `block`. Contract code is not in here: it comes from the RPC. */
export interface Snapshot {
  note: string; block: number; timestamp: number; operator: Hex;
  code: Record<string, Hex>;                     // address -> keccak256 of its code
  slots: Record<string, Record<string, string>>; // address -> slot -> value
  logs: { address: Hex; topics: Hex[]; data: Hex; blockNumber: number; transactionHash: Hex; logIndex: number }[];
}
const word = (hex: string) => `0x${hex.slice(2).padStart(64, "0")}` as Hex;

export class ForkState extends SimpleStateManager {
  private readonly rpc: Rpc;
  private readonly code = new Map<string, Promise<Hex>>();
  private readonly slots = new Map<string, Promise<Hex>>();
  private readonly accounts = new Map<string, Promise<Account>>();
  /** Every storage slot that was read from outside, for scripts/tab-snapshot.ts. */
  readonly seen: Record<string, Record<string, string>> = {};

  constructor(rpc: Rpc, private readonly snapshot?: Snapshot) {
    super();
    this.rpc = rpc;
    for (const [address, slots] of Object.entries(snapshot?.slots ?? {}))
      for (const [slot, value] of Object.entries(slots)) this.slots.set(`${address}_${word(slot)}`, Promise.resolve(word(value)));
  }

  private remember<T>(cache: Map<string, Promise<T>>, key: string, load: () => Promise<T>): Promise<T> {
    let v = cache.get(key);
    if (!v) {
      cache.set(key, (v = load()));
      v.catch(() => cache.delete(key)); // a failed read may be tried again
    }
    return v;
  }
  private remoteCode(address: string): Promise<Hex> {
    return this.remember(this.code, address, async () => {
      const code = ((await this.rpc("eth_getCode", [address, "latest"])) ?? "0x") as Hex;
      const want = this.snapshot?.code[address];
      if (want && keccak256(code) !== want) throw new Error(`The public RPC returned other code than expected for ${address}`);
      return code;
    });
  }
  /** Fetch the code of everything the round touches at once, instead of one contract at a time. */
  async warm(): Promise<number> {
    const all = await Promise.all(Object.keys(this.snapshot?.code ?? {}).map((a) => this.remoteCode(a)));
    return all.reduce((n, c) => n + (c.length - 2) / 2, 0);
  }

  override async getAccount(address: Address) {
    const key = address.toString();
    if (this.topAccountStack().has(key as Hex)) return super.getAccount(address);
    const account = await this.remember(this.accounts, key, async () => {
      const code = await this.remoteCode(key);
      // Users in the tab are new addresses, so a balance is only looked up for contracts (the pool pays the cash-out).
      const balance = code === "0x" ? 0n : BigInt(await this.rpc("eth_getBalance", [key, "latest"]));
      return new Account(code === "0x" ? 0n : 1n, balance, undefined, code === "0x" ? undefined : hexToBytes(keccak256(code)));
    });
    return new Account(account.nonce, account.balance, account.storageRoot, account.codeHash);
  }
  override async getCode(address: Address) {
    const key = address.toString();
    return this.topCodeStack().has(key as Hex) ? super.getCode(address) : hexToBytes(await this.remoteCode(key));
  }
  override async getCodeSize(address: Address) { return (await this.getCode(address)).length; }
  override async getStorage(address: Address, slot: Uint8Array) {
    const account = address.toString(), key = `${account}_${bytesToHex(slot)}`;
    if (this.topStorageStack().has(key as Hex)) return super.getStorage(address, slot);
    const value = await this.remember(this.slots, key, async () => {
      const v = word((await this.rpc("eth_getStorageAt", [account, bytesToHex(slot), "latest"])) ?? "0x");
      (this.seen[account] ??= {})[`0x${BigInt(bytesToHex(slot)).toString(16)}`] = `0x${BigInt(v).toString(16)}`;
      return v;
    });
    return hexToBytes(value);
  }
}
