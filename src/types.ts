export type Cell = 0 | 1 | 2; // 0 = empty, 1 = Black, 2 = White
export type PlayerColor = 1 | 2;
export type Difficulty = 'easy' | 'normal' | 'hard';
export type MoveMarkerType = 'best' | 'safe' | 'gameover' | 'normal';

export interface Pos {
  row: number;
  col: number;
}

export interface LegalMove {
  row: number;
  col: number;
  flips: Pos[];
}

export interface MoveEvaluation {
  row: number;
  col: number;
  score: number;
  marker: MoveMarkerType;
  endsGame: boolean;
  flipsCount: number;
  finalDiffIfEnded: number | null;
}

export interface EndgameInfo {
  active: boolean;
  movesRemaining: number;
  emptyCount: number;
  outcome: 'win' | 'lose' | 'draw' | 'unknown';
  finalDiff: number | null;
  exact: boolean;
}

export interface AdviceSummary {
  phase: '序盤' | '中盤' | '終盤';
  headline: string;
  points: string[];
  bestMoveCoord: string | null;
  endgame: EndgameInfo;
}

export interface HistoryEntry {
  board: Cell[][];
  turn: PlayerColor;
  lastMove: { row: number; col: number; color: PlayerColor } | null;
  moveNumber: number;
  passedBy: PlayerColor | null;
}

export interface FlipAnim {
  row: number;
  col: number;
  fromColor: PlayerColor;
  toColor: PlayerColor;
  delay: number;
  elapsed: number;
  duration: number;
  soundPlayed: boolean;
}

export interface PlaceAnim {
  row: number;
  col: number;
  color: PlayerColor;
  elapsed: number;
  duration: number;
}

export interface GameHandle {
  state: {
    screen: 'title' | 'playing' | 'gameover';
    score: number;
    lives: number;
    player: { color: PlayerColor; difficulty: Difficulty };
    blackCount: number;
    whiteCount: number;
    turn: PlayerColor;
    historyIndex: number;
    historyLength: number;
    legalMovesCount: number;
    markers: Array<{ row: number; col: number; marker: MoveMarkerType; endsGame: boolean }>;
    endgame: EndgameInfo;
    aiThinking: boolean;
  };
  sim(seconds: number): void;
  pause(): void;
  resume(): void;
  startGame(difficulty?: Difficulty, playerColor?: PlayerColor): void;
  playMove(row: number, col: number): boolean;
  undo(): boolean;
  redo(): boolean;
}

declare global {
  interface Window {
    game?: GameHandle;
  }
}
