# Hushstub: Privacy Pools track (BNB Chain Privacy Hackathon)

**One line:** Pay privately. Your payment receipt is your ticket.

**Links:** [code](https://github.com/chenyiheng162-byte/hushstub) · [app website](https://chenyiheng162-byte.github.io/hushstub/) · [video](https://chenyiheng162-byte.github.io/hushstub/hushstub-demo.mp4). The X post introducing the product is linked from the HackQuest entry.

**Status: test demo.** The contracts are self-deployed on public BSC testnet and the full flow passed there: [private ticket payment](https://testnet.bscscan.com/tx/0xab5b1a6803b6a2aab606539737e7b689b46cface139c59e2fd66fa5c9645a78d), PoolVault `0x8BD8fa5D0E918E493345a6d3E7E3C685A752F7Ed`. The app, relayer and mock ASP run on your own machine; the [published page](https://chenyiheng162-byte.github.io/hushstub/) replays a real round with no wallet: it verifies the proofs and rebuilds the pool tree in the browser, and checks the [ticket bought in the video](https://testnet.bscscan.com/tx/0x493831fa786258a4abae83273dff785c71f0d08813074a63187a86cfd7dc6fa5) against public BSC testnet.

**Why a self-deployed copy:** Privacy Pools v2 has an [official deployment on BNB Chain mainnet](https://docs.privacypools.com/deployments/bnb), but its docs list none for BSC testnet. We tested on BSC testnet with our own copy and 0xbow's mock ASP, which approves everything. This demo therefore has no real anonymity set, and Hushstub has not been run on the official mainnet pool.

**User problem:** a paid meetup that takes a plain transfer hands the organiser every buyer's wallet and publishes its revenue and paying wallets. Hushstub takes the payment through Privacy Pools v2; the door gets a yes or no for the seat, not the buyer's wallet. That holds against an organiser who does not also run the ASP: the ASP can link a ticket to its deposit, and in this demo it is a mock run on the same machine.

**What stays private:** the payment transaction carries no buyer address, organiser address or amount. Deposits, cash-outs and timing are public (full list in the README).

## Against the judging criteria

| Criterion | What Hushstub does |
|---|---|
| Real-world usefulness (30%) | Paid meetups and workshops: a direct transfer shows the organiser the buyer's wallet and publishes the guest list and revenue. Hushstub keeps buyer, amount and organiser off the payment transaction and still gives a door check (deposits and cash-outs stay public). It covers the whole job: issue seats, sell, admit one person per seat (per door device: the used list is not shared), reconcile, cash out. |
| Privacy Pools v2 features (25%) | Payment requests (one per seat, recipient unregistered and gasless), Keystore registration, deposit with ASP screening, private transfer through a relayer as processor, note discovery by request tag, receipt-style commitment verification, request expiry, multi-note withdrawal. |
| User experience (20%) | A judge needs no wallet, not even to buy: **Sell yourself a ticket** starts a private copy of our testnet pool in the browser tab, where the visitor issues seats, pays with real proofs checked by the real contract code, is admitted, tries fakes and cashes out. Nothing goes to a public chain. The page also walks a real testnet round step by step, with explorer links and in-browser checks, then lets them try to cheat. The app has three tabs: Host, Guest, Door. Invite in, QR ticket out, scanned at the door from an image or camera, one-word verdict ADMIT / REJECT with each check listed. The door needs no wallet and no gas. |
| Privacy design (15%) | Per-seat private invites, never a public fixed-price request; door list kept off chain; the pool address is taken from the host's list, never from the ticket; relayer only forwards `PoolVault.transact`; a plain list of what is still visible (README). |
| Technical execution (10%) | Official SDK 1.1.0 and unmodified upstream contracts; no new circuits or cryptography; unit tests for forgeries and an end-to-end script on the fork that also checks the chain data for leaks. |

## What was actually run (2026-12-23 to 24)

- `npm run typecheck`, 40 tests (18 on the replay, against saved testnet transactions; 7 on the official pool, against a saved mainnet transaction) and `npm run build`: passed. (The suite has 47 tests as of 26 December.)
- `scripts/replay-check.ts`: the built page in headless Chrome, all replay steps passed against public RPCs; with the RPCs blocked, or accepting requests and never answering, it fell back to the saved copy and marked chain reads "not checked".
- `scripts/official-check.ts`: the "Official pool" tab in headless Chrome against BNB Chain mainnet, all 12 checks passed; with the RPCs blocked or silent it marked the 9 chain reads "not checked". Read-only.
- `npm run tab`: the practice chain, a whole round in Node and then in headless Chrome at 390 and 1280 px: issue, top up, pay, admit, three fakes and a second scan rejected, cash out. The only calls to the public testnet were reads. With the RPCs blocked the page says so and can be tried again.
- `REHEARSE=1 npm run e2e`: all checks passed. A signed deployment with a throwaway key onto a local fork of BSC testnet (chain 97), private pay through the relayer, leak checks on 49 transactions, three forgeries and a second scan rejected, the same seat paid twice turned away, two ticket notes cashed out in one withdrawal.
- `npm run record`: the whole Host, Guest, Door flow in headless Chrome on the production build, including reading the ticket from a QR image, the live testnet read on the built static page, plus the static sample mode (re-recorded 24 December).
- `scripts/setup.sh` from a clean clone: passed, followed by the typecheck, tests, build, rehearsal and recording above.
- Public BSC testnet (24 December): `npm run deploy`, then `npm run e2e` with small amounts: all checks passed. Two earlier runs stopped at a later step because the test wallet ran out of tBNB.
- `REHEARSE=1 npm run record`: the public-testnet version of the recording, filmed end to end on a local fork, including the published page checking the ticket bought in the same run.
- Not run: camera scanning on a real camera.

## Demo video

`demo/hushstub-demo.mp4`: silent, English captions, a real recording (90 s). The whole host, guest and door flow, including the [private payment](https://testnet.bscscan.com/tx/0x493831fa786258a4abae83273dff785c71f0d08813074a63187a86cfd7dc6fa5) and the cash-out, runs on public BSC testnet; the last part is the published page checking that same ticket through a public RPC, live. Waits for proofs and transactions are sped up 10x and marked on screen.

## Honest limits

- Testnet or local fork only, self-deployed unofficial contracts, mock ASP that approves everything, demo relayer and faucet.
- A demo pool gives no real anonymity. Tickets are bearer items. The used-ticket list is per browser.
- The static page cannot issue or pay on a public chain: its practice chain is private to the tab, with a mock ASP and relayer in the same tab. The video predates the replay tab and the practice chain.
- Upstream contracts are BUSL-1.1: non-production use only.
- Built with AI assistance.

## SDK feedback found while building

- `DEFAULT_CIRCUIT_MANIFEST` in 1.1.0 has SHA-256 values without `0x`, and the builder config schema rejects them; the app adds the prefix.
- The builder does not pass `deploymentBlock` down as the RPC log-scan floor, so note discovery started at block 0; the app supplies its own `ViemRPCInteractor` with `minFromBlock`.
- Preparing even a self-submitted withdrawal requires a relayer quote, and a plain `WithdrawParams` call without `processorAddress` reverted with `PoolVault_InvalidProcessor` when a relayer was configured.
- `POOL_VAULT_TRANSACT_ABI` appears in the type exports but is not exported at runtime.
- There is no official BSC testnet deployment (the official BNB Chain one is mainnet), so a self-deployment was needed.
