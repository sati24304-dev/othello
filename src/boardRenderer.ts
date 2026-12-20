import type { Cell, FlipAnim, MoveEvaluation, PlaceAnim, PlayerColor, Pos } from './types';
import { BOARD_SIZE, COL_LABELS } from './reversi';

export interface BoardRenderState {
  board: Cell[][];
  evaluations: MoveEvaluation[];
  showGuides: boolean;
  lastMove: { row: number; col: number; color: PlayerColor } | null;
  hoverCell: Pos | null;
  cursorCell: Pos | null;
  flipAnims: FlipAnim[];
  placeAnim: PlaceAnim | null;
  time: number;
}

export class BoardRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private cssSize = 560;
  private dpr = 1;
  private framePad = 30;
  private gridOrigin = 30;
  private cellSize = 62.5;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not initialize 2D canvas context');
    this.ctx = ctx;
  }

  resize(availableWidth: number, availableHeight: number): void {
    const size = Math.max(240, Math.floor(Math.min(availableWidth, availableHeight)));
    this.cssSize = size;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);

    this.canvas.style.width = `${size}px`;
    this.canvas.style.height = `${size}px`;
    this.canvas.width = Math.round(size * this.dpr);
    this.canvas.height = Math.round(size * this.dpr);

    this.framePad = Math.max(22, Math.round(size * 0.056));
    this.gridOrigin = this.framePad;
    this.cellSize = (size - this.framePad * 2) / BOARD_SIZE;
  }

  getCellFromClientPoint(clientX: number, clientY: number): Pos | null {
    const rect = this.canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;

    const col = Math.floor((x - this.gridOrigin) / this.cellSize);
    const row = Math.floor((y - this.gridOrigin) / this.cellSize);
    if (row < 0 || row >= BOARD_SIZE || col < 0 || col >= BOARD_SIZE) {
      return null;
    }
    return { row, col };
  }

  render(state: BoardRenderState): void {
    const ctx = this.ctx;
    const size = this.cssSize;
    ctx.save();
    ctx.scale(this.dpr, this.dpr);
    ctx.clearRect(0, 0, size, size);

    this.drawBoardFrame(ctx, size);
    this.drawBoardSurface(ctx, size);
    this.drawGridAndStars(ctx);
    this.drawCoordinates(ctx);
    this.drawHighlights(ctx, state);
    this.drawGuides(ctx, state);
    this.drawDiscs(ctx, state);

    ctx.restore();
  }

  private drawBoardFrame(ctx: CanvasRenderingContext2D, size: number): void {
    const r = 14;
    // Outer dark molded plastic frame with classic bevel
    const frameGrad = ctx.createLinearGradient(0, 0, size, size);
    frameGrad.addColorStop(0, '#2a2e2c');
    frameGrad.addColorStop(0.5, '#191c1b');
    frameGrad.addColorStop(1, '#0e100f');

    this.roundRectPath(ctx, 0, 0, size, size, r);
    ctx.fillStyle = frameGrad;
    ctx.fill();

    // Subtle top-left specular bevel edge
    this.roundRectPath(ctx, 1.5, 1.5, size - 3, size - 3, r - 1);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Classic folding board side hinges (left & right midpoint)
    const midY = size / 2;
    const hingeH = Math.max(20, size * 0.055);
    const hingeW = Math.max(5, this.framePad * 0.24);
    ctx.fillStyle = '#333836';
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.65)';
    ctx.lineWidth = 1;
    // Left hinge
    this.roundRectPath(ctx, 2, midY - hingeH / 2, hingeW, hingeH, 2);
    ctx.fill();
    ctx.stroke();
    // Right hinge
    this.roundRectPath(ctx, size - hingeW - 2, midY - hingeH / 2, hingeW, hingeH, 2);
    ctx.fill();
    ctx.stroke();

    // Recessed inner lip around green playing field
    const pad = this.framePad - 3;
    const inner = size - pad * 2;
    ctx.fillStyle = '#071c10';
    this.roundRectPath(ctx, pad, pad, inner, inner, 5);
    ctx.fill();
  }

  private drawBoardSurface(ctx: CanvasRenderingContext2D, size: number): void {
    const origin = this.gridOrigin;
    const gridSize = this.cellSize * BOARD_SIZE;

    // Deep classic forest green plastic surface with subtle overhead studio sheen
    const surfGrad = ctx.createRadialGradient(
      size * 0.44,
      size * 0.42,
      gridSize * 0.08,
      size * 0.5,
      size * 0.5,
      gridSize * 0.78
    );
    surfGrad.addColorStop(0, '#167d41');
    surfGrad.addColorStop(0.55, '#116935');
    surfGrad.addColorStop(1, '#0b4d26');

    ctx.fillStyle = surfGrad;
    ctx.fillRect(origin, origin, gridSize, gridSize);

    // Subtle inner rim shadow for recessed molded cells look
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.45)';
    ctx.lineWidth = 2;
    ctx.strokeRect(origin + 1, origin + 1, gridSize - 2, gridSize - 2);
  }

  private drawGridAndStars(ctx: CanvasRenderingContext2D): void {
    const origin = this.gridOrigin;
    const cs = this.cellSize;
    const gridSize = cs * BOARD_SIZE;

    ctx.strokeStyle = 'rgba(4, 24, 12, 0.72)';
    ctx.lineWidth = Math.max(1.2, cs * 0.025);

    for (let i = 0; i <= BOARD_SIZE; i++) {
      const pos = origin + i * cs;
      // Vertical
      ctx.beginPath();
      ctx.moveTo(pos, origin);
      ctx.lineTo(pos, origin + gridSize);
      ctx.stroke();

      // Horizontal
      ctx.beginPath();
      ctx.moveTo(origin, pos);
      ctx.lineTo(origin + gridSize, pos);
      ctx.stroke();
    }

    // Subtle horizontal folding board center seam along row 4 boundary
    const foldY = origin + 4 * cs;
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.55)';
    ctx.lineWidth = Math.max(2, cs * 0.042);
    ctx.beginPath();
    ctx.moveTo(origin, foldY);
    ctx.lineTo(origin + gridSize, foldY);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(origin, foldY + 1.5);
    ctx.lineTo(origin + gridSize, foldY + 1.5);
    ctx.stroke();

    // 4 classic Reversi star points (hoshi) at intersections (2,2), (6,2), (2,6), (6,6)
    const starRadius = Math.max(3, cs * 0.068);
    ctx.fillStyle = '#062010';
    const starCoords = [
      [2, 2],
      [6, 2],
      [2, 6],
      [6, 6],
    ];
    for (const [sc, sr] of starCoords) {
      ctx.beginPath();
      ctx.arc(origin + sc * cs, origin + sr * cs, starRadius, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  private drawCoordinates(ctx: CanvasRenderingContext2D): void {
    const origin = this.gridOrigin;
    const cs = this.cellSize;
    const fontSize = Math.max(10, Math.min(13, Math.round(this.framePad * 0.44)));

    ctx.fillStyle = 'rgba(224, 208, 178, 0.72)';
    ctx.font = `700 ${fontSize}px SpaceMono, monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    for (let i = 0; i < BOARD_SIZE; i++) {
      // Columns A-H across top frame
      ctx.fillText(COL_LABELS[i], origin + (i + 0.5) * cs, this.framePad * 0.5);
      // Rows 1-8 down left frame
      ctx.fillText(String(i + 1), this.framePad * 0.5, origin + (i + 0.5) * cs);
    }
  }

  private drawHighlights(ctx: CanvasRenderingContext2D, state: BoardRenderState): void {
    const origin = this.gridOrigin;
    const cs = this.cellSize;

    // Last move subtle amber highlight frame
    if (state.lastMove) {
      const x = origin + state.lastMove.col * cs;
      const y = origin + state.lastMove.row * cs;
      ctx.fillStyle = 'rgba(255, 215, 110, 0.14)';
      ctx.fillRect(x + 1.5, y + 1.5, cs - 3, cs - 3);
      ctx.strokeStyle = 'rgba(255, 218, 118, 0.65)';
      ctx.lineWidth = 2;
      ctx.strokeRect(x + 2, y + 2, cs - 4, cs - 4);
    }

    // Hover or keyboard/gamepad cursor highlight
    const activeCell = state.hoverCell ?? state.cursorCell;
    if (activeCell) {
      const isLegal = state.evaluations.some(
        (e) => e.row === activeCell.row && e.col === activeCell.col
      );
      const x = origin + activeCell.col * cs;
      const y = origin + activeCell.row * cs;
      ctx.fillStyle = isLegal ? 'rgba(255, 255, 255, 0.16)' : 'rgba(255, 255, 255, 0.06)';
      ctx.fillRect(x + 1.5, y + 1.5, cs - 3, cs - 3);
      if (state.cursorCell) {
        ctx.strokeStyle = isLegal ? '#ffe082' : 'rgba(255, 255, 255, 0.45)';
        ctx.lineWidth = 2;
        ctx.strokeRect(x + 2.5, y + 2.5, cs - 5, cs - 5);
      }
    }
  }

  private drawGuides(ctx: CanvasRenderingContext2D, state: BoardRenderState): void {
    if (!state.showGuides) return;

    const origin = this.gridOrigin;
    const cs = this.cellSize;
    const pulse = 0.5 + 0.5 * Math.sin(state.time * 4.2);

    for (const ev of state.evaluations) {
      // Only draw markers on empty squares so they never obscure discs
      if (state.board[ev.row][ev.col] !== 0) continue;

      const cx = origin + (ev.col + 0.5) * cs;
      const cy = origin + (ev.row + 0.5) * cs;

      if (ev.marker === 'best') {
        // Double Red Circle (二重の赤丸 / ◎)
        const outerR = cs * (0.35 + pulse * 0.02);
        const innerR = cs * 0.21;
        const lw = Math.max(2.6, cs * 0.056);

        // Soft dark contrast backing ring for clarity on green
        ctx.save();
        ctx.strokeStyle = 'rgba(20, 4, 6, 0.52)';
        ctx.lineWidth = lw + 2.6;
        ctx.beginPath();
        ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(cx, cy, innerR, 0, Math.PI * 2);
        ctx.stroke();

        // Crisp bright crimson double rings
        ctx.strokeStyle = '#ff2a38';
        ctx.shadowColor = 'rgba(255, 60, 74, 0.65)';
        ctx.shadowBlur = 6 + pulse * 4;
        ctx.lineWidth = lw;
        ctx.beginPath();
        ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = '#ff5a65';
        ctx.lineWidth = lw * 0.92;
        ctx.beginPath();
        ctx.arc(cx, cy, innerR, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      } else if (ev.marker === 'safe') {
        // Single Red Circle (一重の赤丸 / 〇)
        const r = cs * 0.29;
        const lw = Math.max(2.4, cs * 0.052);

        ctx.save();
        ctx.strokeStyle = 'rgba(24, 6, 8, 0.45)';
        ctx.lineWidth = lw + 2.2;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = '#ff5860';
        ctx.lineWidth = lw;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      } else if (ev.marker === 'gameover') {
        // Blue X mark (青のバツ印 / ×)
        const arm = cs * 0.25;
        const lw = Math.max(3.2, cs * 0.068);

        ctx.save();
        ctx.lineCap = 'round';
        // Dark navy outline for high contrast on forest green
        ctx.strokeStyle = 'rgba(4, 18, 36, 0.72)';
        ctx.lineWidth = lw + 3;
        ctx.beginPath();
        ctx.moveTo(cx - arm, cy - arm);
        ctx.lineTo(cx + arm, cy + arm);
        ctx.moveTo(cx + arm, cy - arm);
        ctx.lineTo(cx - arm, cy + arm);
        ctx.stroke();

        // Bright vivid cyan-blue X
        ctx.strokeStyle = '#29c4ff';
        ctx.shadowColor = 'rgba(41, 196, 255, 0.55)';
        ctx.shadowBlur = 6;
        ctx.lineWidth = lw;
        ctx.beginPath();
        ctx.moveTo(cx - arm, cy - arm);
        ctx.lineTo(cx + arm, cy + arm);
        ctx.moveTo(cx + arm, cy - arm);
        ctx.lineTo(cx - arm, cy + arm);
        ctx.stroke();
        ctx.restore();
      } else {
        // Subtle small dot for risky/suboptimal legal moves
        ctx.fillStyle = 'rgba(220, 248, 228, 0.34)';
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(3.5, cs * 0.08), 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  private drawDiscs(ctx: CanvasRenderingContext2D, state: BoardRenderState): void {
    const origin = this.gridOrigin;
    const cs = this.cellSize;
    const radius = cs * 0.415;

    // Map active flip animations by cell key
    const flipMap = new Map<string, FlipAnim>();
    for (const anim of state.flipAnims) {
      flipMap.set(`${anim.row},${anim.col}`, anim);
    }

    for (let r = 0; r < BOARD_SIZE; r++) {
      for (let c = 0; c < BOARD_SIZE; c++) {
        const cell = state.board[r][c];
        if (cell === 0) continue;

        const cx = origin + (c + 0.5) * cs;
        const cy = origin + (r + 0.5) * cs;
        const flip = flipMap.get(`${r},${c}`);

        if (flip) {
          const activeElapsed = flip.elapsed - flip.delay;
          if (activeElapsed <= 0) {
            // Still waiting for stagger delay: draw old color
            this.drawPlasticDisc(ctx, cx, cy, radius, flip.fromColor, 1, 1, 0);
          } else {
            const t = Math.min(1, activeElapsed / flip.duration);
            const angle = t * Math.PI;
            const scaleX = Math.max(0.06, Math.abs(Math.cos(angle)));
            const lift = Math.sin(angle); // peaks at 1.0 mid-flip
            const shownColor = t < 0.5 ? flip.fromColor : flip.toColor;
            this.drawPlasticDisc(ctx, cx, cy, radius, shownColor, scaleX, 1 + lift * 0.08, lift);
          }
        } else if (state.placeAnim && state.placeAnim.row === r && state.placeAnim.col === c) {
          const t = Math.min(1, state.placeAnim.elapsed / state.placeAnim.duration);
          // Smooth ease-out drop settle
          const ease = 1 - Math.pow(1 - t, 3);
          const scale = 1.18 - 0.18 * ease;
          const lift = (1 - ease) * 0.65;
          this.drawPlasticDisc(ctx, cx, cy, radius, cell, scale, scale, lift);
        } else {
          this.drawPlasticDisc(ctx, cx, cy, radius, cell, 1, 1, 0);
        }
      }
    }
  }

  private drawPlasticDisc(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    radius: number,
    color: PlayerColor,
    scaleX: number,
    scaleY: number,
    lift: number
  ): void {
    ctx.save();

    // Grounded drop shadow onto forest green board
    const shadowOffsetX = 1.8 + lift * 4.5;
    const shadowOffsetY = 2.6 + lift * 7.0;
    ctx.save();
    ctx.translate(cx + shadowOffsetX, cy + shadowOffsetY);
    ctx.scale(scaleX, scaleY * (1 - lift * 0.04));
    ctx.fillStyle = `rgba(0, 12, 5, ${0.46 - lift * 0.14})`;
    ctx.beginPath();
    ctx.arc(0, 0, radius * 1.01, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Disc body with slight upward lift when flipping/placing
    ctx.translate(cx, cy - lift * 5.5);
    ctx.scale(scaleX, scaleY);

    // Opposite-color plastic side edge visible during flip / bevel
    const thickness = Math.max(2, radius * 0.12);
    ctx.fillStyle = color === 1 ? '#d7d4cc' : '#1b1d1f';
    ctx.beginPath();
    ctx.arc(0, thickness * 0.45, radius * 0.99, 0, Math.PI * 2);
    ctx.fill();

    // Main glossy acrylic face
    const faceGrad = ctx.createRadialGradient(
      -radius * 0.32,
      -radius * 0.34,
      radius * 0.08,
      0,
      0,
      radius * 1.05
    );

    if (color === 1) {
      // Glossy jet black plastic
      faceGrad.addColorStop(0, '#5a6066');
      faceGrad.addColorStop(0.24, '#24272b');
      faceGrad.addColorStop(0.7, '#0f1113');
      faceGrad.addColorStop(1, '#060708');
    } else {
      // Glossy pearl ivory plastic
      faceGrad.addColorStop(0, '#ffffff');
      faceGrad.addColorStop(0.45, '#f4f2ec');
      faceGrad.addColorStop(0.82, '#d9d5cb');
      faceGrad.addColorStop(1, '#b6b1a5');
    }

    ctx.fillStyle = faceGrad;
    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, Math.PI * 2);
    ctx.fill();

    // Subtle molded inner ridge ring (classic plastic Reversi disc detail)
    ctx.strokeStyle = color === 1 ? 'rgba(255, 255, 255, 0.11)' : 'rgba(90, 86, 78, 0.18)';
    ctx.lineWidth = Math.max(1, radius * 0.055);
    ctx.beginPath();
    ctx.arc(0, 0, radius * 0.78, 0, Math.PI * 2);
    ctx.stroke();

    // Crisp glossy top-left specular crescent highlight
    ctx.save();
    ctx.fillStyle = color === 1 ? 'rgba(255, 255, 255, 0.22)' : 'rgba(255, 255, 255, 0.65)';
    ctx.beginPath();
    ctx.ellipse(-radius * 0.28, -radius * 0.34, radius * 0.34, radius * 0.17, -Math.PI / 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Outer crisp rim border
    ctx.strokeStyle = color === 1 ? 'rgba(255, 255, 255, 0.12)' : 'rgba(60, 58, 52, 0.28)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(0, 0, radius - 0.5, 0, Math.PI * 2);
    ctx.stroke();

    ctx.restore();
  }

  private roundRectPath(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    r: number
  ): void {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
}
