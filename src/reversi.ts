import type { Cell, LegalMove, PlayerColor, Pos } from './types';

export const BOARD_SIZE = 8;

const DIRS: ReadonlyArray<[number, number]> = [
  [-1, -1], [-1, 0], [-1, 1],
  [0, -1],           [0, 1],
  [1, -1],  [1, 0],  [1, 1],
];

export const COL_LABELS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'] as const;

export function opponentOf(color: PlayerColor): PlayerColor {
  return color === 1 ? 2 : 1;
}

export function createInitialBoard(): Cell[][] {
  const board: Cell[][] = Array.from({ length: BOARD_SIZE }, () =>
    Array<Cell>(BOARD_SIZE).fill(0)
  );
  board[3][3] = 2; // White
  board[3][4] = 1; // Black
  board[4][3] = 1; // Black
  board[4][4] = 2; // White
  return board;
}

export function cloneBoard(board: Cell[][]): Cell[][] {
  return board.map((row) => row.slice());
}

export function getFlips(board: Cell[][], row: number, col: number, color: PlayerColor): Pos[] {
  if (row < 0 || row >= BOARD_SIZE || col < 0 || col >= BOARD_SIZE) return [];
  if (board[row][col] !== 0) return [];

  const opp = opponentOf(color);
  const allFlips: Pos[] = [];

  for (const [dr, dc] of DIRS) {
    let r = row + dr;
    let c = col + dc;
    const line: Pos[] = [];

    while (r >= 0 && r < BOARD_SIZE && c >= 0 && c < BOARD_SIZE && board[r][c] === opp) {
      line.push({ row: r, col: c });
      r += dr;
      c += dc;
    }

    if (line.length > 0 && r >= 0 && r < BOARD_SIZE && c >= 0 && c < BOARD_SIZE && board[r][c] === color) {
      for (const p of line) {
        allFlips.push(p);
      }
    }
  }

  return allFlips;
}

export function getLegalMoves(board: Cell[][], color: PlayerColor): LegalMove[] {
  const moves: LegalMove[] = [];
  for (let r = 0; r < BOARD_SIZE; r++) {
    for (let c = 0; c < BOARD_SIZE; c++) {
      if (board[r][c] !== 0) continue;
      const flips = getFlips(board, r, c, color);
      if (flips.length > 0) {
        moves.push({ row: r, col: c, flips });
      }
    }
  }
  return moves;
}

export function applyMove(
  board: Cell[][],
  row: number,
  col: number,
  color: PlayerColor
): { nextBoard: Cell[][]; flips: Pos[] } | null {
  const flips = getFlips(board, row, col, color);
  if (flips.length === 0) return null;

  const nextBoard = cloneBoard(board);
  nextBoard[row][col] = color;
  for (const p of flips) {
    nextBoard[p.row][p.col] = color;
  }
  return { nextBoard, flips };
}

export function countDiscs(board: Cell[][]): { black: number; white: number; empty: number } {
  let black = 0;
  let white = 0;
  let empty = 0;
  for (let r = 0; r < BOARD_SIZE; r++) {
    for (let c = 0; c < BOARD_SIZE; c++) {
      const v = board[r][c];
      if (v === 1) black++;
      else if (v === 2) white++;
      else empty++;
    }
  }
  return { black, white, empty };
}

export function isGameOver(board: Cell[][]): boolean {
  return getLegalMoves(board, 1).length === 0 && getLegalMoves(board, 2).length === 0;
}

export function coordToLabel(row: number, col: number): string {
  return `${COL_LABELS[col]}${row + 1}`;
}

export function isCorner(row: number, col: number): boolean {
  return (row === 0 || row === 7) && (col === 0 || col === 7);
}

export function isXSquare(row: number, col: number): boolean {
  return (row === 1 || row === 6) && (col === 1 || col === 6);
}

export function isCSquare(row: number, col: number): boolean {
  return (
    ((row === 0 || row === 7) && (col === 1 || col === 6)) ||
    ((col === 0 || col === 7) && (row === 1 || row === 6))
  );
}

export function adjacentCornerFor(row: number, col: number): Pos | null {
  if (row <= 1 && col <= 1 && !(row === 0 && col === 0)) return { row: 0, col: 0 };
  if (row <= 1 && col >= 6 && !(row === 0 && col === 7)) return { row: 0, col: 7 };
  if (row >= 6 && col <= 1 && !(row === 7 && col === 0)) return { row: 7, col: 0 };
  if (row >= 6 && col >= 6 && !(row === 7 && col === 7)) return { row: 7, col: 7 };
  return null;
}
