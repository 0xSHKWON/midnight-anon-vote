/**
 * Provider wiring shared by every on-chain command.
 *
 * On a public network (preview / preprod) the node and indexer are remote and
 * only the proof server runs locally — see NETWORK_CONFIGS in network.ts.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deployContract, findDeployedContract } from '@midnight-ntwrk/midnight-js-contracts';
import { httpClientProofProvider } from '@midnight-ntwrk/midnight-js-http-client-proof-provider';
import { indexerPublicDataProvider } from '@midnight-ntwrk/midnight-js-indexer-public-data-provider';
import { levelPrivateStateProvider } from '@midnight-ntwrk/midnight-js-level-private-state-provider';
import { NodeZkConfigProvider } from '@midnight-ntwrk/midnight-js-node-zk-config-provider';
import { CompiledContract } from '@midnight-ntwrk/midnight-js-protocol/compact-js';

import { Contract } from '../contracts/managed/anon-vote/contract/index.js';
import type { NetworkConfig } from './network.js';
import type { WalletContext } from './wallet.js';
import { anonVoteWitnesses, type AnonVotePrivateState } from './witnesses.js';
import type { Identity } from './identities.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** Where `compact compile` wrote the circuits, keys and zkir. */
export const ZK_CONFIG_PATH = path.resolve(__dirname, '..', 'contracts', 'managed', 'anon-vote');

/**
 * Fail fast on a keyless build.
 *
 * `npm test` and `npm run demo` compile with `--skip-zk`, which is fine for
 * in-process execution but leaves no `keys/` directory. Without this check the
 * mistake only surfaces minutes later, deep inside proof generation and after a
 * full wallet sync — so check up front, where the fix is obvious.
 */
export function assertProvingKeys(): void {
  const keysDir = path.join(ZK_CONFIG_PATH, 'keys');
  if (!fs.existsSync(keysDir) || fs.readdirSync(keysDir).length === 0) {
    throw new Error(
      'No ZK proving keys found — the contract was last built with --skip-zk.\n' +
        '  On-chain commands need the full build. Run: npm run compile',
    );
  }
}

export const compiledContract = CompiledContract.make('anon-vote', Contract).pipe(
  CompiledContract.withWitnesses(anonVoteWitnesses),
  CompiledContract.withCompiledFileAssets(ZK_CONFIG_PATH),
);

/**
 * Each identity gets its own private-state slot, mirroring how separate
 * participants would each hold their own store.
 */
export const privateStateIdFor = (identity: Identity): string => `anon-vote:${identity.name}`;

export async function createProviders(walletCtx: WalletContext, networkConfig: NetworkConfig) {
  // The SDK requires at least 16 characters. Override for anything beyond local
  // experimentation — this only protects the on-disk private-state store.
  const privateStatePassword =
    process.env.PRIVATE_STATE_PASSWORD?.trim() || 'anon-vote-Development-Placeholder-1';

  const walletProvider = {
    getCoinPublicKey: () => walletCtx.shieldedSecretKeys.coinPublicKey,
    getEncryptionPublicKey: () => walletCtx.shieldedSecretKeys.encryptionPublicKey,
    async balanceTx(tx: any, ttl?: Date) {
      const recipe = await walletCtx.wallet.balanceUnboundTransaction(
        tx,
        {
          shieldedSecretKeys: walletCtx.shieldedSecretKeys,
          dustSecretKey: walletCtx.dustSecretKey,
        },
        { ttl: ttl ?? new Date(Date.now() + 30 * 60 * 1000) },
      );
      return walletCtx.wallet.finalizeRecipe(recipe);
    },
    submitTx: (tx: any) => walletCtx.wallet.submitTransaction(tx) as any,
  };

  const zkConfigProvider = new NodeZkConfigProvider(ZK_CONFIG_PATH);
  const accountId = walletCtx.unshieldedKeystore.getBech32Address().toString();

  return {
    privateStateProvider: levelPrivateStateProvider<string, AnonVotePrivateState>({
      privateStateStoreName: 'anon-vote-state',
      accountId,
      privateStoragePasswordProvider: () => privateStatePassword,
    }),
    publicDataProvider: indexerPublicDataProvider(networkConfig.indexer, networkConfig.indexerWS),
    zkConfigProvider,
    proofProvider: httpClientProofProvider(networkConfig.proofServer, zkConfigProvider),
    walletProvider,
    midnightProvider: walletProvider,
  };
}

export type Providers = Awaited<ReturnType<typeof createProviders>>;

/**
 * Connect to an already-deployed contract *as* a given identity.
 *
 * `initialPrivateState` seeds the identity's slot the first time it is used and
 * the stored copy is reused after that. Both are the same bytes: an identity's
 * secrets are fixed at creation and the witnesses hand the private state back
 * unchanged, so the slot never drifts from `.anon-vote-identities.json`.
 *
 * Note: do NOT call `privateStateProvider.set()` here. The level provider
 * refuses writes until a contract address has been set, and the deploy path has
 * no address yet — passing the state through these options is the supported way.
 */
export async function connectAs(
  providers: Providers,
  contractAddress: string,
  identity: Identity,
) {
  return findDeployedContract(providers as any, {
    compiledContract: compiledContract as any,
    contractAddress,
    privateStateId: privateStateIdFor(identity),
    initialPrivateState: identity.privateState,
  });
}

export async function deployAs(providers: Providers, registrar: Identity, registrarPk: Uint8Array) {
  return deployContract(providers as any, {
    compiledContract: compiledContract as any,
    args: [registrarPk],
    privateStateId: privateStateIdFor(registrar),
    initialPrivateState: registrar.privateState,
  } as any);
}
