# Doorstub: Privacy Pools track (BNB Chain Privacy Hackathon)

**One line:** Pay privately. Your payment receipt is your ticket.

**Status: test demo on a local fork of BSC testnet. No public-network deployment yet** (see "Open items").

## Against the judging criteria

| Criterion | What Doorstub does |
|---|---|
| Real-world usefulness (30%) | Paid meetups and workshops: a direct transfer shows the organiser the buyer's wallet and publishes the guest list and revenue. Doorstub keeps buyer, amount and organiser off the payment transaction and still gives a door check. It covers the whole job: issue seats, sell, admit, reconcile, cash out. |
| Privacy Pools v2 features (25%) | Payment requests (one per seat, recipient unregistered and gasless), Keystore registration, deposit with ASP screening, private transfer through a relayer as processor, note discovery by request tag, receipt-style commitment verification, withdrawal. |
| User experience (20%) | Three tabs: Host, Guest, Door. Invite in, QR/JSON ticket out, one-word verdict ADMIT / REJECT with each check listed. The door needs no wallet and no gas. |
| Privacy design (15%) | Per-seat private invites, never a public fixed-price request; door list kept off chain; the pool address is taken from the host's list, never from the ticket; relayer only forwards `PoolVault.transact`; a plain list of what is still visible (README). |
| Technical implementation (10%) | Official SDK 1.1.0 and unmodified upstream contracts; no new circuits or cryptography; unit tests for forgeries and an end-to-end script on the fork that also checks the chain data for leaks. |

## What was actually run (2026-12-23)

- Contracts compiled with Foundry 1.7.1 and deployed by script to a local fork of BSC testnet (chain 97).
- `npm run e2e`: all checks passed (private pay through the relayer, leak checks on 46 transactions, genuine ticket admitted, three forgeries and a second scan rejected, host cash out).
- The full Host, Guest, Door flow in headless Chrome, with proofs built in the browser. This ran the UI from the Vite dev server; so did the static sample mode check.
- 10 unit tests for ticket verification passed.
- `scripts/setup.sh` from a clean clone: the fetch and install steps ran; **its final compile step was not run from the clean clone**.
- **Not re-run: the production build (`npm run build`) of the final code.** An earlier revision built; run it and click through once before publishing `web/dist`.

## Demo video

`demo/doorstub-demo.mp4`: silent, English captions, a real recording of the app against the local stack (64 s); waits for proofs and transactions are sped up 10x and marked on screen.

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

1. The event asks for a self-deployed **contract address**. That needs tBNB (faucet has a captcha): create a throwaway deployer key, fund it, run `forge script script/DeployDoorstub.s.sol --sig "runDoorstub()" --rpc-url <chain 97> --broadcast`. The app's stack currently targets the local fork and would need the relayer and mock ASP hosted for a public demo. Not done.
2. Whether judges accept a self-deployment (or a fork demo) is not stated in the rules.
3. Public repository, web app URL, X post and video upload.
4. Whether claiming the prize needs identity checks is not stated by the organisers.
