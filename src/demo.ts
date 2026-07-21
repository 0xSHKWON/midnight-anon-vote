/**
 * A narrated run of a full anon-vote election.
 *
 * Everything here executes the compiled circuits for real — the asserts,
 * Merkle membership proofs and nullifier checks are the same code that would
 * run on-chain. Run it with:  npm run demo
 */
import { Choice, Phase } from '../contracts/managed/anon-vote/contract/index.js';
import { AnonVoteSimulator } from './simulator.js';
import {
  deriveRollCommitment,
  newRegistrar,
  newVoter,
  proposalId,
  type AnonVotePrivateState,
} from './witnesses.js';

const short = (b: Uint8Array): string => `${Buffer.from(b).toString('hex').slice(0, 16)}…`;
const commitmentOf = (v: AnonVotePrivateState): Uint8Array =>
  deriveRollCommitment(v.voterSecret, v.voterBlinding);

function step(title: string): void {
  console.log(`\n\x1b[1m── ${title}\x1b[0m`);
}

function expectRejection(what: string, action: () => void): void {
  try {
    action();
    console.log(`  ✗ ${what} — WAS ALLOWED (this is a bug)`);
    process.exitCode = 1;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // Impact surfaces a failed assert with the contract's own message.
    const reason = message.split('\n')[0].slice(0, 70);
    console.log(`  ✓ ${what} — rejected: ${reason}`);
  }
}

console.log('\x1b[1manon-vote — anonymous membership voting on Midnight\x1b[0m');

// ── Cast of characters ────────────────────────────────────────────────────────

const registrar = newRegistrar();
const alice = newVoter();
const bob = newVoter();
const carol = newVoter();
const mallory = newVoter(); // never enrolled

const budget = proposalId('increase-the-budget');
const rename = proposalId('rename-the-society');

step('Deploying');
const sim = new AnonVoteSimulator(registrar);
console.log(`  registrar key on ledger: ${short(sim.ledger.registrar)}`);
console.log(`  registrar secret stays off-chain: ${short(registrar.registrarSecret)}`);
console.log(`  phase: ${Phase[sim.ledger.phase]}`);

step('Enrolling voters');
for (const [name, voter] of [
  ['alice', alice],
  ['bob', bob],
  ['carol', carol],
] as const) {
  sim.addVoter(registrar, commitmentOf(voter));
  console.log(`  + ${name} → blinded leaf ${short(commitmentOf(voter))}`);
}
console.log(`  roll size: ${sim.ledger.rollSize}`);
expectRejection('mallory enrols herself', () => sim.addVoter(mallory, commitmentOf(mallory)));

step('Opening proposals');
sim.openProposal(registrar, budget);
sim.openProposal(registrar, rename);
console.log(`  proposals open: ${sim.ledger.proposals.size()}`);

step('Opening the ballot');
sim.openVoting(registrar);
console.log(`  phase: ${Phase[sim.ledger.phase]}`);
expectRejection('the roll is amended after voting opens', () =>
  sim.addVoter(registrar, commitmentOf(mallory)),
);

step('Voting on "increase-the-budget"');
sim.castBallot(alice, budget, Choice.yes);
sim.castBallot(bob, budget, Choice.yes);
sim.castBallot(carol, budget, Choice.no);
console.log(`  tally: ${JSON.stringify(sim.tallies(budget), (_, v) => (typeof v === 'bigint' ? Number(v) : v))}`);

expectRejection('alice votes a second time on the same proposal', () =>
  sim.castBallot(alice, budget, Choice.no),
);
expectRejection('mallory votes without being on the roll', () =>
  sim.castBallot(mallory, budget, Choice.yes),
);

step('The same voters vote again on a *different* proposal');
sim.castBallot(alice, rename, Choice.abstain);
sim.castBallot(bob, rename, Choice.no);
console.log(`  tally: ${JSON.stringify(sim.tallies(rename), (_, v) => (typeof v === 'bigint' ? Number(v) : v))}`);
console.log('  (nullifiers are scoped per proposal, so this is allowed)');

step('Closing the ballot');
sim.closeVoting(registrar);
console.log(`  phase: ${Phase[sim.ledger.phase]}`);
expectRejection('carol votes after close', () => sim.castBallot(carol, rename, Choice.yes));

step('What an on-chain observer actually sees');
console.log(`  roll leaves:        ${sim.ledger.rollSize} blinded commitments`);
console.log(`  spent nullifiers:   ${sim.spentBallotCount}`);
for (const n of sim.spentNullifiers) console.log(`    ${short(n)}`);
console.log(`  final tallies:`);
console.log(`    increase-the-budget → ${JSON.stringify(sim.tallies(budget), (_, v) => (typeof v === 'bigint' ? Number(v) : v))}`);
console.log(`    rename-the-society  → ${JSON.stringify(sim.tallies(rename), (_, v) => (typeof v === 'bigint' ? Number(v) : v))}`);
console.log(`
  None of those nullifiers can be matched to a roll leaf, and no two of them
  can be matched to each other — so the observer can audit the totals without
  learning who voted, or which pair of ballots came from the same person.`);

console.log('\n\x1b[32mDemo complete.\x1b[0m');
