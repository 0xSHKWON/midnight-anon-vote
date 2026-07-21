/**
 * Offline wallet-address derivation.
 *
 * Derives keys locally and touches no node or indexer, so it works before the
 * wallet has ever been funded — which is exactly when you need the address.
 */
import { Buffer } from 'node:buffer';
import { HDWallet, Roles, createKeystore } from '@midnight-ntwrk/wallet-sdk';
import { setNetworkId, getNetworkId } from '@midnight-ntwrk/midnight-js-network-id';
import { getOrCreateSeed, type NetworkConfig, type NetworkId } from './network.js';

/** The bech32 unshielded address for a network's wallet seed. */
export function walletAddress(network: NetworkId, config: NetworkConfig): string {
  const seed = getOrCreateSeed(network);
  setNetworkId(config.networkId);

  const hd = HDWallet.fromSeed(Buffer.from(seed, 'hex'));
  if (hd.type !== 'seedOk') throw new Error('Invalid wallet seed');

  const derived = hd.hdWallet.selectAccount(0).selectRoles([Roles.NightExternal]).deriveKeysAt(0);
  if (derived.type !== 'keysDerived') throw new Error('Key derivation failed');
  hd.hdWallet.clear();

  return createKeystore(derived.keys[Roles.NightExternal], getNetworkId()).getBech32Address().toString();
}
