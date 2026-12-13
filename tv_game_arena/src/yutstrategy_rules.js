// 策略擲柶（전략 윷놀이）board + face-result engine.
// Board model: 20 outer ring nodes (0-19, corners at 0/5/10/15) plus 9 shortcut nodes
// (20-28) forming the two crossing diagonals, each diagonal spanning 7 nodes counting
// both corners (corner + 2 dots + center + 2 dots + corner), with the center (22) shared
// by both diagonals: 5-20-21-22-23-24-15 and 10-25-26-22-27-28-(home, i.e. past 0).
// A piece is { pos: null|0-28, diag: null|"toFifteen"|"toHome", finished: bool, stacked: bool }.
// pos === null means "not yet placed"; finished === true means it has completed its lap and left the board.

export const YUT_RING_LEN = 20;
export const YUT_SHORTCUT_CORNERS = [5, 10];

export function yutFaceResult(frontCount) {
  switch (frontCount) {
    case 0:
      return { name: "馬", steps: 5, extraTurn: true };
    case 1:
      return { name: "豬", steps: -1, extraTurn: false };
    case 2:
      return { name: "狗", steps: 2, extraTurn: false };
    case 3:
      return { name: "羊", steps: 3, extraTurn: false };
    case 4:
      return { name: "牛", steps: 4, extraTurn: true };
    default:
      throw new Error("invalid frontCount");
  }
}

function nextForward(pos, diag, useShortcut) {
  if (pos === 5 && useShortcut) return { pos: 20, diag: "toFifteen" };
  if (pos === 10 && useShortcut) return { pos: 25, diag: "toHome" };
  if (pos === 20) return { pos: 21, diag: "toFifteen" };
  if (pos === 21) return { pos: 22, diag: "toFifteen" };
  if (pos === 22) return diag === "toFifteen" ? { pos: 23, diag: "toFifteen" } : { pos: 27, diag: "toHome" };
  if (pos === 23) return { pos: 24, diag: "toFifteen" };
  if (pos === 24) return { pos: 15, diag: null };
  if (pos === 25) return { pos: 26, diag: "toHome" };
  if (pos === 26) return { pos: 22, diag: "toHome" };
  if (pos === 27) return { pos: 28, diag: "toHome" };
  if (pos === 28) return { home: true };
  const next = (pos + 1) % YUT_RING_LEN;
  if (next === 0) return { home: true };
  return { pos: next, diag: null };
}

function prevBackward(pos, diag) {
  if (pos === 20) return { pos: 5, diag: null };
  if (pos === 21) return { pos: 20, diag: "toFifteen" };
  if (pos === 22) return diag === "toFifteen" ? { pos: 21, diag: "toFifteen" } : { pos: 26, diag: "toHome" };
  if (pos === 23) return { pos: 22, diag: "toFifteen" };
  if (pos === 24) return { pos: 23, diag: "toFifteen" };
  if (pos === 25) return { pos: 10, diag: null };
  if (pos === 26) return { pos: 25, diag: "toHome" };
  if (pos === 27) return { pos: 22, diag: "toHome" };
  if (pos === 28) return { pos: 27, diag: "toHome" };
  const prev = (pos - 1 + YUT_RING_LEN) % YUT_RING_LEN;
  if (prev === 0) return { home: true };
  return { pos: prev, diag: null };
}

// whether this piece currently sits at a corner where a shortcut departure is possible
export function yutCanShortcut(piece) {
  return piece.pos === 5 || piece.pos === 10;
}

// Moves a single piece forward `steps` (steps > 0). wantShortcut only takes effect if the piece
// starts this move exactly on a shortcut corner (5 or 10) — decided once, at the start of the move.
export function moveYutPieceForward(piece, steps, wantShortcut) {
  let curPos = piece.pos === null ? 0 : piece.pos;
  let curDiag = piece.pos === null ? null : piece.diag;
  for (let i = 0; i < steps; i++) {
    const useShortcut = i === 0 && wantShortcut && (curPos === 5 || curPos === 10);
    const r = nextForward(curPos, curDiag, useShortcut);
    if (r.home) return { pos: null, diag: null, finished: true };
    curPos = r.pos;
    curDiag = r.diag;
  }
  return { pos: curPos, diag: curDiag, finished: false };
}

// Moves a single on-board piece backward exactly 1 (뒷도). Returns null if the piece isn't on board.
export function moveYutPieceBackward(piece) {
  if (piece.pos === null) return null;
  const r = prevBackward(piece.pos, piece.diag);
  if (r.home) return { pos: null, diag: null, finished: true };
  return { pos: r.pos, diag: r.diag, finished: false };
}

// Percentage coordinates (0-100) for rendering the board as absolutely-positioned dots.
// Position 0 (the entry point) sits at the bottom-right corner, and the ring travels
// counter-clockwise starting UPWARD along the right edge: 0(BR)→5(TR)→10(TL)→15(BL)→0.
// Each outer edge has 6 nodes counting both end corners (4 new intermediate dots per edge).
// Each diagonal shortcut has 7 nodes counting both corners (corner+2 dots+center+2 dots+corner),
// with the center (22) shared by both diagonals — 20 outer + 9 shortcut = 29 total nodes.
export const YUT_NODE_POS = {
  0: { x: 90, y: 90 },
  1: { x: 90, y: 74 },
  2: { x: 90, y: 58 },
  3: { x: 90, y: 42 },
  4: { x: 90, y: 26 },
  5: { x: 90, y: 10 },
  6: { x: 74, y: 10 },
  7: { x: 58, y: 10 },
  8: { x: 42, y: 10 },
  9: { x: 26, y: 10 },
  10: { x: 10, y: 10 },
  11: { x: 10, y: 26 },
  12: { x: 10, y: 42 },
  13: { x: 10, y: 58 },
  14: { x: 10, y: 74 },
  15: { x: 10, y: 90 },
  16: { x: 26, y: 90 },
  17: { x: 42, y: 90 },
  18: { x: 58, y: 90 },
  19: { x: 74, y: 90 },
  20: { x: 76.7, y: 23.3 },
  21: { x: 63.3, y: 36.7 },
  22: { x: 50, y: 50 },
  23: { x: 36.7, y: 63.3 },
  24: { x: 23.3, y: 76.7 },
  25: { x: 23.3, y: 23.3 },
  26: { x: 36.7, y: 36.7 },
  27: { x: 63.3, y: 63.3 },
  28: { x: 76.7, y: 76.7 },
};

export function freshYutPiece() {
  return { pos: null, diag: null, finished: false, stacked: false };
}
