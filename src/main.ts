import { createAudio } from '@pillowfort/web-kit/audio';
import {
  chooseAIMove,
  computeEndgameInfo,
  evaluateMovesForPlayer,
  generateAdvice,
} from './ai';
import { BoardRenderer } from './boardRenderer';
import {
  applyMove,
  BOARD_SIZE,
  cloneBoard,
  countDiscs,
  createInitialBoard,
  getLegalMoves,
  isGameOver,
  opponentOf,
} from './reversi';
import type {
  AdviceSummary,
  Cell,
  Difficulty,
  EndgameInfo,
  FlipAnim,
  GameHandle,
  HistoryEntry,
  MoveEvaluation,
  PlaceAnim,
  PlayerColor,
  Pos,
} from './types';

class TacticalReversiApp {
  private canvas: HTMLCanvasElement;
  private boardStage: HTMLElement;
  private renderer: BoardRenderer;

  // Audio
  private audio = createAudio({
    bgmVolume: 0.28,
    sfxVolume: 0.72,
    muteStorageKey: 'tactical_reversi_muted',
    defaultSfxMinGapMs: 28,
  });
  private audioLoaded = false;
  private bgmStarted = false;

  // Game state
  private screen: 'title' | 'playing' | 'gameover' = 'title';
  private difficulty: Difficulty = 'normal';
  private playerColor: PlayerColor = 1;
  private history: HistoryEntry[] = [];
  private historyIndex = 0;

  private evaluations: MoveEvaluation[] = [];
  private endgame: EndgameInfo = {
    active: false,
    movesRemaining: 60,
    emptyCount: 60,
    outcome: 'draw',
    finalDiff: null,
    exact: false,
  };
  private advice: AdviceSummary | null = null;

  // Interaction & animations
  private hoverCell: Pos | null = null;
  private cursorCell: Pos | null = null;
  private flipAnims: FlipAnim[] = [];
  private placeAnim: PlaceAnim | null = null;
  private aiTimer: number | null = null; // seconds remaining before AI plays
  private toastTimer = 0;
  private time = 0;
  private paused = false;
  private rafId: number | null = null;
  private lastFrameMs = 0;

  // Gamepad polling state
  private gpCooldown = 0;
  private gpPrevButtons: boolean[] = [];

  // DOM elements
  private elTitleOverlay: HTMLElement;
  private elGameOverOverlay: HTMLElement;
  private elBoardToast: HTMLElement;
  private elCountBlack: HTMLElement;
  private elCountWhite: HTMLElement;
  private elLabelBlackRole: HTMLElement;
  private elLabelWhiteRole: HTMLElement;
  private elScoreBlackBox: HTMLElement;
  private elScoreWhiteBox: HTMLElement;
  private elTurnBadge: HTMLElement;
  private elEndgameCard: HTMLElement;
  private elPhaseTag: HTMLElement;
  private elEndgameText: HTMLElement;
  private elEndgameOutcome: HTMLElement;
  private elBestMovePill: HTMLElement;
  private elAdviceHeadline: HTMLElement;
  private elAdviceList: HTMLElement;
  private elMoveCounter: HTMLElement;
  private elBtnUndo: HTMLButtonElement;
  private elBtnRedo: HTMLButtonElement;
  private elBtnMute: HTMLButtonElement;
  private elGameOverTitle: HTMLElement;
  private elGameOverScore: HTMLElement;
  private elGameOverDesc: HTMLElement;

  constructor() {
    this.canvas = document.getElementById('board-canvas') as HTMLCanvasElement;
    this.boardStage = document.getElementById('board-stage') as HTMLElement;
    this.renderer = new BoardRenderer(this.canvas);

    this.elTitleOverlay = document.getElementById('title-overlay')!;
    this.elGameOverOverlay = document.getElementById('gameover-overlay')!;
    this.elBoardToast = document.getElementById('board-toast')!;
    this.elCountBlack = document.getElementById('count-black')!;
    this.elCountWhite = document.getElementById('count-white')!;
    this.elLabelBlackRole = document.getElementById('label-black-role')!;
    this.elLabelWhiteRole = document.getElementById('label-white-role')!;
    this.elScoreBlackBox = document.getElementById('score-black-box')!;
    this.elScoreWhiteBox = document.getElementById('score-white-box')!;
    this.elTurnBadge = document.getElementById('turn-badge')!;
    this.elEndgameCard = document.getElementById('endgame-card')!;
    this.elPhaseTag = document.getElementById('phase-tag')!;
    this.elEndgameText = document.getElementById('endgame-text')!;
    this.elEndgameOutcome = document.getElementById('endgame-outcome')!;
    this.elBestMovePill = document.getElementById('best-move-pill')!;
    this.elAdviceHeadline = document.getElementById('advice-headline')!;
    this.elAdviceList = document.getElementById('advice-list')!;
    this.elMoveCounter = document.getElementById('move-counter')!;
    this.elBtnUndo = document.getElementById('btn-undo') as HTMLButtonElement;
    this.elBtnRedo = document.getElementById('btn-redo') as HTMLButtonElement;
    this.elBtnMute = document.getElementById('btn-mute') as HTMLButtonElement;
    this.elGameOverTitle = document.getElementById('gameover-title')!;
    this.elGameOverScore = document.getElementById('gameover-score')!;
    this.elGameOverDesc = document.getElementById('gameover-desc')!;

    this.bindUI();
    this.bindCanvasEvents();
    this.bindKeyboard();
    document.body.classList.add('title-active');
    this.initBoardOnly();
    this.setupResize();
    this.registerWindowHandle();
    this.updateMuteButton();

    void this.preloadAudio();
    this.startLoop();
  }

  private async preloadAudio(): Promise<void> {
    try {
      await this.audio.load({
        bgm: 'assets/audio/bgm_study.mp3',
        place: 'assets/audio/place_stone.wav',
        flip: 'assets/audio/flip_stone.wav',
        click: 'assets/audio/ui_click.wav',
        pass: 'assets/audio/pass_chime.wav',
        win: 'assets/audio/game_win.wav',
        lose: 'assets/audio/game_lose.wav',
      });
      this.audioLoaded = true;
    } catch {
      // Audio failure is non-fatal
    }
  }

  private unlockAndStartAudio(): void {
    this.audio.unlock();
    if (this.audioLoaded && !this.bgmStarted) {
      this.bgmStarted = true;
      this.audio.playBgm('bgm', { loop: true, volume: 0.35, fadeMs: 600 });
    }
  }

  private playSfx(key: string, opts?: { volume?: number; rate?: number; jitter?: number }): void {
    if (!this.audioLoaded) return;
    this.audio.playSfx(key, opts);
  }

  private currentEntry(): HistoryEntry {
    return this.history[this.historyIndex];
  }

  private initBoardOnly(): void {
    const initial: HistoryEntry = {
      board: createInitialBoard(),
      turn: 1,
      lastMove: null,
      moveNumber: 0,
      passedBy: null,
    };
    this.history = [initial];
    this.historyIndex = 0;
    this.flipAnims = [];
    this.placeAnim = null;
    this.aiTimer = null;
    this.recomputeAnalysis();
    this.syncUI();
  }

  public startGame(difficulty?: Difficulty, playerColor?: PlayerColor): void {
    if (difficulty) this.difficulty = difficulty;
    if (playerColor) this.playerColor = playerColor;

    this.syncSettingButtons();
    this.screen = 'playing';
    document.body.classList.remove('title-active');
    this.elTitleOverlay.classList.add('hidden');
    this.elGameOverOverlay.classList.add('hidden');
    this.hideToast();

    const initial: HistoryEntry = {
      board: createInitialBoard(),
      turn: 1,
      lastMove: null,
      moveNumber: 0,
      passedBy: null,
    };
    this.history = [initial];
    this.historyIndex = 0;
    this.flipAnims = [];
    this.placeAnim = null;
    this.aiTimer = null;
    this.cursorCell = null;

    this.recomputeAnalysis();
    this.syncUI();
    this.scheduleAIIfNeeded();
  }

  private scheduleAIIfNeeded(): void {
    if (this.screen !== 'playing') {
      this.aiTimer = null;
      return;
    }
    const entry = this.currentEntry();
    if (!isGameOver(entry.board) && entry.turn !== this.playerColor) {
      this.aiTimer = 0.42;
    } else {
      this.aiTimer = null;
    }
  }

  public playMove(row: number, col: number): boolean {
    if (this.screen !== 'playing') return false;
    const entry = this.currentEntry();
    if (entry.turn !== this.playerColor) return false;
    if (this.aiTimer !== null) return false;

    return this.commitMove(row, col, this.playerColor);
  }

  private commitMove(row: number, col: number, color: PlayerColor): boolean {
    const entry = this.currentEntry();
    const res = applyMove(entry.board, row, col, color);
    if (!res) return false;

    const { nextBoard, flips } = res;
    const opp = opponentOf(color);
    const oppMoves = getLegalMoves(nextBoard, opp);
    const myNextMoves = getLegalMoves(nextBoard, color);

    let nextTurn: PlayerColor = opp;
    let passedBy: PlayerColor | null = null;
    let ended = false;

    if (oppMoves.length === 0 && myNextMoves.length === 0) {
      ended = true;
    } else if (oppMoves.length === 0) {
      nextTurn = color;
      passedBy = opp;
    }

    // Truncate redo stack if branching from earlier history
    if (this.historyIndex < this.history.length - 1) {
      this.history = this.history.slice(0, this.historyIndex + 1);
    }

    const nextEntry: HistoryEntry = {
      board: nextBoard,
      turn: nextTurn,
      lastMove: { row, col, color },
      moveNumber: entry.moveNumber + 1,
      passedBy,
    };
    this.history.push(nextEntry);
    this.historyIndex = this.history.length - 1;

    // Trigger placement + staggered flip animations
    this.placeAnim = { row, col, color, elapsed: 0, duration: 0.16 };
    this.flipAnims = flips.map((p) => {
      const dist = Math.hypot(p.row - row, p.col - col);
      return {
        row: p.row,
        col: p.col,
        fromColor: opp,
        toColor: color,
        delay: 0.05 + dist * 0.045,
        elapsed: 0,
        duration: 0.26,
        soundPlayed: false,
      };
    });

    this.playSfx('place', { volume: 0.85, jitter: 0.05 });

    if (passedBy !== null && !ended) {
      const passedName = passedBy === 1 ? '黒' : '白';
      this.showToast(`${passedName}は打てる場所がないためパス！`, 1.8);
      this.playSfx('pass', { volume: 0.65 });
    }

    this.recomputeAnalysis();

    if (ended) {
      this.handleGameOver(nextBoard);
    } else {
      this.scheduleAIIfNeeded();
    }

    this.syncUI();
    return true;
  }

  private handleGameOver(board: Cell[][]): void {
    this.screen = 'gameover';
    this.aiTimer = null;
    const { black, white } = countDiscs(board);
    const myCount = this.playerColor === 1 ? black : white;
    const aiCount = this.playerColor === 1 ? white : black;

    let title = '引き分け';
    let desc = '互角の素晴らしい勝負でした！一手戻るボタンで分岐を研究できます。';
    if (myCount > aiCount) {
      title = 'あなたの勝利！';
      desc = `お見事！+${myCount - aiCount}石差で勝ち切りました。別の難易度にも挑戦してみましょう。`;
      this.playSfx('win', { volume: 0.78 });
    } else if (myCount < aiCount) {
      title = 'AIの勝利';
      desc = `${aiCount - myCount}石差で惜敗。「盤面を振り返る」から一手戻って別の手を試せます。`;
      this.playSfx('lose', { volume: 0.72 });
    } else {
      this.playSfx('pass', { volume: 0.7 });
    }

    this.elGameOverTitle.textContent = title;
    this.elGameOverScore.textContent = `黒 ${black} - ${white} 白`;
    this.elGameOverDesc.textContent = desc;
    this.elGameOverOverlay.classList.remove('hidden');
  }

  public undo(): boolean {
    if (this.historyIndex <= 0) return false;
    this.aiTimer = null;
    this.flipAnims = [];
    this.placeAnim = null;
    this.elGameOverOverlay.classList.add('hidden');
    if (this.screen === 'gameover') {
      this.screen = 'playing';
    }

    // Step back to previous player decision point so player can test alternatives immediately
    let target = this.historyIndex - 1;
    while (target > 0 && this.history[target].turn !== this.playerColor) {
      target--;
    }

    this.historyIndex = target;
    this.playSfx('click', { volume: 0.6, rate: 0.92 });
    this.recomputeAnalysis();
    this.syncUI();

    // If we landed on index 0 and AI moves first (player is White), let AI play again if desired,
    // or wait: if player is White and index 0 is Black's turn, stepping back to index 0 triggers AI.
    if (this.currentEntry().turn !== this.playerColor) {
      this.scheduleAIIfNeeded();
    }
    return true;
  }

  public redo(): boolean {
    if (this.historyIndex >= this.history.length - 1) return false;
    this.aiTimer = null;
    this.flipAnims = [];
    this.placeAnim = null;

    // Advance forward to next player decision point (or end of history)
    let target = this.historyIndex + 1;
    while (
      target < this.history.length - 1 &&
      this.history[target].turn !== this.playerColor
    ) {
      target++;
    }

    this.historyIndex = target;
    this.playSfx('click', { volume: 0.6, rate: 1.08 });
    this.recomputeAnalysis();

    const entry = this.currentEntry();
    if (isGameOver(entry.board)) {
      this.screen = 'gameover';
      this.elGameOverOverlay.classList.remove('hidden');
    } else {
      this.screen = 'playing';
      this.elGameOverOverlay.classList.add('hidden');
      this.scheduleAIIfNeeded();
    }

    this.syncUI();
    return true;
  }

  private recomputeAnalysis(): void {
    const entry = this.currentEntry();
    const ended = isGameOver(entry.board);

    if (!ended && entry.turn === this.playerColor) {
      this.evaluations = evaluateMovesForPlayer(entry.board, this.playerColor);
    } else {
      this.evaluations = [];
    }

    this.endgame = computeEndgameInfo(entry.board, entry.turn, this.playerColor);
    this.advice = generateAdvice(
      entry.board,
      entry.turn,
      this.playerColor,
      this.evaluations,
      this.endgame
    );
  }

  private syncUI(): void {
    const entry = this.currentEntry();
    const { black, white, empty } = countDiscs(entry.board);
    const ended = isGameOver(entry.board);

    this.elCountBlack.textContent = String(black);
    this.elCountWhite.textContent = String(white);
    this.elLabelBlackRole.textContent = this.playerColor === 1 ? '黒（あなた）' : '黒（AI）';
    this.elLabelWhiteRole.textContent = this.playerColor === 2 ? '白（あなた）' : '白（AI）';

    this.elScoreBlackBox.classList.toggle('active-turn', !ended && entry.turn === 1);
    this.elScoreWhiteBox.classList.toggle('active-turn', !ended && entry.turn === 2);

    this.elTurnBadge.classList.remove('ai-turn', 'finished');
    if (ended) {
      this.elTurnBadge.textContent = '終局';
      this.elTurnBadge.classList.add('finished');
    } else if (entry.turn === this.playerColor) {
      this.elTurnBadge.textContent = 'あなたの手番';
    } else {
      this.elTurnBadge.textContent = 'AI思考中...';
      this.elTurnBadge.classList.add('ai-turn');
    }

    // Endgame / Mate Countdown card
    const phase = this.advice?.phase ?? '序盤';
    const hasImmediateEndMove = this.evaluations.some((e) => e.endsGame);
    const isMateAlert = this.endgame.active || hasImmediateEndMove || ended;
    this.elEndgameCard.classList.toggle('mate-alert', isMateAlert);

    if (ended) {
      this.elPhaseTag.textContent = '対局終了';
      this.elEndgameText.textContent = `最終スコア：黒 ${black} - 白 ${white}`;
    } else if (hasImmediateEndMove) {
      this.elPhaseTag.textContent = `${phase}・終局手あり（青×）`;
      this.elEndgameText.textContent = `あと 1 手で終局可能（残り${empty}マス）`;
    } else if (this.endgame.active) {
      const exactTag = this.endgame.exact ? '完全読み' : '終盤予測';
      this.elPhaseTag.textContent = `${phase}・${exactTag}`;
      this.elEndgameText.textContent = `あと ${this.endgame.movesRemaining} 手で終局見込み`;
    } else {
      this.elPhaseTag.textContent = `${phase}・残り ${empty} マス`;
      this.elEndgameText.textContent =
        this.endgame.outcome === 'win'
          ? '形勢：あなたやや優勢'
          : this.endgame.outcome === 'lose'
          ? '形勢：AIやや優勢'
          : '形勢：互角の展開';
    }

    this.elEndgameOutcome.className = 'endgame-outcome';
    if (this.endgame.outcome === 'win') {
      this.elEndgameOutcome.classList.add('win');
      this.elEndgameOutcome.textContent =
        this.endgame.finalDiff !== null ? `勝勢 (+${this.endgame.finalDiff})` : '優勢';
    } else if (this.endgame.outcome === 'lose') {
      this.elEndgameOutcome.classList.add('lose');
      this.elEndgameOutcome.textContent =
        this.endgame.finalDiff !== null ? `劣勢 (${this.endgame.finalDiff})` : '劣勢';
    } else {
      this.elEndgameOutcome.classList.add('draw');
      this.elEndgameOutcome.textContent = '互角';
    }

    // Tactical Advice card
    if (this.advice) {
      this.elBestMovePill.textContent = this.advice.bestMoveCoord
        ? `推奨: ${this.advice.bestMoveCoord}`
        : '推奨: --';
      this.elAdviceHeadline.textContent = this.advice.headline;
      this.elAdviceList.innerHTML = '';
      for (const pt of this.advice.points) {
        const li = document.createElement('li');
        li.textContent = pt;
        this.elAdviceList.appendChild(li);
      }
    }

    // History controls
    this.elMoveCounter.textContent = `${entry.moveNumber}手目`;
    this.elBtnUndo.disabled = this.historyIndex <= 0;
    this.elBtnRedo.disabled = this.historyIndex >= this.history.length - 1;
  }

  private syncSettingButtons(): void {
    document.querySelectorAll<HTMLButtonElement>('[data-diff]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.diff === this.difficulty);
    });
    document.querySelectorAll<HTMLButtonElement>('[data-order]').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.order) === this.playerColor);
    });
  }

  private updateMuteButton(): void {
    const muted = this.audio.isMuted();
    this.elBtnMute.textContent = muted ? '🔇 音OFF' : '🔊 音ON';
  }

  private showToast(text: string, durationSec: number): void {
    this.elBoardToast.textContent = text;
    this.elBoardToast.classList.add('visible');
    this.toastTimer = durationSec;
  }

  private hideToast(): void {
    this.elBoardToast.classList.remove('visible');
    this.toastTimer = 0;
  }

  private bindUI(): void {
    const unlockOnce = () => this.unlockAndStartAudio();
    window.addEventListener('pointerdown', unlockOnce, { passive: true });
    window.addEventListener('keydown', unlockOnce, { passive: true });

    // Start CTA
    const btnStart = document.getElementById('btn-start')!;
    btnStart.addEventListener('click', () => {
      this.unlockAndStartAudio();
      this.playSfx('click', { volume: 0.7 });
      this.startGame(this.difficulty, this.playerColor);
    });

    // Difficulty buttons (both title & side panel)
    document.querySelectorAll<HTMLButtonElement>('[data-diff]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.unlockAndStartAudio();
        this.playSfx('click', { volume: 0.55 });
        const diff = btn.dataset.diff as Difficulty;
        this.difficulty = diff;
        this.syncSettingButtons();
      });
    });

    // Turn order buttons (both title & side panel)
    document.querySelectorAll<HTMLButtonElement>('[data-order]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.unlockAndStartAudio();
        this.playSfx('click', { volume: 0.55 });
        const order = Number(btn.dataset.order) as PlayerColor;
        const changed = order !== this.playerColor;
        this.playerColor = order;
        this.syncSettingButtons();
        if (changed && this.screen !== 'title') {
          this.startGame(this.difficulty, this.playerColor);
        }
      });
    });

    // Restart / New Game
    document.getElementById('btn-restart')!.addEventListener('click', () => {
      this.unlockAndStartAudio();
      this.playSfx('click', { volume: 0.65 });
      this.startGame(this.difficulty, this.playerColor);
    });

    // Undo / Redo
    this.elBtnUndo.addEventListener('click', () => {
      this.unlockAndStartAudio();
      this.undo();
    });
    this.elBtnRedo.addEventListener('click', () => {
      this.unlockAndStartAudio();
      this.redo();
    });

    // Mute toggle
    this.elBtnMute.addEventListener('click', () => {
      this.unlockAndStartAudio();
      this.audio.toggleMute();
      this.updateMuteButton();
      if (!this.audio.isMuted()) {
        this.playSfx('click', { volume: 0.55 });
      }
    });

    // Game Over modal buttons
    document.getElementById('btn-review')!.addEventListener('click', () => {
      this.playSfx('click', { volume: 0.6 });
      this.elGameOverOverlay.classList.add('hidden');
    });
    document.getElementById('btn-play-again')!.addEventListener('click', () => {
      this.playSfx('click', { volume: 0.7 });
      this.startGame(this.difficulty, this.playerColor);
    });
  }

  private bindCanvasEvents(): void {
    this.canvas.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch') return;
      this.hoverCell = this.renderer.getCellFromClientPoint(e.clientX, e.clientY);
    });

    this.canvas.addEventListener('pointerleave', () => {
      this.hoverCell = null;
    });

    this.canvas.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.unlockAndStartAudio();
      const cell = this.renderer.getCellFromClientPoint(e.clientX, e.clientY);
      if (!cell) return;
      this.hoverCell = cell;
      if (this.screen === 'playing') {
        this.playMove(cell.row, cell.col);
      }
    });
  }

  private bindKeyboard(): void {
    window.addEventListener('keydown', (e) => {
      if (this.screen === 'title' && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        this.startGame(this.difficulty, this.playerColor);
        return;
      }

      if (e.key === 'm' || e.key === 'M') {
        this.audio.toggleMute();
        this.updateMuteButton();
        return;
      }

      if (e.key === 'z' || e.key === 'Z') {
        this.undo();
        return;
      }

      if (e.key === 'y' || e.key === 'Y') {
        this.redo();
        return;
      }

      if (this.screen !== 'playing') return;

      const moveCursor = (dr: number, dc: number) => {
        if (!this.cursorCell) {
          this.cursorCell = { row: 3, col: 3 };
        } else {
          this.cursorCell = {
            row: (this.cursorCell.row + dr + BOARD_SIZE) % BOARD_SIZE,
            col: (this.cursorCell.col + dc + BOARD_SIZE) % BOARD_SIZE,
          };
        }
      };

      if (e.key === 'ArrowUp' || e.key === 'w' || e.key === 'W') {
        e.preventDefault();
        moveCursor(-1, 0);
      } else if (e.key === 'ArrowDown' || e.key === 's' || e.key === 'S') {
        e.preventDefault();
        moveCursor(1, 0);
      } else if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A') {
        e.preventDefault();
        moveCursor(0, -1);
      } else if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D') {
        e.preventDefault();
        moveCursor(0, 1);
      } else if (e.key === 'Enter' || e.key === ' ') {
        if (this.cursorCell) {
          e.preventDefault();
          this.playMove(this.cursorCell.row, this.cursorCell.col);
        }
      }
    });
  }

  private pollGamepad(dt: number): void {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const pad = pads[0];
    if (!pad) return;

    this.gpCooldown = Math.max(0, this.gpCooldown - dt);
    const pressed = (idx: number) => Boolean(pad.buttons[idx]?.pressed);
    const justPressed = (idx: number) => pressed(idx) && !this.gpPrevButtons[idx];

    if (this.screen === 'title' && (justPressed(0) || justPressed(9))) {
      this.startGame(this.difficulty, this.playerColor);
    } else if (this.screen === 'playing') {
      const axX = pad.axes[0] ?? 0;
      const axY = pad.axes[1] ?? 0;
      if (this.gpCooldown <= 0) {
        let dr = 0;
        let dc = 0;
        if (pressed(12) || axY < -0.5) dr = -1;
        else if (pressed(13) || axY > 0.5) dr = 1;
        if (pressed(14) || axX < -0.5) dc = -1;
        else if (pressed(15) || axX > 0.5) dc = 1;

        if (dr !== 0 || dc !== 0) {
          if (!this.cursorCell) this.cursorCell = { row: 3, col: 3 };
          else {
            this.cursorCell = {
              row: (this.cursorCell.row + dr + BOARD_SIZE) % BOARD_SIZE,
              col: (this.cursorCell.col + dc + BOARD_SIZE) % BOARD_SIZE,
            };
          }
          this.gpCooldown = 0.18;
        }
      }

      if (justPressed(0) && this.cursorCell) {
        this.playMove(this.cursorCell.row, this.cursorCell.col);
      } else if (justPressed(4)) {
        this.undo();
      } else if (justPressed(5)) {
        this.redo();
      }
    }

    this.gpPrevButtons = pad.buttons.map((b) => Boolean(b.pressed));
  }

  private setupResize(): void {
    const doResize = () => {
      const rect = this.boardStage.getBoundingClientRect();
      const availW = Math.max(240, rect.width - 8);
      const availH = Math.max(240, rect.height - 8);
      this.renderer.resize(availW, availH);
      this.renderFrame();
    };

    const ro = new ResizeObserver(() => doResize());
    ro.observe(this.boardStage);
    window.addEventListener('resize', doResize);
    if (document.fonts && document.fonts.ready) {
      void document.fonts.ready.then(() => doResize());
    }
    doResize();
  }

  private startLoop(): void {
    this.lastFrameMs = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.05, Math.max(0, (now - this.lastFrameMs) / 1000));
      this.lastFrameMs = now;
      if (!this.paused) {
        this.step(dt);
      }
      this.renderFrame();
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  public step(dt: number): void {
    this.time += dt;
    this.pollGamepad(dt);

    // Toast timer
    if (this.toastTimer > 0) {
      this.toastTimer -= dt;
      if (this.toastTimer <= 0) {
        this.hideToast();
      }
    }

    // Place animation
    if (this.placeAnim) {
      this.placeAnim.elapsed += dt;
      if (this.placeAnim.elapsed >= this.placeAnim.duration) {
        this.placeAnim = null;
      }
    }

    // Flip animations
    if (this.flipAnims.length > 0) {
      const remaining: FlipAnim[] = [];
      for (const anim of this.flipAnims) {
        anim.elapsed += dt;
        if (!anim.soundPlayed && anim.elapsed >= anim.delay + anim.duration * 0.45) {
          anim.soundPlayed = true;
          this.playSfx('flip', { volume: 0.48, jitter: 0.08 });
        }
        if (anim.elapsed < anim.delay + anim.duration) {
          remaining.push(anim);
        }
      }
      this.flipAnims = remaining;
    }

    // AI move timer
    if (this.aiTimer !== null && this.screen === 'playing') {
      this.aiTimer -= dt;
      if (this.aiTimer <= 0) {
        this.aiTimer = null;
        const entry = this.currentEntry();
        if (!isGameOver(entry.board) && entry.turn !== this.playerColor) {
          const aiMove = chooseAIMove(entry.board, entry.turn, this.difficulty);
          if (aiMove) {
            this.commitMove(aiMove.row, aiMove.col, entry.turn);
          }
        }
      }
    }
  }

  private renderFrame(): void {
    const entry = this.currentEntry();
    const showGuides =
      this.screen === 'playing' &&
      entry.turn === this.playerColor &&
      !isGameOver(entry.board);

    this.renderer.render({
      board: entry.board,
      evaluations: this.evaluations,
      showGuides,
      lastMove: entry.lastMove,
      hoverCell: this.hoverCell,
      cursorCell: this.cursorCell,
      flipAnims: this.flipAnims,
      placeAnim: this.placeAnim,
      time: this.time,
    });
  }

  private registerWindowHandle(): void {
    const self = this;
    const handle: GameHandle = {
      get state() {
        const entry = self.currentEntry();
        const { black, white } = countDiscs(entry.board);
        const myCount = self.playerColor === 1 ? black : white;
        return {
          screen: self.screen,
          score: myCount,
          lives: 1,
          player: { color: self.playerColor, difficulty: self.difficulty },
          blackCount: black,
          whiteCount: white,
          turn: entry.turn,
          historyIndex: self.historyIndex,
          historyLength: self.history.length,
          legalMovesCount: self.evaluations.length,
          markers: self.evaluations.map((e) => ({
            row: e.row,
            col: e.col,
            marker: e.marker,
            endsGame: e.endsGame,
          })),
          endgame: self.endgame,
          aiThinking: self.aiTimer !== null,
        };
      },
      sim(seconds: number) {
        const steps = Math.max(1, Math.ceil(seconds / (1 / 60)));
        const dt = seconds / steps;
        for (let i = 0; i < steps; i++) {
          self.step(dt);
        }
        self.renderFrame();
      },
      pause() {
        self.paused = true;
      },
      resume() {
        self.paused = false;
      },
      startGame(difficulty?: Difficulty, playerColor?: PlayerColor) {
        self.startGame(difficulty, playerColor);
      },
      playMove(row: number, col: number) {
        return self.playMove(row, col);
      },
      undo() {
        return self.undo();
      },
      redo() {
        return self.redo();
      },
    };
    window.game = handle;
  }

  public dispose(): void {
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
  }
}

window.addEventListener('DOMContentLoaded', () => {
  new TacticalReversiApp();
});
