# Rubik's Cube Solver — make.fun bounty entry

Entry for the make.fun bounty **rubiks-cube-solver-01-run-20261206**
(https://make.fun/bounty/rubiks-cube-solver-01-run-20261206): one Node 22
program (`main.ts`, built-in modules only) that reads 10 scrambled cubes
from `/input/<id>/cube.txt` and writes a solving move string to
`/output/<id>/solution.txt` for each.

## Method

Kociemba's two-phase algorithm, implemented from scratch in this repository:

- The cube model is derived geometrically: each facelet is a
  (position, outward-normal) pair on a 3x3x3 grid, face turns are layer
  rotations, and the cubie move tables are read off those rotations.
- Phase 1 drives corner twist, edge flip and UD-slice edge positions into
  the subgroup G1 = ⟨U, D, R2, F2, L2, B2⟩; phase 2 solves inside G1 with
  corner/UD-edge/slice-edge permutation coordinates.
- All coordinate move tables and BFS pruning tables are generated at
  startup. The search budget is counted in visited nodes (never wall-clock
  time), so repeated runs produce byte-identical output.
- The solver first finds any solution, then keeps searching deeper
  phase-1 depths for a shorter total length until its node budget is spent.

## Run locally

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=<input-dir> MAKEFUN_OUTPUT_DIR=out node main.ts
```

MIT licensed; see `LICENSE`.
