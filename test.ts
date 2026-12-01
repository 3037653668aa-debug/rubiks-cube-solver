// Test harness for main.ts (the make.fun Rubik's Cube solver).
// Usage: node test.ts [count] [--twist-flip] [--axes N] [--depth-start N]
//   count: number of random 16-18-move scrambles to solve (default 10)
// Generates scrambles exactly like the competition's generator describes:
// random face-turn scrambles of 16-18 moves with no cancelling neighbours
// (consecutive moves on different faces). Verifies every solution by applying
// it to the scrambled cube and checking the cube is solved. Reports move
// counts, timing, and a determinism check (same input solved twice).

import {
  solveCube,
  buildTables,
  faceletToCubie,
  cubieToFacelet,
  applyMove,
  solvedCubie,
  isSolvedCubie,
  MOVE_NAMES,
  DEFAULT_OPTIONS,
} from "./main.ts";
import type { SolveOptions } from "./main.ts";

// Deterministic PRNG (mulberry32) so test runs are reproducible.
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FACES = ["U", "R", "F", "D", "L", "B"];

// Generate a random scramble of `len` moves, no two consecutive on the same face.
function randomScramble(rng: () => number, len: number): number[] {
  const moves: number[] = [];
  let prevFace = -1;
  for (let i = 0; i < len; i++) {
    let face = Math.floor(rng() * 6);
    while (face === prevFace) face = Math.floor(rng() * 6);
    const power = Math.floor(rng() * 3);
    moves.push(face * 3 + power);
    prevFace = face;
  }
  return moves;
}

function scrambleToFacelets(moves: number[]): string {
  const c = solvedCubie();
  for (const m of moves) applyMove(c, m);
  return cubieToFacelet(c);
}

function verifySolution(facelets: string, solutionText: string): boolean {
  const c = faceletToCubie(facelets);
  if (solutionText.trim() === "") return isSolvedCubie(c);
  for (const tok of solutionText.trim().split(/\s+/)) {
    const idx = MOVE_NAMES.indexOf(tok);
    if (idx < 0) return false;
    applyMove(c, idx);
  }
  return isSolvedCubie(c);
}

function main(): void {
  const args = process.argv.slice(2);
  let count = 10;
  const opts: SolveOptions = { ...DEFAULT_OPTIONS };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--twist-flip") opts.useTwistFlip = true;
    else if (args[i] === "--axes") opts.axes = Number(args[++i]);
    else if (args[i] === "--depth-start") opts.maxDepthStart = Number(args[++i]);
    else if (args[i] === "--budget") opts.nodeBudgetPerDepth = Number(args[++i]);
    else if (/^\d+$/.test(args[i])) count = Number(args[i]);
  }

  let failures = 0;
  const ok = (name: string, cond: boolean): void => {
    console.log(`${cond ? "PASS" : "FAIL"}  ${name}`);
    if (!cond) failures++;
  };

  // ---- Unit checks: move tables (move applied 4x == identity) ----
  for (let m = 0; m < 18; m++) {
    const c = solvedCubie();
    for (let i = 0; i < 4; i++) applyMove(c, m);
    if (!isSolvedCubie(c)) {
      ok(`move ${MOVE_NAMES[m]} x4 == identity`, false);
      failures++;
      break;
    }
  }
  ok("all 18 moves x4 == identity", failures === 0);

  // ---- Unit checks: facelet <-> cubie round trip ----
  {
    const rng = mulberry32(12345);
    let good = true;
    for (let i = 0; i < 200; i++) {
      const len = 16 + Math.floor(rng() * 3);
      const f = scrambleToFacelets(randomScramble(rng, len));
      if (cubieToFacelet(faceletToCubie(f)) !== f) {
        good = false;
        console.log("  round-trip mismatch:", f);
        break;
      }
    }
    ok("facelet<->cubie round trip (200 random scrambles)", good);
  }

  // ---- Unit checks: trivial cubes ----
  {
    const solved = solveCube("UUUUUUUUURRRRRRRRRFFFFFFFFFDDDDDDDDDLLLLLLLLLBBBBBBBBB", opts);
    ok("solved cube -> 0 moves", solved.length === 0);
    const u = solveCube(scrambleToFacelets([0]), opts); // single U
    ok("single U -> 1 move", u.length === 1 && verifySolution(scrambleToFacelets([0]), u.text));
    const r2 = solveCube(scrambleToFacelets([4]), opts); // single R2
    ok("single R2 -> 1 move", r2.length === 1 && verifySolution(scrambleToFacelets([4]), r2.text));
  }

  // ---- Build tables (timed) ----
  const tBuild0 = Date.now();
  buildTables(opts.useTwistFlip);
  const buildMs = Date.now() - tBuild0;
  console.log(`\ntable build: ${buildMs} ms (twistFlip=${opts.useTwistFlip})`);

  // ---- Solve random scrambles ----
  const rng = mulberry32(20261129);
  const lengths: number[] = [];
  const times: number[] = [];
  const scrambleLens: number[] = [];
  let allVerified = true;
  let anyFallback = false;
  let worstMs = 0;
  for (let i = 0; i < count; i++) {
    const slen = 16 + Math.floor(rng() * 3);
    const scr = randomScramble(rng, slen);
    const facelets = scrambleToFacelets(scr);
    const t0 = Date.now();
    const res = solveCube(facelets, opts);
    const ms = Date.now() - t0;
    const verified = verifySolution(facelets, res.text);
    if (!verified) allVerified = false;
    if (res.fallback) anyFallback = true;
    lengths.push(res.length);
    times.push(ms);
    scrambleLens.push(slen);
    if (ms > worstMs) worstMs = ms;
    console.log(
      `#${i + 1} scramble=${slen} -> ${res.length} moves in ${ms} ms ` +
        `(axis ${res.axis}, depth ${res.depth}, ${res.nodes} nodes${res.fallback ? ", FALLBACK" : ""}) ` +
        `verified=${verified}  [${res.text}]`,
    );
  }
  const avgLen = lengths.reduce((a, b) => a + b, 0) / lengths.length;
  const maxLen = Math.max(...lengths);
  const avgMs = times.reduce((a, b) => a + b, 0) / times.length;
  const totalMs = times.reduce((a, b) => a + b, 0);
  console.log(`\n--- summary (${count} cubes) ---`);
  console.log(`solution length: avg ${avgLen.toFixed(2)}, max ${maxLen}`);
  console.log(`solve time: avg ${avgMs.toFixed(0)} ms, worst ${worstMs} ms, total ${totalMs} ms`);
  console.log(`table build: ${buildMs} ms (once per process)`);
  console.log(
    `estimated 10-cube total if run once per cube (build+solve each): ${(buildMs + avgMs) * 10} ms`,
  );
  console.log(
    `estimated 10-cube total if run once for all 10 (build once): ${buildMs + totalMs} ms`,
  );
  ok("all solutions verified", allVerified);
  ok("no fallback used", !anyFallback);

  // ---- Determinism: solve the same cube twice, byte-identical ----
  {
    const rng2 = mulberry32(777);
    const facelets = scrambleToFacelets(randomScramble(rng2, 17));
    const a = solveCube(facelets, opts);
    const b = solveCube(facelets, opts);
    ok("determinism (same input twice -> identical output)", a.text === b.text);
    if (a.text !== b.text) {
      console.log("  first: ", a.text);
      console.log("  second:", b.text);
    }
  }

  console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
