# Hushstub

**Pay privately. Your payment receipt is your ticket.**

[Live page](https://chenyiheng162-byte.github.io/hushstub/) · [Demo video](https://chenyiheng162-byte.github.io/hushstub/hushstub-demo.mp4) · [The payment in the video, on BSC testnet](https://testnet.bscscan.com/tx/0x493831fa786258a4abae83273dff785c71f0d08813074a63187a86cfd7dc6fa5)

## The problem

Someone running a paid meetup or workshop wants to be paid on chain and to know at the door who has paid. A plain transfer does that by exposing everyone: the organiser learns each buyer's wallet and can browse its history, and anyone watching the organiser's address can read the revenue and the list of paying wallets. With Hushstub, the payment transaction shows no buyer, organiser or amount, and the door still gets a yes or no for each seat. Deposits and cash-outs stay public, so the organiser's withdrawn total can still be read on chain.

![The door admits a genuine receipt](demo/admit.png)

Ticketing for paid meetups and workshops on Privacy Pools v2. The door verifies the ticket in seconds, read-only.

> **Test demo.** By default it runs on a local fork of BSC testnet (chain 97); the same flow has also run on [public BSC testnet](https://testnet.bscscan.com/tx/0xab5b1a6803b6a2aab606539737e7b689b46cface139c59e2fd66fa5c9645a78d). Both use a self-deployed, unofficial copy of Privacy Pools v2 and 0xbow's **mock ASP** (it approves everything). No real funds. AI-assisted build.

## Try it without a wallet

Open the [live page](https://chenyiheng162-byte.github.io/hushstub/) and press **Walk through the round**. It replays one real round from public BSC testnet: your browser fetches each transaction from a public RPC (and says so when it has to use the saved copy), then

- verifies the Groth16 proofs of the deposit, the private payment, the cash-out and a two-ticket withdrawal, with keys it compares against the pool's on-chain verifier contracts,
- recomputes the context hash that binds each proof to its processor and encrypted notes,
- rebuilds the pool's state tree from its leaves and compares the root with the one the pool logged,
- checks the ticket the way the door does, and lets you try four ways to cheat.

### Sell and buy a ticket yourself, still without a wallet

Press **Sell yourself a ticket** (or **Start a practice chain in this tab** under Host or Guest). You are then the host, the guest and the door: issue seats, top up, pay privately, get admitted, try three fakes and the same ticket twice, cash out.

- **What runs:** a JavaScript EVM in your tab ([ethereumjs](https://github.com/ethereumjs/ethereumjs-monorepo)) with the code of our BSC testnet contracts, fetched from a public RPC and compared with pinned hashes. The unmodified SDK makes the proofs in your browser and those contracts check them: a payment sent twice, or one whose proof was made for something else, reverts there as it would on BSC testnet.
- **What is simulated:** the chain itself is private to the tab and has one block per transaction. The mock ASP, relayer and faucet run in the same tab, and test money comes from nowhere. Nothing is sent to a public chain, no transaction exists on BscScan, and reloading the page forgets everything.
- **Cost:** about 25 MB of circuit files for a first ticket, about 20 to 30 MB more to cash out. In headless tests on a heavily loaded laptop a ticket was paid between 16 seconds and a little over 2 minutes after starting; most of that is proving and downloading.

`npm run build && npm run tab` runs the round in Node and then in headless Chrome at phone and desktop width. `web/public/tab.json` (event logs, storage slots and code hashes at one block) is written by `scripts/tab-snapshot.ts`.

**What the replay is not.** It signs and sends nothing. The transactions come from our own scripted run (24 December 2026) on a self-deployed, unofficial copy of v2. The mock ASP approves every deposit, and one key of ours is its signer, the relayer and the faucet, so the run shows the mechanism, not privacy from us. The list of tree leaves and the verification keys (from 0xbow's circuits) ship with the page; the leaves are checked against the root the pool logged, the keys against the bytecode of the verifiers the pool uses. Buying a ticket on the public testnet needs your own deployment and mock ASP (below).

**Official pool tab.** The page also reads 0xbow's official Privacy Pools v2 deployment on BNB Chain mainnet through public RPCs, checks that its verifier contracts hold the same circuit keys as our demo pool, verifies the proof of a real private transfer there (not ours), and makes the door's lookup against that pool. It only reads. Hushstub has not sold a ticket on the official pool. `scripts/official-check.ts` drives this tab in headless Chrome.

## Run it

Needs Node 22+, git and curl (developed on macOS arm64, Node 26).

```sh
./scripts/setup.sh   # once: fetches 0xbow's contracts and compiles them (several minutes)
npm run build
npm run stack        # anvil fork + deploy + mock ASP + relayer on http://127.0.0.1:8788
```

Open the page, then: **Host** issues seats and copies an invite; **Guest** pastes it, tops up, pays; **Door** takes the ticket as a QR image, a camera scan or pasted text. A door on another device needs the host's **Copy door list**.

```sh
npm ci               # once, if you have not run setup.sh
npm test             # ticket checks, plus every replay step on the saved testnet transactions (no network, no setup.sh needed)
npm run build && npm run door   # the Door page against a stand-in RPC: late answers, double clicks, two tabs (headless Chrome; set CHROME outside macOS)
npm run build && npx tsx scripts/replay-check.ts   # the published page in headless Chrome: live RPC, RPC blocked, RPC that never answers
npm run build && npm run tab   # the practice chain: a whole round in Node, then in the page (network, headless Chrome)
npm run e2e          # full flow on the fork: pay, verify, forgeries, double scan, same seat paid twice, cash out
REHEARSE=1 npm run e2e   # the same through the public-testnet code path (signed deployment), still on a local fork
npm run record       # re-record the demo video (needs Google Chrome and macOS arm64, or set FFMPEG/CHROME)
REHEARSE=1 OUT=/tmp/rehearse npm run record   # film the public-testnet version of the video on a local fork
```

## Public BSC testnet

Why a self-deployed copy: Privacy Pools v2 has an [official deployment on BNB Chain mainnet](https://docs.privacypools.com/deployments/bnb), but its docs list none for BSC testnet. Hushstub has not been run on the official mainnet pool.

Deployed and exercised on 24 December 2026 (addresses in [`deployment.chain97.json`](deployment.chain97.json), PoolVault [`0x8BD8fa5D0E918E493345a6d3E7E3C685A752F7Ed`](https://testnet.bscscan.com/address/0x8BD8fa5D0E918E493345a6d3E7E3C685A752F7Ed)). The whole end-to-end script passed there with small amounts: a [private ticket payment](https://testnet.bscscan.com/tx/0xab5b1a6803b6a2aab606539737e7b689b46cface139c59e2fd66fa5c9645a78d) sent by the relayer, forged and reused tickets rejected, and the host cashing two tickets out in one withdrawal.

The relayer and mock ASP are not hosted, so running it yourself needs your own deployment and some tBNB:

```sh
npm run deploy -- keygen ~/.config/hushstub/deployer.key   # throwaway key, outside the repo; fund the printed address (our deployment plus three test runs used under 0.1 tBNB)
npm run deploy -- send ~/.config/hushstub/deployer.key     # writes deployment.chain97.json
npm run build
DEPLOYMENT=deployment.chain97.json KEY_FILE=~/.config/hushstub/deployer.key npm run stack
DEPLOYMENT=deployment.chain97.json KEY_FILE=~/.config/hushstub/deployer.key PRICE=0.0002 TOP_UP=0.0008 FAUCET_GAS=0.0008 npm run e2e   # small amounts; prints the payment transaction
DEPLOYMENT=deployment.chain97.json KEY_FILE=~/.config/hushstub/deployer.key FAUCET_GAS=0.0004 npm run record   # film the whole flow on the public testnet (about 0.0014 tBNB)
```

The app still runs on your machine (127.0.0.1); that one key is the mock ASP's signer, the relayer and the faucet (at most 0.2 tBNB per top-up).

## How it uses Privacy Pools v2 (`@0xbow/privacy-pools-v2-sdk@1.1.0`)

| Step | SDK / contract |
|---|---|
| Host issues one request per seat | `generatePaymentRequest({ slots: 1 })`: receiving needs no registration and no gas |
| Guest joins and deposits | `registerKeystore`, `prepareDeposit`, `executeDeposit` |
| Guest pays privately | `prepareFulfillPaymentRequest` with `processorAddress` set to the relayer |
| Relayer submits | `PoolVault.transact` (the demo relayer forwards only this call) |
| Door verifies | receipt checks: recompute the commitment, read `PoolVault.commitments` |
| Host reconciles and cashes out | `discoverNotes`, then `registerKeystore` and one `withdraw` for up to 5 ticket notes |

The door checks, in order: pool and chain come from the host's list (never from the ticket); the seat slot was issued; price and token match; the fields hash to the commitment; the commitment is on chain; nobody has been admitted on that seat yet.

## Privacy: what is and is not hidden

Hidden from a public observer: the guest's address in the payment, the host's address, the amount of the payment, and which deposit paid. `npm run e2e` checks that neither address nor the amount appears in the payment calldata and that the ticket's lineage label appears in no calldata or log.

Not hidden:

- **Deposits are public**: address and amount. Top up a round amount larger than the price, and do it well before paying, so timing does not give you away.
- **The relayer** sees your network address and the transaction it forwards.
- **The ASP** (screening provider) can link a note's label to its deposit. Here it is a mock you run yourself, so an organiser who runs this stack can match a ticket to the wallet that deposited for it. Keeping the two apart needs an ASP the organiser does not control.
- **The host** learns the note's label and value, not your address (unless the ASP tells them).
- **Cash out is public**: the host's address and withdrawn amount show on chain.
- **The anonymity set of a demo pool is essentially you.** This demonstrates the mechanism, not real-world privacy.

Invites and the door list are private data. Never publish payment requests with a fixed price: anyone holding a slot hash can tell which payment filled it once they also know the label.

## Limits

- One admission per seat. If an invite is forwarded and paid twice, the second person is turned away although they paid; the host's list shows `PAID x2` and the host has to refund them (there is no refund button).
- Invites expire 7 days after issue (the SDK default, which its session builder does not let us change). The host sees the date and can issue an expired unpaid seat again; door devices then need the new door list.
- A top-up is the next multiple of 0.05 tBNB above the price (0.0005 for test prices under 0.005). The demo keeps one shielded note per browser, so a second top-up does not add to the first.
- Camera scanning has not been tried on a physical camera. The server listens on 127.0.0.1 only, so a phone cannot open the live app.
- The demo relayer charges nothing and its fee quote is a placeholder; the host cashes out directly, not through the relayer.
- A ticket is a bearer item. It does not prove identity; a copy works for whoever scans first, and several doors must share one used-list. This build keeps it per browser, so with two door devices (or two browsers) the same ticket is admitted once on each.
- A receipt proves the payment happened, not that the funds are still unspent.
- The host's browser storage holds the secrets needed to spend received notes. Use "Download backup" (the file is sensitive). There is no restore button: to use a backup, each entry of the file has to be written back into `localStorage` by hand, on the same web address.
- In-app keys live in `localStorage`. Test use only.
- The local stack downloads circuit files from 0xbow's repository on first use, caches them in `stack/.run/`, and serves them to the SDK, which checks them against its pinned hashes.
- A static deployment of `web/dist` cannot create or pay anything on a public chain. It has the practice chain and the replay described above, and until the practice chain is started its door checks the ticket bought in it (the one in the video) through public RPCs. The ticket and door list there are published test data.

## Layout

`web/src/ticket.ts` verification (pure) · `web/src/pool.ts` SDK calls · `web/src/live.ts` public-testnet read for the static page · `web/src/replay/` the walkthrough (`verify.ts`, `steps.ts`, `ui.ts`; `scripts/replay-data.ts` saves the copy) · `web/src/tab/` the practice chain (`state.ts` testnet state, `chain.ts` EVM and JSON-RPC, `backend.ts` relayer, mock ASP, faucet) · `web/src/main.ts` UI · `stack/stack.ts` chain, relayer, faucet · `stack/rehearse.ts` testnet mode on a local fork · `scripts/deploy.ts` public testnet deployment · `test/` · `scripts/`

## Licences

This repository: MIT, except `contracts/DeployHushstub.s.sol` (BUSL-1.1) and two files taken from 0xbow's GPL-3.0 circuits: `web/src/replay/vkeys.json` (verification keys) and `test/fixtures/verifier-code.json` (bytecode of the pool's verifier contracts, read from BSC testnet; source: [privacy-pools-v2-monorepo](https://github.com/0xbow-io/privacy-pools-v2-monorepo), `packages/circuits`). Upstream, fetched by `setup.sh` and not redistributed otherwise: Privacy Pools v2 contracts (BUSL-1.1; non-production use only here), circuits (GPL-3.0), SDK and mock ASP (MIT).

The practice chain uses ethereumjs (MPL-2.0). `scripts/publish-circuits.ts` can put 0xbow's circuit files (GPL-3.0, unmodified, from the commit named in `web/src/circuits.ts`) next to the page.

The built web app (`web/dist`) bundles GPL-3.0 libraries that the SDK depends on (snarkjs, ffjavascript, circomlibjs, fastfile, wasmcurves). If you distribute the build, it is covered by the GPL-3.0; the corresponding source is this repository plus those npm packages at the versions in `package-lock.json`.
