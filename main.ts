// Rubik's Cube solver for the make.fun bounty
// "Build the best Rubik's Cube solver, 29 November 2026" (rubiks-cube-solver-01-run-20261129)
//
// Two-phase (Kociemba) solver, dependency-free, type-strippable TypeScript.
// Runs under Node 22+ as:  node main.ts        (set mode: answers every instance
//   in MAKEFUN_INPUT_DIR, default /input, writing MAKEFUN_OUTPUT_DIR, default
//   /output, one <id>/solution.txt per instance; this is the grader contract)
//   or:                    node main.ts <path>  (single-cube mode, local testing:
//   reads <path> as the cube file, writes solution.txt next to it)
//
// I/O contract (competition.yaml / the kit's starter and baseline):
//   - Set mode: input <id>/cube.txt, a 54-letter facelet string in Kociemba order
//     (U1..U9 R1..R9 F1..F9 D1..D9 L1..L9 B1..B9), letters U/R/F/D/L/B.
//   - Output: <id>/solution.txt with space-separated moves (U, U2, U', ...),
//     half-turn metric, UTF-8, at most 1,024 bytes; the program creates the
//     output directories itself. One invocation answers the whole set of 10.
//   - The grader budgets 60 s wall for the whole set in one run, and runs the
//     program twice: both runs must write byte-identical outputs.
//   - Fully deterministic: fixed move order, fixed node budgets, no randomness,
//     no time-dependent cutoffs. Two runs on the same input write identical bytes.
//     (The wall clock is never read in the set path.)
//
// Method: two-phase search (phase 1 -> G1 subgroup, phase 2 -> solved) with
// increasing total depth, so the first solution found is the shortest two-phase
// solution (in the half-turn metric). Pruning tables are generated at startup
// (move tables + BFS pruning tables). Optionally the search is repeated with the
// phase-2 axis rotated (3 axes), which can find shorter two-phase solutions.

import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";

// ---------------------------------------------------------------------------
// Faces, moves
// ---------------------------------------------------------------------------
// Faces: U=0, R=1, F=2, D=3, L=4, B=5
// Move index m = face*3 + power, power: 0 = clockwise, 1 = 180, 2 = counter-clockwise.
// The 18 moves in order: U U2 U' R R2 R' F F2 F' D D2 D' L L2 L' B B2 B'
const MOVE_NAMES: string[] = [
  "U", "U2", "U'", "R", "R2", "R'", "F", "F2", "F'",
  "D", "D2", "D'", "L", "L2", "L'", "B", "B2", "B'",
];
const FACE_OF_MOVE: number[] = [
  0, 0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3, 4, 4, 4, 5, 5, 5,
];
// Phase-2 moves (quarter turns of U/D, half turns everywhere): indices into the 18.
const PHASE2_MOVES: number[] = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
const OPP_FACE: number[] = [3, 4, 5, 0, 1, 2]; // U<->D, R<->L, F<->B

// ---------------------------------------------------------------------------
// Cubie model (Kociemba)
// Corners: URF=0, UFL=1, ULB=2, UBR=3, DFR=4, DLF=5, DBL=6, DRB=7
// Edges:   UR=0, UF=1, UL=2, UB=3, DR=4, DF=5, DL=6, DB=7, FR=8, FL=9, BL=10, BR=11
// A move table entry says: newCp[i] = cp[moveCp[i]], newCo[i] = (co[moveCp[i]] + moveCo[i]) % 3, etc.
// ---------------------------------------------------------------------------
const MOVE_CP: number[][] = [
  [3, 0, 1, 2, 4, 5, 6, 7], // U
  [4, 1, 2, 0, 7, 5, 6, 3], // R
  [1, 5, 2, 3, 0, 4, 6, 7], // F
  [0, 1, 2, 3, 5, 6, 7, 4], // D
  [0, 2, 6, 3, 4, 1, 5, 7], // L
  [0, 1, 3, 7, 4, 5, 2, 6], // B
];
const MOVE_CO: number[][] = [
  [0, 0, 0, 0, 0, 0, 0, 0], // U
  [2, 0, 0, 1, 1, 0, 0, 2], // R
  [1, 2, 0, 0, 2, 1, 0, 0], // F
  [0, 0, 0, 0, 0, 0, 0, 0], // D
  [0, 1, 2, 0, 0, 2, 1, 0], // L
  [0, 0, 1, 2, 0, 0, 2, 1], // B
];
const MOVE_EP: number[][] = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], // U
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], // R
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], // F
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], // D
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], // L
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], // B
];
const MOVE_EO: number[][] = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], // U
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], // R
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0], // F
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], // D
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], // L
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1], // B
];

// ---------------------------------------------------------------------------
// Binomial coefficients C(n,k), n <= 12
// ---------------------------------------------------------------------------
const CNK: number[][] = [];
for (let n = 0; n <= 12; n++) {
  CNK[n] = [];
  for (let k = 0; k <= 12; k++) {
    if (k === 0 || k === n) CNK[n][k] = 1;
    else if (k > n) CNK[n][k] = 0;
    else CNK[n][k] = CNK[n - 1][k - 1] + CNK[n - 1][k];
  }
}

// ---------------------------------------------------------------------------
// Coordinate conversions
// ---------------------------------------------------------------------------
// Corner twist: base-3 number of co[0..6] (co[7] is determined by the sum mod 3).
function twistFromCo(co: number[]): number {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}
function coFromTwist(t: number, co: number[]): void {
  let s = 0;
  for (let i = 6; i >= 0; i--) {
    co[i] = t % 3;
    t = (t / 3) | 0;
    s += co[i];
  }
  co[7] = (3 - (s % 3)) % 3;
}
// Edge flip: base-2 number of eo[0..10] (eo[11] is the parity bit).
function flipFromEo(eo: number[]): number {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + eo[i];
  return f;
}
function eoFromFlip(f: number, eo: number[]): void {
  let s = 0;
  for (let i = 10; i >= 0; i--) {
    eo[i] = f % 2;
    f = (f / 2) | 0;
    s += eo[i];
  }
  eo[11] = s % 2;
}
// Slice: combinadic rank of the positions of the 4 middle-slice edges (ep 8..11).
// Positions p0<p1<p2<p3 -> rank = C(p0,1)+C(p1,2)+C(p2,3)+C(p3,4), range 0..494.
// The coordinate is stored inverted (494 - rank) so the solved cube has slice 0.
function sliceFromEp(ep: number[]): number {
  let idx = 0;
  let k = 0;
  for (let i = 0; i < 12; i++) {
    if (ep[i] >= 8) {
      idx += CNK[i][k + 1];
      k++;
    }
  }
  return 494 - idx;
}
// Inverse of sliceFromEp: positions of the 4 slice edges, ascending.
function slicePositions(idx: number): number[] {
  const pos: number[] = [];
  let rem = 494 - idx;
  for (let k = 4; k >= 1; k--) {
    let p = k - 1;
    while (p + 1 <= 11 && CNK[p + 1][k] <= rem) p++;
    pos.push(p);
    rem -= CNK[p][k];
  }
  pos.reverse();
  return pos;
}
// Lehmer code (factorial number system) for a permutation of 0..n-1.
function permToIndex(p: number[]): number {
  const n = p.length;
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let k = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) k++;
    idx = idx * (n - i) + k;
  }
  return idx;
}
function indexToPerm(idx: number, n: number, out: number[]): void {
  // Build the Lehmer code digits, then reconstruct the permutation.
  const digits: number[] = new Array(n);
  let v = idx;
  for (let i = n - 1; i >= 0; i--) {
    digits[i] = v % (n - i);
    v = (v / (n - i)) | 0;
  }
  const avail: number[] = [];
  for (let i = 0; i < n; i++) avail.push(i);
  for (let i = 0; i < n; i++) out[i] = avail.splice(digits[i], 1)[0];
}
// Corner permutation (0..40319) from cp.
function cornPermFromCp(cp: number[]): number {
  return permToIndex(cp);
}
// Edge permutation of the 8 U/D edges (positions 0..7, values 0..7), 0..40319.
function edgePermFromEp(ep: number[]): number {
  const p: number[] = new Array(8);
  for (let i = 0; i < 8; i++) p[i] = ep[i];
  return permToIndex(p);
}
// Slice permutation: order of the 4 slice edges (values 8..11) in positions 8..11, 0..23.
function slicePermFromEp(ep: number[]): number {
  const p: number[] = new Array(4);
  for (let i = 0; i < 4; i++) p[i] = ep[8 + i] - 8;
  return permToIndex(p);
}

// ---------------------------------------------------------------------------
// Facelet conversions (Kociemba order: U1..U9 R1..R9 F1..F9 D1..D9 L1..L9 B1..B9)
// ---------------------------------------------------------------------------
const CENTER_FACELET: number[] = [4, 13, 22, 31, 40, 49];
const CORNER_FACELET: number[][] = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET: number[][] = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR: string[][] = [
  ["U", "R", "F"], ["U", "F", "L"], ["U", "L", "B"], ["U", "B", "R"],
  ["D", "F", "R"], ["D", "L", "F"], ["D", "B", "L"], ["D", "R", "B"],
];
const EDGE_COLOR: string[][] = [
  ["U", "R"], ["U", "F"], ["U", "L"], ["U", "B"],
  ["D", "R"], ["D", "F"], ["D", "L"], ["D", "B"],
  ["F", "R"], ["F", "L"], ["B", "L"], ["B", "R"],
];
const FACE_LETTERS = "URFDLB";

interface Cubie {
  cp: number[];
  co: number[];
  ep: number[];
  eo: number[];
}

function solvedCubie(): Cubie {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

// Apply one clockwise face turn (face 0..5) to a cubie, in place (via temp arrays).
function applyFaceTurn(c: Cubie, face: number): void {
  const mcp = MOVE_CP[face];
  const mco = MOVE_CO[face];
  const mep = MOVE_EP[face];
  const meo = MOVE_EO[face];
  const ncp = new Array(8);
  const nco = new Array(8);
  const nep = new Array(12);
  const neo = new Array(12);
  for (let i = 0; i < 8; i++) {
    ncp[i] = c.cp[mcp[i]];
    nco[i] = (c.co[mcp[i]] + mco[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    nep[i] = c.ep[mep[i]];
    neo[i] = (c.eo[mep[i]] + meo[i]) % 2;
  }
  c.cp = ncp;
  c.co = nco;
  c.ep = nep;
  c.eo = neo;
}

// Apply a move (index 0..17) to a cubie, in place.
function applyMove(c: Cubie, m: number): void {
  const face = FACE_OF_MOVE[m];
  const power = m % 3;
  const times = power + 1;
  for (let i = 0; i < times; i++) applyFaceTurn(c, face);
}

function cubieToFacelet(c: Cubie): string {
  const f: string[] = new Array(54);
  for (let i = 0; i < 6; i++) f[CENTER_FACELET[i]] = FACE_LETTERS[i];
  for (let i = 0; i < 8; i++) {
    const corner = c.cp[i];
    const ori = c.co[i];
    for (let k = 0; k < 3; k++) {
      f[CORNER_FACELET[i][(k + ori) % 3]] = CORNER_COLOR[corner][k];
    }
  }
  for (let i = 0; i < 12; i++) {
    const edge = c.ep[i];
    const ori = c.eo[i];
    for (let k = 0; k < 2; k++) {
      f[EDGE_FACELET[i][(k + ori) % 2]] = EDGE_COLOR[edge][k];
    }
  }
  return f.join("");
}

function faceletToCubie(s: string): Cubie {
  const c = solvedCubie();
  // Centers (not needed for solving, but validate orientation is fixed).
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    for (; ori < 3; ori++) {
      const ch = s[CORNER_FACELET[i][ori]];
      if (ch === "U" || ch === "D") break;
    }
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    for (let j = 0; j < 8; j++) {
      if (col1 === CORNER_COLOR[j][1] && col2 === CORNER_COLOR[j][2]) {
        c.cp[i] = j;
        c.co[i] = ori % 3;
      }
    }
  }
  for (let i = 0; i < 12; i++) {
    for (let j = 0; j < 12; j++) {
      if (
        s[EDGE_FACELET[i][0]] === EDGE_COLOR[j][0] &&
        s[EDGE_FACELET[i][1]] === EDGE_COLOR[j][1]
      ) {
        c.ep[i] = j;
        c.eo[i] = 0;
        break;
      }
      if (
        s[EDGE_FACELET[i][0]] === EDGE_COLOR[j][1] &&
        s[EDGE_FACELET[i][1]] === EDGE_COLOR[j][0]
      ) {
        c.ep[i] = j;
        c.eo[i] = 1;
        break;
      }
    }
  }
  return c;
}

// Is the cubie solved?
function isSolvedCubie(c: Cubie): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Move tables (generated at startup from the cubie definitions)
// ---------------------------------------------------------------------------

// Apply one clockwise face turn to a corner-orientation array, in place.
function applyFaceToCo(co: number[], face: number): void {
  const mcp = MOVE_CP[face];
  const mco = MOVE_CO[face];
  const t0 = co[mcp[0]], t1 = co[mcp[1]], t2 = co[mcp[2]], t3 = co[mcp[3]];
  const t4 = co[mcp[4]], t5 = co[mcp[5]], t6 = co[mcp[6]], t7 = co[mcp[7]];
  co[0] = (t0 + mco[0]) % 3; co[1] = (t1 + mco[1]) % 3;
  co[2] = (t2 + mco[2]) % 3; co[3] = (t3 + mco[3]) % 3;
  co[4] = (t4 + mco[4]) % 3; co[5] = (t5 + mco[5]) % 3;
  co[6] = (t6 + mco[6]) % 3; co[7] = (t7 + mco[7]) % 3;
}
// Apply one clockwise face turn to an edge-orientation array, in place.
function applyFaceToEo(eo: number[], face: number): void {
  const mep = MOVE_EP[face];
  const meo = MOVE_EO[face];
  const t: number[] = new Array(12);
  for (let i = 0; i < 12; i++) t[i] = eo[mep[i]];
  for (let i = 0; i < 12; i++) eo[i] = (t[i] + meo[i]) % 2;
}
// Apply one clockwise face turn to an edge-permutation array, in place.
function applyFaceToEp(ep: number[], face: number): void {
  const mep = MOVE_EP[face];
  const t: number[] = new Array(12);
  for (let i = 0; i < 12; i++) t[i] = ep[mep[i]];
  for (let i = 0; i < 12; i++) ep[i] = t[i];
}
// Apply one clockwise face turn to a corner-permutation array, in place.
function applyFaceToCp(cp: number[], face: number): void {
  const mcp = MOVE_CP[face];
  const t: number[] = new Array(8);
  for (let i = 0; i < 8; i++) t[i] = cp[mcp[i]];
  for (let i = 0; i < 8; i++) cp[i] = t[i];
}
// Apply a move (0..17) to a co/eo/ep/cp array, in place.
function applyMoveToCo(co: number[], m: number): void {
  const face = FACE_OF_MOVE[m];
  const times = (m % 3) + 1;
  for (let i = 0; i < times; i++) applyFaceToCo(co, face);
}
function applyMoveToEo(eo: number[], m: number): void {
  const face = FACE_OF_MOVE[m];
  const times = (m % 3) + 1;
  for (let i = 0; i < times; i++) applyFaceToEo(eo, face);
}
function applyMoveToEp(ep: number[], m: number): void {
  const face = FACE_OF_MOVE[m];
  const times = (m % 3) + 1;
  for (let i = 0; i < times; i++) applyFaceToEp(ep, face);
}
function applyMoveToCp(cp: number[], m: number): void {
  const face = FACE_OF_MOVE[m];
  const times = (m % 3) + 1;
  for (let i = 0; i < times; i++) applyFaceToCp(cp, face);
}

interface Tables {
  twistMove: Int32Array; // 2187 x 18 (phase-1 moves)
  flipMove: Int32Array; // 2048 x 18
  sliceMove: Int32Array; // 495 x 18
  cornPermMove2: Int32Array; // 40320 x 10 (phase-2 moves)
  edgePermMove2: Int32Array; // 40320 x 10
  slicePermMove2: Int32Array; // 24 x 10
  sliceTwistPrun: Uint8Array; // 495 x 2187
  sliceFlipPrun: Uint8Array; // 495 x 2048
  twistFlipPrun: Uint8Array | null; // 2187 x 2048 (optional, expensive to build)
  sliceCornPrun: Uint8Array; // 24 x 40320
  sliceEdgePrun: Uint8Array; // 24 x 40320
}

function buildMoveTables(): {
  twistMove: Int32Array;
  flipMove: Int32Array;
  sliceMove: Int32Array;
  cornPermMove2: Int32Array;
  edgePermMove2: Int32Array;
  slicePermMove2: Int32Array;
} {
  const twistMove = new Int32Array(2187 * 18);
  const flipMove = new Int32Array(2048 * 18);
  const sliceMove = new Int32Array(495 * 18);
  const cornPermMove2 = new Int32Array(40320 * 10);
  const edgePermMove2 = new Int32Array(40320 * 10);
  const slicePermMove2 = new Int32Array(24 * 10);

  // Twist move table.
  {
    const co: number[] = new Array(8);
    const co2: number[] = new Array(8);
    for (let t = 0; t < 2187; t++) {
      coFromTwist(t, co);
      for (let m = 0; m < 18; m++) {
        for (let i = 0; i < 8; i++) co2[i] = co[i];
        applyMoveToCo(co2, m);
        twistMove[t * 18 + m] = twistFromCo(co2);
      }
    }
  }
  // Flip move table.
  {
    const eo: number[] = new Array(12);
    const eo2: number[] = new Array(12);
    for (let f = 0; f < 2048; f++) {
      eoFromFlip(f, eo);
      for (let m = 0; m < 18; m++) {
        for (let i = 0; i < 12; i++) eo2[i] = eo[i];
        applyMoveToEo(eo2, m);
        flipMove[f * 18 + m] = flipFromEo(eo2);
      }
    }
  }
  // Slice move table (representative edge permutation per slice index).
  {
    const ep: number[] = new Array(12);
    const ep2: number[] = new Array(12);
    for (let s = 0; s < 495; s++) {
      const pos = slicePositions(s);
      const isSlice: boolean[] = new Array(12).fill(false);
      for (const p of pos) isSlice[p] = true;
      let si = 0;
      let ui = 0;
      for (let i = 0; i < 12; i++) {
        if (isSlice[i]) ep[i] = 8 + si++;
        else ep[i] = ui++;
      }
      for (let m = 0; m < 18; m++) {
        for (let i = 0; i < 12; i++) ep2[i] = ep[i];
        applyMoveToEp(ep2, m);
        sliceMove[s * 18 + m] = sliceFromEp(ep2);
      }
    }
  }
  // Phase-2 corner-permutation move table (10 moves only; phase-2 moves keep
  // corners in corner positions, so this coordinate is well defined).
  {
    const cp: number[] = new Array(8);
    const cp2: number[] = new Array(8);
    for (let idx = 0; idx < 40320; idx++) {
      indexToPerm(idx, 8, cp);
      for (let j = 0; j < 10; j++) {
        for (let i = 0; i < 8; i++) cp2[i] = cp[i];
        applyMoveToCp(cp2, PHASE2_MOVES[j]);
        cornPermMove2[idx * 10 + j] = permToIndex(cp2);
      }
    }
  }
  // Phase-2 edge-permutation (U/D edges) move table (10 moves). Phase-2 moves
  // preserve the U/D vs middle-slice split, so this coordinate is well defined.
  {
    const ep: number[] = new Array(12);
    const ep2: number[] = new Array(12);
    for (let idx = 0; idx < 40320; idx++) {
      indexToPerm(idx, 8, ep);
      ep[8] = 8; ep[9] = 9; ep[10] = 10; ep[11] = 11;
      for (let j = 0; j < 10; j++) {
        for (let i = 0; i < 12; i++) ep2[i] = ep[i];
        applyMoveToEp(ep2, PHASE2_MOVES[j]);
        edgePermMove2[idx * 10 + j] = edgePermFromEp(ep2);
      }
    }
  }
  // Phase-2 slice-permutation move table (10 moves).
  {
    const ep: number[] = new Array(12);
    const ep2: number[] = new Array(12);
    for (let idx = 0; idx < 24; idx++) {
      const sp: number[] = new Array(4);
      indexToPerm(idx, 4, sp);
      for (let i = 0; i < 8; i++) ep[i] = i;
      for (let i = 0; i < 4; i++) ep[8 + i] = 8 + sp[i];
      for (let j = 0; j < 10; j++) {
        for (let i = 0; i < 12; i++) ep2[i] = ep[i];
        applyMoveToEp(ep2, PHASE2_MOVES[j]);
        slicePermMove2[idx * 10 + j] = slicePermFromEp(ep2);
      }
    }
  }
  return { twistMove, flipMove, sliceMove, cornPermMove2, edgePermMove2, slicePermMove2 };
}

// Generic BFS pruning table over a product of two coordinates.
// state = a * sizeB + b; move tables are flat [coord * moveCount + m].
function bfsPrune(
  sizeA: number,
  sizeB: number,
  moveA: Int32Array,
  moveB: Int32Array,
  moveCount: number,
): Uint8Array {
  const n = sizeA * sizeB;
  const depth = new Uint8Array(n);
  depth.fill(255);
  depth[0] = 0;
  const queue = new Int32Array(n);
  queue[0] = 0;
  let qh = 0;
  let qt = 1;
  while (qh < qt) {
    const s = queue[qh++];
    const d = depth[s];
    const a = (s / sizeB) | 0;
    const b = s - a * sizeB;
    const baseA = a * moveCount;
    const baseB = b * moveCount;
    for (let m = 0; m < moveCount; m++) {
      const ns = moveA[baseA + m] * sizeB + moveB[baseB + m];
      if (depth[ns] === 255) {
        depth[ns] = d + 1;
        queue[qt++] = ns;
      }
    }
  }
  return depth;
}

let cachedTables: Tables | null = null;
let cachedUseTwistFlip = false;

// Build all tables. useTwistFlip enables the large (2187x2048) phase-1 pruning
// table: stronger pruning, but ~1-2 s extra build time.
function buildTables(useTwistFlip: boolean): Tables {
  // Cache is keyed on the flag: tables built without the twist-flip table
  // must not be returned when it is requested (and vice versa).
  if (cachedTables && cachedUseTwistFlip === useTwistFlip) return cachedTables;
  const mt = buildMoveTables();
  const sliceTwistPrun = bfsPrune(495, 2187, mt.sliceMove, mt.twistMove, 18);
  const sliceFlipPrun = bfsPrune(495, 2048, mt.sliceMove, mt.flipMove, 18);
  const twistFlipPrun = useTwistFlip
    ? bfsPrune(2187, 2048, mt.twistMove, mt.flipMove, 18)
    : null;
  const sliceCornPrun = bfsPrune(24, 40320, mt.slicePermMove2, mt.cornPermMove2, 10);
  const sliceEdgePrun = bfsPrune(24, 40320, mt.slicePermMove2, mt.edgePermMove2, 10);
  cachedTables = {
    twistMove: mt.twistMove,
    flipMove: mt.flipMove,
    sliceMove: mt.sliceMove,
    cornPermMove2: mt.cornPermMove2,
    edgePermMove2: mt.edgePermMove2,
    slicePermMove2: mt.slicePermMove2,
    sliceTwistPrun,
    sliceFlipPrun,
    twistFlipPrun,
    sliceCornPrun,
    sliceEdgePrun,
  };
  cachedUseTwistFlip = useTwistFlip;
  return cachedTables;
}

// ---------------------------------------------------------------------------
// Search (two-phase IDA*)
// ---------------------------------------------------------------------------

interface SolveOptions {
  useTwistFlip: boolean; // use the large (2187x2048) phase-1 pruning table
  maxDepthStart: number; // first total depth to try
  maxDepthEnd: number; // last total depth to try
  nodeBudgetPerDepth: number; // deterministic node cap per (depth, axis) search, 0 = unlimited
  nodeBudget: number; // deterministic total node cap for the shortest search, 0 = unlimited
  axes: number; // 1 or 3: how many phase-2 axes to try
  goodEnough: number; // stop trying other axes once a solution this short is found
}

const DEFAULT_OPTIONS: SolveOptions = {
  useTwistFlip: true,
  maxDepthStart: 1,
  maxDepthEnd: 24,
  nodeBudgetPerDepth: 3000000,
  nodeBudget: 40000000,
  axes: 3,
  goodEnough: 17,
};

interface SearchOutcome {
  moves: number[] | null;
  nodes: number;
  nodes1: number;
  nodes2: number;
  g1Nodes: number;
  budgetExceeded: boolean;
}

// One two-phase search with a fixed total depth limit. Returns the move list
// (as 0..17 indices) or null. Deterministic: fixed move order, fixed node cap.
function searchOnce(
  t: Tables,
  cubie: Cubie,
  maxDepth: number,
  nodeBudget: number,
): SearchOutcome {
  const twistMove = t.twistMove;
  const flipMove = t.flipMove;
  const sliceMove = t.sliceMove;
  const cornPermMove2 = t.cornPermMove2;
  const edgePermMove2 = t.edgePermMove2;
  const slicePermMove2 = t.slicePermMove2;
  const sliceTwistPrun = t.sliceTwistPrun;
  const sliceFlipPrun = t.sliceFlipPrun;
  const twistFlipPrun = t.twistFlipPrun;
  const sliceCornPrun = t.sliceCornPrun;
  const sliceEdgePrun = t.sliceEdgePrun;

  // Phase-1 tracks only the (twist, flip, slice) coordinates via move tables
  // (3 lookups per move). The cubie (corner/edge permutations) is NOT tracked
  // per node: when a G1 state is reached, the move path is replayed once to
  // recover the cubie and compute the phase-2 coordinates. This is much
  // cheaper than updating two permutation arrays at every phase-1 node.
  const path: number[] = new Array(32).fill(0);
  let pathLen = 0;
  let nodes = 0;
  let nodes1 = 0;
  let nodes2 = 0;
  let g1Nodes = 0;
  let budgetExceeded = false;

  // Replay the current phase-1 path on the ORIGINAL (scrambled) cubie to
  // recover the G1 state. The phase-1 path is the sequence of moves applied
  // to the scrambled cube, so the replay must start from that cube -- NOT
  // from a solved cube (replaying on solved gives a different state, which
  // made phase 2 solve the wrong G1 state and return invalid solutions).
  const startCubie: Cubie = {
    cp: cubie.cp.slice(),
    co: cubie.co.slice(),
    ep: cubie.ep.slice(),
    eo: cubie.eo.slice(),
  };
  function cubieAtG1(): Cubie {
    const c: Cubie = {
      cp: startCubie.cp.slice(),
      co: startCubie.co.slice(),
      ep: startCubie.ep.slice(),
      eo: startCubie.eo.slice(),
    };
    for (let i = 0; i < pathLen; i++) applyMove(c, path[i]);
    return c;
  }

  function dfs2(
    cpPerm: number,
    epPerm: number,
    spPerm: number,
    depth: number,
    prevFace: number,
  ): boolean {
    nodes++;
    nodes2++;
    if (nodeBudget > 0 && nodes > nodeBudget) {
      budgetExceeded = true;
      return false;
    }
    let pr = sliceCornPrun[spPerm * 40320 + cpPerm];
    const p2 = sliceEdgePrun[spPerm * 40320 + epPerm];
    if (p2 > pr) pr = p2;
    if (pr > maxDepth - depth) return false;
    if (cpPerm === 0 && epPerm === 0 && spPerm === 0) return true;
    for (let j = 0; j < 10; j++) {
      const m = PHASE2_MOVES[j];
      const f = FACE_OF_MOVE[m];
      if (f === prevFace) continue;
      if (prevFace >= 0 && f === OPP_FACE[prevFace] && f < prevFace) continue;
      const ncp = cornPermMove2[cpPerm * 10 + j];
      const nep = edgePermMove2[epPerm * 10 + j];
      const nsp = slicePermMove2[spPerm * 10 + j];
      path[pathLen++] = m;
      if (dfs2(ncp, nep, nsp, depth + 1, f)) return true;
      pathLen--;
      if (budgetExceeded) return false;
    }
    return false;
  }

  function dfs1(
    tw: number,
    fl: number,
    sl: number,
    depth: number,
    prevFace: number,
  ): boolean {
    nodes++;
    nodes1++;
    if (nodeBudget > 0 && nodes > nodeBudget) {
      budgetExceeded = true;
      return false;
    }
    let pr = sliceTwistPrun[sl * 2187 + tw];
    const p2 = sliceFlipPrun[sl * 2048 + fl];
    if (p2 > pr) pr = p2;
    if (twistFlipPrun !== null) {
      const p3 = twistFlipPrun[tw * 2048 + fl];
      if (p3 > pr) pr = p3;
    }
    // Phase-1 pruning must be compared against the remaining PHASE-1 depth
    // (phase-1 diameter is 12 in the half-turn metric), NOT the total depth:
    // comparing against the total depth (~22) leaves ~10 moves of slack, so
    // the DFS explores an astronomically large tree and never reaches G1.
    // A phase-1 path is at most 12 moves, so a state whose distance to G1
    // exceeds (12 - depth) cannot lead to a valid two-phase solution.
    if (pr > Math.min(maxDepth - depth, 12 - depth)) return false;
    if (tw === 0 && fl === 0 && sl === 0) {
      // In G1: replay the path to recover the cubie, then search phase 2.
      g1Nodes++;
      const c = cubieAtG1();
      const cpPerm = cornPermFromCp(c.cp);
      const epPerm = edgePermFromEp(c.ep);
      const spPerm = slicePermFromEp(c.ep);
      return dfs2(cpPerm, epPerm, spPerm, depth, prevFace);
    }
    // Phase-1 diameter is 12: a longer phase-1 prefix is never part of a
    // shortest two-phase solution.
    if (depth >= 12) return false;
    for (let m = 0; m < 18; m++) {
      const f = FACE_OF_MOVE[m];
      if (f === prevFace) continue;
      if (prevFace >= 0 && f === OPP_FACE[prevFace] && f < prevFace) continue;
      const ntw = twistMove[tw * 18 + m];
      const nfl = flipMove[fl * 18 + m];
      const nsl = sliceMove[sl * 18 + m];
      path[pathLen++] = m;
      if (dfs1(ntw, nfl, nsl, depth + 1, f)) return true;
      pathLen--;
      if (budgetExceeded) return false;
    }
    return false;
  }

  const tw0 = twistFromCo(cubie.co);
  const fl0 = flipFromEo(cubie.eo);
  const sl0 = sliceFromEp(cubie.ep);
  const found = dfs1(tw0, fl0, sl0, 0, -1);
  return {
    moves: found ? path.slice(0, pathLen) : null,
    nodes,
    nodes1,
    nodes2,
    g1Nodes,
    budgetExceeded,
  };
}

// ---------------------------------------------------------------------------
// Shortest two-phase search ("enumerate once").
//
// The combined DFS above finds the FIRST solution at a fixed total depth,
// which is long (close to the depth limit), and proving that no shorter
// solution exists at a given depth requires exhausting a huge tree. Instead:
//   1. Enumerate every G1 state reachable by a phase-1 path of length <= 12
//      (phase-1 diameter), once, with its phase-1 path and phase-2 lower
//      bound. Deduplicate by phase-2 coordinates, keeping the shortest len1.
//   2. Sort the G1 states by (len1 + lower bound) and, for each, find the
//      shortest phase-2 solution by increasing-depth IDA*. Keep the best
//      total; stop as soon as no remaining state can beat it.
// This yields the shortest two-phase solution for the chosen axis (within
// the node budget), instead of merely the first solution at depth 24.
// ---------------------------------------------------------------------------

interface G1State {
  len1: number;
  path: number[]; // phase-1 moves (length len1)
  lastFace: number; // face of the last phase-1 move (-1 if len1 == 0)
  cpPerm: number;
  epPerm: number;
  spPerm: number;
  lb: number; // lower bound on the phase-2 length from this state
}

interface SolveStats {
  nodes: number;
  nodes1: number;
  nodes2: number;
  g1States: number;
  budgetExceeded: boolean;
}

function newStats(): SolveStats {
  return { nodes: 0, nodes1: 0, nodes2: 0, g1States: 0, budgetExceeded: false };
}

// Enumerate G1 states by phase-1 length (0..maxLen1). The phase-1 DFS is
// bounded by len1 (not by the total depth), so its pruning is tight.
function enumerateG1(
  t: Tables,
  cubie: Cubie,
  maxLen1: number,
  budget: number,
  stats: SolveStats,
): G1State[] {
  const twistMove = t.twistMove;
  const flipMove = t.flipMove;
  const sliceMove = t.sliceMove;
  const sliceTwistPrun = t.sliceTwistPrun;
  const sliceFlipPrun = t.sliceFlipPrun;
  const twistFlipPrun = t.twistFlipPrun;
  const sliceCornPrun = t.sliceCornPrun;
  const sliceEdgePrun = t.sliceEdgePrun;
  const out: G1State[] = [];
  const seen = new Set<number>();
  const path: number[] = new Array(13).fill(0);
  let pathLen = 0;
  let nodes1 = 0;
  let budgetExceeded = false;
  const startCubie: Cubie = {
    cp: cubie.cp.slice(),
    co: cubie.co.slice(),
    ep: cubie.ep.slice(),
    eo: cubie.eo.slice(),
  };

  function dfs(
    tw: number,
    fl: number,
    sl: number,
    depth: number,
    len1: number,
    prevFace: number,
  ): void {
    nodes1++;
    if (budget > 0 && stats.nodes + nodes1 > budget) {
      budgetExceeded = true;
      return;
    }
    let pr = sliceTwistPrun[sl * 2187 + tw];
    const p2 = sliceFlipPrun[sl * 2048 + fl];
    if (p2 > pr) pr = p2;
    if (twistFlipPrun !== null) {
      const p3 = twistFlipPrun[tw * 2048 + fl];
      if (p3 > pr) pr = p3;
    }
    if (pr > len1 - depth) return;
    if (depth === len1) {
      if (tw === 0 && fl === 0 && sl === 0) {
        const c: Cubie = {
          cp: startCubie.cp.slice(),
          co: startCubie.co.slice(),
          ep: startCubie.ep.slice(),
          eo: startCubie.eo.slice(),
        };
        for (let i = 0; i < pathLen; i++) applyMove(c, path[i]);
        const cpPerm = cornPermFromCp(c.cp);
        const epPerm = edgePermFromEp(c.ep);
        const spPerm = slicePermFromEp(c.ep);
        const key = (cpPerm * 40320 + epPerm) * 24 + spPerm;
        if (seen.has(key)) return;
        seen.add(key);
        let lb = sliceCornPrun[spPerm * 40320 + cpPerm];
        const lb2 = sliceEdgePrun[spPerm * 40320 + epPerm];
        if (lb2 > lb) lb = lb2;
        out.push({
          len1,
          path: path.slice(0, pathLen),
          lastFace: pathLen > 0 ? FACE_OF_MOVE[path[pathLen - 1]] : -1,
          cpPerm,
          epPerm,
          spPerm,
          lb,
        });
      }
      return;
    }
    for (let m = 0; m < 18; m++) {
      const f = FACE_OF_MOVE[m];
      if (f === prevFace) continue;
      if (prevFace >= 0 && f === OPP_FACE[prevFace] && f < prevFace) continue;
      const ntw = twistMove[tw * 18 + m];
      const nfl = flipMove[fl * 18 + m];
      const nsl = sliceMove[sl * 18 + m];
      path[pathLen++] = m;
      dfs(ntw, nfl, nsl, depth + 1, len1, f);
      pathLen--;
      if (budgetExceeded) return;
    }
  }

  const tw0 = twistFromCo(cubie.co);
  const fl0 = flipFromEo(cubie.eo);
  const sl0 = sliceFromEp(cubie.ep);
  for (let len1 = 0; len1 <= maxLen1; len1++) {
    dfs(tw0, fl0, sl0, 0, len1, -1);
    if (budgetExceeded) break;
  }
  stats.nodes1 += nodes1;
  stats.nodes += nodes1;
  stats.g1States = out.length;
  if (budgetExceeded) stats.budgetExceeded = true;
  return out;
}

// Shortest phase-2 solution (length <= maxLen) for one G1 state, by
// increasing-depth IDA*. Returns the move list or null.
function phase2Shortest(
  t: Tables,
  state: G1State,
  maxLen: number,
  budget: number,
  stats: SolveStats,
): number[] | null {
  const cornPermMove2 = t.cornPermMove2;
  const edgePermMove2 = t.edgePermMove2;
  const slicePermMove2 = t.slicePermMove2;
  const sliceCornPrun = t.sliceCornPrun;
  const sliceEdgePrun = t.sliceEdgePrun;
  const path: number[] = new Array(25).fill(0);
  let pathLen = 0;
  let nodes2 = 0;
  let budgetExceeded = false;

  function dfs2(
    cpPerm: number,
    epPerm: number,
    spPerm: number,
    depth: number,
    limit: number,
    prevFace: number,
  ): boolean {
    nodes2++;
    if (budget > 0 && stats.nodes + nodes2 > budget) {
      budgetExceeded = true;
      return false;
    }
    let pr = sliceCornPrun[spPerm * 40320 + cpPerm];
    const p2 = sliceEdgePrun[spPerm * 40320 + epPerm];
    if (p2 > pr) pr = p2;
    if (pr > limit - depth) return false;
    if (cpPerm === 0 && epPerm === 0 && spPerm === 0) return true;
    for (let j = 0; j < 10; j++) {
      const m = PHASE2_MOVES[j];
      const f = FACE_OF_MOVE[m];
      if (f === prevFace) continue;
      if (prevFace >= 0 && f === OPP_FACE[prevFace] && f < prevFace) continue;
      const ncp = cornPermMove2[cpPerm * 10 + j];
      const nep = edgePermMove2[epPerm * 10 + j];
      const nsp = slicePermMove2[spPerm * 10 + j];
      path[pathLen++] = m;
      if (dfs2(ncp, nep, nsp, depth + 1, limit, f)) return true;
      pathLen--;
      if (budgetExceeded) return false;
    }
    return false;
  }

  for (let d2 = state.lb; d2 <= maxLen; d2++) {
    pathLen = 0;
    if (dfs2(state.cpPerm, state.epPerm, state.spPerm, 0, d2, state.lastFace)) {
      stats.nodes2 += nodes2;
      stats.nodes += nodes2;
      if (budgetExceeded) stats.budgetExceeded = true;
      return path.slice(0, pathLen);
    }
    if (budgetExceeded) break;
  }
  stats.nodes2 += nodes2;
  stats.nodes += nodes2;
  if (budgetExceeded) stats.budgetExceeded = true;
  return null;
}

// Solve one axis with the "enumerate once" method. Returns the move list
// (or null if none found within the node budget).
function solveAxisShortest(
  t: Tables,
  facelets: string,
  opts: SolveOptions,
  stats: SolveStats,
): number[] | null {
  const cubie = faceletToCubie(facelets);
  const states = enumerateG1(t, cubie, 12, opts.nodeBudget, stats);
  states.sort(
    (a, b) => a.len1 + a.lb - (b.len1 + b.lb) || a.len1 - b.len1,
  );
  let best: number[] | null = null;
  let bestLen = Infinity;
  for (const st of states) {
    if (st.len1 + st.lb >= bestLen) break;
    if (stats.budgetExceeded) break;
    const maxP2 = bestLen === Infinity ? 24 : bestLen - st.len1 - 1;
    const sol2 = phase2Shortest(t, st, maxP2, opts.nodeBudget, stats);
    if (sol2 !== null) {
      const total = st.path.concat(sol2);
      if (total.length < bestLen) {
        best = total;
        bestLen = total.length;
      }
    }
    if (bestLen <= opts.goodEnough) break;
  }
  return best;
}

// ---------------------------------------------------------------------------
// Axis rotation (relabel faces so a different physical axis becomes the
// solver's U-D / phase-2 axis). The relabeling is a proper cube rotation, so
// move directions are preserved and only the face letter changes.
// ---------------------------------------------------------------------------
const AXIS_RELABEL: Record<string, string>[] = [
  { U: "U", R: "R", F: "F", D: "D", L: "L", B: "B" }, // phase-2 axis = U-D
  { U: "L", R: "U", F: "F", D: "R", L: "D", B: "B" }, // phase-2 axis = R-L
  { U: "F", R: "R", F: "D", D: "B", L: "L", B: "U" }, // phase-2 axis = F-B
];

function relabelFacelets(s: string, map: Record<string, string>): string {
  let out = "";
  for (let i = 0; i < s.length; i++) out += map[s[i]] ?? s[i];
  return out;
}

function invertRelabel(map: Record<string, string>): Record<string, string> {
  const inv: Record<string, string> = {};
  for (const k of Object.keys(map)) inv[map[k]] = k;
  return inv;
}

// Map a move index back through the inverse relabeling (face letter only;
// the power / direction is preserved by a proper rotation).
function mapMoveBack(m: number, invMap: Record<string, string>): number {
  const faceLetter = FACE_LETTERS[FACE_OF_MOVE[m]];
  const oldLetter = invMap[faceLetter];
  const oldFace = FACE_LETTERS.indexOf(oldLetter);
  return oldFace * 3 + (m % 3);
}

interface SolveResult {
  moves: number[]; // move indices 0..17
  text: string; // space-separated move string
  length: number;
  axis: number;
  depth: number; // total depth limit at which it was found
  nodes: number; // search nodes used (last search)
  fallback: boolean; // true if found only via the deep fallback search
}

function solveCube(facelets: string, opts: SolveOptions): SolveResult {
  const t = buildTables(opts.useTwistFlip);
  const axes = opts.axes >= 3 ? [0, 1, 2] : [0];
  const stats = newStats();

  // Primary method: shortest two-phase search per axis ("enumerate once").
  function shortestAxis(axis: number): SolveResult | null {
    const relabeled = relabelFacelets(facelets, AXIS_RELABEL[axis]);
    const invMap = invertRelabel(AXIS_RELABEL[axis]);
    const moves = solveAxisShortest(t, relabeled, opts, stats);
    if (moves === null) return null;
    const mapped = moves.map((m) => mapMoveBack(m, invMap));
    return {
      moves: mapped,
      text: mapped.map((m) => MOVE_NAMES[m]).join(" "),
      length: mapped.length,
      axis,
      depth: mapped.length,
      nodes: stats.nodes,
      fallback: false,
    };
  }

  let best = shortestAxis(axes[0]);
  if (best !== null && (axes.length === 1 || best.length <= opts.goodEnough)) {
    return best;
  }
  // Try the other axes, looking for something strictly shorter.
  for (let ai = 1; ai < axes.length; ai++) {
    if (stats.budgetExceeded) break;
    const alt = shortestAxis(axes[ai]);
    if (alt !== null && (best === null || alt.length < best.length)) {
      best = alt;
      if (best.length <= opts.goodEnough) break;
    }
  }
  if (best !== null) return best;

  // Search one axis with increasing total depth; returns the first solution.
  function searchAxis(axis: number, maxD: number): SolveResult | null {
    const relabeled = relabelFacelets(facelets, AXIS_RELABEL[axis]);
    const cubie = faceletToCubie(relabeled);
    const invMap = invertRelabel(AXIS_RELABEL[axis]);
    for (let d = opts.maxDepthStart; d <= maxD; d++) {
      const out = searchOnce(t, cubie, d, opts.nodeBudgetPerDepth);
      if (out.moves !== null) {
        const moves = out.moves.map((m) => mapMoveBack(m, invMap));
        return {
          moves,
          text: moves.map((m) => MOVE_NAMES[m]).join(" "),
          length: moves.length,
          axis,
          depth: d,
          nodes: out.nodes,
          fallback: false,
        };
      }
      if (out.budgetExceeded) {
        // This depth was cut off by the node cap; deeper depths cost at least
        // as much, so stop the increasing-depth loop for this axis.
        break;
      }
    }
    return null;
  }

  best = searchAxis(axes[0], opts.maxDepthEnd);
  if (best !== null) return best;

  // Fallback: a deep search with a very large node budget, guaranteed in
  // practice to return a (possibly long) two-phase solution.
  const relabeled = relabelFacelets(facelets, AXIS_RELABEL[0]);
  const cubie = faceletToCubie(relabeled);
  const out = searchOnce(t, cubie, opts.maxDepthEnd, 100000000);
  if (out.moves !== null) {
    return {
      moves: out.moves,
      text: out.moves.map((m) => MOVE_NAMES[m]).join(" "),
      length: out.moves.length,
      axis: 0,
      depth: opts.maxDepthEnd,
      nodes: out.nodes,
      fallback: true,
    };
  }
  throw new Error("no solution found (cube may be unsolvable or invalid)");
}

// ---------------------------------------------------------------------------
// CLI entry.
//   node main.ts            -> set mode (the grader contract): read every
//                              <id>/cube.txt under MAKEFUN_INPUT_DIR (default
//                              /input), solve each, write <id>/solution.txt
//                              under MAKEFUN_OUTPUT_DIR (default /output).
//   node main.ts <cube.txt> -> single-cube mode (local testing): read the file,
//                              write solution.txt next to it, print the solution.
// ---------------------------------------------------------------------------
import { dirname, join } from "node:path";

function solveOne(raw: string, label: string): { text: string; length: number; fallback: boolean } {
  if (raw.length !== 54 || /[^URFDLB]/.test(raw)) {
    console.error(
      `invalid ${label}: expected a 54-letter facelet string (U/R/F/D/L/B), got ${raw.length} chars`,
    );
    process.exit(1);
  }
  const result = solveCube(raw, DEFAULT_OPTIONS);
  return { text: result.text, length: result.length, fallback: result.fallback };
}

function main(): void {
  const single = process.argv[2];
  if (single !== undefined) {
    const raw = readFileSync(single, "utf8").trim();
    const result = solveOne(raw, single);
    const outPath = join(dirname(single), "solution.txt");
    writeFileSync(outPath, result.text + "\n", "utf8");
    console.log(result.text);
    console.error(
      `solved in ${result.length} moves${result.fallback ? " [fallback]" : ""}`,
    );
    return;
  }
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? "/input";
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";
  const ids = readdirSync(inputDir).sort();
  for (const id of ids) {
    const raw = readFileSync(join(inputDir, id, "cube.txt"), "utf8").trim();
    const result = solveOne(raw, `${id}/cube.txt`);
    mkdirSync(join(outputDir, id), { recursive: true });
    writeFileSync(join(outputDir, id, "solution.txt"), result.text + "\n", "utf8");
    console.error(`${id}: ${result.length} moves${result.fallback ? " [fallback]" : ""}`);
  }
  console.error(`solved ${ids.length} cubes`);
}

const isMain =
  process.argv[1] !== undefined &&
  (process.argv[1].endsWith("main.ts") || process.argv[1].endsWith("main.js"));
if (isMain) main();

export {
  solveCube,
  searchOnce,
  solveAxisShortest,
  enumerateG1,
  phase2Shortest,
  buildTables,
  faceletToCubie,
  cubieToFacelet,
  applyMove,
  solvedCubie,
  isSolvedCubie,
  MOVE_NAMES,
  DEFAULT_OPTIONS,
};
export type { SolveOptions, SolveResult, G1State, SolveStats };
