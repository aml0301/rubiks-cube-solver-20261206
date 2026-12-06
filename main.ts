// Rubik's cube solver for make.fun bounty rubiks-cube-solver-01-run-20261206.
//
// Method: Kociemba's two-phase algorithm, implemented from scratch here.
// The cube model is derived geometrically: every facelet is a (position,
// outward normal) pair in a 3x3x3 grid, face turns are quarter rotations of
// one layer, and the cubie move tables are read off those rotations. All
// coordinate move tables and pruning tables are generated at startup by
// breadth-first search. The search budget is counted in visited nodes, never
// in wall-clock time, so two runs write identical bytes.
//
// Phase 1 drives corner twist, edge flip and the UD-slice edge positions to
// the subgroup G1 = <U, D, R2, F2, L2, B2>. Phase 2 solves inside G1 with
// corner permutation, UD-edge permutation and slice-edge permutation
// coordinates. Phase-1 depth grows one step at a time; every phase-1 leaf
// gets a shortest phase-2 solve, and the best total length wins until the
// per-cube node budget is spent.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const IN_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// ---------------------------------------------------------------------------
// Geometry: faces U R F D L B (indices 0..5). A facelet index is face*9+row*3+col.
// Axes: x grows L->R, y grows D->U, z grows B->F.
// ---------------------------------------------------------------------------

const FACE_LETTERS = 'URFDLB';

// facelet position/normal per face, following the net in the kit:
// U seen with F at the bottom, D seen with F at the top, side faces U-up.
function buildFacelets() {
  const pos = [];
  const nor = [];
  const push = (p, n) => { pos.push(p); nor.push(n); };
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) push([c - 1, 1, r - 1], [0, 1, 0]); // U
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) push([1, 1 - r, 1 - c], [1, 0, 0]); // R
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) push([c - 1, 1 - r, 1], [0, 0, 1]); // F
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) push([c - 1, -1, 1 - r], [0, -1, 0]); // D
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) push([-1, 1 - r, c - 1], [-1, 0, 0]); // L
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) push([1 - c, 1 - r, -1], [0, 0, -1]); // B
  return { pos, nor };
}

const FL = buildFacelets();
const faceletIndex = new Map();
for (let i = 0; i < 54; i++) faceletIndex.set(FL.pos[i].join(',') + '|' + FL.nor[i].join(','), i);

// Clockwise quarter turn of each face, seen looking at that face.
const ROT = [
  (v) => [-v[2], v[1], v[0]], // U: layer y=+1
  (v) => [v[0], v[2], -v[1]], // R: layer x=+1
  (v) => [v[1], -v[0], v[2]], // F: layer z=+1
  (v) => [v[2], v[1], -v[0]], // D: layer y=-1
  (v) => [v[0], -v[2], v[1]], // L: layer x=-1
  (v) => [-v[1], v[0], v[2]], // B: layer z=-1
];
const LAYER_AXIS = [1, 0, 2, 1, 0, 2];
const LAYER_VAL = [1, 1, 1, -1, -1, -1];

// faceletPerm[move][i] = index the sticker at i moves to. move = face*3+power.
function buildFaceletPerms() {
  const perms = [];
  for (let face = 0; face < 6; face++) {
    const quarter = new Array(54);
    for (let i = 0; i < 54; i++) {
      const p = FL.pos[i];
      if (p[LAYER_AXIS[face]] !== LAYER_VAL[face]) { quarter[i] = i; continue; }
      const np = ROT[face](p);
      const nn = ROT[face](FL.nor[i]);
      quarter[i] = faceletIndex.get(np.join(',') + '|' + nn.join(','));
    }
    let cur = quarter.slice();
    perms.push(cur.slice()); // power 0: quarter
    cur = composePerm(cur, quarter);
    perms.push(cur.slice()); // power 1: half
    cur = composePerm(cur, quarter);
    perms.push(cur.slice()); // power 2: counter-quarter
  }
  return perms;
}
function composePerm(a, b) {
  // apply a then b: sticker at i goes to b[a[i]]
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[i] = b[a[i]];
  return out;
}
const FACELET_PERM = buildFaceletPerms();

// ---------------------------------------------------------------------------
// Cubies. Corners: positions with all coordinates +-1. Edges: exactly one 0.
// Slot order per corner keeps a constant rotational sense so that orientation
// adds modulo 3; slot 0 is always the U/D facelet.
// ---------------------------------------------------------------------------

const CORNERS = [];
const EDGES = [];
for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) {
  const zeros = (x === 0) + (y === 0) + (z === 0);
  if (zeros === 0) CORNERS.push([x, y, z]);
  else if (zeros === 1) EDGES.push([x, y, z]);
}
// Deterministic order: U-layer first, then D-layer / slice.
CORNERS.sort((a, b) => (b[1] - a[1]) || (a[2] - b[2]) || (a[0] - b[0]));
EDGES.sort((a, b) => (b[1] - a[1]) || (a[2] - b[2]) || (a[0] - b[0]));

function cornerSlots(p) {
  const [sx, sy, sz] = p;
  const nY = [0, sy, 0], nX = [sx, 0, 0], nZ = [0, 0, sz];
  const order = (sx * sy * sz < 0) ? [nY, nX, nZ] : [nY, nZ, nX];
  return order.map((n) => faceletIndex.get(p.join(',') + '|' + n.join(',')));
}
function edgeSlots(p) {
  const normals = [];
  for (let a = 0; a < 3; a++) if (p[a] !== 0) { const n = [0, 0, 0]; n[a] = p[a]; normals.push(n); }
  // slot 0: the U/D facelet if there is one, else the F/B facelet
  normals.sort((m, n) => {
    const rank = (v) => (v[1] !== 0 ? 0 : v[2] !== 0 ? 1 : 2);
    return rank(m) - rank(n);
  });
  return normals.map((n) => faceletIndex.get(p.join(',') + '|' + n.join(',')));
}

const CORNER_SLOTS = CORNERS.map(cornerSlots);
const EDGE_SLOTS = EDGES.map(edgeSlots);
const faceOfNormal = (n) => (n[1] === 1 ? 0 : n[0] === 1 ? 1 : n[2] === 1 ? 2 : n[1] === -1 ? 3 : n[0] === -1 ? 4 : 5);
const CORNER_HOME = CORNERS.map((p, i) => CORNER_SLOTS[i].map((fi) => FACE_LETTERS[faceOfNormal(FL.nor[fi])]).join(''));
const EDGE_HOME = EDGES.map((p, i) => EDGE_SLOTS[i].map((fi) => FACE_LETTERS[faceOfNormal(FL.nor[fi])]).join(''));

const SLICE_CUBIES = EDGES.map((p, i) => (p[1] === 0 ? i : -1)).filter((i) => i >= 0); // 4 cubies with home in the UD slice
const SLICE_POS = EDGES.map((p, i) => (p[1] === 0 ? i : -1)).filter((i) => i >= 0);
const UD_POS = EDGES.map((p, i) => (p[1] !== 0 ? i : -1)).filter((i) => i >= 0);
const UD_CUBIES = EDGES.map((p, i) => (p[1] !== 0 ? i : -1)).filter((i) => i >= 0);
const IS_SLICE_CUBIE = new Array(12).fill(false);
for (const c of SLICE_CUBIES) IS_SLICE_CUBIE[c] = true;

function solvedFacelets() {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[i] = FACE_LETTERS[faceOfNormal(FL.nor[i])];
  return out;
}

function faceletsToCubie(s) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const cols = CORNER_SLOTS[i].map((fi) => s[fi]);
    let ori = 0;
    while (ori < 3 && cols[ori] !== 'U' && cols[ori] !== 'D') ori++;
    const key = cols[ori] + cols[(ori + 1) % 3] + cols[(ori + 2) % 3];
    cp[i] = CORNER_HOME.indexOf(key);
    co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_SLOTS[i][0]], b = s[EDGE_SLOTS[i][1]];
    let j = EDGE_HOME.indexOf(a + b);
    if (j >= 0) { ep[i] = j; eo[i] = 0; } else { ep[i] = EDGE_HOME.indexOf(b + a); eo[i] = 1; }
  }
  return { cp, co, ep, eo };
}

function applyFaceletPerm(colors, perm) {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[perm[i]] = colors[i];
  return out;
}

// Cubie move tables read off the geometric rotations applied to a solved cube.
const MOVE_CP = [], MOVE_CO = [], MOVE_EP = [], MOVE_EO = [];
{
  const solved = solvedFacelets();
  for (let m = 0; m < 18; m++) {
    const c = faceletsToCubie(applyFaceletPerm(solved, FACELET_PERM[m]));
    MOVE_CP.push(c.cp); MOVE_CO.push(c.co); MOVE_EP.push(c.ep); MOVE_EO.push(c.eo);
  }
}

function applyMove(state, m) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  const mcp = MOVE_CP[m], mco = MOVE_CO[m], mep = MOVE_EP[m], meo = MOVE_EO[m];
  for (let to = 0; to < 8; to++) { const from = mcp[to]; cp[to] = state.cp[from]; co[to] = (state.co[from] + mco[to]) % 3; }
  for (let to = 0; to < 12; to++) { const from = mep[to]; ep[to] = state.ep[from]; eo[to] = (state.eo[from] + meo[to]) % 2; }
  return { cp, co, ep, eo };
}

// ---------------------------------------------------------------------------
// Coordinates.
// ---------------------------------------------------------------------------

function twistOf(co) { let t = 0; for (let i = 6; i >= 0; i--) t = t * 3 + co[i]; return t; }
function flipOf(eo) { let f = 0; for (let i = 10; i >= 0; i--) f = f * 2 + eo[i]; return f; }

const BINOM = [];
for (let n = 0; n <= 12; n++) { BINOM.push([]); for (let k = 0; k <= 12; k++) BINOM[n][k] = k > n ? 0 : k === 0 || k === n ? 1 : BINOM[n - 1][k - 1] + BINOM[n - 1][k]; }
function sliceOf(ep) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (IS_SLICE_CUBIE[ep[i]]) pos.push(i);
  return BINOM[pos[0]][1] + BINOM[pos[1]][2] + BINOM[pos[2]][3] + BINOM[pos[3]][4];
}
function slicePositions(rank) {
  const pos = [0, 0, 0, 0];
  let r = rank;
  for (let k = 4; k >= 1; k--) {
    let p = k - 1;
    while (BINOM[p + 1][k] <= r) p++;
    pos[k - 1] = p;
    r -= BINOM[p][k];
  }
  return pos;
}
const SOLVED_SLICE = sliceOf([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);

function permRank(perm) {
  let rank = 0;
  const n = perm.length;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (perm[j] < perm[i]) smaller++;
    rank = rank * (n - i) + smaller;
  }
  return rank;
}
function permUnrank(rank, n) {
  const elems = [];
  for (let i = 0; i < n; i++) elems.push(i);
  const out = [];
  let r = rank;
  for (let i = n; i >= 1; i--) {
    let f = 1;
    for (let k = 2; k < i; k++) f *= k;
    const idx = Math.floor(r / f);
    r -= idx * f;
    out.push(elems.splice(idx, 1)[0]);
  }
  return out;
}

function cornerPermOf(cp) { return permRank(cp); }
function udEdgePermOf(ep) {
  const rel = UD_POS.map((p) => UD_CUBIES.indexOf(ep[p]));
  return permRank(rel);
}
function slicePermOf(ep) {
  const rel = SLICE_POS.map((p) => SLICE_CUBIES.indexOf(ep[p]));
  return permRank(rel);
}

// Representative states for building coordinate move tables.
function stateFromTwist(t) {
  const co = new Array(8).fill(0);
  let x = t, sum = 0;
  for (let i = 0; i < 7; i++) { co[i] = x % 3; sum += co[i]; x = Math.floor(x / 3); }
  co[7] = (3 - (sum % 3)) % 3;
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co, ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: new Array(12).fill(0) };
}
function stateFromFlip(f) {
  const eo = new Array(12).fill(0);
  let x = f, sum = 0;
  for (let i = 0; i < 11; i++) { eo[i] = x % 2; sum += eo[i]; x = Math.floor(x / 2); }
  eo[11] = sum % 2;
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: new Array(8).fill(0), ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo };
}
function stateFromSlice(rank) {
  const pos = slicePositions(rank);
  const ep = new Array(12).fill(-1);
  pos.forEach((p, k) => { ep[p] = SLICE_CUBIES[k]; });
  let u = 0;
  for (let i = 0; i < 12; i++) if (ep[i] < 0) ep[i] = UD_CUBIES[u++];
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: new Array(8).fill(0), ep, eo: new Array(12).fill(0) };
}
function stateFromCornerPerm(rank) {
  return { cp: permUnrank(rank, 8), co: new Array(8).fill(0), ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: new Array(12).fill(0) };
}
function stateFromUDEdgePerm(rank) {
  const rel = permUnrank(rank, 8);
  const ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  UD_POS.forEach((p, k) => { ep[p] = UD_CUBIES[rel[k]]; });
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: new Array(8).fill(0), ep, eo: new Array(12).fill(0) };
}
function stateFromSlicePerm(rank) {
  const rel = permUnrank(rank, 4);
  const ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  SLICE_POS.forEach((p, k) => { ep[p] = SLICE_CUBIES[rel[k]]; });
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: new Array(8).fill(0), ep, eo: new Array(12).fill(0) };
}

// ---------------------------------------------------------------------------
// Move and pruning tables.
// ---------------------------------------------------------------------------

const PHASE2_MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16]; // U U2 U' D D2 D' R2 F2 L2 B2

function buildMoveTable(size, makeState, coordOf, moves) {
  const table = new Int32Array(size * moves.length);
  for (let v = 0; v < size; v++) {
    const st = makeState(v);
    for (let k = 0; k < moves.length; k++) table[v * moves.length + k] = coordOf(applyMove(st, moves[k]));
  }
  return table;
}

const ALL_MOVES = [];
for (let m = 0; m < 18; m++) ALL_MOVES.push(m);

const TWIST_MOVE = buildMoveTable(2187, stateFromTwist, (s) => twistOf(s.co), ALL_MOVES);
const FLIP_MOVE = buildMoveTable(2048, stateFromFlip, (s) => flipOf(s.eo), ALL_MOVES);
const SLICE_MOVE = buildMoveTable(495, stateFromSlice, (s) => sliceOf(s.ep), ALL_MOVES);
const CORNER_MOVE = buildMoveTable(40320, stateFromCornerPerm, (s) => cornerPermOf(s.cp), PHASE2_MOVES);
const UDEDGE_MOVE = buildMoveTable(40320, stateFromUDEdgePerm, (s) => udEdgePermOf(s.ep), PHASE2_MOVES);
const SLICEP_MOVE = buildMoveTable(24, stateFromSlicePerm, (s) => slicePermOf(s.ep), PHASE2_MOVES);

// BFS pruning table over a pair of coordinates.
function buildPrune(sizeA, sizeB, moveA, moveB, nMoves, goalA, goalB) {
  const table = new Int8Array(sizeA * sizeB).fill(-1);
  const queue = new Int32Array(sizeA * sizeB);
  let head = 0, tail = 0;
  const start = goalA * sizeB + goalB;
  table[start] = 0;
  queue[tail++] = start;
  while (head < tail) {
    const cur = queue[head++];
    const a = Math.floor(cur / sizeB), b = cur % sizeB;
    const d = table[cur] + 1;
    const baseA = a * nMoves, baseB = b * nMoves;
    for (let k = 0; k < nMoves; k++) {
      const nxt = moveA[baseA + k] * sizeB + moveB[baseB + k];
      if (table[nxt] < 0) { table[nxt] = d; queue[tail++] = nxt; }
    }
  }
  return table;
}

const TWIST_SLICE_PRUNE = buildPrune(2187, 495, TWIST_MOVE, SLICE_MOVE, 18, 0, SOLVED_SLICE);
const FLIP_SLICE_PRUNE = buildPrune(2048, 495, FLIP_MOVE, SLICE_MOVE, 18, 0, SOLVED_SLICE);
const CORNER_SLICE_PRUNE = buildPrune(40320, 24, CORNER_MOVE, SLICEP_MOVE, 10, 0, 0);
const UDEDGE_SLICE_PRUNE = buildPrune(40320, 24, UDEDGE_MOVE, SLICEP_MOVE, 10, 0, 0);

const prune1 = (twist, flip, slice) => Math.max(TWIST_SLICE_PRUNE[twist * 495 + slice], FLIP_SLICE_PRUNE[flip * 495 + slice]);
const prune2 = (cp, ue, sp) => Math.max(CORNER_SLICE_PRUNE[cp * 24 + sp], UDEDGE_SLICE_PRUNE[ue * 24 + sp]);

// ---------------------------------------------------------------------------
// Search. Budget is counted in DFS nodes so results are reproducible.
// ---------------------------------------------------------------------------

const FIRST_BUDGET = 4000000; // nodes to find a first solution (retried with more if needed)
const OPT_BUDGET = 6000000; // extra nodes spent shortening the solution
const PHASE2_NODE_CAP = 1500000; // per phase-2 attempt while optimizing

const faceOf = (m) => Math.floor(m / 3);
const axisOf = (m) => { const f = faceOf(m); return f === 0 || f === 3 ? 0 : f === 1 || f === 4 ? 1 : 2; };

// Per-depth scratch for ordering candidate moves by child pruning value.
const ORD1 = [];
for (let d = 0; d < 13; d++) ORD1.push({ idx: new Int32Array(18), val: new Int32Array(18) });
const ORD2 = [];
for (let d = 0; d < 19; d++) ORD2.push({ idx: new Int32Array(10), val: new Int32Array(10) });

function solveCube(root) {
  let nodes = 0;
  let budgetLimit = FIRST_BUDGET;
  let phase2Deadline = 0;
  let phase2Cap = FIRST_BUDGET;
  let stopAtFirst = true;
  let stopSearch = false;
  let best = null;
  let bestLen = 100;

  const p1Path = [];
  const p2Path = [];

  function phase2DFS(cp, ue, sp, depth, limit, prevFace) {
    nodes++;
    if (nodes > phase2Deadline) return false;
    if (depth === limit) return cp === 0 && ue === 0 && sp === 0;
    if (prune2(cp, ue, sp) > limit - depth) return false;
    const ord = ORD2[depth];
    let n = 0;
    for (let k = 0; k < 10; k++) {
      const m = PHASE2_MOVES[k];
      const f = faceOf(m);
      if (f === prevFace) continue;
      if (prevFace >= 0 && axisOf(m) === axisOf(prevFace * 3) && f < prevFace) continue;
      ord.idx[n] = k;
      ord.val[n] = prune2(CORNER_MOVE[cp * 10 + k], UDEDGE_MOVE[ue * 10 + k], SLICEP_MOVE[sp * 10 + k]);
      n++;
    }
    for (let i = 1; i < n; i++) {
      const ki = ord.idx[i], vi = ord.val[i];
      let j = i - 1;
      while (j >= 0 && ord.val[j] > vi) { ord.idx[j + 1] = ord.idx[j]; ord.val[j + 1] = ord.val[j]; j--; }
      ord.idx[j + 1] = ki; ord.val[j + 1] = vi;
    }
    for (let i = 0; i < n; i++) {
      if (ord.val[i] > limit - depth - 1) break;
      const k = ord.idx[i];
      p2Path[depth] = PHASE2_MOVES[k];
      if (phase2DFS(CORNER_MOVE[cp * 10 + k], UDEDGE_MOVE[ue * 10 + k], SLICEP_MOVE[sp * 10 + k], depth + 1, limit, faceOf(PHASE2_MOVES[k]))) return true;
      if (nodes > phase2Deadline) return false;
    }
    return false;
  }

  function tryPhase2(d1) {
    // Rebuild the cubie state at this phase-1 leaf.
    let st = root;
    for (let i = 0; i < d1; i++) st = applyMove(st, p1Path[i]);
    const cp = cornerPermOf(st.cp), ue = udEdgePermOf(st.ep), sp = slicePermOf(st.ep);
    phase2Deadline = Math.min(budgetLimit, nodes + phase2Cap);
    const maxD2 = bestLen - 1 - d1;
    for (let d2 = prune2(cp, ue, sp); d2 <= maxD2 && d2 <= 18; d2++) {
      if (phase2DFS(cp, ue, sp, 0, d2, -1)) {
        best = p1Path.slice(0, d1).concat(p2Path.slice(0, d2));
        bestLen = d1 + d2;
        if (stopAtFirst) stopSearch = true;
        return;
      }
      if (nodes > phase2Deadline || nodes > budgetLimit) return;
    }
  }

  function phase1DFS(twist, flip, slice, depth, limit, prevFace) {
    nodes++;
    if (nodes > budgetLimit || stopSearch) return;
    if (depth === limit) {
      if (twist === 0 && flip === 0 && slice === SOLVED_SLICE) tryPhase2(limit);
      return;
    }
    if (prune1(twist, flip, slice) > limit - depth) return;
    const ord = ORD1[depth];
    let n = 0;
    for (let m = 0; m < 18; m++) {
      const f = faceOf(m);
      if (f === prevFace) continue;
      if (prevFace >= 0 && axisOf(m) === axisOf(prevFace * 3) && f < prevFace) continue;
      ord.idx[n] = m;
      ord.val[n] = prune1(TWIST_MOVE[twist * 18 + m], FLIP_MOVE[flip * 18 + m], SLICE_MOVE[slice * 18 + m]);
      n++;
    }
    for (let i = 1; i < n; i++) {
      const ki = ord.idx[i], vi = ord.val[i];
      let j = i - 1;
      while (j >= 0 && ord.val[j] > vi) { ord.idx[j + 1] = ord.idx[j]; ord.val[j + 1] = ord.val[j]; j--; }
      ord.idx[j + 1] = ki; ord.val[j + 1] = vi;
    }
    for (let i = 0; i < n; i++) {
      if (ord.val[i] > limit - depth - 1) break;
      const m = ord.idx[i];
      p1Path[depth] = m;
      phase1DFS(TWIST_MOVE[twist * 18 + m], FLIP_MOVE[flip * 18 + m], SLICE_MOVE[slice * 18 + m], depth + 1, limit, faceOf(m));
      if (nodes > budgetLimit || stopSearch) return;
    }
  }

  const t0 = twistOf(root.co), f0 = flipOf(root.eo), s0 = sliceOf(root.ep);
  // Stage A: find a first solution, retrying with a larger allowance if needed.
  while (best === null) {
    for (let d1 = prune1(t0, f0, s0); d1 <= 12 && !stopSearch; d1++) {
      phase1DFS(t0, f0, s0, 0, d1, -1);
      if (nodes > budgetLimit) break;
    }
    if (best === null) budgetLimit += FIRST_BUDGET;
  }
  // Stage B: keep searching for a shorter total length.
  stopAtFirst = false;
  stopSearch = false;
  phase2Cap = PHASE2_NODE_CAP;
  budgetLimit = nodes + OPT_BUDGET;
  for (let d1 = prune1(t0, f0, s0); d1 <= 12; d1++) {
    if (d1 >= bestLen) break;
    phase1DFS(t0, f0, s0, 0, d1, -1);
    if (nodes > budgetLimit) break;
  }
  return best;
}

// Merge adjacent same-face moves (can occur across the phase boundary).
function simplify(moves) {
  const out = [];
  for (const m of moves) {
    const f = faceOf(m), p = m % 3;
    if (out.length && faceOf(out[out.length - 1]) === f) {
      const prev = out.pop() % 3;
      const total = (prev + 1 + (p + 1)) % 4; // quarter-turn counts: power+1 each
      if (total !== 0) out.push(f * 3 + (total - 1));
    } else {
      out.push(m);
    }
  }
  return out;
}

const moveName = (m) => FACE_LETTERS[faceOf(m)] + ['', '2', "'"][m % 3];

// ---------------------------------------------------------------------------

for (const id of readdirSync(IN_DIR).sort()) {
  const text = readFileSync(join(IN_DIR, id, 'cube.txt'), 'utf8').trim();
  const cube = faceletsToCubie(text);
  const solved = cube.cp.every((v, i) => v === i) && cube.co.every((v) => v === 0) &&
    cube.ep.every((v, i) => v === i) && cube.eo.every((v) => v === 0);
  let answer = '';
  if (!solved) {
    const moves = solveCube(cube);
    if (moves === null) throw new Error('no solution found for ' + id);
    answer = simplify(moves).map(moveName).join(' ');
  }
  mkdirSync(join(OUT_DIR, id), { recursive: true });
  writeFileSync(join(OUT_DIR, id, 'solution.txt'), answer + '\n');
}
