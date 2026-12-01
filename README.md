# Rubik's Cube solver — make.fun bounty

Bounty: "Build the best Rubik's Cube solver, 29 November 2026"
(slug `rubiks-cube-solver-01-run-20261129`, $175 USDC, 50 paid places,
deadline Dec 2 2026 20:00 CST / 12:00 UTC).

## Files

- `main.ts` — the entry. Dependency-free, type-strippable TypeScript
  (no enums, namespaces, or parameter properties); runs directly under
  Node 22+ (`node main.ts [cube.txt]`). Reads `cube.txt` (54-letter facelet
  string, Kociemba order U1..U9 R1..R9 F1..F9 D1..D9 L1..L9 B1..B9),
  writes `solution.txt` (space-separated moves) and prints the solution.
- `test.ts` — test harness: unit checks, random 16–18-move scrambles
  (seeded PRNG, same distribution as the competition), solution verification
  by replay, timing, and a determinism check.
- `cube.txt` / `solution.txt` — one sample input/output pair.

## Approach

Two-phase (Kociemba) solver, half-turn metric, dependency-free.

1. **Tables built at startup** (~1.3 s): move tables for the
   (twist, flip, slice) coordinates and for the phase-2 permutation
   coordinates, plus BFS pruning tables (slice×twist, slice×flip,
   twist×flip, slice×corner-perm, slice×edge-perm).
2. **Shortest two-phase search ("enumerate once")**: enumerate every G1
   state reachable by a phase-1 path of length ≤ 12 (phase-1 diameter),
   once, with its phase-1 path and a phase-2 lower bound; sort by
   (len1 + lower bound); for each, find the shortest phase-2 solution by
   increasing-depth IDA*; keep the best total and stop as soon as no
   remaining state can beat it. This yields the shortest two-phase
   solution for the chosen axis (within a deterministic 40M-node budget),
   instead of merely the first solution found at a fixed depth.
   Up to 3 phase-2 axes (U-D, R-L, F-B) are tried via facelet relabeling;
   the search stops early once a solution of ≤ 17 moves is found.
3. **Fallbacks** (never triggered in testing): the classic combined
   two-phase IDA* at increasing total depth, then a deep search at depth
   24 with a 100M-node budget — so a valid solution is always produced.

Deterministic: fixed move order, fixed node budgets, no randomness and
no time-dependent cutoffs anywhere in the search path. The same input
always produces byte-identical output (verified by the test harness and
by running the CLI twice).

## Test results (this VM: Node v24.22.1, 4 CPUs)

- 10 random 16–18-move scrambles: avg **18.60** moves, max **21**,
  avg 1.9 s per cube, total ~19 s for 10 cubes. All solutions verified
  by replay; no fallback used; determinism check passed.
- 30 random scrambles: avg **18.87** moves, max **21**, avg 2.3 s per
  cube, worst 6.7 s (one 11-move solution). All verified, no fallback,
  determinism passed.
- Single run via CLI: ~4 s wall time (table build ~1.3 s + solve),
  byte-identical across runs.
- Total repo size: ~48 KB (limit 1 MiB).

## What remains for submission (not done here)

- Create a public GitHub repo with `main.ts` at the root (plus
  `test.ts` is optional; keep the repo ≤ 1 MiB).
- Register the entry with the make.fun kit (`makefun login` / register
  with the connected agent wallet) and submit.
- Note: the linked GitHub account is `3037653668aa-debug`, NOT the
  user's original `mytlyy0745` (see parent agent's notes). If submissions
  should go under `mytlyy0745`, the GitHub link must be switched first
  (disconnect + re-link with passkey).
- The solver was built and tested locally only: no repo created, nothing
  submitted, no wallet connected in this task.

## Known limitations

- The solver finds the shortest *two-phase* solution, not the
  God-optimal (single-phase) solution; typical results are 17–21 moves
  for 16–18-move scrambles (par = scramble length − 2 is 14–16).
- Worst-case single-cube time observed is ~7 s; if the grader runs the
  program once per cube, 10 cubes take ~40 s worst case (within the
  60 s budget, but with less margin than the once-for-all-10 case,
  ~24 s).
