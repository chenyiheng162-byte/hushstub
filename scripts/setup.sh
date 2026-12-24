#!/bin/bash
# Fetch 0xbow's v2 contracts (BUSL-1.1, not redistributed here) and mock ASP (MIT) at a pinned commit.
set -euo pipefail
cd "$(dirname "$0")/.."
COMMIT=61fac03acd1fc306164ddc234f7fac4147d04493
REPO=0xbow-io/privacy-pools-v2-monorepo
[ -d upstream/.git ] || git clone --no-checkout "https://github.com/$REPO" upstream
GIT_LFS_SKIP_SMUDGE=1 git -C upstream checkout -q "$COMMIT"
# Verifier contracts are stored in Git LFS; fetch them directly so git-lfs is not required.
for f in upstream/packages/circuits/build/*/groth16_verifier.sol; do
  rel=${f#upstream/}
  curl -fsSL "https://media.githubusercontent.com/media/$REPO/$COMMIT/$rel" -o "$f"
done
npm ci --no-audit --no-fund
npm rebuild @foundry-rs/forge @foundry-rs/anvil --ignore-scripts=false >/dev/null
C=upstream/packages/contracts
# Install into a directory of our own: running npm inside the upstream package would also pull its whole dev toolchain.
D=$PWD/upstream/.doorstub-deps
mkdir -p "$D" && [ -f "$D/package.json" ] || echo '{"private":true}' > "$D/package.json"
npm install --prefix "$D" --no-audit --no-fund --legacy-peer-deps \
  @openzeppelin/contracts@5.4.0 @openzeppelin/contracts-upgradeable@5.4.0 @zk-kit/lean-imt.sol@2.0.1 \
  poseidon-solidity@0.0.5 solady@0.1.26
ln -sfn "$D/node_modules" $C/node_modules
# The two GitHub dependencies are unpacked from tarballs (npm's git install pulls their whole dev toolchain).
# This must come after the npm step, which would otherwise prune them.
fetch() { mkdir -p "$2" && curl -fsSL "https://codeload.github.com/$1" | tar xz -C "$2" --strip-components=1; }
fetch foundry-rs/forge-std/tar.gz/refs/tags/v1.14.0 $C/node_modules/forge-std
fetch safe-global/safe-smart-account/tar.gz/b75e250 $C/node_modules/@safe-global/safe-contracts
grep -q PoseidonT3:0x33 $C/foundry.toml || perl -0pi -e "s|ffi = true\n|ffi = true\nlibraries = [\n  'node_modules/poseidon-solidity/PoseidonT3.sol:PoseidonT3:0x3333333C0A88F9BE4fd23ed0536F9B6c427e3B93',\n  'node_modules/poseidon-solidity/PoseidonT4.sol:PoseidonT4:0x4443338EF595F44e0121df4C21102677B142ECF0',\n]\n|" $C/foundry.toml
# Foundry mangles a remapping target that ends in ".sol/", so go through a symlink.
ln -sfn lean-imt.sol $C/node_modules/@zk-kit/lean-imt-src
printf '%s\n' 'forge-std/=node_modules/forge-std/src/' 'abstracts/=src/abstracts/' 'contracts/=src/contracts/' \
  'interfaces/=src/interfaces/' 'libraries/=src/libraries/' 'utils/=src/utils/' 'test/=test/' \
  '@openzeppelin/contracts/=node_modules/@openzeppelin/contracts/' \
  '@openzeppelin/contracts-upgradeable/=node_modules/@openzeppelin/contracts-upgradeable/' \
  '@lean-imt/=node_modules/@zk-kit/lean-imt-src/' 'lean-imt/=node_modules/@zk-kit/lean-imt-src/' \
  'poseidon-solidity/=node_modules/poseidon-solidity/' 'solady/=node_modules/solady/' 'verifiers/=../circuits/build/' \
  '@safe-smart-account/=node_modules/@safe-global/safe-contracts/contracts/' > $C/remappings.txt
cp contracts/DeployDoorstub.s.sol $C/script/
rm -rf stack/mock-asp && cp -R upstream/packages/mock-asp/src stack/mock-asp && cp upstream/packages/mock-asp/LICENSE stack/mock-asp/ 2>/dev/null || true
(cd $C && ../../../node_modules/.bin/forge build script/DeployDoorstub.s.sol)
echo "done: npm run build && npm run stack"
