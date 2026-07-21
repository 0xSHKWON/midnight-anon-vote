/**
 * Behavioural tests for the anon-vote contract.
 *
 * These run the compiled circuits against the real Impact runtime, so every
 * assert, ledger write, Merkle proof and nullifier check below is the same code
 * path that would execute on-chain.
 *
 * Run with:  npm test
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { Choice, Phase } from '../contracts/managed/anon-vote/contract/index.js';
import { AnonVoteSimulator } from './simulator.js';
import {
  deriveBallotNullifier,
  deriveRollCommitment,
  newRegistrar,
  newVoter,
  proposalId,
  type AnonVotePrivateState,
} from './witnesses.js';

const commitmentOf = (v: AnonVotePrivateState): Uint8Array =>
  deriveRollCommitment(v.voterSecret, v.voterBlinding);

const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex');

/** Registrar + two enrolled voters + one open proposal, voting already open. */
function electionWithTwoVoters() {
  const registrar = newRegistrar();
  const alice = newVoter();
  const bob = newVoter();
  const motion = proposalId('motion-1');

  const sim = new AnonVoteSimulator(registrar);
  sim.addVoter(registrar, commitmentOf(alice));
  sim.addVoter(registrar, commitmentOf(bob));
  sim.openProposal(registrar, motion);
  sim.openVoting(registrar);

  return { sim, registrar, alice, bob, motion };
}

describe('deployment', () => {
  test('starts in the registration phase with an empty roll', () => {
    const sim = new AnonVoteSimulator(newRegistrar());

    assert.equal(sim.ledger.phase, Phase.registration);
    assert.equal(sim.ledger.rollSize, 0n);
    assert.equal(sim.ledger.proposals.size(), 0n);
    assert.equal(sim.spentBallotCount, 0n);
  });

  test('stores the registrar key, not the registrar secret', () => {
    const registrar = newRegistrar();
    const sim = new AnonVoteSimulator(registrar);

    assert.notEqual(hex(sim.ledger.registrar), hex(registrar.registrarSecret));
  });
});

describe('registration', () => {
  test('the registrar can enrol voters', () => {
    const registrar = newRegistrar();
    const sim = new AnonVoteSimulator(registrar);

    sim.addVoter(registrar, commitmentOf(newVoter()));
    sim.addVoter(registrar, commitmentOf(newVoter()));

    assert.equal(sim.ledger.rollSize, 2n);
  });

  test('a non-registrar cannot enrol anyone', () => {
    const registrar = newRegistrar();
    const impostor = newRegistrar(); // holds *a* secret, just not the right one
    const sim = new AnonVoteSimulator(registrar);

    assert.throws(
      () => sim.addVoter(impostor, commitmentOf(newVoter())),
      /not the registrar/i,
    );
    assert.equal(sim.ledger.rollSize, 0n);
  });

  test('a voter cannot enrol themselves', () => {
    const registrar = newRegistrar();
    const alice = newVoter();
    const sim = new AnonVoteSimulator(registrar);

    // Alice's private state has a zeroed registrarSecret, so the derived key
    // cannot match the stored one.
    assert.throws(() => sim.addVoter(alice, commitmentOf(alice)), /not the registrar/i);
  });

  test('the roll closes once voting opens', () => {
    const registrar = newRegistrar();
    const sim = new AnonVoteSimulator(registrar);
    sim.openProposal(registrar, proposalId('m'));
    sim.openVoting(registrar);

    assert.throws(() => sim.addVoter(registrar, commitmentOf(newVoter())), /roll is closed/i);
  });
});

describe('casting a ballot', () => {
  test('an enrolled voter can vote and the tally moves', () => {
    const { sim, alice, motion } = electionWithTwoVoters();

    sim.castBallot(alice, motion, Choice.yes);

    assert.deepEqual(sim.tallies(motion), { yes: 1n, no: 0n, abstain: 0n });
    assert.equal(sim.spentBallotCount, 1n);
  });

  test('each choice lands in its own tally', () => {
    const { sim, registrar, alice, bob, motion } = electionWithTwoVoters();
    const carol = newVoter();

    // Carol was not enrolled above, so re-run enrolment for a third voter.
    const sim2 = new AnonVoteSimulator(registrar);
    for (const v of [alice, bob, carol]) sim2.addVoter(registrar, commitmentOf(v));
    sim2.openProposal(registrar, motion);
    sim2.openVoting(registrar);

    sim2.castBallot(alice, motion, Choice.yes);
    sim2.castBallot(bob, motion, Choice.no);
    sim2.castBallot(carol, motion, Choice.abstain);

    assert.deepEqual(sim2.tallies(motion), { yes: 1n, no: 1n, abstain: 1n });
    assert.equal(sim2.spentBallotCount, 3n);
    void sim;
  });

  test('a voter who is not on the roll is rejected', () => {
    const { sim, motion } = electionWithTwoVoters();
    const outsider = newVoter();

    assert.throws(() => sim.castBallot(outsider, motion, Choice.yes), /not on the roll/i);
    assert.equal(sim.spentBallotCount, 0n);
  });

  test('voting before the registrar opens it is rejected', () => {
    const registrar = newRegistrar();
    const alice = newVoter();
    const motion = proposalId('motion-1');

    const sim = new AnonVoteSimulator(registrar);
    sim.addVoter(registrar, commitmentOf(alice));
    sim.openProposal(registrar, motion);

    assert.throws(() => sim.castBallot(alice, motion, Choice.yes), /voting is not open/i);
  });

  test('voting after the registrar closes it is rejected', () => {
    const { sim, registrar, alice, motion } = electionWithTwoVoters();
    sim.closeVoting(registrar);

    assert.throws(() => sim.castBallot(alice, motion, Choice.yes), /voting is not open/i);
  });

  test('an unknown proposal is rejected', () => {
    const { sim, alice } = electionWithTwoVoters();

    assert.throws(
      () => sim.castBallot(alice, proposalId('never-opened'), Choice.yes),
      /unknown proposal/i,
    );
  });
});

describe('double-vote prevention', () => {
  test('the same voter cannot vote twice on one proposal', () => {
    const { sim, alice, motion } = electionWithTwoVoters();

    sim.castBallot(alice, motion, Choice.yes);
    assert.throws(() => sim.castBallot(alice, motion, Choice.no), /already voted/i);

    // The rejected second ballot changed nothing.
    assert.deepEqual(sim.tallies(motion), { yes: 1n, no: 0n, abstain: 0n });
    assert.equal(sim.spentBallotCount, 1n);
  });

  test('switching the choice does not sidestep the nullifier', () => {
    const { sim, alice, motion } = electionWithTwoVoters();

    sim.castBallot(alice, motion, Choice.abstain);
    for (const c of [Choice.yes, Choice.no, Choice.abstain]) {
      assert.throws(() => sim.castBallot(alice, motion, c), /already voted/i);
    }
    assert.equal(sim.spentBallotCount, 1n);
  });

  test('nullifiers are scoped per proposal, so one voter can vote on each', () => {
    const registrar = newRegistrar();
    const alice = newVoter();
    const first = proposalId('motion-1');
    const second = proposalId('motion-2');

    const sim = new AnonVoteSimulator(registrar);
    sim.addVoter(registrar, commitmentOf(alice));
    sim.openProposal(registrar, first);
    sim.openProposal(registrar, second);
    sim.openVoting(registrar);

    sim.castBallot(alice, first, Choice.yes);
    sim.castBallot(alice, second, Choice.no); // same voter, different proposal

    assert.deepEqual(sim.tallies(first), { yes: 1n, no: 0n, abstain: 0n });
    assert.deepEqual(sim.tallies(second), { yes: 0n, no: 1n, abstain: 0n });
    assert.equal(sim.spentBallotCount, 2n);
  });
});

describe('privacy properties', () => {
  test('a nullifier is not the voter commitment', () => {
    const { sim, alice, motion } = electionWithTwoVoters();
    sim.castBallot(alice, motion, Choice.yes);

    const [onChain] = sim.spentNullifiers;
    assert.notEqual(hex(onChain), hex(commitmentOf(alice)));
  });

  test("one voter's ballots on two proposals are not linkable by nullifier", () => {
    const alice = newVoter();
    const a = deriveBallotNullifier(alice.voterSecret, proposalId('motion-1'));
    const b = deriveBallotNullifier(alice.voterSecret, proposalId('motion-2'));

    assert.notEqual(hex(a), hex(b));
  });

  test('two voters produce different nullifiers on the same proposal', () => {
    const motion = proposalId('motion-1');
    const a = deriveBallotNullifier(newVoter().voterSecret, motion);
    const b = deriveBallotNullifier(newVoter().voterSecret, motion);

    assert.notEqual(hex(a), hex(b));
  });

  test('blinding makes the roll leaf unguessable from the secret alone', () => {
    const secret = newVoter().voterSecret;
    const first = deriveRollCommitment(secret, newVoter().voterBlinding);
    const second = deriveRollCommitment(secret, newVoter().voterBlinding);

    // Same identity, different blinding => different leaf. An observer holding
    // the candidate secret still cannot confirm a leaf without the blinding.
    assert.notEqual(hex(first), hex(second));
  });

  test('the on-chain nullifier matches the off-chain derivation', () => {
    const { sim, alice, motion } = electionWithTwoVoters();
    sim.castBallot(alice, motion, Choice.yes);

    const [onChain] = sim.spentNullifiers;
    assert.equal(hex(onChain), hex(deriveBallotNullifier(alice.voterSecret, motion)));
  });
});
