# anon-vote

Anonymous membership voting for the [Midnight Network](https://midnight.network), written in Compact.

> [!NOTE]
> This project is built on the Midnight Network.

**Deployed on Midnight preprod:**

```
6ad8e4e2b3b8985d4b70c44230d011f47cccd3e8be63aa23371590c37122428b
```

A live election has already been run against it — enrolment, two anonymous ballots, and a rejected double-vote. See [On-chain history](#on-chain-history-preprod).

A registrar publishes a roll of eligible voters as blinded *commitments*. Each voter can then cast exactly one ballot per proposal while proving — in zero knowledge — that they are on the roll, without revealing which member they are, and without their ballots on different proposals being linkable to each other.

The tally stays publicly auditable. The voters do not.

## Try it in 30 seconds

Requires Node 22+ and the [Compact CLI](https://docs.midnight.network) (`compact`, tested on compiler 0.31.1).

```bash
npm install
npm test      # 20 behavioural tests — compiles the contract first
npm run demo  # a narrated end-to-end election
```

No Docker, no devnet, no wallet funding. The tests and demo execute the compiled circuits in-process against the real Impact runtime, so every assert, ledger write, Merkle proof and nullifier check is the same code path that runs on-chain. Only PLONK proof generation is skipped.

That is the fastest way to read this project. To actually talk to a network, see [Using the CLI on preprod](#using-the-cli-on-preprod).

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

## Using the CLI on preprod

The same contract, driven against the live preprod network. Reads go straight to the public indexer; writes need a funded wallet and a local proof server.

**One-time setup**

```bash
npm run proof-server                              # docker: proof server on :6300
npm run cli -- address --network preprod          # print your wallet address
# fund that address at https://midnight-tmnight-preprod.nethermind.dev
```

Funding is manual — the faucet is behind a Cloudflare captcha. The CLI registers your NIGHT for DUST generation automatically on the first write.

**Run an election**

```bash
npm run cli -- deploy --network preprod           # you become the registrar

npm run cli -- identity new alice                 # local voter identities
npm run cli -- identity new bob

npm run cli -- add-voter alice --network preprod  # registrar enrols their leaves
npm run cli -- add-voter bob   --network preprod

npm run cli -- open-proposal increase-the-budget --network preprod
npm run cli -- open-voting --network preprod

npm run cli -- vote alice increase-the-budget yes --network preprod
npm run cli -- vote bob   increase-the-budget no  --network preprod

npm run cli -- status --network preprod
npm run cli -- tally increase-the-budget --network preprod
```

`--network` defaults to whatever you last used (persisted in `.midnight-state.json`), so you can usually drop it.

**Where the secrets live.** Voter secrets and blinding factors sit in `.anon-vote-identities.json` (gitignored, mode 0600); the wallet seed sits in `.midnight-state.json` (also gitignored). Keeping every identity in one file lets a single operator demo a whole election from one terminal — in a real deployment each voter runs their own copy of the CLI holding only their own entry. The on-chain privacy properties are identical either way: the contract only ever sees blinded commitments and nullifiers.

**Command reference**

| Command | Needs | Effect |
|---|---|---|
| `address` | — | Print the wallet address and faucet URL (offline) |
| `status` | indexer | Phase, roll size, proposal count, spent ballots |
| `tally <label>` | indexer | Yes/no/abstain for one proposal |
| `identity new <name>` | — | Create a local voter identity |
| `identity list` | — | List local identities and their roll commitments |
| `deploy` | wallet + proof server | Deploy the contract and become its registrar |
| `add-voter <name>` | wallet + proof server | Enrol a local identity's leaf onto the roll |
| `open-proposal <label>` | wallet + proof server | Open a proposal |
| `open-voting` / `close-voting` | wallet + proof server | Move the election between phases |
| `vote <name> <label> <yes\|no\|abstain>` | wallet + proof server | Cast an anonymous ballot |

## On-chain history (preprod)

Every step below is a real transaction against `6ad8e4e2b3b8985d4b70c44230d011f47cccd3e8be63aa23371590c37122428b`, produced by the CLI above.

| Step | Block | Transaction |
|---|---|---|
| deploy | 1754796 | `00d80403c9167ca3d514693864015471cd8de6880be0bac6dbd251ad67e7c78547` |
| enrol alice | 1754811 | `003e042757e15d83f74ca4aaf89b3182187e309714878c4e6baf5b097eed505ac7` |
| enrol bob | 1754824 | `00fefc84f3d28f48fc9b2a1753c5ecbc1eabcdad16329da6009c865aa50d744fcc` |
| open proposal `increase-the-budget` | 1754840 | `00988c5f26284d8c9b52f7319db87ca3e4f932611dc219915f3483884b6b179171` |
| open voting | 1754851 | `0047ab21d87b4a1f4e8d6f71e3b927dcec07ed2f57ab756f3b09a210780be6f070` |
| **alice votes yes** (anonymous) | 1754866 | `0043dea5b18f658b5142db82fcdcccdcc6a2232e14e630aa88ed8b24055eaef836` |
| **bob votes no** (anonymous) | 1754878 | `00b3ada290ccf0c385b636abc2c40fdb540a4ec388e58b4291bdf3570c85f72d70` |

Alice then tried to vote a second time on the same proposal. The chain rejected it — her nullifier was already spent:

```
✗ failed assert: Already voted on this proposal
```

Resulting public state:

```
phase:         voting
roll size:     2
proposals:     1
spent ballots: 2

proposal: increase-the-budget
  yes: 1   no: 1   abstain: 0
```

Two ballots, two nullifiers, an auditable 1–1 tally — and nothing on-chain linking either ballot to alice or bob.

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
src/demo.ts                   narrated election, in-process

src/cli.ts                    the CLI — command parsing and output
src/providers.ts              provider wiring + deploy/connect helpers
src/identities.ts             local registrar/voter secret store
src/network.ts                network configs, seed and deployment records
src/wallet.ts                 wallet construction and sync-state restore
src/address.ts                offline wallet-address derivation

docker-compose.yml            proof server (and a full local devnet if you want one)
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

Compiles with Compact 0.31.1 and generates prover/verifier keys for all five circuits. Deployed and exercised on **preprod** (see [On-chain history](#on-chain-history-preprod)); the same CLI was verified end-to-end on a local devnet first.

Two notes for anyone extending this:

- **The first preprod wallet sync takes about 80 minutes.** A fresh wallet scans all ~1.75M blocks from genesis; the SDK exposes no birthday or start-height option, so the only fast path is `restore()` from a serialized state — which requires finishing one full sync. After that the checkpoint in `.midnight-wallet-state/` brings startup down to about 45 seconds.
- **`npm test` and `npm run demo` compile with `--skip-zk`**, which leaves no proving keys behind. On-chain commands check for them up front and tell you to run `npm run compile`, rather than failing an hour later inside proof generation.

## License

MIT
