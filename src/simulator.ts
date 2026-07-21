/**
 * A minimal in-process simulator for the anon-vote contract.
 *
 * It threads `CircuitContext` between calls so tests read like a sequence of
 * actions rather than context plumbing. No proof server and no devnet are
 * involved: circuits execute against the real Impact runtime, so asserts,
 * ledger writes, Merkle proofs and nullifier checks all behave exactly as they
 * would on-chain — only the PLONK proof itself is skipped.
 *
 * Because each participant holds their own private state, the simulator models
 * "who is acting" by swapping the witness-backing private state. That is what
 * makes it possible to test that a non-registrar genuinely cannot register a
 * voter, and that two different voters produce two different nullifiers.
 */
import {
  type CircuitContext,
  createCircuitContext,
  createConstructorContext,
  dummyContractAddress,
} from '@midnight-ntwrk/compact-runtime';
import {
  Contract,
  type Choice,
  type Ledger,
  ledger,
} from '../contracts/managed/anon-vote/contract/index.js';
import {
  anonVoteWitnesses,
  deriveRegistrarKey,
  type AnonVotePrivateState,
} from './witnesses.js';

const COIN_PK = '0'.repeat(64);

export class AnonVoteSimulator {
  private readonly contract: Contract<AnonVotePrivateState>;
  private readonly address = dummyContractAddress();
  private context: CircuitContext<AnonVotePrivateState>;

  /**
   * Deploy the contract. `registrar` is the registrar's private state — only
   * its derived key reaches the ledger, never the secret itself.
   */
  constructor(registrar: AnonVotePrivateState) {
    this.contract = new Contract<AnonVotePrivateState>(anonVoteWitnesses);

    const initial = this.contract.initialState(
      createConstructorContext(registrar, COIN_PK),
      deriveRegistrarKey(registrar.registrarSecret),
    );

    this.context = createCircuitContext(
      this.address,
      initial.currentZswapLocalState,
      initial.currentContractState,
      initial.currentPrivateState,
    );
  }

  /** Current public state, decoded. */
  get ledger(): Ledger {
    return ledger(this.context.currentQueryContext.state);
  }

  /**
   * Act as a given participant for the duration of one call.
   *
   * Ledger state persists across the swap (it is public and shared); only the
   * private state — the witness inputs — changes hands.
   */
  private as<T>(who: AnonVotePrivateState, call: () => T): T {
    const previous = this.context.currentPrivateState;
    this.context = { ...this.context, currentPrivateState: who };
    try {
      return call();
    } finally {
      this.context = { ...this.context, currentPrivateState: previous };
    }
  }

  private run<T>(
    who: AnonVotePrivateState,
    circuit: (ctx: CircuitContext<AnonVotePrivateState>) => {
      result: T;
      context: CircuitContext<AnonVotePrivateState>;
    },
  ): T {
    return this.as(who, () => {
      const { result, context } = circuit(this.context);
      // Keep the evolved ledger state, but restore whoever's private state was
      // active before `as()` swapped it in.
      this.context = { ...context, currentPrivateState: this.context.currentPrivateState };
      return result;
    });
  }

  // ── Registrar actions ───────────────────────────────────────────────────────

  addVoter(registrar: AnonVotePrivateState, commitment: Uint8Array): void {
    this.run(registrar, (ctx) => this.contract.impureCircuits.addVoter(ctx, commitment));
  }

  openProposal(registrar: AnonVotePrivateState, id: Uint8Array): void {
    this.run(registrar, (ctx) => this.contract.impureCircuits.openProposal(ctx, id));
  }

  openVoting(registrar: AnonVotePrivateState): void {
    this.run(registrar, (ctx) => this.contract.impureCircuits.openVoting(ctx));
  }

  closeVoting(registrar: AnonVotePrivateState): void {
    this.run(registrar, (ctx) => this.contract.impureCircuits.closeVoting(ctx));
  }

  // ── Voter action ────────────────────────────────────────────────────────────

  castBallot(voter: AnonVotePrivateState, id: Uint8Array, choice: Choice): void {
    this.run(voter, (ctx) => this.contract.impureCircuits.castBallot(ctx, id, choice));
  }

  // ── Convenience readers ─────────────────────────────────────────────────────

  tallies(id: Uint8Array): { yes: bigint; no: bigint; abstain: bigint } {
    const l = this.ledger;
    return {
      yes: l.yesTally.lookup(id).read(),
      no: l.noTally.lookup(id).read(),
      abstain: l.abstainTally.lookup(id).read(),
    };
  }

  get spentBallotCount(): bigint {
    return this.ledger.spentBallots.size();
  }

  get spentNullifiers(): Uint8Array[] {
    return [...this.ledger.spentBallots];
  }
}
