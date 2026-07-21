/**
 * Local identity store for the anon-vote CLI.
 *
 * Each participant — the registrar and every voter — holds secrets that must
 * never leave their machine. This module keeps them in a gitignored file so a
 * single operator can drive a whole election from one terminal for demos, while
 * the on-chain privacy properties are unchanged: the contract only ever sees
 * blinded commitments and nullifiers.
 *
 * In a real deployment each voter would run their own copy of the CLI with only
 * their own entry in this file.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import crypto from 'node:crypto';
import type { NetworkId } from './network.js';
import type { AnonVotePrivateState } from './witnesses.js';

export const IDENTITIES_FILE = '.anon-vote-identities.json';
const VERSION = 1 as const;

export type IdentityRole = 'registrar' | 'voter';

type StoredIdentity = {
  readonly role: IdentityRole;
  /** hex, 32 bytes */
  readonly voterSecret: string;
  readonly voterBlinding: string;
  readonly registrarSecret: string;
  readonly createdAt: string;
};

type IdentitiesFile = {
  version: typeof VERSION;
  networks: Partial<Record<NetworkId, Record<string, StoredIdentity>>>;
};

export type Identity = {
  readonly name: string;
  readonly role: IdentityRole;
  readonly privateState: AnonVotePrivateState;
};

const filePath = (cwd = process.cwd()): string => path.join(cwd, IDENTITIES_FILE);

const rand32 = (): string => crypto.randomBytes(32).toString('hex');
const zero32 = (): string => '00'.repeat(32);
const toBytes = (hex: string): Uint8Array => new Uint8Array(Buffer.from(hex, 'hex'));

function load(cwd?: string): IdentitiesFile {
  const p = filePath(cwd);
  if (!fs.existsSync(p)) return { version: VERSION, networks: {} };
  const parsed = JSON.parse(fs.readFileSync(p, 'utf8')) as IdentitiesFile;
  if (parsed.version !== VERSION) {
    throw new Error(`${IDENTITIES_FILE} has version ${parsed.version}, expected ${VERSION}`);
  }
  return parsed;
}

function save(data: IdentitiesFile, cwd?: string): void {
  // 0600: these are secrets.
  fs.writeFileSync(filePath(cwd), `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
}

const hydrate = (name: string, s: StoredIdentity): Identity => ({
  name,
  role: s.role,
  privateState: {
    voterSecret: toBytes(s.voterSecret),
    voterBlinding: toBytes(s.voterBlinding),
    registrarSecret: toBytes(s.registrarSecret),
  },
});

/**
 * Fetch an identity, creating it on first use.
 *
 * A `registrar` identity carries only a registrar secret; a `voter` identity
 * carries only a voter secret and blinding. The unused slots stay zeroed, so a
 * voter genuinely cannot construct a registrar proof.
 */
export function getOrCreateIdentity(
  network: NetworkId,
  name: string,
  role: IdentityRole,
  cwd?: string,
): Identity {
  const data = load(cwd);
  const forNetwork = (data.networks[network] ??= {});

  const existing = forNetwork[name];
  if (existing) {
    if (existing.role !== role) {
      throw new Error(`Identity "${name}" already exists on ${network} with role "${existing.role}"`);
    }
    return hydrate(name, existing);
  }

  const created: StoredIdentity = {
    role,
    voterSecret: role === 'voter' ? rand32() : zero32(),
    voterBlinding: role === 'voter' ? rand32() : zero32(),
    registrarSecret: role === 'registrar' ? rand32() : zero32(),
    createdAt: new Date().toISOString(),
  };
  forNetwork[name] = created;
  save(data, cwd);
  return hydrate(name, created);
}

export function getIdentity(network: NetworkId, name: string, cwd?: string): Identity {
  const stored = load(cwd).networks[network]?.[name];
  if (!stored) {
    throw new Error(
      `No identity "${name}" on ${network}. Create one with: anon-vote identity new ${name}`,
    );
  }
  return hydrate(name, stored);
}

export function listIdentities(network: NetworkId, cwd?: string): Identity[] {
  const forNetwork = load(cwd).networks[network] ?? {};
  return Object.entries(forNetwork).map(([name, s]) => hydrate(name, s));
}

/** The registrar is a well-known identity name, created on first deploy. */
export const REGISTRAR = 'registrar';
