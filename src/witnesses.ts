/**
 * Witness implementations and off-chain derivations for anon-vote.
 *
 * Everything in this file runs on the participant's own machine. The secrets
 * here are the inputs the ZK proof consumes; they are never transmitted.
 */
import crypto from 'node:crypto';
import {
  CompactTypeBytes,
  CompactTypeVector,
  persistentCommit,
  persistentHash,
  type WitnessContext,
} from '@midnight-ntwrk/compact-runtime';
import type { Ledger, Witnesses } from '../contracts/managed/anon-vote/contract/index.js';

// ── Private state ─────────────────────────────────────────────────────────────

/**
 * One participant's private state.
 *
 * A voter populates `voterSecret` / `voterBlinding`; the registrar populates
 * `registrarSecret`. Unused slots stay zeroed — a voter genuinely does not hold
 * the registrar's secret, so their `assertRegistrar` proof cannot be built.
 */
export type AnonVotePrivateState = {
  readonly voterSecret: Uint8Array;
  readonly voterBlinding: Uint8Array;
  readonly registrarSecret: Uint8Array;
};

const ZERO32 = (): Uint8Array => new Uint8Array(32);

/** Fresh voter identity: a random secret plus a random blinding factor. */
export function newVoter(): AnonVotePrivateState {
  return {
    voterSecret: new Uint8Array(crypto.randomBytes(32)),
    voterBlinding: new Uint8Array(crypto.randomBytes(32)),
    registrarSecret: ZERO32(),
  };
}

/** Fresh registrar identity. */
export function newRegistrar(): AnonVotePrivateState {
  return {
    voterSecret: ZERO32(),
    voterBlinding: ZERO32(),
    registrarSecret: new Uint8Array(crypto.randomBytes(32)),
  };
}

// ── Off-chain mirrors of the in-circuit derivations ───────────────────────────
//
// These MUST stay byte-identical to the `circuit` definitions in
// contracts/anon-vote.compact. The test suite pins that agreement: if a domain
// string or field order drifts on either side, `assertRegistrar` stops
// accepting and the Merkle lookup stops finding the leaf.

/**
 * Compact's `pad(32, s)` is the UTF-8 bytes of `s` followed by zeros, to a
 * fixed width of 32. Verified against the compiler's own emitted constants in
 * contracts/managed/anon-vote/contract/index.js.
 */
export function pad32(s: string): Uint8Array {
  const bytes = new TextEncoder().encode(s);
  if (bytes.length > 32) {
    throw new Error(`domain separator "${s}" exceeds 32 bytes`);
  }
  const out = new Uint8Array(32);
  out.set(bytes);
  return out;
}

const VEC2_BYTES32 = new CompactTypeVector(2, new CompactTypeBytes(32));
const VEC3_BYTES32 = new CompactTypeVector(3, new CompactTypeBytes(32));

const DOMAIN_ROLL = 'anonvote:roll:v1';
const DOMAIN_BALLOT = 'anonvote:ballot:v1';
const DOMAIN_REGISTRAR = 'anonvote:registrar:v1';

/**
 * The leaf a voter hands to the registrar. Blinded, so a registrar who knows
 * every candidate identity still cannot confirm which leaf belongs to whom.
 */
export function deriveRollCommitment(secret: Uint8Array, blinding: Uint8Array): Uint8Array {
  return persistentCommit(VEC2_BYTES32, [pad32(DOMAIN_ROLL), secret], blinding);
}

/**
 * Proposal-scoped nullifier. Recomputed here only so tests can assert
 * unlinkability properties; the contract derives its own copy in-circuit.
 */
export function deriveBallotNullifier(secret: Uint8Array, proposalId: Uint8Array): Uint8Array {
  return persistentHash(VEC3_BYTES32, [pad32(DOMAIN_BALLOT), proposalId, secret]);
}

/** The registrar's public key: what goes on the ledger at deploy time. */
export function deriveRegistrarKey(secret: Uint8Array): Uint8Array {
  return persistentHash(VEC2_BYTES32, [pad32(DOMAIN_REGISTRAR), secret]);
}

/** Hash an arbitrary label into a 32-byte proposal id. */
export function proposalId(label: string): Uint8Array {
  return new Uint8Array(crypto.createHash('sha256').update(label).digest());
}

// ── Witnesses ─────────────────────────────────────────────────────────────────

export const anonVoteWitnesses: Witnesses<AnonVotePrivateState> = {
  voterSecret: ({ privateState }: WitnessContext<Ledger, AnonVotePrivateState>) => [
    privateState,
    privateState.voterSecret,
  ],

  voterBlinding: ({ privateState }: WitnessContext<Ledger, AnonVotePrivateState>) => [
    privateState,
    privateState.voterBlinding,
  ],

  registrarSecret: ({ privateState }: WitnessContext<Ledger, AnonVotePrivateState>) => [
    privateState,
    privateState.registrarSecret,
  ],

  /**
   * Look up this voter's authentication path in the on-chain roll.
   *
   * `ledger` is the current public state the runtime hands to witnesses — the
   * roll is public, so this lookup is a local scan, not a network call. Only
   * the recomputed root leaves the circuit.
   */
  rollPath: (
    { privateState, ledger }: WitnessContext<Ledger, AnonVotePrivateState>,
    commitment: Uint8Array,
  ) => {
    const path = ledger.roll.findPathForLeaf(commitment);
    if (!path) {
      throw new Error('This voter is not on the roll (no Merkle path for their commitment)');
    }
    return [privateState, path];
  },
};
