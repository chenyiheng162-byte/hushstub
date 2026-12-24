// SPDX-License-Identifier: BUSL-1.1
// Non-production testnet deployment helper (BSC testnet / local fork only).
pragma solidity 0.8.32;

import {console} from 'forge-std/Script.sol';
import {Deploy} from 'script/Deploy.s.sol';
import {SystemConfig} from 'script/registries/ChainConfigRegistry.sol';
import {Deployment} from 'script/registries/ChainDeploymentRegistry.sol';
import {IEntrypoint} from 'interfaces/IEntrypoint.sol';
import {Constants} from 'src/utils/Constants.sol';
import {ENTRYPOINT_MANAGER_ROLE, POSTMAN_ROLE} from 'src/utils/RolesConstants.sol';

contract DeployDoorstub is Deploy {
  /// Fork: the sender is an account anvil impersonates.
  function runDoorstub() external {
    vm.startBroadcast();
    _doorstub(msg.sender);
  }

  /// Public testnet: the throwaway key comes from the environment, never from the command line.
  function runWithKey() external {
    uint256 key = vm.envUint('DEPLOYER_KEY');
    vm.startBroadcast(key);
    _doorstub(vm.addr(key));
  }

  function _doorstub(address me) internal {
    require(block.chainid == 97 || block.chainid == 31_337, 'testnet only');
    SystemConfig memory c = SystemConfig({
      defaultAdmin: me,
      opsAdmin: me,
      opsAdminRoles: _defaultOpsAdminRoles(),
      upgrader: me,
      pausers: _addrs(me),
      unpausers: _addrs(me),
      entrypointManager: me,
      postman: me,
      rootHistorySize: 16,
      keystoreRootLiveness: 1200,
      maxKeystoreTreeSize: 2 ** 18,
      maxStateTreeSize: 2 ** 22
    });
    Deployment memory d = _deploy(c, me);
    d.accessRouter.grantRole(ENTRYPOINT_MANAGER_ROLE, me);
    d.entrypoint.setAssetConfiguration(
      Constants.NATIVE_ASSET,
      IEntrypoint.AssetConfig({enabled: true, minAmount: 1, vettingFeeBPS: 0, maxRelayFee: type(uint256).max})
    );
    vm.stopBroadcast();
    console.log('accessRouter', address(d.accessRouter));
    console.log('keystore', address(d.keystore));
    console.log('aspRegistry', address(d.aspRegistry));
    console.log('poolVault', address(d.poolVault));
    console.log('entrypoint', address(d.entrypoint));
    console.log('relay', address(d.relay));
  }
}
