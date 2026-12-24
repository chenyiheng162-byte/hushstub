# Doorstub: Privacy Pools track (BNB Chain Privacy Hackathon)

**One line:** Pay privately. Your payment receipt is your ticket.

**Status: test demo on a local fork of BSC testnet. No public-network deployment yet** (see "Open items").

## Against the judging criteria

| Criterion | What Doorstub does |
|---|---|
| Real-world usefulness (30%) | Paid meetups and workshops: a direct transfer shows the organiser the buyer's wallet and publishes the guest list and revenue. Doorstub keeps buyer, amount and organiser off the payment transaction and still gives a door check (deposits and cash-outs stay public). It covers the whole job: issue seats, sell, admit one person per seat, reconcile, cash out. |
| Privacy Pools v2 features (25%) | Payment requests (one per seat, recipient unregistered and gasless), Keystore registration, deposit with ASP screening, private transfer through a relayer as processor, note discovery by request tag, receipt-style commitment verification, request expiry, multi-note withdrawal. |
| User experience (20%) | Three tabs: Host, Guest, Door. Invite in, QR ticket out, scanned at the door from an image or camera, one-word verdict ADMIT / REJECT with each check listed. The door needs no wallet and no gas. |
| Privacy design (15%) | Per-seat private invites, never a public fixed-price request; door list kept off chain; the pool address is taken from the host's list, never from the ticket; relayer only forwards `PoolVault.transact`; a plain list of what is still visible (README). |
| Technical implementation (10%) | Official SDK 1.1.0 and unmodified upstream contracts; no new circuits or cryptography; unit tests for forgeries and an end-to-end script on the fork that also checks the chain data for leaks. |

## What was actually run (2026-12-23 to 24)

- `npm run typecheck`, 15 unit tests and `npm run build`: passed.
- `REHEARSE=1 npm run e2e`: all checks passed. A signed deployment with a throwaway key onto a local fork of BSC testnet (chain 97), private pay through the relayer, leak checks on 47 transactions, three forgeries and a second scan rejected, the same seat paid twice turned away, two ticket notes cashed out in one withdrawal.
- `npm run record`: the whole Host, Guest, Door flow in headless Chrome on the production build, including reading the ticket from a QR image, plus the static sample mode.
- Not run: `npm run deploy` against the public chain (and the command itself, only the deployment function it calls), camera scanning on a real camera, and the final compile step of `scripts/setup.sh` from a clean clone.

## Demo video

`demo/doorstub-demo.mp4`: silent, English captions, a real recording of the app against the local stack (43 s); waits for proofs and transactions are sped up 10x and marked on screen.

## Honest limits

- Local fork, self-deployed unofficial contracts, mock ASP that approves everything, demo relayer and faucet.
- A demo pool gives no real anonymity. Tickets are bearer items. The used-ticket list is per browser.
- Static hosting shows sample mode only (door check against recorded chain data).
- Upstream contracts are BUSL-1.1: non-production use only.
- Built with AI assistance.

## SDK feedback found while building

- `DEFAULT_CIRCUIT_MANIFEST` in 1.1.0 has SHA-256 values without `0x`, and the builder config schema rejects them; the app adds the prefix.
- The builder does not pass `deploymentBlock` down as the RPC log-scan floor, so note discovery started at block 0; the app supplies its own `ViemRPCInteractor` with `minFromBlock`.
- Preparing even a self-submitted withdrawal requires a relayer quote, and a plain `WithdrawParams` call without `processorAddress` reverted with `PoolVault_InvalidProcessor` when a relayer was configured.
- `POOL_VAULT_TRANSACT_ABI` appears in the type exports but is not exported at runtime.
- There is no official BSC testnet deployment, so a self-deployment was needed.

## X post draft (not posted)

> Screenshots can be faked, and a direct transfer shows your whole wallet. Doorstub sells event tickets with Privacy Pools v2: pay privately, and your payment receipt is your ticket. Test demo on a BSC testnet fork. AI-assisted build. #BNBChain #PrivacyPools

## Open items for the submitter

1. The event asks for a self-deployed **contract address**. That needs tBNB (the faucet has a captcha): follow "Public BSC testnet" in the README (`keygen`, fund, `send`, then the e2e run prints a payment transaction). A hosted public demo would also need the relayer and mock ASP hosted. Not done.
2. Whether judges accept a self-deployment (or a fork demo) is not stated in the rules.
3. Public repository, web app URL, X post and video upload.
4. Whether claiming the prize needs identity checks is not stated by the organisers.
