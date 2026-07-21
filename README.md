# anon-vote

Anonymous membership voting for the [Midnight Network](https://midnight.network), written in Compact.

> [!NOTE]
> This project is built on the Midnight Network.

A registrar publishes a roll of eligible voters as blinded *commitments*. Each voter can then cast exactly one ballot per proposal while proving — in zero knowledge — that they are on the roll, without revealing which member they are, and without their ballots on different proposals being linkable to each other.

The tally stays publicly auditable. The voters do not.

## Quick start

Requires Node 22+ and the [Compact CLI](https://docs.midnight.network) (`compact`, tested on compiler 0.31.1).

```bash
npm install
npm test      # 20 behavioural tests — compiles the contract first
npm run demo  # a narrated end-to-end election
```

No Docker, no devnet, no wallet funding: the tests and demo execute the compiled circuits in-process against the real Impact runtime, so every assert, ledger write, Merkle proof and nullifier check is the same code path that would run on-chain. Only PLONK proof generation is skipped.

To build the full ZK proving/verifying keys (needed for actual deployment):

```bash
npm run compile   # writes contracts/managed/anon-vote/keys/
```

## What the demo shows

```
── Enrolling voters
  + alice → blinded leaf bd12d00479327df5…
  + bob → blinded leaf ea8091dbb0b1c584…
  + carol → blinded leaf 9ab2182f3342ebee…
  roll size: 3
  ✓ mallory enrols herself — rejected: failed assert: Caller is not the registrar

── Voting on "increase-the-budget"
  tally: {"yes":2,"no":1,"abstain":0}
  ✓ alice votes a second time on the same proposal — rejected: failed assert: Already voted on this proposal
  ✓ mallory votes without being on the roll — rejected: This voter is not on the roll

── The same voters vote again on a *different* proposal
  tally: {"yes":0,"no":1,"abstain":1}
  (nullifiers are scoped per proposal, so this is allowed)
```

## How it works

### The roll is a Merkle tree of blinded commitments

A voter generates a secret and a blinding factor locally, derives

```
leaf = persistentCommit([pad(32,"anonvote:roll:v1"), secret], blinding)
```

and hands the registrar only that leaf. The registrar inserts it into a `HistoricMerkleTree<12, Bytes<32>>` — up to 4096 voters.

Blinding matters. If the leaf were a bare hash of the secret, a registrar who already knows every candidate identity could hash each one and match it against the tree. With a per-voter blinding factor they cannot, even holding the full candidate list.

`Historic` matters too: the root changes on every insertion, and the historic variant keeps accepting proofs built against earlier roots, so a path obtained before a later registration stays valid.

### Voting proves membership without revealing the member

`castBallot` recomputes the voter's commitment in-circuit, asks a witness for the Merkle authentication path, recomputes the root, and checks it against the tree:

```compact
const path = rollPath(commitment);
assert(
  roll.checkRoot(disclose(merkleTreePathRoot<12, Bytes<32>>(path))),
  "Not on the voter roll"
);
```

Only the digest is disclosed. The leaf and the path stay inside the proof, so an observer learns that *a* member voted, never *which*.

### Nullifiers are scoped per proposal

```
nullifier = persistentHash([pad(32,"anonvote:ballot:v1"), proposalId, secret])
```

Binding the proposal id into the derivation is what makes this a voting system rather than a one-shot ticket:

- the same voter cannot vote twice on one proposal — the nullifier is already in `spentBallots`;
- the same voter *can* vote on every other proposal — each yields a different nullifier;
- and because the nullifier for proposal A and the nullifier for proposal B are unrelated hashes, nobody can tell that the two ballots came from the same person.

The commitment domain (`anonvote:roll:v1`) and the ballot domain (`anonvote:ballot:v1`) are deliberately different. Sharing a domain separator would let an observer correlate roll leaves with spent nullifiers and unmask the electorate.

### The registrar proves a secret, it does not claim an identity

`registrar` on the ledger is `persistentHash([pad(32,"anonvote:registrar:v1"), secret])`. Registrar-only circuits re-derive that hash from a witness and compare:

```compact
circuit assertRegistrar(): [] {
  const provided = registrarKey(registrarSecret());
  assert(disclose(provided == registrar), "Caller is not the registrar");
}
```

This avoids the `ownPublicKey()`-for-authorization anti-pattern, where a caller-supplied identity is trusted for access control. Here the caller must actually possess the preimage; the secret itself never touches the ledger.

## Privacy boundaries

Being explicit about what this does *not* hide:

| Visible on-chain | Hidden |
|---|---|
| The number of enrolled voters (`rollSize`) | Who they are |
| That a ballot was cast, and when | Who cast it |
| Each ballot's `choice`, and the running tallies | Which voter chose what |
| Each spent nullifier | Which roll leaf it came from, and which nullifiers share a voter |

**Why `choice` is public.** It is a circuit parameter, so the compiler treats it as a private input and refuses to let it steer a ledger write implicitly — `castBallot` has to `disclose()` it. That disclosure is deliberate. Hiding the choice would be theatre: `Counter` increments are visible on-chain, so *which* tally moved would leak the choice regardless. Anonymity here protects **who voted**, not how the aggregate is trending, which is the right trade-off for an auditable election.

**Anonymity set.** Privacy is bounded by the size of the roll. With three voters enrolled, timing alone narrows things considerably. Real deployments need a meaningfully large electorate.

**Correlation.** Registration order is public and nullifier timing is public. If members register and vote in the same order, the two sequences correlate. Decoupling those orders is a deployment concern, not something the contract can enforce.

## Layout

```
contracts/anon-vote.compact   the contract
src/witnesses.ts              witness implementations + off-chain derivations
src/simulator.ts              CircuitContext plumbing, so tests read as actions
src/anon-vote.test.ts         20 behavioural tests
src/demo.ts                   narrated end-to-end election
docker-compose.yml            local devnet, for extending this to on-chain deploy
```

`src/witnesses.ts` mirrors the in-circuit derivations in TypeScript. Those two definitions must agree byte-for-byte, and the test suite pins that: `the on-chain nullifier matches the off-chain derivation` and `a non-registrar cannot enrol anyone` both fail the moment a domain string or field order drifts on either side.

## Contract API

| Circuit | Caller | Effect |
|---|---|---|
| `addVoter(commitment)` | registrar | Insert a blinded leaf into the roll. Registration phase only. |
| `openProposal(proposalId)` | registrar | Create a proposal and zero its three tallies. |
| `openVoting()` | registrar | Close the roll, open the ballot. |
| `closeVoting()` | registrar | Close the ballot. |
| `castBallot(proposalId, choice)` | any enrolled voter | Prove membership, burn a proposal-scoped nullifier, increment a tally. |

## Status

The contract compiles with Compact 0.31.1 and generates prover/verifier keys for all five circuits. The test suite and demo run the circuits in-process. On-chain deployment is not wired up in this repo — `docker-compose.yml` provides the local devnet if you want to add it.

## License

MIT
