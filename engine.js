/* ===========================================================================
   Thai Checkers (หมากฮอส / Makhos) engine
   Pure functions operating on a plain 8x8 board so the same code can run on
   the main thread (for the UI) and inside a Web Worker (built from .toString()).

   Board model:
     board[r][c] = null | { color: 'w' | 'b', king: bool }
     rows 0..7 top->bottom, cols 0..7 left->right.
     Playable squares: (r + c) % 2 === 1  (the dark squares).
     White sits at the bottom (rows 6,7) and moves UP   (row decreasing).
     Black sits at the top    (rows 0,1) and moves DOWN (row increasing).
     White promotes on row 0, Black promotes on row 7.

   Rules implemented (common Thai folk rules):
     - Men move 1 step diagonally forward.
     - Men capture by jumping an adjacent enemy diagonally (forward only by
       default; opts.backCapture allows backward capture too).
     - Kings ("ฮอส") fly any distance diagonally and capture at a distance,
       landing on any empty square beyond the captured piece.
     - Capturing is mandatory. Multi-jumps must be completed.
     - A man that reaches the last row during/after a move is promoted; in Thai
       rules promotion ends the move (no further capture as a king that turn).
     - opts.forceMax (off by default): force the maximum-capture sequence.
   =========================================================================== */

const WIN = 100000, INF = 1e9;

function inBoard(r, c) { return r >= 0 && r < 8 && c >= 0 && c < 8; }

function cloneBoard(b) {
  const nb = new Array(8);
  for (let r = 0; r < 8; r++) {
    const row = new Array(8);
    for (let c = 0; c < 8; c++) {
      const p = b[r][c];
      row[c] = p ? { color: p.color, king: p.king } : null;
    }
    nb[r] = row;
  }
  return nb;
}

/* Single-jump captures available from (r,c) for `piece` of `side` on board b. */
function oneStepCaptures(b, r, c, piece, side, opts) {
  const out = [];
  const enemy = side === 'w' ? 'b' : 'w';
  if (!piece.king) {
    const fwd = side === 'w' ? -1 : 1;
    const dirs = [[fwd, -1], [fwd, 1]];
    if (opts && opts.backCapture) { dirs.push([-fwd, -1], [-fwd, 1]); }
    for (const [dr, dc] of dirs) {
      const er = r + dr, ec = c + dc, lr = r + 2 * dr, lc = c + 2 * dc;
      if (inBoard(lr, lc) && b[er][ec] && b[er][ec].color === enemy && !b[lr][lc]) {
        out.push({ to: [lr, lc], cap: [er, ec] });
      }
    }
  } else {
    const dirs = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
    for (const [dr, dc] of dirs) {
      let t = 1, pr, pc;
      // walk over empty squares
      while (true) {
        pr = r + dr * t; pc = c + dc * t;
        if (!inBoard(pr, pc)) break;
        if (b[pr][pc]) break;
        t++;
      }
      if (!inBoard(pr, pc)) continue;
      if (b[pr][pc].color !== enemy) continue; // own piece blocks
      // enemy found at (pr,pc); landing squares beyond, while empty
      let u = t + 1, lr, lc;
      while (true) {
        lr = r + dr * u; lc = c + dc * u;
        if (!inBoard(lr, lc) || b[lr][lc]) break;
        out.push({ to: [lr, lc], cap: [pr, pc] });
        u++;
      }
    }
  }
  return out;
}

/* Recursively expand a capture chain. Pushes finished sequences into results. */
function captureStep(b, r, c, piece, side, accCaps, startR, startC, results, opts) {
  const steps = oneStepCaptures(b, r, c, piece, side, opts);
  if (steps.length === 0) return false;
  for (const s of steps) {
    const nb = cloneBoard(b);
    nb[r][c] = null;
    nb[s.cap[0]][s.cap[1]] = null;
    const promote = !piece.king &&
      ((side === 'w' && s.to[0] === 0) || (side === 'b' && s.to[0] === 7));
    const moved = { color: piece.color, king: piece.king || promote };
    nb[s.to[0]][s.to[1]] = moved;
    const nCaps = accCaps.concat([s.cap]);
    if (promote) {
      results.push({ from: [startR, startC], to: s.to, captures: nCaps, promote: true });
      continue;
    }
    const cont = captureStep(nb, s.to[0], s.to[1], moved, side, nCaps, startR, startC, results, opts);
    if (!cont) {
      results.push({ from: [startR, startC], to: s.to, captures: nCaps, promote: false });
    }
  }
  return true;
}

function genCaptures(b, side, opts) {
  const results = [];
  for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) {
    const p = b[r][c];
    if (p && p.color === side) captureStep(b, r, c, p, side, [], r, c, results, opts);
  }
  return results;
}

function filterMaxCaps(caps) {
  let mx = 0;
  for (const m of caps) if (m.captures.length > mx) mx = m.captures.length;
  return caps.filter(m => m.captures.length === mx);
}

function genSimple(b, side) {
  const out = [];
  for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) {
    const p = b[r][c];
    if (!p || p.color !== side) continue;
    if (!p.king) {
      const fwd = side === 'w' ? -1 : 1;
      for (const dc of [-1, 1]) {
        const nr = r + fwd, nc = c + dc;
        if (inBoard(nr, nc) && !b[nr][nc]) {
          const promote = (side === 'w' && nr === 0) || (side === 'b' && nr === 7);
          out.push({ from: [r, c], to: [nr, nc], captures: [], promote });
        }
      }
    } else {
      for (const [dr, dc] of [[-1, -1], [-1, 1], [1, -1], [1, 1]]) {
        let t = 1;
        while (true) {
          const nr = r + dr * t, nc = c + dc * t;
          if (!inBoard(nr, nc) || b[nr][nc]) break;
          out.push({ from: [r, c], to: [nr, nc], captures: [], promote: false });
          t++;
        }
      }
    }
  }
  return out;
}

function genMoves(b, side, opts) {
  const caps = genCaptures(b, side, opts);
  if (caps.length) return (opts && opts.forceMax) ? filterMaxCaps(caps) : caps;
  return genSimple(b, side);
}

function applyMove(b, m) {
  const nb = cloneBoard(b);
  const p = nb[m.from[0]][m.from[1]];
  nb[m.from[0]][m.from[1]] = null;
  if (m.captures) for (const cap of m.captures) nb[cap[0]][cap[1]] = null;
  nb[m.to[0]][m.to[1]] = { color: p.color, king: p.king || !!m.promote };
  return nb;
}

function evaluate(b, side) {
  let s = 0;
  for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) {
    const p = b[r][c];
    if (!p) continue;
    let v;
    if (p.king) {
      v = 230;
      const dist = Math.abs(r - 3.5) + Math.abs(c - 3.5);
      v += (7 - dist) * 2;
    } else {
      v = 100;
      const adv = p.color === 'w' ? (7 - r) : r; // 0..7 toward promotion
      v += adv * adv * 0.6;
      if ((p.color === 'w' && r === 7) || (p.color === 'b' && r === 0)) v += 4; // back-rank guard
      if (c >= 2 && c <= 5) v += 2; // central columns
    }
    s += (p.color === side) ? v : -v;
  }
  return s;
}

/* Negamax with alpha-beta. Captures are forced, so depth 0 still resolves any
   pending capture chain (quiescence) before evaluating. */
function negamax(board, side, depth, alpha, beta, opts, deadline, ply) {
  if ((ply & 7) === 0 && Date.now() > deadline) return { timeout: true };
  const caps = genCaptures(board, side, opts);
  let moves;
  if (depth > 0) {
    moves = caps.length ? (opts.forceMax ? filterMaxCaps(caps) : caps) : genSimple(board, side);
  } else {
    if (caps.length === 0) return { score: evaluate(board, side) };
    moves = opts.forceMax ? filterMaxCaps(caps) : caps; // quiescence on captures
  }
  if (moves.length === 0) return { score: -(WIN - ply) }; // no move => lose
  moves.sort((a, b) => b.captures.length - a.captures.length);
  const other = side === 'w' ? 'b' : 'w';
  const qext = depth <= 0 ? 0 : depth - 1;
  let best = -INF, bestMove = null, bestPv = [];
  for (const m of moves) {
    const nb = applyMove(board, m);
    const r = negamax(nb, other, qext, -beta, -alpha, opts, deadline, ply + 1);
    if (r.timeout) return { timeout: true };
    const sc = -r.score;
    if (sc > best) { best = sc; bestMove = m; bestPv = [m].concat(r.pv || []); }
    if (best > alpha) alpha = best;
    if (alpha >= beta) break;
  }
  return { score: best, move: bestMove, pv: bestPv };
}

function search(board, side, opts) {
  const budget = (opts && opts.budget) || 1500;
  const maxDepth = (opts && opts.maxDepth) || 8;
  const deadline = Date.now() + budget;
  let best = null, depthReached = 0;
  for (let d = 1; d <= maxDepth; d++) {
    const r = negamax(board, side, d, -INF, INF, opts, deadline, 0);
    if (r.timeout) break;
    best = r; depthReached = d;
    if (Math.abs(r.score) >= WIN - 1000) break; // forced result found
  }
  return best
    ? { move: best.move, score: best.score, depth: depthReached, pv: best.pv || [] }
    : { move: null, score: 0, depth: 0, pv: [] };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    inBoard, cloneBoard, oneStepCaptures, captureStep, genCaptures,
    filterMaxCaps, genSimple, genMoves, applyMove, evaluate, negamax, search,
    WIN, INF
  };
}
