// Saves the official-pool payment that the "Official pool" tab checks (web/public/official.json), read from BNB Chain
// mainnet. The page fetches it again from a public RPC; this copy is its labelled fallback and the test data.
import { writeFileSync } from "node:fs";
import { fetchTx } from "../web/src/chain.ts";
import { mainnet } from "../web/src/official/chain.ts";
import { OFFICIAL, OFFICIAL_PAYMENT } from "../web/src/official/checks.ts";

if ((await mainnet.getChainId()) !== OFFICIAL.chainId) throw new Error("RPC is not BNB Chain mainnet");
writeFileSync(new URL("../web/public/official.json", import.meta.url), JSON.stringify({
  note: "Recorded copy of a public BNB Chain mainnet transaction in 0xbow's official Privacy Pools v2 pool. Not a Hushstub payment.",
  payment: await fetchTx(mainnet, OFFICIAL_PAYMENT),
}));
process.exit(0);
