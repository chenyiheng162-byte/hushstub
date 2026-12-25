// Puts the circuits one ticket needs next to the built page (web/dist/circuits), so a visitor does not depend on 0xbow's
// download host. Optional: without them the page downloads from there. GPL-3.0 files, see web/public/NOTICE.txt.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { DEFAULT_CIRCUIT_MANIFEST } from "@0xbow/privacy-pools-v2-sdk";
import { circuitUrl } from "../web/src/circuits.ts";

const dir = new URL("../web/dist/circuits/", import.meta.url), cache = new URL("../stack/.run/circuits/", import.meta.url);
mkdirSync(dir, { recursive: true });
let total = 0;
for (const name of ["deposit", "transact_1x2", "transact_1x1"]) {
  const c = (DEFAULT_CIRCUIT_MANIFEST as Record<string, Record<string, string>>)[name];
  for (const kind of ["wasm", "provingKey", "verificationKey"]) {
    const cid = c[kind], to = new URL(cid, dir);
    if (existsSync(new URL(cid, cache))) copyFileSync(new URL(cid, cache), to);
    else {
      const r = await fetch(circuitUrl(cid)!);
      if (!r.ok) throw new Error(`download failed: ${r.status} ${cid}`);
      writeFileSync(to, Buffer.from(await r.arrayBuffer()));
    }
    const bytes = readFileSync(to);
    if (createHash("sha256").update(bytes).digest("hex") !== c[`${kind}Sha256`].replace(/^0x/, "")) throw new Error(`${name} ${kind}: hash does not match the SDK's`);
    total += bytes.length;
  }
}
console.log(`web/dist/circuits: ${(total / 1e6).toFixed(1)} MB, hashes match the SDK's manifest`);
