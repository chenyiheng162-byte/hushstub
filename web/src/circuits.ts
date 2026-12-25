// Where the circuit files live. The SDK checks every file against its own pinned hashes, so the host is not trusted.
// The .wasm and .zkey files are in Git LFS ("media" host); the verification keys are ordinary files.
import { DEFAULT_CIRCUIT_MANIFEST } from "@0xbow/privacy-pools-v2-sdk";

const PINNED = "0xbow-io/privacy-pools-v2-monorepo";
const COMMIT = "61fac03acd1fc306164ddc234f7fac4147d04493/packages/circuits/build";
const manifest = DEFAULT_CIRCUIT_MANIFEST as Record<string, Record<string, string>>;

export function circuitUrl(cid: string): string | undefined {
  for (const [name, c] of Object.entries(manifest)) {
    const path = c.wasm === cid ? `${name}/${name}_js/${name}.wasm` : c.provingKey === cid ? `${name}/groth16_pkey.zkey`
      : c.verificationKey === cid ? `${name}/groth16_vkey.json` : undefined;
    if (path) return path.endsWith(".json") ? `https://raw.githubusercontent.com/${PINNED}/${COMMIT}/${path}`
      : `https://media.githubusercontent.com/media/${PINNED}/${COMMIT}/${path}`;
  }
  return undefined;
}
/** The three files the SDK asks for to prove one circuit. */
export const circuitCids = (name: string): string[] => ["wasm", "provingKey", "verificationKey"].map((kind) => manifest[name][kind]);
/** Every place a browser may get a file from, in order: next to the page when published there, 0xbow's repository, an IPFS gateway. */
export const circuitSources = (cid: string): string[] => {
  const upstream = circuitUrl(cid);
  return upstream ? [`./circuits/${cid}`, upstream, `https://gateway.pinata.cloud/ipfs/${cid}`] : [];
};
