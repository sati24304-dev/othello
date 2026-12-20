import type {
  AdviceSummary,
  Cell,
  Difficulty,
  EndgameInfo,
  LegalMove,
  MoveEvaluation,
  MoveMarkerType,
  PlayerColor,
} from './types';
import {
  adjacentCornerFor,
  applyMove,
  BOARD_SIZE,
  coordToLabel,
  countDiscs,
  getLegalMoves,
  isCorner,
  isCSquare,
  isGameOver,
  isXSquare,
  opponentOf,
} from './reversi';

// Static positional weights (adjusted dynamically when corners are taken)
const BASE_WEIGHTS: ReadonlyArray<ReadonlyArray<number>> = [
  [120, -24,  20,   6,   6,  20, -24, 120],
  [-24, -45,  -6,  -4,  -4,  -6, -45, -24],
  [ 20,  -6,  14,   4,   4,  14,  -6,  20],
  [  6,  -4,   4,   2,   2,   4,  -4,   6],
  [  6,  -4,   4,   2,   2,   4,  -4,   6],
  [ 20,  -6,  14,   4,   4,  14,  -6,  20],
  [-24, -45,  -6,  -4,  -4,  -6, -45, -24],
  [120, -24,  20,   6,   6,  20, -24, 120],
];

const CORNERS: ReadonlyArray<[number, number]> = [
  [0, 0], [0, 7], [7, 0], [7, 7],
];

const NEIGHBORS: ReadonlyArray<[number, number]> = [
  [-1, -1], [-1, 0], [-1, 1],
  [0, -1],           [0, 1],
  [1, -1],  [1, 0],  [1, 1],
];

function evaluateBoard(board: Cell[][], perspective: PlayerColor): number {
  const opp = opponentOf(perspective);
  const { black, white, empty } = countDiscs(board);
  const myDiscs = perspective === 1 ? black : white;
  const oppDiscs = perspective === 1 ? white : black;

  if (myDiscs === 0) return -10000;
  if (oppDiscs === 0) return 10000;

  if (empty === 0) {
    return (myDiscs - oppDiscs) * 200;
  }

  let positional = 0;
  let myFrontier = 0;
  let oppFrontier = 0;

  for (let r = 0; r < BOARD_SIZE; r++) {
    for (let c = 0; c < BOARD_SIZE; c++) {
      const cell = board[r][c];
      if (cell === 0) continue;

      let w = BASE_WEIGHTS[r][c];
      // If adjacent corner is occupied, C-square / X-square penalty flips
      const adjCorner = adjacentCornerFor(r, c);
      if (adjCorner) {
        const cornerVal = board[adjCorner.row][adjCorner.col];
        if (cornerVal === cell) {
          w = isXSquare(r, c) ? 18 : 26;
        } else if (cornerVal !== 0) {
          w = 2;
        }
      }

      if (cell === perspective) positional += w;
      else positional -= w;

      // Frontier disc check (adjacent to an empty square)
      let isFrontier = false;
      for (const [dr, dc] of NEIGHBORS) {
        const nr = r + dr;
        const nc = c + dc;
        if (nr >= 0 && nr < BOARD_SIZE && nc >= 0 && nc < BOARD_SIZE && board[nr][nc] === 0) {
          isFrontier = true;
          break;
        }
      }
      if (isFrontier) {
        if (cell === perspective) myFrontier++;
        else oppFrontier++;
      }
    }
  }

  // Edge stability anchored to owned corners
  let stability = 0;
  for (const [cr, cc] of CORNERS) {
    const owner = board[cr][cc];
    if (owner === 0) continue;
    const sign = owner === perspective ? 1 : -1;
    const dr = cr === 0 ? 1 : -1;
    const dc = cc === 0 ? 1 : -1;
    let r = cr + dr;
    while (r >= 0 && r < BOARD_SIZE && board[r][cc] === owner) {
      stability += sign * 16;
      r += dr;
    }
    let c = cc + dc;
    while (c >= 0 && c < BOARD_SIZE && board[cr][c] === owner) {
      stability += sign * 16;
      c += dc;
    }
  }

  const myMoves = getLegalMoves(board, perspective).length;
  const oppMoves = getLegalMoves(board, opp).length;
  if (myMoves === 0 && oppMoves === 0) {
    return (myDiscs - oppDiscs) * 200;
  }

  const mobility = (myMoves - oppMoves) * (empty > 20 ? 14 : 9);
  const frontierScore = (oppFrontier - myFrontier) * (empty > 18 ? 7 : 3);
  const discDiffWeight = empty > 36 ? -1.5 : empty > 16 ? 1.5 : 8;
  const discScore = (myDiscs - oppDiscs) * discDiffWeight;

  return positional + stability + mobility + frontierScore + discScore;
}

function orderMoves(moves: LegalMove[], board: Cell[][]): LegalMove[] {
  return moves.slice().sort((a, b) => {
    const wa = BASE_WEIGHTS[a.row][a.col] + (isCorner(a.row, a.col) ? 200 : 0);
    const wb = BASE_WEIGHTS[b.row][b.col] + (isCorner(b.row, b.col) ? 200 : 0);
    // Avoid giving away empty corners in ordering
    const adjA = adjacentCornerFor(a.row, a.col);
    const adjB = adjacentCornerFor(b.row, b.col);
    const penA = adjA && board[adjA.row][adjA.col] === 0 ? -50 : 0;
    const penB = adjB && board[adjB.row][adjB.col] === 0 ? -50 : 0;
    return (wb + penB) - (wa + penA);
  });
}

function alphabeta(
  board: Cell[][],
  depth: number,
  alpha: number,
  beta: number,
  currentTurn: PlayerColor,
  perspective: PlayerColor
): number {
  if (depth <= 0) {
    return evaluateBoard(board, perspective);
  }

  const moves = getLegalMoves(board, currentTurn);
  const opp = opponentOf(currentTurn);

  if (moves.length === 0) {
    const oppMoves = getLegalMoves(board, opp);
    if (oppMoves.length === 0) {
      const { black, white } = countDiscs(board);
      const diff = perspective === 1 ? black - white : white - black;
      return diff * 200;
    }
    return alphabeta(board, depth - 1, alpha, beta, opp, perspective);
  }

  const ordered = orderMoves(moves, board);
  const maximizing = currentTurn === perspective;

  if (maximizing) {
    let best = -Infinity;
    for (const m of ordered) {
      const res = applyMove(board, m.row, m.col, currentTurn)!;
      const val = alphabeta(res.nextBoard, depth - 1, alpha, beta, opp, perspective);
      if (val > best) best = val;
      if (best > alpha) alpha = best;
      if (beta <= alpha) break;
    }
    return best;
  } else {
    let best = Infinity;
    for (const m of ordered) {
      const res = applyMove(board, m.row, m.col, currentTurn)!;
      const val = alphabeta(res.nextBoard, depth - 1, alpha, beta, opp, perspective);
      if (val < best) best = val;
      if (best < beta) beta = best;
      if (beta <= alpha) break;
    }
    return best;
  }
}

interface ExactResult {
  diff: number;
  plies: number;
}

function exactEndgameSearch(
  board: Cell[][],
  alpha: number,
  beta: number,
  currentTurn: PlayerColor,
  perspective: PlayerColor,
  nodeBudget: { remaining: number }
): ExactResult {
  nodeBudget.remaining--;
  const moves = getLegalMoves(board, currentTurn);
  const opp = opponentOf(currentTurn);

  if (moves.length === 0) {
    const oppMoves = getLegalMoves(board, opp);
    if (oppMoves.length === 0) {
      const { black, white } = countDiscs(board);
      const diff = perspective === 1 ? black - white : white - black;
      return { diff, plies: 0 };
    }
    return exactEndgameSearch(board, alpha, beta, opp, perspective, nodeBudget);
  }

  if (nodeBudget.remaining <= 0) {
    const { black, white } = countDiscs(board);
    const diff = perspective === 1 ? black - white : white - black;
    return { diff, plies: countDiscs(board).empty };
  }

  const ordered = orderMoves(moves, board);
  const maximizing = currentTurn === perspective;

  if (maximizing) {
    let bestDiff = -Infinity;
    let bestPlies = 0;
    for (const m of ordered) {
      const res = applyMove(board, m.row, m.col, currentTurn)!;
      const child = exactEndgameSearch(res.nextBoard, alpha, beta, opp, perspective, nodeBudget);
      const candPlies = child.plies + 1;
      if (child.diff > bestDiff || (child.diff === bestDiff && candPlies < bestPlies)) {
        bestDiff = child.diff;
        bestPlies = candPlies;
      }
      if (bestDiff > alpha) alpha = bestDiff;
      if (beta <= alpha) break;
    }
    return { diff: bestDiff, plies: bestPlies };
  } else {
    let bestDiff = Infinity;
    let bestPlies = 0;
    for (const m of ordered) {
      const res = applyMove(board, m.row, m.col, currentTurn)!;
      const child = exactEndgameSearch(res.nextBoard, alpha, beta, opp, perspective, nodeBudget);
      const candPlies = child.plies + 1;
      if (child.diff < bestDiff || (child.diff === bestDiff && candPlies > bestPlies)) {
        bestDiff = child.diff;
        bestPlies = candPlies;
      }
      if (bestDiff < beta) beta = bestDiff;
      if (beta <= alpha) break;
    }
    return { diff: bestDiff, plies: bestPlies };
  }
}

export function chooseAIMove(
  board: Cell[][],
  aiColor: PlayerColor,
  difficulty: Difficulty
): LegalMove | null {
  const moves = getLegalMoves(board, aiColor);
  if (moves.length === 0) return null;
  if (moves.length === 1) return moves[0];

  const { empty } = countDiscs(board);
  const opp = opponentOf(aiColor);

  if (difficulty === 'easy') {
    // Depth-1 evaluation with controlled variety so beginners can practice and win
    const scored = moves.map((m) => {
      const next = applyMove(board, m.row, m.col, aiColor)!.nextBoard;
      const score = evaluateBoard(next, aiColor) + (Math.random() - 0.5) * 65;
      return { move: m, score };
    });
    scored.sort((a, b) => b.score - a.score);
    // Pick among top 2–3 moves
    const pool = Math.min(scored.length, 3);
    const pickIdx = Math.random() < 0.55 ? 0 : Math.floor(Math.random() * pool);
    return scored[pickIdx].move;
  }

  if (difficulty === 'hard' && empty <= 9) {
    // Exact endgame solver for Hard AI
    let bestMove = moves[0];
    let bestVal = -Infinity;
    const budget = { remaining: 28000 };
    for (const m of orderMoves(moves, board)) {
      const next = applyMove(board, m.row, m.col, aiColor)!.nextBoard;
      const res = exactEndgameSearch(next, -65, 65, opp, aiColor, budget);
      if (res.diff > bestVal) {
        bestVal = res.diff;
        bestMove = m;
      }
    }
    return bestMove;
  }

  const depth = difficulty === 'normal' ? 3 : 4;
  let bestMove = moves[0];
  let bestScore = -Infinity;

  for (const m of orderMoves(moves, board)) {
    const next = applyMove(board, m.row, m.col, aiColor)!.nextBoard;
    const jitter = difficulty === 'normal' ? (Math.random() - 0.5) * 8 : 0;
    const score = alphabeta(next, depth - 1, -Infinity, Infinity, opp, aiColor) + jitter;
    if (score > bestScore) {
      bestScore = score;
      bestMove = m;
    }
  }

  return bestMove;
}

/**
 * Evaluates all legal moves for the human player and assigns educational markers:
 * - 'gameover' (青のバツ印 ×): placing here immediately ends the game
 * - 'best'     (二重の赤丸 ◎): optimal move(s)
 * - 'safe'     (一重の赤丸 〇): solid / safe move(s)
 * - 'normal'   (subtle dot):   risky / suboptimal legal move
 */
export function evaluateMovesForPlayer(
  board: Cell[][],
  playerColor: PlayerColor
): MoveEvaluation[] {
  const moves = getLegalMoves(board, playerColor);
  if (moves.length === 0) return [];

  const opp = opponentOf(playerColor);
  const { empty } = countDiscs(board);
  const useExact = empty <= 8;
  const searchDepth = empty <= 12 ? 4 : 3;

  const raw: Array<{
    move: LegalMove;
    score: number;
    endsGame: boolean;
    finalDiffIfEnded: number | null;
  }> = [];

  for (const m of moves) {
    const next = applyMove(board, m.row, m.col, playerColor)!.nextBoard;
    const endsGame = isGameOver(next);
    let finalDiffIfEnded: number | null = null;
    let score: number;

    if (endsGame) {
      const counts = countDiscs(next);
      finalDiffIfEnded = playerColor === 1 ? counts.black - counts.white : counts.white - counts.black;
      score = finalDiffIfEnded * 200;
    } else if (useExact) {
      const budget = { remaining: 14000 };
      const exact = exactEndgameSearch(next, -65, 65, opp, playerColor, budget);
      score = exact.diff * 100;
    } else {
      score = alphabeta(next, searchDepth - 1, -Infinity, Infinity, opp, playerColor);
    }

    raw.push({ move: m, score, endsGame, finalDiffIfEnded });
  }

  // Determine best score among non-game-ending moves (so ◎ and 〇 are shown on continuing moves)
  const nonEnding = raw.filter((r) => !r.endsGame);
  const bestNonEndingScore = nonEnding.length > 0
    ? Math.max(...nonEnding.map((r) => r.score))
    : -Infinity;

  const bestThreshold = useExact ? 50 : 6;
  const safeThreshold = useExact ? 400 : 38;

  return raw.map((item) => {
    let marker: MoveMarkerType = 'normal';

    if (item.endsGame) {
      marker = 'gameover';
    } else if (item.score >= bestNonEndingScore - bestThreshold) {
      marker = 'best';
    } else if (item.score >= bestNonEndingScore - safeThreshold) {
      // Avoid marking an obvious X-square blunder into an empty corner as "safe" unless few choices exist
      const adj = adjacentCornerFor(item.move.row, item.move.col);
      const riskyX = isXSquare(item.move.row, item.move.col) && adj !== null && board[adj.row][adj.col] === 0;
      if (!riskyX || nonEnding.length <= 2) {
        marker = 'safe';
      }
    }

    return {
      row: item.move.row,
      col: item.move.col,
      score: item.score,
      marker,
      endsGame: item.endsGame,
      flipsCount: item.move.flips.length,
      finalDiffIfEnded: item.finalDiffIfEnded,
    };
  });
}

export function computeEndgameInfo(
  board: Cell[][],
  currentTurn: PlayerColor,
  playerColor: PlayerColor
): EndgameInfo {
  const { black, white, empty } = countDiscs(board);
  const gameOver = isGameOver(board);

  if (gameOver) {
    const diff = playerColor === 1 ? black - white : white - black;
    return {
      active: true,
      movesRemaining: 0,
      emptyCount: empty,
      outcome: diff > 0 ? 'win' : diff < 0 ? 'lose' : 'draw',
      finalDiff: diff,
      exact: true,
    };
  }

  // Exact endgame solve when <= 9 empty squares
  if (empty <= 9) {
    const budget = { remaining: 24000 };
    const exact = exactEndgameSearch(board, -65, 65, currentTurn, playerColor, budget);
    const completed = budget.remaining > 0;
    return {
      active: true,
      movesRemaining: Math.max(1, exact.plies),
      emptyCount: empty,
      outcome: exact.diff > 0 ? 'win' : exact.diff < 0 ? 'lose' : 'draw',
      finalDiff: exact.diff,
      exact: completed,
    };
  }

  // Near-endgame estimate when <= 14 empty squares
  if (empty <= 14) {
    const score = alphabeta(board, 3, -Infinity, Infinity, currentTurn, playerColor);
    const outcome = score > 30 ? 'win' : score < -30 ? 'lose' : 'draw';
    return {
      active: true,
      movesRemaining: empty,
      emptyCount: empty,
      outcome,
      finalDiff: null,
      exact: false,
    };
  }

  // Midgame / opening evaluation for status pill
  const evalScore = evaluateBoard(board, playerColor);
  const outcome = evalScore > 45 ? 'win' : evalScore < -45 ? 'lose' : 'draw';
  return {
    active: false,
    movesRemaining: empty,
    emptyCount: empty,
    outcome,
    finalDiff: null,
    exact: false,
  };
}

export function generateAdvice(
  board: Cell[][],
  currentTurn: PlayerColor,
  playerColor: PlayerColor,
  evaluations: MoveEvaluation[],
  endgame: EndgameInfo
): AdviceSummary {
  const { black, white, empty } = countDiscs(board);
  const phase: '序盤' | '中盤' | '終盤' = empty > 42 ? '序盤' : empty > 16 ? '中盤' : '終盤';

  if (isGameOver(board)) {
    const diff = playerColor === 1 ? black - white : white - black;
    const headline =
      diff > 0
        ? `お見事！+${diff}石差であなたの勝利です。`
        : diff < 0
        ? `惜敗（${diff}石差）。一手戻るで分岐を研究しましょう。`
        : '引き分けです！互角の名勝負でした。';
    return {
      phase: '終盤',
      headline,
      points: [
        '「一手戻る」で終盤の別ルートを試すと、さらに読みが深まります。',
        '角の確保と終盤の残りマス数（偶数理論）を振り返ってみましょう。',
      ],
      bestMoveCoord: null,
      endgame,
    };
  }

  if (currentTurn !== playerColor) {
    return {
      phase,
      headline: 'AIが次の手を考えています...',
      points: [
        endgame.active
          ? `終盤戦です。あと約${endgame.movesRemaining}手で終局します。`
          : '相手が角を狙っていないか、盤面の外周を確認しましょう。',
      ],
      bestMoveCoord: null,
      endgame,
    };
  }

  if (evaluations.length === 0) {
    return {
      phase,
      headline: '打てる場所がないためパスになります。',
      points: ['相手の手番に移ります。次の反撃チャンスを待ちましょう。'],
      bestMoveCoord: null,
      endgame,
    };
  }

  const sorted = evaluations.slice().sort((a, b) => b.score - a.score);
  const top = sorted[0];
  const bestCoord = coordToLabel(top.row, top.col);
  const points: string[] = [];

  const endingMoves = evaluations.filter((e) => e.endsGame);
  const cornerMoves = evaluations.filter((e) => isCorner(e.row, e.col));

  let headline = '';

  if (endingMoves.length > 0) {
    const bestEnd = endingMoves.slice().sort((a, b) => (b.finalDiffIfEnded ?? 0) - (a.finalDiffIfEnded ?? 0))[0];
    const endCoord = coordToLabel(bestEnd.row, bestEnd.col);
    const diff = bestEnd.finalDiffIfEnded ?? 0;
    if (diff > 0) {
      headline = `青×（${endCoord}）に置くと即終局し、+${diff}石で勝利確定です！`;
    } else if (diff === 0) {
      headline = `青×（${endCoord}）に置くと引き分けで終局します。`;
    } else {
      headline = `注意：青×（${endCoord}）は置くと負け（${diff}石）で終局します。`;
    }
    points.push('青の×印は「置くとそのままゲーム終了」になるマスです。');
  } else if (cornerMoves.length > 0) {
    const cLabel = coordToLabel(cornerMoves[0].row, cornerMoves[0].col);
    headline = `大チャンス！角（${cLabel}）を確保できます。`;
    points.push('角は絶対にひっくり返されない最強の確定石になります。');
  } else if (endgame.active && endgame.exact) {
    const sign = (endgame.finalDiff ?? 0) > 0 ? `+${endgame.finalDiff}` : `${endgame.finalDiff ?? 0}`;
    if (endgame.outcome === 'win') {
      headline = `完全読み：最善手（${bestCoord}）であと${endgame.movesRemaining}手、勝利見込み（${sign}石）！`;
    } else if (endgame.outcome === 'draw') {
      headline = `完全読み：最善手（${bestCoord}）であと${endgame.movesRemaining}手、引き分け進行です。`;
    } else {
      headline = `終盤の正念場：あと${endgame.movesRemaining}手で終局（現在 ${sign}石見込み）。`;
    }
    points.push('終盤は「確定石を増やす」ことと「最後に打つ権利（偶数理論）」が鍵です。');
  } else if (phase === '序盤') {
    headline = `序盤は中央寄りに小さくまとめるのが定石です（推奨: ${bestCoord}）。`;
    points.push('たくさん返すより、自分の石を内側に保ち相手の選択肢を狭めましょう。');
  } else if (phase === '中盤') {
    headline = `中盤の要所：◎（${bestCoord}）で主導権を握りましょう。`;
    points.push('開放度（周囲の空きマス数）が少ない手を選ぶと、相手に好手を与えにくくなります。');
  } else {
    headline = `終盤戦！◎（${bestCoord}）から確実に石差を広げましょう。`;
    points.push(`残り${empty}マス。パスの有無や辺の確定石を意識して読み切りましょう。`);
  }

  // Additional contextual tips
  const hasRiskyX = evaluations.some((e) => {
    const adj = adjacentCornerFor(e.row, e.col);
    return isXSquare(e.row, e.col) && adj !== null && board[adj.row][adj.col] === 0 && e.marker === 'normal';
  });
  if (hasRiskyX && points.length < 3) {
    points.push('角が空いている時のX打ち（角の斜め隣）は相手に角を譲る危険があります。');
  }

  const hasCSquareRisk = evaluations.some((e) => {
    const adj = adjacentCornerFor(e.row, e.col);
    return isCSquare(e.row, e.col) && adj !== null && board[adj.row][adj.col] === 0 && e.marker === 'normal';
  });
  if (hasCSquareRisk && points.length < 3) {
    points.push('角の隣（C打ち）は辺を崩されやすいため、◎や〇のマスを優先しましょう。');
  }

  if (points.length < 2) {
    const oppMoves = getLegalMoves(board, opponentOf(playerColor)).length;
    if (evaluations.length > oppMoves + 2) {
      points.push(`現在の着手可能数は${evaluations.length}箇所と優勢です。余裕を保ちましょう。`);
    } else {
      points.push('二重の赤丸（◎）が最善手、一重の赤丸（〇）が安定した無難な手です。');
    }
  }

  return {
    phase,
    headline,
    points: points.slice(0, 3),
    bestMoveCoord: bestCoord,
    endgame,
  };
}
