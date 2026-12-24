# Doorstub

**Pay privately. Your payment receipt is your ticket.**

Ticketing for paid meetups and workshops on Privacy Pools v2. The chain does not show who bought a seat or for how much; the door still verifies the ticket in seconds, read-only.

> **Test demo.** It runs on a local fork of BSC testnet (chain 97) with a self-deployed, unofficial copy of Privacy Pools v2 and 0xbow's **mock ASP** (it approves everything). No real funds. Nothing is deployed on a public network. AI-assisted build.

## Run it

Needs Node 22+, git and curl (developed on macOS arm64, Node 26).

```sh
./scripts/setup.sh   # once: fetches 0xbow's contracts and compiles them (several minutes)
npm run build
npm run stack        # anvil fork + deploy + mock ASP + relayer on http://127.0.0.1:8788
```

Open the page, then: **Host** issues seats and copies an invite; **Guest** pastes it, tops up, pays; **Door** pastes the ticket.

```sh
npm test             # ticket verification unit tests (no network, no setup.sh needed)
npm run e2e          # full flow on the fork: pay, verify, forgeries, double scan, cash out
npm run record       # re-record the demo video (needs Google Chrome and macOS arm64, or set FFMPEG/CHROME)
```

## How it uses Privacy Pools v2 (`@0xbow/privacy-pools-v2-sdk@1.1.0`)

| Step | SDK / contract |
|---|---|
| Host issues one request per seat | `generatePaymentRequest({ slots: 1 })`: receiving needs no registration and no gas |
| Guest joins and deposits | `registerKeystore`, `prepareDeposit`, `executeDeposit` |
| Guest pays privately | `prepareFulfillPaymentRequest` with `processorAddress` set to the relayer |
| Relayer submits | `PoolVault.transact` (the demo relayer forwards only this call) |
| Door verifies | receipt checks: recompute the commitment, read `PoolVault.commitments` |
| Host reconciles and cashes out | `discoverNotes`, then `registerKeystore` and `withdraw` |

The door checks, in order: pool and chain come from the host's list (never from the ticket); the seat slot was issued; price and token match; the fields hash to the commitment; the commitment is on chain; not scanned before.

## Privacy: what is and is not hidden

Hidden from a public observer: the guest's address in the payment, the host's address, the amount of the payment, and which deposit paid. `npm run e2e` checks that neither address nor the amount appears in the payment calldata and that the ticket's lineage label appears in no calldata or log.

Not hidden:

- **Deposits are public**: address and amount. Top up a round amount larger than the price, and do it well before paying, so timing does not give you away.
- **The relayer** sees your network address and the transaction it forwards.
- **The ASP** (screening provider) can link a note's label to its deposit. Here it is a mock you run yourself.
- **The host** learns the note's label and value, not your address (unless the ASP tells them).
- **Cash out is public**: the host's address and withdrawn amount show on chain.
- **The anonymity set of a demo pool is essentially you.** This demonstrates the mechanism, not real-world privacy.

Invites and the door list are private data. Never publish payment requests with a fixed price: anyone holding a slot hash can tell which payment filled it once they also know the label.

## Limits

- A ticket is a bearer item. It does not prove identity; a copy works for whoever scans first, and several doors must share one used-list (this build keeps it per browser).
- A receipt proves the payment happened, not that the funds are still unspent.
- The host's browser storage holds the secrets needed to spend received notes. Use "Download backup" (the file is sensitive).
- In-app keys live in `localStorage`. Test use only.
- The local stack downloads circuit files from 0xbow's repository on first use, caches them in `stack/.run/`, and serves them to the SDK, which checks them against its pinned hashes.
- A static deployment of `web/dist` has no chain: it opens in **sample mode**, where the door check runs in the browser but chain lookups replay a table recorded from a local fork run.
- To go on a public testnet you need tBNB and a deployer key of your own; `contracts/DeployDoorstub.s.sol` is the deploy script. This has not been done.

## Layout

`web/src/ticket.ts` verification (pure) · `web/src/pool.ts` SDK calls · `web/src/main.ts` UI · `stack/stack.ts` local chain, relayer, faucet · `test/` · `scripts/`

## Licences

This repository: MIT, except `contracts/DeployDoorstub.s.sol` (BUSL-1.1). Upstream, fetched by `setup.sh` and not redistributed: Privacy Pools v2 contracts (BUSL-1.1; non-production use only here), circuits (GPL-3.0), SDK and mock ASP (MIT).
