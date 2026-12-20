(() => {
  // ../opt/pillowfort/web-kit/platform.ts
  var HOST_STORAGE_TIMEOUT_MS = 2e3;
  var timedOutStorages = /* @__PURE__ */ new WeakSet();
  function getPillowfort() {
    return globalThis.pillowfort;
  }
  function callHostStorage(storage, fn) {
    if (timedOutStorages.has(storage)) {
      return Promise.reject(new Error("Host storage timed out"));
    }
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        timedOutStorages.add(storage);
        console.warn(
          "[web-kit] host storage timed out; falling back to localStorage for this session."
        );
        reject(new Error("Host storage timed out"));
      }, HOST_STORAGE_TIMEOUT_MS);
      Promise.resolve().then(fn).then(
        (value) => {
          clearTimeout(timer);
          if (!settled) {
            settled = true;
            resolve(value);
          }
        },
        (err) => {
          clearTimeout(timer);
          if (!settled) {
            settled = true;
            reject(err);
          }
        }
      );
    });
  }
  function readLocalStorage(key, defaultValue) {
    try {
      const raw = globalThis.localStorage?.getItem(key);
      if (raw === null || raw === void 0) return defaultValue;
      return JSON.parse(raw);
    } catch {
      return defaultValue;
    }
  }
  function writeLocalStorage(key, value) {
    try {
      if (value === void 0) {
        globalThis.localStorage?.removeItem(key);
        return;
      }
      const serialized = JSON.stringify(value);
      if (serialized !== void 0) {
        globalThis.localStorage?.setItem(key, serialized);
      }
    } catch {
    }
  }
  async function loadState(key, defaultValue) {
    const storage = getPillowfort()?.storage;
    if (storage?.get) {
      try {
        const value = await callHostStorage(
          storage,
          () => storage.get(key, defaultValue)
        );
        return value === null || value === void 0 ? defaultValue : value;
      } catch {
      }
    }
    return readLocalStorage(key, defaultValue);
  }
  async function saveState(key, value) {
    const storage = getPillowfort()?.storage;
    if (storage?.set) {
      try {
        return await callHostStorage(storage, () => storage.set(key, value));
      } catch {
      }
    }
    writeLocalStorage(key, value);
    return value;
  }

  // ../opt/pillowfort/web-kit/audio.ts
  function clamp01(v) {
    return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
  }
  async function readSavedMute(key) {
    const val = await loadState(key, null);
    return typeof val === "boolean" ? val : null;
  }
  function writeSavedMute(key, muted) {
    void saveState(key, muted);
  }
  function createAudio(options = {}) {
    let bgmVolume = clamp01(options.bgmVolume ?? 0.5);
    let sfxVolume = clamp01(options.sfxVolume ?? 0.8);
    let muted = Boolean(options.muted ?? false);
    const muteStorageKey = options.muteStorageKey;
    const defaultSfxMinGapMs = Math.max(0, options.defaultSfxMinGapMs ?? 40);
    const now = options.now ?? (() => performance.now());
    let ctx = null;
    let masterGain = null;
    let bgmGain = null;
    let sfxGain = null;
    let disposed = false;
    let muteExplicitlySet = false;
    const rawBytes = /* @__PURE__ */ new Map();
    const decoded = /* @__PURE__ */ new Map();
    const pendingLoads = /* @__PURE__ */ new Map();
    const registeredKeys = /* @__PURE__ */ new Set();
    const pendingDecodes = /* @__PURE__ */ new Map();
    const lastSfxAt = /* @__PURE__ */ new Map();
    let currentBgm = null;
    let pendingBgm = null;
    let loadingBgmKey = null;
    let bgmGeneration = 0;
    if (muteStorageKey) {
      void readSavedMute(muteStorageKey).then((saved) => {
        if (!disposed && !muteExplicitlySet && saved !== null) {
          muted = saved;
          syncGains();
        }
      });
    }
    function syncGains() {
      if (masterGain) masterGain.gain.value = muted ? 0 : 1;
      if (bgmGain) bgmGain.gain.value = bgmVolume;
      if (sfxGain) sfxGain.gain.value = sfxVolume;
    }
    function ensureContext() {
      if (disposed) return null;
      if (ctx) return ctx;
      const ctor = options.createContext ?? (() => {
        const AudioCtx = globalThis.AudioContext ?? globalThis.webkitAudioContext;
        if (!AudioCtx) throw new Error("AudioContext unavailable");
        return new AudioCtx();
      });
      try {
        ctx = ctor();
        masterGain = ctx.createGain();
        bgmGain = ctx.createGain();
        sfxGain = ctx.createGain();
        bgmGain.connect(masterGain);
        sfxGain.connect(masterGain);
        masterGain.connect(ctx.destination);
        syncGains();
        return ctx;
      } catch {
        ctx = null;
        return null;
      }
    }
    async function fetchBytes(url) {
      try {
        const res = await fetch(String(url));
        if (!res.ok) return null;
        return await res.arrayBuffer();
      } catch {
        return null;
      }
    }
    async function resolveBuffer(keyOrUrl) {
      if (disposed) return null;
      const cached = decoded.get(keyOrUrl);
      if (cached) return cached;
      const inflight = pendingDecodes.get(keyOrUrl);
      if (inflight) return inflight;
      const task = (async () => {
        try {
          const pendingLoad = pendingLoads.get(keyOrUrl);
          if (pendingLoad) {
            await pendingLoad;
            if (disposed) return null;
            const afterLoad = decoded.get(keyOrUrl);
            if (afterLoad) return afterLoad;
          }
          const audioCtx = ensureContext();
          if (!audioCtx) return null;
          let bytes = rawBytes.get(keyOrUrl);
          if (!bytes) {
            if (registeredKeys.has(keyOrUrl)) return null;
            const fetched = await fetchBytes(keyOrUrl);
            if (!fetched || disposed) return null;
            bytes = fetched;
          }
          const buf = await audioCtx.decodeAudioData(bytes.slice(0));
          if (disposed) return null;
          rawBytes.delete(keyOrUrl);
          decoded.set(keyOrUrl, buf);
          return buf;
        } catch {
          rawBytes.delete(keyOrUrl);
          return null;
        } finally {
          pendingDecodes.delete(keyOrUrl);
        }
      })();
      pendingDecodes.set(keyOrUrl, task);
      return task;
    }
    function stopBgm(fadeMs = 0) {
      bgmGeneration++;
      pendingBgm = null;
      loadingBgmKey = null;
      if (!currentBgm) return;
      const active = currentBgm;
      currentBgm = null;
      try {
        if (fadeMs > 0 && ctx && active.gain.gain.linearRampToValueAtTime) {
          const t = ctx.currentTime;
          active.gain.gain.cancelScheduledValues?.(t);
          active.gain.gain.setValueAtTime?.(active.gain.gain.value, t);
          active.gain.gain.linearRampToValueAtTime(0, t + fadeMs / 1e3);
          active.source.stop(t + fadeMs / 1e3);
        } else {
          active.source.stop();
        }
      } catch {
      }
    }
    function startBgmNow(key, opts, gen) {
      loadingBgmKey = key;
      void resolveBuffer(key).then((buffer) => {
        if (gen === bgmGeneration && loadingBgmKey === key) {
          loadingBgmKey = null;
        }
        if (disposed || gen !== bgmGeneration || !buffer || !ctx || !bgmGain) {
          return;
        }
        if (ctx.state === "suspended") {
          pendingBgm = { key, opts };
          return;
        }
        const source = ctx.createBufferSource();
        const gain = ctx.createGain();
        const targetVol = clamp01(opts.volume ?? 1);
        source.buffer = buffer;
        source.loop = opts.loop ?? true;
        source.connect(gain);
        gain.connect(bgmGain);
        const fadeMs = Math.max(0, opts.fadeMs ?? 0);
        if (fadeMs > 0 && gain.gain.linearRampToValueAtTime) {
          const t = ctx.currentTime;
          gain.gain.setValueAtTime?.(0, t);
          gain.gain.linearRampToValueAtTime(targetVol, t + fadeMs / 1e3);
        } else {
          gain.gain.value = targetVol;
        }
        source.onended = () => {
          if (currentBgm?.source === source) {
            currentBgm = null;
          }
        };
        source.start();
        currentBgm = { key, source, gain };
      });
    }
    function playBgm(keyOrUrl, opts = {}) {
      if (disposed) return;
      if (currentBgm?.key === keyOrUrl || loadingBgmKey === keyOrUrl) return;
      stopBgm(opts.fadeMs ?? 0);
      const gen = ++bgmGeneration;
      const audioCtx = ensureContext();
      if (!audioCtx || audioCtx.state === "suspended") {
        pendingBgm = { key: keyOrUrl, opts };
        return;
      }
      startBgmNow(keyOrUrl, opts, gen);
    }
    async function unlock() {
      if (disposed) return;
      const audioCtx = ensureContext();
      if (!audioCtx) return;
      if (audioCtx.state === "suspended") {
        try {
          await audioCtx.resume();
        } catch {
          return;
        }
      }
      if (audioCtx.state === "running") {
        abort.abort();
        if (pendingBgm && !disposed) {
          const { key, opts } = pendingBgm;
          pendingBgm = null;
          startBgmNow(key, opts, bgmGeneration);
        }
      }
    }
    const abort = new AbortController();
    const win = globalThis.window;
    if (win?.addEventListener) {
      const onGesture = () => {
        void unlock();
      };
      win.addEventListener("pointerdown", onGesture, { signal: abort.signal });
      win.addEventListener("keydown", onGesture, { signal: abort.signal });
    }
    return {
      get context() {
        return ctx;
      },
      get bgmGain() {
        return bgmGain;
      },
      get sfxGain() {
        return sfxGain;
      },
      unlock,
      async load(tracks) {
        if (disposed) return { loaded: [], failed: Object.keys(tracks) };
        const loaded = [];
        const failed = [];
        await Promise.all(
          Object.entries(tracks).map(([key, url]) => {
            registeredKeys.add(key);
            const task = (async () => {
              const bytes = await fetchBytes(url);
              if (!bytes || disposed) {
                failed.push(key);
                return;
              }
              if (ctx) {
                try {
                  const buf = await ctx.decodeAudioData(bytes.slice(0));
                  if (disposed) {
                    failed.push(key);
                    return;
                  }
                  decoded.set(key, buf);
                  loaded.push(key);
                  return;
                } catch {
                  failed.push(key);
                  return;
                }
              }
              rawBytes.set(key, bytes);
              loaded.push(key);
            })();
            const tracked = task.finally(() => {
              if (pendingLoads.get(key) === tracked) {
                pendingLoads.delete(key);
              }
            });
            pendingLoads.set(key, tracked);
            return tracked;
          })
        );
        return { loaded, failed };
      },
      playBgm,
      stopBgm,
      playSfx(keyOrUrl, opts = {}) {
        if (disposed || muted) return;
        const audioCtx = ensureContext();
        if (!audioCtx || audioCtx.state === "suspended" || !sfxGain) return;
        const minGap = opts.minGapMs ?? defaultSfxMinGapMs;
        const t = now();
        const prev = lastSfxAt.get(keyOrUrl);
        if (minGap > 0 && prev !== void 0 && t - prev < minGap) return;
        lastSfxAt.set(keyOrUrl, t);
        void resolveBuffer(keyOrUrl).then((buffer) => {
          if (disposed || muted || !buffer || !ctx || !sfxGain) return;
          const source = ctx.createBufferSource();
          const gain = ctx.createGain();
          source.buffer = buffer;
          const baseRate = opts.rate ?? 1;
          const jitter = opts.jitter ?? 0;
          if (source.playbackRate) {
            source.playbackRate.value = jitter > 0 ? Math.max(0.25, baseRate + (Math.random() * 2 - 1) * jitter) : baseRate;
          }
          gain.gain.value = clamp01(opts.volume ?? 1);
          source.connect(gain);
          gain.connect(sfxGain);
          source.start();
        });
      },
      setMuted(next) {
        muteExplicitlySet = true;
        muted = Boolean(next);
        syncGains();
        if (muteStorageKey) writeSavedMute(muteStorageKey, muted);
      },
      toggleMute() {
        muteExplicitlySet = true;
        muted = !muted;
        syncGains();
        if (muteStorageKey) writeSavedMute(muteStorageKey, muted);
        return muted;
      },
      isMuted: () => muted,
      setBgmVolume(volume) {
        bgmVolume = clamp01(volume);
        syncGains();
      },
      setSfxVolume(volume) {
        sfxVolume = clamp01(volume);
        syncGains();
      },
      dispose() {
        disposed = true;
        stopBgm();
        abort.abort();
        const toClose = ctx;
        ctx = null;
        masterGain = null;
        bgmGain = null;
        sfxGain = null;
        void toClose?.close?.().catch(() => {
        });
      }
    };
  }

  // src/reversi.ts
  var BOARD_SIZE = 8;
  var DIRS = [
    [-1, -1],
    [-1, 0],
    [-1, 1],
    [0, -1],
    [0, 1],
    [1, -1],
    [1, 0],
    [1, 1]
  ];
  var COL_LABELS = ["A", "B", "C", "D", "E", "F", "G", "H"];
  function opponentOf(color) {
    return color === 1 ? 2 : 1;
  }
  function createInitialBoard() {
    const board = Array.from(
      { length: BOARD_SIZE },
      () => Array(BOARD_SIZE).fill(0)
    );
    board[3][3] = 2;
    board[3][4] = 1;
    board[4][3] = 1;
    board[4][4] = 2;
    return board;
  }
  function cloneBoard(board) {
    return board.map((row) => row.slice());
  }
  function getFlips(board, row, col, color) {
    if (row < 0 || row >= BOARD_SIZE || col < 0 || col >= BOARD_SIZE) return [];
    if (board[row][col] !== 0) return [];
    const opp = opponentOf(color);
    const allFlips = [];
    for (const [dr, dc] of DIRS) {
      let r = row + dr;
      let c = col + dc;
      const line = [];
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
  function getLegalMoves(board, color) {
    const moves = [];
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
  function applyMove(board, row, col, color) {
    const flips = getFlips(board, row, col, color);
    if (flips.length === 0) return null;
    const nextBoard = cloneBoard(board);
    nextBoard[row][col] = color;
    for (const p of flips) {
      nextBoard[p.row][p.col] = color;
    }
    return { nextBoard, flips };
  }
  function countDiscs(board) {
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
  function isGameOver(board) {
    return getLegalMoves(board, 1).length === 0 && getLegalMoves(board, 2).length === 0;
  }
  function coordToLabel(row, col) {
    return `${COL_LABELS[col]}${row + 1}`;
  }
  function isCorner(row, col) {
    return (row === 0 || row === 7) && (col === 0 || col === 7);
  }
  function isXSquare(row, col) {
    return (row === 1 || row === 6) && (col === 1 || col === 6);
  }
  function isCSquare(row, col) {
    return (row === 0 || row === 7) && (col === 1 || col === 6) || (col === 0 || col === 7) && (row === 1 || row === 6);
  }
  function adjacentCornerFor(row, col) {
    if (row <= 1 && col <= 1 && !(row === 0 && col === 0)) return { row: 0, col: 0 };
    if (row <= 1 && col >= 6 && !(row === 0 && col === 7)) return { row: 0, col: 7 };
    if (row >= 6 && col <= 1 && !(row === 7 && col === 0)) return { row: 7, col: 0 };
    if (row >= 6 && col >= 6 && !(row === 7 && col === 7)) return { row: 7, col: 7 };
    return null;
  }

  // src/ai.ts
  var BASE_WEIGHTS = [
    [120, -24, 20, 6, 6, 20, -24, 120],
    [-24, -45, -6, -4, -4, -6, -45, -24],
    [20, -6, 14, 4, 4, 14, -6, 20],
    [6, -4, 4, 2, 2, 4, -4, 6],
    [6, -4, 4, 2, 2, 4, -4, 6],
    [20, -6, 14, 4, 4, 14, -6, 20],
    [-24, -45, -6, -4, -4, -6, -45, -24],
    [120, -24, 20, 6, 6, 20, -24, 120]
  ];
  var CORNERS = [
    [0, 0],
    [0, 7],
    [7, 0],
    [7, 7]
  ];
  var NEIGHBORS = [
    [-1, -1],
    [-1, 0],
    [-1, 1],
    [0, -1],
    [0, 1],
    [1, -1],
    [1, 0],
    [1, 1]
  ];
  function evaluateBoard(board, perspective) {
    const opp = opponentOf(perspective);
    const { black, white, empty } = countDiscs(board);
    const myDiscs = perspective === 1 ? black : white;
    const oppDiscs = perspective === 1 ? white : black;
    if (myDiscs === 0) return -1e4;
    if (oppDiscs === 0) return 1e4;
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
  function orderMoves(moves, board) {
    return moves.slice().sort((a, b) => {
      const wa = BASE_WEIGHTS[a.row][a.col] + (isCorner(a.row, a.col) ? 200 : 0);
      const wb = BASE_WEIGHTS[b.row][b.col] + (isCorner(b.row, b.col) ? 200 : 0);
      const adjA = adjacentCornerFor(a.row, a.col);
      const adjB = adjacentCornerFor(b.row, b.col);
      const penA = adjA && board[adjA.row][adjA.col] === 0 ? -50 : 0;
      const penB = adjB && board[adjB.row][adjB.col] === 0 ? -50 : 0;
      return wb + penB - (wa + penA);
    });
  }
  function alphabeta(board, depth, alpha, beta, currentTurn, perspective) {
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
        const res = applyMove(board, m.row, m.col, currentTurn);
        const val = alphabeta(res.nextBoard, depth - 1, alpha, beta, opp, perspective);
        if (val > best) best = val;
        if (best > alpha) alpha = best;
        if (beta <= alpha) break;
      }
      return best;
    } else {
      let best = Infinity;
      for (const m of ordered) {
        const res = applyMove(board, m.row, m.col, currentTurn);
        const val = alphabeta(res.nextBoard, depth - 1, alpha, beta, opp, perspective);
        if (val < best) best = val;
        if (best < beta) beta = best;
        if (beta <= alpha) break;
      }
      return best;
    }
  }
  function exactEndgameSearch(board, alpha, beta, currentTurn, perspective, nodeBudget) {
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
        const res = applyMove(board, m.row, m.col, currentTurn);
        const child = exactEndgameSearch(res.nextBoard, alpha, beta, opp, perspective, nodeBudget);
        const candPlies = child.plies + 1;
        if (child.diff > bestDiff || child.diff === bestDiff && candPlies < bestPlies) {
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
        const res = applyMove(board, m.row, m.col, currentTurn);
        const child = exactEndgameSearch(res.nextBoard, alpha, beta, opp, perspective, nodeBudget);
        const candPlies = child.plies + 1;
        if (child.diff < bestDiff || child.diff === bestDiff && candPlies > bestPlies) {
          bestDiff = child.diff;
          bestPlies = candPlies;
        }
        if (bestDiff < beta) beta = bestDiff;
        if (beta <= alpha) break;
      }
      return { diff: bestDiff, plies: bestPlies };
    }
  }
  function chooseAIMove(board, aiColor, difficulty) {
    const moves = getLegalMoves(board, aiColor);
    if (moves.length === 0) return null;
    if (moves.length === 1) return moves[0];
    const { empty } = countDiscs(board);
    const opp = opponentOf(aiColor);
    if (difficulty === "easy") {
      const scored = moves.map((m) => {
        const next = applyMove(board, m.row, m.col, aiColor).nextBoard;
        const score = evaluateBoard(next, aiColor) + (Math.random() - 0.5) * 65;
        return { move: m, score };
      });
      scored.sort((a, b) => b.score - a.score);
      const pool = Math.min(scored.length, 3);
      const pickIdx = Math.random() < 0.55 ? 0 : Math.floor(Math.random() * pool);
      return scored[pickIdx].move;
    }
    if (difficulty === "hard" && empty <= 9) {
      let bestMove2 = moves[0];
      let bestVal = -Infinity;
      const budget = { remaining: 28e3 };
      for (const m of orderMoves(moves, board)) {
        const next = applyMove(board, m.row, m.col, aiColor).nextBoard;
        const res = exactEndgameSearch(next, -65, 65, opp, aiColor, budget);
        if (res.diff > bestVal) {
          bestVal = res.diff;
          bestMove2 = m;
        }
      }
      return bestMove2;
    }
    const depth = difficulty === "normal" ? 3 : 4;
    let bestMove = moves[0];
    let bestScore = -Infinity;
    for (const m of orderMoves(moves, board)) {
      const next = applyMove(board, m.row, m.col, aiColor).nextBoard;
      const jitter = difficulty === "normal" ? (Math.random() - 0.5) * 8 : 0;
      const score = alphabeta(next, depth - 1, -Infinity, Infinity, opp, aiColor) + jitter;
      if (score > bestScore) {
        bestScore = score;
        bestMove = m;
      }
    }
    return bestMove;
  }
  function evaluateMovesForPlayer(board, playerColor) {
    const moves = getLegalMoves(board, playerColor);
    if (moves.length === 0) return [];
    const opp = opponentOf(playerColor);
    const { empty } = countDiscs(board);
    const useExact = empty <= 8;
    const searchDepth = empty <= 12 ? 4 : 3;
    const raw = [];
    for (const m of moves) {
      const next = applyMove(board, m.row, m.col, playerColor).nextBoard;
      const endsGame = isGameOver(next);
      let finalDiffIfEnded = null;
      let score;
      if (endsGame) {
        const counts = countDiscs(next);
        finalDiffIfEnded = playerColor === 1 ? counts.black - counts.white : counts.white - counts.black;
        score = finalDiffIfEnded * 200;
      } else if (useExact) {
        const budget = { remaining: 14e3 };
        const exact = exactEndgameSearch(next, -65, 65, opp, playerColor, budget);
        score = exact.diff * 100;
      } else {
        score = alphabeta(next, searchDepth - 1, -Infinity, Infinity, opp, playerColor);
      }
      raw.push({ move: m, score, endsGame, finalDiffIfEnded });
    }
    const nonEnding = raw.filter((r) => !r.endsGame);
    const bestNonEndingScore = nonEnding.length > 0 ? Math.max(...nonEnding.map((r) => r.score)) : -Infinity;
    const bestThreshold = useExact ? 50 : 6;
    const safeThreshold = useExact ? 400 : 38;
    return raw.map((item) => {
      let marker = "normal";
      if (item.endsGame) {
        marker = "gameover";
      } else if (item.score >= bestNonEndingScore - bestThreshold) {
        marker = "best";
      } else if (item.score >= bestNonEndingScore - safeThreshold) {
        const adj = adjacentCornerFor(item.move.row, item.move.col);
        const riskyX = isXSquare(item.move.row, item.move.col) && adj !== null && board[adj.row][adj.col] === 0;
        if (!riskyX || nonEnding.length <= 2) {
          marker = "safe";
        }
      }
      return {
        row: item.move.row,
        col: item.move.col,
        score: item.score,
        marker,
        endsGame: item.endsGame,
        flipsCount: item.move.flips.length,
        finalDiffIfEnded: item.finalDiffIfEnded
      };
    });
  }
  function computeEndgameInfo(board, currentTurn, playerColor) {
    const { black, white, empty } = countDiscs(board);
    const gameOver = isGameOver(board);
    if (gameOver) {
      const diff = playerColor === 1 ? black - white : white - black;
      return {
        active: true,
        movesRemaining: 0,
        emptyCount: empty,
        outcome: diff > 0 ? "win" : diff < 0 ? "lose" : "draw",
        finalDiff: diff,
        exact: true
      };
    }
    if (empty <= 9) {
      const budget = { remaining: 24e3 };
      const exact = exactEndgameSearch(board, -65, 65, currentTurn, playerColor, budget);
      const completed = budget.remaining > 0;
      return {
        active: true,
        movesRemaining: Math.max(1, exact.plies),
        emptyCount: empty,
        outcome: exact.diff > 0 ? "win" : exact.diff < 0 ? "lose" : "draw",
        finalDiff: exact.diff,
        exact: completed
      };
    }
    if (empty <= 14) {
      const score = alphabeta(board, 3, -Infinity, Infinity, currentTurn, playerColor);
      const outcome2 = score > 30 ? "win" : score < -30 ? "lose" : "draw";
      return {
        active: true,
        movesRemaining: empty,
        emptyCount: empty,
        outcome: outcome2,
        finalDiff: null,
        exact: false
      };
    }
    const evalScore = evaluateBoard(board, playerColor);
    const outcome = evalScore > 45 ? "win" : evalScore < -45 ? "lose" : "draw";
    return {
      active: false,
      movesRemaining: empty,
      emptyCount: empty,
      outcome,
      finalDiff: null,
      exact: false
    };
  }
  function generateAdvice(board, currentTurn, playerColor, evaluations, endgame) {
    const { black, white, empty } = countDiscs(board);
    const phase = empty > 42 ? "\u5E8F\u76E4" : empty > 16 ? "\u4E2D\u76E4" : "\u7D42\u76E4";
    if (isGameOver(board)) {
      const diff = playerColor === 1 ? black - white : white - black;
      const headline2 = diff > 0 ? `\u304A\u898B\u4E8B\uFF01+${diff}\u77F3\u5DEE\u3067\u3042\u306A\u305F\u306E\u52DD\u5229\u3067\u3059\u3002` : diff < 0 ? `\u60DC\u6557\uFF08${diff}\u77F3\u5DEE\uFF09\u3002\u4E00\u624B\u623B\u308B\u3067\u5206\u5C90\u3092\u7814\u7A76\u3057\u307E\u3057\u3087\u3046\u3002` : "\u5F15\u304D\u5206\u3051\u3067\u3059\uFF01\u4E92\u89D2\u306E\u540D\u52DD\u8CA0\u3067\u3057\u305F\u3002";
      return {
        phase: "\u7D42\u76E4",
        headline: headline2,
        points: [
          "\u300C\u4E00\u624B\u623B\u308B\u300D\u3067\u7D42\u76E4\u306E\u5225\u30EB\u30FC\u30C8\u3092\u8A66\u3059\u3068\u3001\u3055\u3089\u306B\u8AAD\u307F\u304C\u6DF1\u307E\u308A\u307E\u3059\u3002",
          "\u89D2\u306E\u78BA\u4FDD\u3068\u7D42\u76E4\u306E\u6B8B\u308A\u30DE\u30B9\u6570\uFF08\u5076\u6570\u7406\u8AD6\uFF09\u3092\u632F\u308A\u8FD4\u3063\u3066\u307F\u307E\u3057\u3087\u3046\u3002"
        ],
        bestMoveCoord: null,
        endgame
      };
    }
    if (currentTurn !== playerColor) {
      return {
        phase,
        headline: "AI\u304C\u6B21\u306E\u624B\u3092\u8003\u3048\u3066\u3044\u307E\u3059...",
        points: [
          endgame.active ? `\u7D42\u76E4\u6226\u3067\u3059\u3002\u3042\u3068\u7D04${endgame.movesRemaining}\u624B\u3067\u7D42\u5C40\u3057\u307E\u3059\u3002` : "\u76F8\u624B\u304C\u89D2\u3092\u72D9\u3063\u3066\u3044\u306A\u3044\u304B\u3001\u76E4\u9762\u306E\u5916\u5468\u3092\u78BA\u8A8D\u3057\u307E\u3057\u3087\u3046\u3002"
        ],
        bestMoveCoord: null,
        endgame
      };
    }
    if (evaluations.length === 0) {
      return {
        phase,
        headline: "\u6253\u3066\u308B\u5834\u6240\u304C\u306A\u3044\u305F\u3081\u30D1\u30B9\u306B\u306A\u308A\u307E\u3059\u3002",
        points: ["\u76F8\u624B\u306E\u624B\u756A\u306B\u79FB\u308A\u307E\u3059\u3002\u6B21\u306E\u53CD\u6483\u30C1\u30E3\u30F3\u30B9\u3092\u5F85\u3061\u307E\u3057\u3087\u3046\u3002"],
        bestMoveCoord: null,
        endgame
      };
    }
    const sorted = evaluations.slice().sort((a, b) => b.score - a.score);
    const top = sorted[0];
    const bestCoord = coordToLabel(top.row, top.col);
    const points = [];
    const endingMoves = evaluations.filter((e) => e.endsGame);
    const cornerMoves = evaluations.filter((e) => isCorner(e.row, e.col));
    let headline = "";
    if (endingMoves.length > 0) {
      const bestEnd = endingMoves.slice().sort((a, b) => (b.finalDiffIfEnded ?? 0) - (a.finalDiffIfEnded ?? 0))[0];
      const endCoord = coordToLabel(bestEnd.row, bestEnd.col);
      const diff = bestEnd.finalDiffIfEnded ?? 0;
      if (diff > 0) {
        headline = `\u9752\xD7\uFF08${endCoord}\uFF09\u306B\u7F6E\u304F\u3068\u5373\u7D42\u5C40\u3057\u3001+${diff}\u77F3\u3067\u52DD\u5229\u78BA\u5B9A\u3067\u3059\uFF01`;
      } else if (diff === 0) {
        headline = `\u9752\xD7\uFF08${endCoord}\uFF09\u306B\u7F6E\u304F\u3068\u5F15\u304D\u5206\u3051\u3067\u7D42\u5C40\u3057\u307E\u3059\u3002`;
      } else {
        headline = `\u6CE8\u610F\uFF1A\u9752\xD7\uFF08${endCoord}\uFF09\u306F\u7F6E\u304F\u3068\u8CA0\u3051\uFF08${diff}\u77F3\uFF09\u3067\u7D42\u5C40\u3057\u307E\u3059\u3002`;
      }
      points.push("\u9752\u306E\xD7\u5370\u306F\u300C\u7F6E\u304F\u3068\u305D\u306E\u307E\u307E\u30B2\u30FC\u30E0\u7D42\u4E86\u300D\u306B\u306A\u308B\u30DE\u30B9\u3067\u3059\u3002");
    } else if (cornerMoves.length > 0) {
      const cLabel = coordToLabel(cornerMoves[0].row, cornerMoves[0].col);
      headline = `\u5927\u30C1\u30E3\u30F3\u30B9\uFF01\u89D2\uFF08${cLabel}\uFF09\u3092\u78BA\u4FDD\u3067\u304D\u307E\u3059\u3002`;
      points.push("\u89D2\u306F\u7D76\u5BFE\u306B\u3072\u3063\u304F\u308A\u8FD4\u3055\u308C\u306A\u3044\u6700\u5F37\u306E\u78BA\u5B9A\u77F3\u306B\u306A\u308A\u307E\u3059\u3002");
    } else if (endgame.active && endgame.exact) {
      const sign = (endgame.finalDiff ?? 0) > 0 ? `+${endgame.finalDiff}` : `${endgame.finalDiff ?? 0}`;
      if (endgame.outcome === "win") {
        headline = `\u5B8C\u5168\u8AAD\u307F\uFF1A\u6700\u5584\u624B\uFF08${bestCoord}\uFF09\u3067\u3042\u3068${endgame.movesRemaining}\u624B\u3001\u52DD\u5229\u898B\u8FBC\u307F\uFF08${sign}\u77F3\uFF09\uFF01`;
      } else if (endgame.outcome === "draw") {
        headline = `\u5B8C\u5168\u8AAD\u307F\uFF1A\u6700\u5584\u624B\uFF08${bestCoord}\uFF09\u3067\u3042\u3068${endgame.movesRemaining}\u624B\u3001\u5F15\u304D\u5206\u3051\u9032\u884C\u3067\u3059\u3002`;
      } else {
        headline = `\u7D42\u76E4\u306E\u6B63\u5FF5\u5834\uFF1A\u3042\u3068${endgame.movesRemaining}\u624B\u3067\u7D42\u5C40\uFF08\u73FE\u5728 ${sign}\u77F3\u898B\u8FBC\u307F\uFF09\u3002`;
      }
      points.push("\u7D42\u76E4\u306F\u300C\u78BA\u5B9A\u77F3\u3092\u5897\u3084\u3059\u300D\u3053\u3068\u3068\u300C\u6700\u5F8C\u306B\u6253\u3064\u6A29\u5229\uFF08\u5076\u6570\u7406\u8AD6\uFF09\u300D\u304C\u9375\u3067\u3059\u3002");
    } else if (phase === "\u5E8F\u76E4") {
      headline = `\u5E8F\u76E4\u306F\u4E2D\u592E\u5BC4\u308A\u306B\u5C0F\u3055\u304F\u307E\u3068\u3081\u308B\u306E\u304C\u5B9A\u77F3\u3067\u3059\uFF08\u63A8\u5968: ${bestCoord}\uFF09\u3002`;
      points.push("\u305F\u304F\u3055\u3093\u8FD4\u3059\u3088\u308A\u3001\u81EA\u5206\u306E\u77F3\u3092\u5185\u5074\u306B\u4FDD\u3061\u76F8\u624B\u306E\u9078\u629E\u80A2\u3092\u72ED\u3081\u307E\u3057\u3087\u3046\u3002");
    } else if (phase === "\u4E2D\u76E4") {
      headline = `\u4E2D\u76E4\u306E\u8981\u6240\uFF1A\u25CE\uFF08${bestCoord}\uFF09\u3067\u4E3B\u5C0E\u6A29\u3092\u63E1\u308A\u307E\u3057\u3087\u3046\u3002`;
      points.push("\u958B\u653E\u5EA6\uFF08\u5468\u56F2\u306E\u7A7A\u304D\u30DE\u30B9\u6570\uFF09\u304C\u5C11\u306A\u3044\u624B\u3092\u9078\u3076\u3068\u3001\u76F8\u624B\u306B\u597D\u624B\u3092\u4E0E\u3048\u306B\u304F\u304F\u306A\u308A\u307E\u3059\u3002");
    } else {
      headline = `\u7D42\u76E4\u6226\uFF01\u25CE\uFF08${bestCoord}\uFF09\u304B\u3089\u78BA\u5B9F\u306B\u77F3\u5DEE\u3092\u5E83\u3052\u307E\u3057\u3087\u3046\u3002`;
      points.push(`\u6B8B\u308A${empty}\u30DE\u30B9\u3002\u30D1\u30B9\u306E\u6709\u7121\u3084\u8FBA\u306E\u78BA\u5B9A\u77F3\u3092\u610F\u8B58\u3057\u3066\u8AAD\u307F\u5207\u308A\u307E\u3057\u3087\u3046\u3002`);
    }
    const hasRiskyX = evaluations.some((e) => {
      const adj = adjacentCornerFor(e.row, e.col);
      return isXSquare(e.row, e.col) && adj !== null && board[adj.row][adj.col] === 0 && e.marker === "normal";
    });
    if (hasRiskyX && points.length < 3) {
      points.push("\u89D2\u304C\u7A7A\u3044\u3066\u3044\u308B\u6642\u306EX\u6253\u3061\uFF08\u89D2\u306E\u659C\u3081\u96A3\uFF09\u306F\u76F8\u624B\u306B\u89D2\u3092\u8B72\u308B\u5371\u967A\u304C\u3042\u308A\u307E\u3059\u3002");
    }
    const hasCSquareRisk = evaluations.some((e) => {
      const adj = adjacentCornerFor(e.row, e.col);
      return isCSquare(e.row, e.col) && adj !== null && board[adj.row][adj.col] === 0 && e.marker === "normal";
    });
    if (hasCSquareRisk && points.length < 3) {
      points.push("\u89D2\u306E\u96A3\uFF08C\u6253\u3061\uFF09\u306F\u8FBA\u3092\u5D29\u3055\u308C\u3084\u3059\u3044\u305F\u3081\u3001\u25CE\u3084\u3007\u306E\u30DE\u30B9\u3092\u512A\u5148\u3057\u307E\u3057\u3087\u3046\u3002");
    }
    if (points.length < 2) {
      const oppMoves = getLegalMoves(board, opponentOf(playerColor)).length;
      if (evaluations.length > oppMoves + 2) {
        points.push(`\u73FE\u5728\u306E\u7740\u624B\u53EF\u80FD\u6570\u306F${evaluations.length}\u7B87\u6240\u3068\u512A\u52E2\u3067\u3059\u3002\u4F59\u88D5\u3092\u4FDD\u3061\u307E\u3057\u3087\u3046\u3002`);
      } else {
        points.push("\u4E8C\u91CD\u306E\u8D64\u4E38\uFF08\u25CE\uFF09\u304C\u6700\u5584\u624B\u3001\u4E00\u91CD\u306E\u8D64\u4E38\uFF08\u3007\uFF09\u304C\u5B89\u5B9A\u3057\u305F\u7121\u96E3\u306A\u624B\u3067\u3059\u3002");
      }
    }
    return {
      phase,
      headline,
      points: points.slice(0, 3),
      bestMoveCoord: bestCoord,
      endgame
    };
  }

  // src/boardRenderer.ts
  var BoardRenderer = class {
    canvas;
    ctx;
    cssSize = 560;
    dpr = 1;
    framePad = 30;
    gridOrigin = 30;
    cellSize = 62.5;
    constructor(canvas) {
      this.canvas = canvas;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Could not initialize 2D canvas context");
      this.ctx = ctx;
    }
    resize(availableWidth, availableHeight) {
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
    getCellFromClientPoint(clientX, clientY) {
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
    render(state) {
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
    drawBoardFrame(ctx, size) {
      const r = 14;
      const frameGrad = ctx.createLinearGradient(0, 0, size, size);
      frameGrad.addColorStop(0, "#2a2e2c");
      frameGrad.addColorStop(0.5, "#191c1b");
      frameGrad.addColorStop(1, "#0e100f");
      this.roundRectPath(ctx, 0, 0, size, size, r);
      ctx.fillStyle = frameGrad;
      ctx.fill();
      this.roundRectPath(ctx, 1.5, 1.5, size - 3, size - 3, r - 1);
      ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
      ctx.lineWidth = 1.5;
      ctx.stroke();
      const midY = size / 2;
      const hingeH = Math.max(20, size * 0.055);
      const hingeW = Math.max(5, this.framePad * 0.24);
      ctx.fillStyle = "#333836";
      ctx.strokeStyle = "rgba(0, 0, 0, 0.65)";
      ctx.lineWidth = 1;
      this.roundRectPath(ctx, 2, midY - hingeH / 2, hingeW, hingeH, 2);
      ctx.fill();
      ctx.stroke();
      this.roundRectPath(ctx, size - hingeW - 2, midY - hingeH / 2, hingeW, hingeH, 2);
      ctx.fill();
      ctx.stroke();
      const pad = this.framePad - 3;
      const inner = size - pad * 2;
      ctx.fillStyle = "#071c10";
      this.roundRectPath(ctx, pad, pad, inner, inner, 5);
      ctx.fill();
    }
    drawBoardSurface(ctx, size) {
      const origin = this.gridOrigin;
      const gridSize = this.cellSize * BOARD_SIZE;
      const surfGrad = ctx.createRadialGradient(
        size * 0.44,
        size * 0.42,
        gridSize * 0.08,
        size * 0.5,
        size * 0.5,
        gridSize * 0.78
      );
      surfGrad.addColorStop(0, "#167d41");
      surfGrad.addColorStop(0.55, "#116935");
      surfGrad.addColorStop(1, "#0b4d26");
      ctx.fillStyle = surfGrad;
      ctx.fillRect(origin, origin, gridSize, gridSize);
      ctx.strokeStyle = "rgba(0, 0, 0, 0.45)";
      ctx.lineWidth = 2;
      ctx.strokeRect(origin + 1, origin + 1, gridSize - 2, gridSize - 2);
    }
    drawGridAndStars(ctx) {
      const origin = this.gridOrigin;
      const cs = this.cellSize;
      const gridSize = cs * BOARD_SIZE;
      ctx.strokeStyle = "rgba(4, 24, 12, 0.72)";
      ctx.lineWidth = Math.max(1.2, cs * 0.025);
      for (let i = 0; i <= BOARD_SIZE; i++) {
        const pos = origin + i * cs;
        ctx.beginPath();
        ctx.moveTo(pos, origin);
        ctx.lineTo(pos, origin + gridSize);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(origin, pos);
        ctx.lineTo(origin + gridSize, pos);
        ctx.stroke();
      }
      const foldY = origin + 4 * cs;
      ctx.strokeStyle = "rgba(0, 0, 0, 0.55)";
      ctx.lineWidth = Math.max(2, cs * 0.042);
      ctx.beginPath();
      ctx.moveTo(origin, foldY);
      ctx.lineTo(origin + gridSize, foldY);
      ctx.stroke();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.08)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(origin, foldY + 1.5);
      ctx.lineTo(origin + gridSize, foldY + 1.5);
      ctx.stroke();
      const starRadius = Math.max(3, cs * 0.068);
      ctx.fillStyle = "#062010";
      const starCoords = [
        [2, 2],
        [6, 2],
        [2, 6],
        [6, 6]
      ];
      for (const [sc, sr] of starCoords) {
        ctx.beginPath();
        ctx.arc(origin + sc * cs, origin + sr * cs, starRadius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    drawCoordinates(ctx) {
      const origin = this.gridOrigin;
      const cs = this.cellSize;
      const fontSize = Math.max(10, Math.min(13, Math.round(this.framePad * 0.44)));
      ctx.fillStyle = "rgba(224, 208, 178, 0.72)";
      ctx.font = `700 ${fontSize}px SpaceMono, monospace`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      for (let i = 0; i < BOARD_SIZE; i++) {
        ctx.fillText(COL_LABELS[i], origin + (i + 0.5) * cs, this.framePad * 0.5);
        ctx.fillText(String(i + 1), this.framePad * 0.5, origin + (i + 0.5) * cs);
      }
    }
    drawHighlights(ctx, state) {
      const origin = this.gridOrigin;
      const cs = this.cellSize;
      if (state.lastMove) {
        const x = origin + state.lastMove.col * cs;
        const y = origin + state.lastMove.row * cs;
        ctx.fillStyle = "rgba(255, 215, 110, 0.14)";
        ctx.fillRect(x + 1.5, y + 1.5, cs - 3, cs - 3);
        ctx.strokeStyle = "rgba(255, 218, 118, 0.65)";
        ctx.lineWidth = 2;
        ctx.strokeRect(x + 2, y + 2, cs - 4, cs - 4);
      }
      const activeCell = state.hoverCell ?? state.cursorCell;
      if (activeCell) {
        const isLegal = state.evaluations.some(
          (e) => e.row === activeCell.row && e.col === activeCell.col
        );
        const x = origin + activeCell.col * cs;
        const y = origin + activeCell.row * cs;
        ctx.fillStyle = isLegal ? "rgba(255, 255, 255, 0.16)" : "rgba(255, 255, 255, 0.06)";
        ctx.fillRect(x + 1.5, y + 1.5, cs - 3, cs - 3);
        if (state.cursorCell) {
          ctx.strokeStyle = isLegal ? "#ffe082" : "rgba(255, 255, 255, 0.45)";
          ctx.lineWidth = 2;
          ctx.strokeRect(x + 2.5, y + 2.5, cs - 5, cs - 5);
        }
      }
    }
    drawGuides(ctx, state) {
      if (!state.showGuides) return;
      const origin = this.gridOrigin;
      const cs = this.cellSize;
      const pulse = 0.5 + 0.5 * Math.sin(state.time * 4.2);
      for (const ev of state.evaluations) {
        if (state.board[ev.row][ev.col] !== 0) continue;
        const cx = origin + (ev.col + 0.5) * cs;
        const cy = origin + (ev.row + 0.5) * cs;
        if (ev.marker === "best") {
          const outerR = cs * (0.35 + pulse * 0.02);
          const innerR = cs * 0.21;
          const lw = Math.max(2.6, cs * 0.056);
          ctx.save();
          ctx.strokeStyle = "rgba(20, 4, 6, 0.52)";
          ctx.lineWidth = lw + 2.6;
          ctx.beginPath();
          ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(cx, cy, innerR, 0, Math.PI * 2);
          ctx.stroke();
          ctx.strokeStyle = "#ff2a38";
          ctx.shadowColor = "rgba(255, 60, 74, 0.65)";
          ctx.shadowBlur = 6 + pulse * 4;
          ctx.lineWidth = lw;
          ctx.beginPath();
          ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
          ctx.stroke();
          ctx.strokeStyle = "#ff5a65";
          ctx.lineWidth = lw * 0.92;
          ctx.beginPath();
          ctx.arc(cx, cy, innerR, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        } else if (ev.marker === "safe") {
          const r = cs * 0.29;
          const lw = Math.max(2.4, cs * 0.052);
          ctx.save();
          ctx.strokeStyle = "rgba(24, 6, 8, 0.45)";
          ctx.lineWidth = lw + 2.2;
          ctx.beginPath();
          ctx.arc(cx, cy, r, 0, Math.PI * 2);
          ctx.stroke();
          ctx.strokeStyle = "#ff5860";
          ctx.lineWidth = lw;
          ctx.beginPath();
          ctx.arc(cx, cy, r, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        } else if (ev.marker === "gameover") {
          const arm = cs * 0.25;
          const lw = Math.max(3.2, cs * 0.068);
          ctx.save();
          ctx.lineCap = "round";
          ctx.strokeStyle = "rgba(4, 18, 36, 0.72)";
          ctx.lineWidth = lw + 3;
          ctx.beginPath();
          ctx.moveTo(cx - arm, cy - arm);
          ctx.lineTo(cx + arm, cy + arm);
          ctx.moveTo(cx + arm, cy - arm);
          ctx.lineTo(cx - arm, cy + arm);
          ctx.stroke();
          ctx.strokeStyle = "#29c4ff";
          ctx.shadowColor = "rgba(41, 196, 255, 0.55)";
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
          ctx.fillStyle = "rgba(220, 248, 228, 0.34)";
          ctx.beginPath();
          ctx.arc(cx, cy, Math.max(3.5, cs * 0.08), 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
    drawDiscs(ctx, state) {
      const origin = this.gridOrigin;
      const cs = this.cellSize;
      const radius = cs * 0.415;
      const flipMap = /* @__PURE__ */ new Map();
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
              this.drawPlasticDisc(ctx, cx, cy, radius, flip.fromColor, 1, 1, 0);
            } else {
              const t = Math.min(1, activeElapsed / flip.duration);
              const angle = t * Math.PI;
              const scaleX = Math.max(0.06, Math.abs(Math.cos(angle)));
              const lift = Math.sin(angle);
              const shownColor = t < 0.5 ? flip.fromColor : flip.toColor;
              this.drawPlasticDisc(ctx, cx, cy, radius, shownColor, scaleX, 1 + lift * 0.08, lift);
            }
          } else if (state.placeAnim && state.placeAnim.row === r && state.placeAnim.col === c) {
            const t = Math.min(1, state.placeAnim.elapsed / state.placeAnim.duration);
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
    drawPlasticDisc(ctx, cx, cy, radius, color, scaleX, scaleY, lift) {
      ctx.save();
      const shadowOffsetX = 1.8 + lift * 4.5;
      const shadowOffsetY = 2.6 + lift * 7;
      ctx.save();
      ctx.translate(cx + shadowOffsetX, cy + shadowOffsetY);
      ctx.scale(scaleX, scaleY * (1 - lift * 0.04));
      ctx.fillStyle = `rgba(0, 12, 5, ${0.46 - lift * 0.14})`;
      ctx.beginPath();
      ctx.arc(0, 0, radius * 1.01, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      ctx.translate(cx, cy - lift * 5.5);
      ctx.scale(scaleX, scaleY);
      const thickness = Math.max(2, radius * 0.12);
      ctx.fillStyle = color === 1 ? "#d7d4cc" : "#1b1d1f";
      ctx.beginPath();
      ctx.arc(0, thickness * 0.45, radius * 0.99, 0, Math.PI * 2);
      ctx.fill();
      const faceGrad = ctx.createRadialGradient(
        -radius * 0.32,
        -radius * 0.34,
        radius * 0.08,
        0,
        0,
        radius * 1.05
      );
      if (color === 1) {
        faceGrad.addColorStop(0, "#5a6066");
        faceGrad.addColorStop(0.24, "#24272b");
        faceGrad.addColorStop(0.7, "#0f1113");
        faceGrad.addColorStop(1, "#060708");
      } else {
        faceGrad.addColorStop(0, "#ffffff");
        faceGrad.addColorStop(0.45, "#f4f2ec");
        faceGrad.addColorStop(0.82, "#d9d5cb");
        faceGrad.addColorStop(1, "#b6b1a5");
      }
      ctx.fillStyle = faceGrad;
      ctx.beginPath();
      ctx.arc(0, 0, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = color === 1 ? "rgba(255, 255, 255, 0.11)" : "rgba(90, 86, 78, 0.18)";
      ctx.lineWidth = Math.max(1, radius * 0.055);
      ctx.beginPath();
      ctx.arc(0, 0, radius * 0.78, 0, Math.PI * 2);
      ctx.stroke();
      ctx.save();
      ctx.fillStyle = color === 1 ? "rgba(255, 255, 255, 0.22)" : "rgba(255, 255, 255, 0.65)";
      ctx.beginPath();
      ctx.ellipse(-radius * 0.28, -radius * 0.34, radius * 0.34, radius * 0.17, -Math.PI / 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      ctx.strokeStyle = color === 1 ? "rgba(255, 255, 255, 0.12)" : "rgba(60, 58, 52, 0.28)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(0, 0, radius - 0.5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
    roundRectPath(ctx, x, y, w, h, r) {
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.arcTo(x + w, y, x + w, y + h, r);
      ctx.arcTo(x + w, y + h, x, y + h, r);
      ctx.arcTo(x, y + h, x, y, r);
      ctx.arcTo(x, y, x + w, y, r);
      ctx.closePath();
    }
  };

  // src/main.ts
  var TacticalReversiApp = class {
    canvas;
    boardStage;
    renderer;
    // Audio
    audio = createAudio({
      bgmVolume: 0.28,
      sfxVolume: 0.72,
      muteStorageKey: "tactical_reversi_muted",
      defaultSfxMinGapMs: 28
    });
    audioLoaded = false;
    bgmStarted = false;
    // Game state
    screen = "title";
    difficulty = "normal";
    playerColor = 1;
    history = [];
    historyIndex = 0;
    evaluations = [];
    endgame = {
      active: false,
      movesRemaining: 60,
      emptyCount: 60,
      outcome: "draw",
      finalDiff: null,
      exact: false
    };
    advice = null;
    // Interaction & animations
    hoverCell = null;
    cursorCell = null;
    flipAnims = [];
    placeAnim = null;
    aiTimer = null;
    // seconds remaining before AI plays
    toastTimer = 0;
    time = 0;
    paused = false;
    rafId = null;
    lastFrameMs = 0;
    // Gamepad polling state
    gpCooldown = 0;
    gpPrevButtons = [];
    // DOM elements
    elTitleOverlay;
    elGameOverOverlay;
    elBoardToast;
    elCountBlack;
    elCountWhite;
    elLabelBlackRole;
    elLabelWhiteRole;
    elScoreBlackBox;
    elScoreWhiteBox;
    elTurnBadge;
    elEndgameCard;
    elPhaseTag;
    elEndgameText;
    elEndgameOutcome;
    elBestMovePill;
    elAdviceHeadline;
    elAdviceList;
    elMoveCounter;
    elBtnUndo;
    elBtnRedo;
    elBtnMute;
    elGameOverTitle;
    elGameOverScore;
    elGameOverDesc;
    constructor() {
      this.canvas = document.getElementById("board-canvas");
      this.boardStage = document.getElementById("board-stage");
      this.renderer = new BoardRenderer(this.canvas);
      this.elTitleOverlay = document.getElementById("title-overlay");
      this.elGameOverOverlay = document.getElementById("gameover-overlay");
      this.elBoardToast = document.getElementById("board-toast");
      this.elCountBlack = document.getElementById("count-black");
      this.elCountWhite = document.getElementById("count-white");
      this.elLabelBlackRole = document.getElementById("label-black-role");
      this.elLabelWhiteRole = document.getElementById("label-white-role");
      this.elScoreBlackBox = document.getElementById("score-black-box");
      this.elScoreWhiteBox = document.getElementById("score-white-box");
      this.elTurnBadge = document.getElementById("turn-badge");
      this.elEndgameCard = document.getElementById("endgame-card");
      this.elPhaseTag = document.getElementById("phase-tag");
      this.elEndgameText = document.getElementById("endgame-text");
      this.elEndgameOutcome = document.getElementById("endgame-outcome");
      this.elBestMovePill = document.getElementById("best-move-pill");
      this.elAdviceHeadline = document.getElementById("advice-headline");
      this.elAdviceList = document.getElementById("advice-list");
      this.elMoveCounter = document.getElementById("move-counter");
      this.elBtnUndo = document.getElementById("btn-undo");
      this.elBtnRedo = document.getElementById("btn-redo");
      this.elBtnMute = document.getElementById("btn-mute");
      this.elGameOverTitle = document.getElementById("gameover-title");
      this.elGameOverScore = document.getElementById("gameover-score");
      this.elGameOverDesc = document.getElementById("gameover-desc");
      this.bindUI();
      this.bindCanvasEvents();
      this.bindKeyboard();
      document.body.classList.add("title-active");
      this.initBoardOnly();
      this.setupResize();
      this.registerWindowHandle();
      this.updateMuteButton();
      void this.preloadAudio();
      this.startLoop();
    }
    async preloadAudio() {
      try {
        await this.audio.load({
          bgm: "assets/audio/bgm_study.mp3",
          place: "assets/audio/place_stone.wav",
          flip: "assets/audio/flip_stone.wav",
          click: "assets/audio/ui_click.wav",
          pass: "assets/audio/pass_chime.wav",
          win: "assets/audio/game_win.wav",
          lose: "assets/audio/game_lose.wav"
        });
        this.audioLoaded = true;
      } catch {
      }
    }
    unlockAndStartAudio() {
      this.audio.unlock();
      if (this.audioLoaded && !this.bgmStarted) {
        this.bgmStarted = true;
        this.audio.playBgm("bgm", { loop: true, volume: 0.35, fadeMs: 600 });
      }
    }
    playSfx(key, opts) {
      if (!this.audioLoaded) return;
      this.audio.playSfx(key, opts);
    }
    currentEntry() {
      return this.history[this.historyIndex];
    }
    initBoardOnly() {
      const initial = {
        board: createInitialBoard(),
        turn: 1,
        lastMove: null,
        moveNumber: 0,
        passedBy: null
      };
      this.history = [initial];
      this.historyIndex = 0;
      this.flipAnims = [];
      this.placeAnim = null;
      this.aiTimer = null;
      this.recomputeAnalysis();
      this.syncUI();
    }
    startGame(difficulty, playerColor) {
      if (difficulty) this.difficulty = difficulty;
      if (playerColor) this.playerColor = playerColor;
      this.syncSettingButtons();
      this.screen = "playing";
      document.body.classList.remove("title-active");
      this.elTitleOverlay.classList.add("hidden");
      this.elGameOverOverlay.classList.add("hidden");
      this.hideToast();
      const initial = {
        board: createInitialBoard(),
        turn: 1,
        lastMove: null,
        moveNumber: 0,
        passedBy: null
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
    scheduleAIIfNeeded() {
      if (this.screen !== "playing") {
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
    playMove(row, col) {
      if (this.screen !== "playing") return false;
      const entry = this.currentEntry();
      if (entry.turn !== this.playerColor) return false;
      if (this.aiTimer !== null) return false;
      return this.commitMove(row, col, this.playerColor);
    }
    commitMove(row, col, color) {
      const entry = this.currentEntry();
      const res = applyMove(entry.board, row, col, color);
      if (!res) return false;
      const { nextBoard, flips } = res;
      const opp = opponentOf(color);
      const oppMoves = getLegalMoves(nextBoard, opp);
      const myNextMoves = getLegalMoves(nextBoard, color);
      let nextTurn = opp;
      let passedBy = null;
      let ended = false;
      if (oppMoves.length === 0 && myNextMoves.length === 0) {
        ended = true;
      } else if (oppMoves.length === 0) {
        nextTurn = color;
        passedBy = opp;
      }
      if (this.historyIndex < this.history.length - 1) {
        this.history = this.history.slice(0, this.historyIndex + 1);
      }
      const nextEntry = {
        board: nextBoard,
        turn: nextTurn,
        lastMove: { row, col, color },
        moveNumber: entry.moveNumber + 1,
        passedBy
      };
      this.history.push(nextEntry);
      this.historyIndex = this.history.length - 1;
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
          soundPlayed: false
        };
      });
      this.playSfx("place", { volume: 0.85, jitter: 0.05 });
      if (passedBy !== null && !ended) {
        const passedName = passedBy === 1 ? "\u9ED2" : "\u767D";
        this.showToast(`${passedName}\u306F\u6253\u3066\u308B\u5834\u6240\u304C\u306A\u3044\u305F\u3081\u30D1\u30B9\uFF01`, 1.8);
        this.playSfx("pass", { volume: 0.65 });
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
    handleGameOver(board) {
      this.screen = "gameover";
      this.aiTimer = null;
      const { black, white } = countDiscs(board);
      const myCount = this.playerColor === 1 ? black : white;
      const aiCount = this.playerColor === 1 ? white : black;
      let title = "\u5F15\u304D\u5206\u3051";
      let desc = "\u4E92\u89D2\u306E\u7D20\u6674\u3089\u3057\u3044\u52DD\u8CA0\u3067\u3057\u305F\uFF01\u4E00\u624B\u623B\u308B\u30DC\u30BF\u30F3\u3067\u5206\u5C90\u3092\u7814\u7A76\u3067\u304D\u307E\u3059\u3002";
      if (myCount > aiCount) {
        title = "\u3042\u306A\u305F\u306E\u52DD\u5229\uFF01";
        desc = `\u304A\u898B\u4E8B\uFF01+${myCount - aiCount}\u77F3\u5DEE\u3067\u52DD\u3061\u5207\u308A\u307E\u3057\u305F\u3002\u5225\u306E\u96E3\u6613\u5EA6\u306B\u3082\u6311\u6226\u3057\u3066\u307F\u307E\u3057\u3087\u3046\u3002`;
        this.playSfx("win", { volume: 0.78 });
      } else if (myCount < aiCount) {
        title = "AI\u306E\u52DD\u5229";
        desc = `${aiCount - myCount}\u77F3\u5DEE\u3067\u60DC\u6557\u3002\u300C\u76E4\u9762\u3092\u632F\u308A\u8FD4\u308B\u300D\u304B\u3089\u4E00\u624B\u623B\u3063\u3066\u5225\u306E\u624B\u3092\u8A66\u305B\u307E\u3059\u3002`;
        this.playSfx("lose", { volume: 0.72 });
      } else {
        this.playSfx("pass", { volume: 0.7 });
      }
      this.elGameOverTitle.textContent = title;
      this.elGameOverScore.textContent = `\u9ED2 ${black} - ${white} \u767D`;
      this.elGameOverDesc.textContent = desc;
      this.elGameOverOverlay.classList.remove("hidden");
    }
    undo() {
      if (this.historyIndex <= 0) return false;
      this.aiTimer = null;
      this.flipAnims = [];
      this.placeAnim = null;
      this.elGameOverOverlay.classList.add("hidden");
      if (this.screen === "gameover") {
        this.screen = "playing";
      }
      let target = this.historyIndex - 1;
      while (target > 0 && this.history[target].turn !== this.playerColor) {
        target--;
      }
      this.historyIndex = target;
      this.playSfx("click", { volume: 0.6, rate: 0.92 });
      this.recomputeAnalysis();
      this.syncUI();
      if (this.currentEntry().turn !== this.playerColor) {
        this.scheduleAIIfNeeded();
      }
      return true;
    }
    redo() {
      if (this.historyIndex >= this.history.length - 1) return false;
      this.aiTimer = null;
      this.flipAnims = [];
      this.placeAnim = null;
      let target = this.historyIndex + 1;
      while (target < this.history.length - 1 && this.history[target].turn !== this.playerColor) {
        target++;
      }
      this.historyIndex = target;
      this.playSfx("click", { volume: 0.6, rate: 1.08 });
      this.recomputeAnalysis();
      const entry = this.currentEntry();
      if (isGameOver(entry.board)) {
        this.screen = "gameover";
        this.elGameOverOverlay.classList.remove("hidden");
      } else {
        this.screen = "playing";
        this.elGameOverOverlay.classList.add("hidden");
        this.scheduleAIIfNeeded();
      }
      this.syncUI();
      return true;
    }
    recomputeAnalysis() {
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
    syncUI() {
      const entry = this.currentEntry();
      const { black, white, empty } = countDiscs(entry.board);
      const ended = isGameOver(entry.board);
      this.elCountBlack.textContent = String(black);
      this.elCountWhite.textContent = String(white);
      this.elLabelBlackRole.textContent = this.playerColor === 1 ? "\u9ED2\uFF08\u3042\u306A\u305F\uFF09" : "\u9ED2\uFF08AI\uFF09";
      this.elLabelWhiteRole.textContent = this.playerColor === 2 ? "\u767D\uFF08\u3042\u306A\u305F\uFF09" : "\u767D\uFF08AI\uFF09";
      this.elScoreBlackBox.classList.toggle("active-turn", !ended && entry.turn === 1);
      this.elScoreWhiteBox.classList.toggle("active-turn", !ended && entry.turn === 2);
      this.elTurnBadge.classList.remove("ai-turn", "finished");
      if (ended) {
        this.elTurnBadge.textContent = "\u7D42\u5C40";
        this.elTurnBadge.classList.add("finished");
      } else if (entry.turn === this.playerColor) {
        this.elTurnBadge.textContent = "\u3042\u306A\u305F\u306E\u624B\u756A";
      } else {
        this.elTurnBadge.textContent = "AI\u601D\u8003\u4E2D...";
        this.elTurnBadge.classList.add("ai-turn");
      }
      const phase = this.advice?.phase ?? "\u5E8F\u76E4";
      const hasImmediateEndMove = this.evaluations.some((e) => e.endsGame);
      const isMateAlert = this.endgame.active || hasImmediateEndMove || ended;
      this.elEndgameCard.classList.toggle("mate-alert", isMateAlert);
      if (ended) {
        this.elPhaseTag.textContent = "\u5BFE\u5C40\u7D42\u4E86";
        this.elEndgameText.textContent = `\u6700\u7D42\u30B9\u30B3\u30A2\uFF1A\u9ED2 ${black} - \u767D ${white}`;
      } else if (hasImmediateEndMove) {
        this.elPhaseTag.textContent = `${phase}\u30FB\u7D42\u5C40\u624B\u3042\u308A\uFF08\u9752\xD7\uFF09`;
        this.elEndgameText.textContent = `\u3042\u3068 1 \u624B\u3067\u7D42\u5C40\u53EF\u80FD\uFF08\u6B8B\u308A${empty}\u30DE\u30B9\uFF09`;
      } else if (this.endgame.active) {
        const exactTag = this.endgame.exact ? "\u5B8C\u5168\u8AAD\u307F" : "\u7D42\u76E4\u4E88\u6E2C";
        this.elPhaseTag.textContent = `${phase}\u30FB${exactTag}`;
        this.elEndgameText.textContent = `\u3042\u3068 ${this.endgame.movesRemaining} \u624B\u3067\u7D42\u5C40\u898B\u8FBC\u307F`;
      } else {
        this.elPhaseTag.textContent = `${phase}\u30FB\u6B8B\u308A ${empty} \u30DE\u30B9`;
        this.elEndgameText.textContent = this.endgame.outcome === "win" ? "\u5F62\u52E2\uFF1A\u3042\u306A\u305F\u3084\u3084\u512A\u52E2" : this.endgame.outcome === "lose" ? "\u5F62\u52E2\uFF1AAI\u3084\u3084\u512A\u52E2" : "\u5F62\u52E2\uFF1A\u4E92\u89D2\u306E\u5C55\u958B";
      }
      this.elEndgameOutcome.className = "endgame-outcome";
      if (this.endgame.outcome === "win") {
        this.elEndgameOutcome.classList.add("win");
        this.elEndgameOutcome.textContent = this.endgame.finalDiff !== null ? `\u52DD\u52E2 (+${this.endgame.finalDiff})` : "\u512A\u52E2";
      } else if (this.endgame.outcome === "lose") {
        this.elEndgameOutcome.classList.add("lose");
        this.elEndgameOutcome.textContent = this.endgame.finalDiff !== null ? `\u52A3\u52E2 (${this.endgame.finalDiff})` : "\u52A3\u52E2";
      } else {
        this.elEndgameOutcome.classList.add("draw");
        this.elEndgameOutcome.textContent = "\u4E92\u89D2";
      }
      if (this.advice) {
        this.elBestMovePill.textContent = this.advice.bestMoveCoord ? `\u63A8\u5968: ${this.advice.bestMoveCoord}` : "\u63A8\u5968: --";
        this.elAdviceHeadline.textContent = this.advice.headline;
        this.elAdviceList.innerHTML = "";
        for (const pt of this.advice.points) {
          const li = document.createElement("li");
          li.textContent = pt;
          this.elAdviceList.appendChild(li);
        }
      }
      this.elMoveCounter.textContent = `${entry.moveNumber}\u624B\u76EE`;
      this.elBtnUndo.disabled = this.historyIndex <= 0;
      this.elBtnRedo.disabled = this.historyIndex >= this.history.length - 1;
    }
    syncSettingButtons() {
      document.querySelectorAll("[data-diff]").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.diff === this.difficulty);
      });
      document.querySelectorAll("[data-order]").forEach((btn) => {
        btn.classList.toggle("active", Number(btn.dataset.order) === this.playerColor);
      });
    }
    updateMuteButton() {
      const muted = this.audio.isMuted();
      this.elBtnMute.textContent = muted ? "\u{1F507} \u97F3OFF" : "\u{1F50A} \u97F3ON";
    }
    showToast(text, durationSec) {
      this.elBoardToast.textContent = text;
      this.elBoardToast.classList.add("visible");
      this.toastTimer = durationSec;
    }
    hideToast() {
      this.elBoardToast.classList.remove("visible");
      this.toastTimer = 0;
    }
    bindUI() {
      const unlockOnce = () => this.unlockAndStartAudio();
      window.addEventListener("pointerdown", unlockOnce, { passive: true });
      window.addEventListener("keydown", unlockOnce, { passive: true });
      const btnStart = document.getElementById("btn-start");
      btnStart.addEventListener("click", () => {
        this.unlockAndStartAudio();
        this.playSfx("click", { volume: 0.7 });
        this.startGame(this.difficulty, this.playerColor);
      });
      document.querySelectorAll("[data-diff]").forEach((btn) => {
        btn.addEventListener("click", () => {
          this.unlockAndStartAudio();
          this.playSfx("click", { volume: 0.55 });
          const diff = btn.dataset.diff;
          this.difficulty = diff;
          this.syncSettingButtons();
        });
      });
      document.querySelectorAll("[data-order]").forEach((btn) => {
        btn.addEventListener("click", () => {
          this.unlockAndStartAudio();
          this.playSfx("click", { volume: 0.55 });
          const order = Number(btn.dataset.order);
          const changed = order !== this.playerColor;
          this.playerColor = order;
          this.syncSettingButtons();
          if (changed && this.screen !== "title") {
            this.startGame(this.difficulty, this.playerColor);
          }
        });
      });
      document.getElementById("btn-restart").addEventListener("click", () => {
        this.unlockAndStartAudio();
        this.playSfx("click", { volume: 0.65 });
        this.startGame(this.difficulty, this.playerColor);
      });
      this.elBtnUndo.addEventListener("click", () => {
        this.unlockAndStartAudio();
        this.undo();
      });
      this.elBtnRedo.addEventListener("click", () => {
        this.unlockAndStartAudio();
        this.redo();
      });
      this.elBtnMute.addEventListener("click", () => {
        this.unlockAndStartAudio();
        this.audio.toggleMute();
        this.updateMuteButton();
        if (!this.audio.isMuted()) {
          this.playSfx("click", { volume: 0.55 });
        }
      });
      document.getElementById("btn-review").addEventListener("click", () => {
        this.playSfx("click", { volume: 0.6 });
        this.elGameOverOverlay.classList.add("hidden");
      });
      document.getElementById("btn-play-again").addEventListener("click", () => {
        this.playSfx("click", { volume: 0.7 });
        this.startGame(this.difficulty, this.playerColor);
      });
    }
    bindCanvasEvents() {
      this.canvas.addEventListener("pointermove", (e) => {
        if (e.pointerType === "touch") return;
        this.hoverCell = this.renderer.getCellFromClientPoint(e.clientX, e.clientY);
      });
      this.canvas.addEventListener("pointerleave", () => {
        this.hoverCell = null;
      });
      this.canvas.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        this.unlockAndStartAudio();
        const cell = this.renderer.getCellFromClientPoint(e.clientX, e.clientY);
        if (!cell) return;
        this.hoverCell = cell;
        if (this.screen === "playing") {
          this.playMove(cell.row, cell.col);
        }
      });
    }
    bindKeyboard() {
      window.addEventListener("keydown", (e) => {
        if (this.screen === "title" && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          this.startGame(this.difficulty, this.playerColor);
          return;
        }
        if (e.key === "m" || e.key === "M") {
          this.audio.toggleMute();
          this.updateMuteButton();
          return;
        }
        if (e.key === "z" || e.key === "Z") {
          this.undo();
          return;
        }
        if (e.key === "y" || e.key === "Y") {
          this.redo();
          return;
        }
        if (this.screen !== "playing") return;
        const moveCursor = (dr, dc) => {
          if (!this.cursorCell) {
            this.cursorCell = { row: 3, col: 3 };
          } else {
            this.cursorCell = {
              row: (this.cursorCell.row + dr + BOARD_SIZE) % BOARD_SIZE,
              col: (this.cursorCell.col + dc + BOARD_SIZE) % BOARD_SIZE
            };
          }
        };
        if (e.key === "ArrowUp" || e.key === "w" || e.key === "W") {
          e.preventDefault();
          moveCursor(-1, 0);
        } else if (e.key === "ArrowDown" || e.key === "s" || e.key === "S") {
          e.preventDefault();
          moveCursor(1, 0);
        } else if (e.key === "ArrowLeft" || e.key === "a" || e.key === "A") {
          e.preventDefault();
          moveCursor(0, -1);
        } else if (e.key === "ArrowRight" || e.key === "d" || e.key === "D") {
          e.preventDefault();
          moveCursor(0, 1);
        } else if (e.key === "Enter" || e.key === " ") {
          if (this.cursorCell) {
            e.preventDefault();
            this.playMove(this.cursorCell.row, this.cursorCell.col);
          }
        }
      });
    }
    pollGamepad(dt) {
      const pads = navigator.getGamepads ? navigator.getGamepads() : [];
      const pad = pads[0];
      if (!pad) return;
      this.gpCooldown = Math.max(0, this.gpCooldown - dt);
      const pressed = (idx) => Boolean(pad.buttons[idx]?.pressed);
      const justPressed = (idx) => pressed(idx) && !this.gpPrevButtons[idx];
      if (this.screen === "title" && (justPressed(0) || justPressed(9))) {
        this.startGame(this.difficulty, this.playerColor);
      } else if (this.screen === "playing") {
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
                col: (this.cursorCell.col + dc + BOARD_SIZE) % BOARD_SIZE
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
    setupResize() {
      const doResize = () => {
        const rect = this.boardStage.getBoundingClientRect();
        const availW = Math.max(240, rect.width - 8);
        const availH = Math.max(240, rect.height - 8);
        this.renderer.resize(availW, availH);
        this.renderFrame();
      };
      const ro = new ResizeObserver(() => doResize());
      ro.observe(this.boardStage);
      window.addEventListener("resize", doResize);
      if (document.fonts && document.fonts.ready) {
        void document.fonts.ready.then(() => doResize());
      }
      doResize();
    }
    startLoop() {
      this.lastFrameMs = performance.now();
      const tick = (now) => {
        const dt = Math.min(0.05, Math.max(0, (now - this.lastFrameMs) / 1e3));
        this.lastFrameMs = now;
        if (!this.paused) {
          this.step(dt);
        }
        this.renderFrame();
        this.rafId = requestAnimationFrame(tick);
      };
      this.rafId = requestAnimationFrame(tick);
    }
    step(dt) {
      this.time += dt;
      this.pollGamepad(dt);
      if (this.toastTimer > 0) {
        this.toastTimer -= dt;
        if (this.toastTimer <= 0) {
          this.hideToast();
        }
      }
      if (this.placeAnim) {
        this.placeAnim.elapsed += dt;
        if (this.placeAnim.elapsed >= this.placeAnim.duration) {
          this.placeAnim = null;
        }
      }
      if (this.flipAnims.length > 0) {
        const remaining = [];
        for (const anim of this.flipAnims) {
          anim.elapsed += dt;
          if (!anim.soundPlayed && anim.elapsed >= anim.delay + anim.duration * 0.45) {
            anim.soundPlayed = true;
            this.playSfx("flip", { volume: 0.48, jitter: 0.08 });
          }
          if (anim.elapsed < anim.delay + anim.duration) {
            remaining.push(anim);
          }
        }
        this.flipAnims = remaining;
      }
      if (this.aiTimer !== null && this.screen === "playing") {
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
    renderFrame() {
      const entry = this.currentEntry();
      const showGuides = this.screen === "playing" && entry.turn === this.playerColor && !isGameOver(entry.board);
      this.renderer.render({
        board: entry.board,
        evaluations: this.evaluations,
        showGuides,
        lastMove: entry.lastMove,
        hoverCell: this.hoverCell,
        cursorCell: this.cursorCell,
        flipAnims: this.flipAnims,
        placeAnim: this.placeAnim,
        time: this.time
      });
    }
    registerWindowHandle() {
      const self = this;
      const handle = {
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
              endsGame: e.endsGame
            })),
            endgame: self.endgame,
            aiThinking: self.aiTimer !== null
          };
        },
        sim(seconds) {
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
        startGame(difficulty, playerColor) {
          self.startGame(difficulty, playerColor);
        },
        playMove(row, col) {
          return self.playMove(row, col);
        },
        undo() {
          return self.undo();
        },
        redo() {
          return self.redo();
        }
      };
      window.game = handle;
    }
    dispose() {
      if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    }
  };
  window.addEventListener("DOMContentLoaded", () => {
    new TacticalReversiApp();
  });
})();
//# sourceMappingURL=data:application/json;base64,ewogICJ2ZXJzaW9uIjogMywKICAic291cmNlcyI6IFsiLi4vLi4vb3B0L3BpbGxvd2ZvcnQvd2ViLWtpdC9wbGF0Zm9ybS50cyIsICIuLi8uLi9vcHQvcGlsbG93Zm9ydC93ZWIta2l0L2F1ZGlvLnRzIiwgIi4uL3NyYy9yZXZlcnNpLnRzIiwgIi4uL3NyYy9haS50cyIsICIuLi9zcmMvYm9hcmRSZW5kZXJlci50cyIsICIuLi9zcmMvbWFpbi50cyJdLAogICJzb3VyY2VzQ29udGVudCI6IFsiLyoqXG4gKiBAZmlsZW92ZXJ2aWV3IFBsYXRmb3JtIHN0b3JhZ2UsIGF1dG8tc2F2ZSwgYW5kIHRvdWNoLWdhbWVwYWQgaGVscGVycyBmb3JcbiAqIFBpbGxvd2ZvcnQgV2ViIGdhbWVzLlxuICpcbiAqIFdyYXBzIGB3aW5kb3cucGlsbG93Zm9ydD8uc3RvcmFnZWAgKHdpdGggYSBzYWZlIGBsb2NhbFN0b3JhZ2VgIGZhbGxiYWNrIGZvclxuICogbG9jYWwgcGxheXRlc3RzIGFuZCBzdGFuZGFsb25lIHByZXZpZXdzKSBhbmQgYHdpbmRvdy5waWxsb3dmb3J0Py5nYW1lcGFkYFxuICogc28gZ2FtZXMgZG8gbm90IG5lZWQgdG8gcmUtaW1wbGVtZW50IHBlcnNpc3RlbmNlIHBsdW1iaW5nIG9yIHJlYWQgU0RLIGAuZC50c2BcbiAqIGZpbGVzIG9uIGV2ZXJ5IGJ1aWxkLlxuICovXG5cbi8qKiBBIHRvdWNoLWdhbWVwYWQgYnV0dG9uIHNwZWMgbWF0Y2hpbmcgYHBpbGxvd2ZvcnQvZ2FtZXBhZC5kLnRzYC4gKi9cbmV4cG9ydCB0eXBlIEdhbWVwYWRCdXR0b24gPSB0cnVlIHwgc3RyaW5nIHwge2xhYmVsOiBzdHJpbmc7IGtleTogc3RyaW5nfTtcblxuLyoqIFRvdWNoLWdhbWVwYWQgY29udHJvbCBsYXlvdXQgbWF0Y2hpbmcgYHBpbGxvd2ZvcnQvZ2FtZXBhZC5kLnRzYC4gKi9cbmV4cG9ydCBpbnRlcmZhY2UgR2FtZXBhZENvbnRyb2xzIHtcbiAgZHBhZD86IHRydWUgfCAnYXJyb3dzJyB8ICd3YXNkJztcbiAgYT86IEdhbWVwYWRCdXR0b247XG4gIGI/OiBHYW1lcGFkQnV0dG9uO1xuICB4PzogR2FtZXBhZEJ1dHRvbjtcbiAgeT86IEdhbWVwYWRCdXR0b247XG4gIGxvb2s/OiAoZHg6IG51bWJlciwgZHk6IG51bWJlcikgPT4gdm9pZDtcbiAgem9vbT86IHRydWU7XG59XG5cbi8qKiBPcHRpb25zIGZvciByZWdpc3RlckF1dG9TYXZlKCksIG1hdGNoaW5nIGBwaWxsb3dmb3J0L3N0b3JhZ2UuZC50c2AuICovXG5leHBvcnQgaW50ZXJmYWNlIEF1dG9TYXZlT3B0aW9ucyB7XG4gIC8qKiBQZXJpb2RpYyBzYXZlIGludGVydmFsIGluIG1zIChkZWZhdWx0IDEwMDAwLCBtaW4gMTAwMDsgMCBkaXNhYmxlcykuICovXG4gIGludGVydmFsTXM/OiBudW1iZXI7XG4gIC8qKiBXaGVuIHNldCwgcGVyc2lzdHMgdGhlIGNhbGxiYWNrJ3MgcmV0dXJuIHZhbHVlIHVuZGVyIHRoaXMgc2luZ2xlIGtleS4gKi9cbiAga2V5Pzogc3RyaW5nO1xufVxuXG4vKiogQ2FsbGJhY2sgcGFzc2VkIHRvIHJlZ2lzdGVyQXV0b1NhdmUoKS4gKi9cbmV4cG9ydCB0eXBlIEF1dG9TYXZlQ2FsbGJhY2sgPSAoXG4gIHJlYXNvbjogc3RyaW5nLFxuKSA9PlxuICB8IFJlY29yZDxzdHJpbmcsIHVua25vd24+XG4gIHwgdW5rbm93blxuICB8IHZvaWRcbiAgfCBQcm9taXNlPFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgdW5rbm93biB8IHZvaWQ+O1xuXG5pbnRlcmZhY2UgUGlsbG93Zm9ydFN0b3JhZ2Uge1xuICBnZXQ8VCA9IHVua25vd24+KGtleTogc3RyaW5nLCBkZWZhdWx0VmFsdWU/OiBUKTogUHJvbWlzZTxUIHwgbnVsbD47XG4gIHNldDxUPihrZXk6IHN0cmluZywgdmFsdWU6IFQpOiBQcm9taXNlPFQ+O1xuICBkZWxldGUoa2V5OiBzdHJpbmcpOiBQcm9taXNlPHZvaWQ+O1xuICBvbkF1dG9TYXZlKGNhbGxiYWNrOiBBdXRvU2F2ZUNhbGxiYWNrLCBvcHRpb25zPzogQXV0b1NhdmVPcHRpb25zKTogKCkgPT4gdm9pZDtcbn1cblxuaW50ZXJmYWNlIFBpbGxvd2ZvcnRHbG9iYWwge1xuICBzdG9yYWdlPzogUGlsbG93Zm9ydFN0b3JhZ2U7XG4gIGdhbWVwYWQ/OiB7XG4gICAgc2V0Q29udHJvbHMoY29udHJvbHM6IEdhbWVwYWRDb250cm9scyB8IG51bGwpOiB2b2lkO1xuICB9O1xufVxuXG4vKipcbiAqIE1heCB0aW1lIChtcykgdG8gd2FpdCBmb3IgdGhlIHBhcmVudC1mcmFtZSBzdG9yYWdlIGJyaWRnZSBiZWZvcmUgZmFsbGluZyBiYWNrXG4gKiB0byBgbG9jYWxTdG9yYWdlYC4gUHJldmVudHMgMTVzIGZyZWV6ZXMgd2hlbiBhIGdhbWUgaXMgZW1iZWRkZWQgaW4gYW4gaWZyYW1lXG4gKiB3aXRob3V0IFBpbGxvd2ZvcnQncyBzdG9yYWdlIGhvc3QgKGUuZy4gWmlwbGluZSBTeFMgb3IgQ3Jvd2RQaXgpLlxuICovXG5jb25zdCBIT1NUX1NUT1JBR0VfVElNRU9VVF9NUyA9IDIwMDA7XG5cbi8qKiBTdG9yYWdlIGluc3RhbmNlcyB0aGF0IHRpbWVkIG91dCB3aXRoIG5vIGhvc3QgcmVzcG9uZGVyIChjaXJjdWl0IGJyZWFrZXIpLiAqL1xuY29uc3QgdGltZWRPdXRTdG9yYWdlcyA9IG5ldyBXZWFrU2V0PFBpbGxvd2ZvcnRTdG9yYWdlPigpO1xuXG5mdW5jdGlvbiBnZXRQaWxsb3dmb3J0KCk6IFBpbGxvd2ZvcnRHbG9iYWwgfCB1bmRlZmluZWQge1xuICByZXR1cm4gKGdsb2JhbFRoaXMgYXMge3BpbGxvd2ZvcnQ/OiBQaWxsb3dmb3J0R2xvYmFsfSkucGlsbG93Zm9ydDtcbn1cblxuZnVuY3Rpb24gY2FsbEhvc3RTdG9yYWdlPFQ+KFxuICBzdG9yYWdlOiBQaWxsb3dmb3J0U3RvcmFnZSxcbiAgZm46ICgpID0+IFByb21pc2U8VD4sXG4pOiBQcm9taXNlPFQ+IHtcbiAgaWYgKHRpbWVkT3V0U3RvcmFnZXMuaGFzKHN0b3JhZ2UpKSB7XG4gICAgcmV0dXJuIFByb21pc2UucmVqZWN0KG5ldyBFcnJvcignSG9zdCBzdG9yYWdlIHRpbWVkIG91dCcpKTtcbiAgfVxuICByZXR1cm4gbmV3IFByb21pc2U8VD4oKHJlc29sdmUsIHJlamVjdCkgPT4ge1xuICAgIGxldCBzZXR0bGVkID0gZmFsc2U7XG4gICAgY29uc3QgdGltZXIgPSBzZXRUaW1lb3V0KCgpID0+IHtcbiAgICAgIGlmIChzZXR0bGVkKSByZXR1cm47XG4gICAgICBzZXR0bGVkID0gdHJ1ZTtcbiAgICAgIHRpbWVkT3V0U3RvcmFnZXMuYWRkKHN0b3JhZ2UpO1xuICAgICAgY29uc29sZS53YXJuKFxuICAgICAgICAnW3dlYi1raXRdIGhvc3Qgc3RvcmFnZSB0aW1lZCBvdXQ7IGZhbGxpbmcgYmFjayB0byBsb2NhbFN0b3JhZ2UgZm9yIHRoaXMgc2Vzc2lvbi4nLFxuICAgICAgKTtcbiAgICAgIHJlamVjdChuZXcgRXJyb3IoJ0hvc3Qgc3RvcmFnZSB0aW1lZCBvdXQnKSk7XG4gICAgfSwgSE9TVF9TVE9SQUdFX1RJTUVPVVRfTVMpO1xuXG4gICAgUHJvbWlzZS5yZXNvbHZlKClcbiAgICAgIC50aGVuKGZuKVxuICAgICAgLnRoZW4oXG4gICAgICAgICh2YWx1ZSkgPT4ge1xuICAgICAgICAgIGNsZWFyVGltZW91dCh0aW1lcik7XG4gICAgICAgICAgaWYgKCFzZXR0bGVkKSB7XG4gICAgICAgICAgICBzZXR0bGVkID0gdHJ1ZTtcbiAgICAgICAgICAgIHJlc29sdmUodmFsdWUpO1xuICAgICAgICAgIH1cbiAgICAgICAgfSxcbiAgICAgICAgKGVycikgPT4ge1xuICAgICAgICAgIGNsZWFyVGltZW91dCh0aW1lcik7XG4gICAgICAgICAgaWYgKCFzZXR0bGVkKSB7XG4gICAgICAgICAgICBzZXR0bGVkID0gdHJ1ZTtcbiAgICAgICAgICAgIHJlamVjdChlcnIpO1xuICAgICAgICAgIH1cbiAgICAgICAgfSxcbiAgICAgICk7XG4gIH0pO1xufVxuXG5mdW5jdGlvbiByZWFkTG9jYWxTdG9yYWdlPFQ+KGtleTogc3RyaW5nLCBkZWZhdWx0VmFsdWU6IFQpOiBUIHtcbiAgdHJ5IHtcbiAgICBjb25zdCByYXcgPSBnbG9iYWxUaGlzLmxvY2FsU3RvcmFnZT8uZ2V0SXRlbShrZXkpO1xuICAgIGlmIChyYXcgPT09IG51bGwgfHwgcmF3ID09PSB1bmRlZmluZWQpIHJldHVybiBkZWZhdWx0VmFsdWU7XG4gICAgcmV0dXJuIEpTT04ucGFyc2UocmF3KSBhcyBUO1xuICB9IGNhdGNoIHtcbiAgICByZXR1cm4gZGVmYXVsdFZhbHVlO1xuICB9XG59XG5cbmZ1bmN0aW9uIHdyaXRlTG9jYWxTdG9yYWdlKGtleTogc3RyaW5nLCB2YWx1ZTogdW5rbm93bik6IHZvaWQge1xuICB0cnkge1xuICAgIGlmICh2YWx1ZSA9PT0gdW5kZWZpbmVkKSB7XG4gICAgICBnbG9iYWxUaGlzLmxvY2FsU3RvcmFnZT8ucmVtb3ZlSXRlbShrZXkpO1xuICAgICAgcmV0dXJuO1xuICAgIH1cbiAgICBjb25zdCBzZXJpYWxpemVkID0gSlNPTi5zdHJpbmdpZnkodmFsdWUpO1xuICAgIGlmIChzZXJpYWxpemVkICE9PSB1bmRlZmluZWQpIHtcbiAgICAgIGdsb2JhbFRoaXMubG9jYWxTdG9yYWdlPy5zZXRJdGVtKGtleSwgc2VyaWFsaXplZCk7XG4gICAgfVxuICB9IGNhdGNoIHtcbiAgICAvLyBPcGFxdWUgYmxvYjogaWZyYW1lcyBhbmQgcXVvdGEgZXJyb3JzIHRocm93OyBpZ25vcmUgc2FmZWx5LlxuICB9XG59XG5cbi8qKlxuICogUmVhZHMgcGVyc2lzdGVkIEpTT04gZm9yIGBrZXlgLCBmYWxsaW5nIGJhY2sgdG8gYGxvY2FsU3RvcmFnZWAgYW5kIHRoZW5cbiAqIGBkZWZhdWx0VmFsdWVgIHdoZW4gbWlzc2luZyBvciB1bnJlYWRhYmxlLlxuICovXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gbG9hZFN0YXRlPFQ+KGtleTogc3RyaW5nLCBkZWZhdWx0VmFsdWU6IFQpOiBQcm9taXNlPFQ+IHtcbiAgY29uc3Qgc3RvcmFnZSA9IGdldFBpbGxvd2ZvcnQoKT8uc3RvcmFnZTtcbiAgaWYgKHN0b3JhZ2U/LmdldCkge1xuICAgIHRyeSB7XG4gICAgICBjb25zdCB2YWx1ZSA9IGF3YWl0IGNhbGxIb3N0U3RvcmFnZShzdG9yYWdlLCAoKSA9PlxuICAgICAgICBzdG9yYWdlLmdldDxUPihrZXksIGRlZmF1bHRWYWx1ZSksXG4gICAgICApO1xuICAgICAgcmV0dXJuIHZhbHVlID09PSBudWxsIHx8IHZhbHVlID09PSB1bmRlZmluZWQgPyBkZWZhdWx0VmFsdWUgOiB2YWx1ZTtcbiAgICB9IGNhdGNoIHtcbiAgICAgIC8vIEZhbGwgdGhyb3VnaCB0byBsb2NhbFN0b3JhZ2UgZmFsbGJhY2suXG4gICAgfVxuICB9XG4gIHJldHVybiByZWFkTG9jYWxTdG9yYWdlKGtleSwgZGVmYXVsdFZhbHVlKTtcbn1cblxuLyoqXG4gKiBQZXJzaXN0cyBKU09OLXNlcmlhbGl6YWJsZSBgdmFsdWVgIHVuZGVyIGBrZXlgIHZpYSBwbGF0Zm9ybSBzdG9yYWdlLCBmYWxsaW5nXG4gKiBiYWNrIHRvIGBsb2NhbFN0b3JhZ2VgLiBOZXZlciB0aHJvd3Mgb24gc3RvcmFnZSB1bmF2YWlsYWJpbGl0eS5cbiAqL1xuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIHNhdmVTdGF0ZTxUPihrZXk6IHN0cmluZywgdmFsdWU6IFQpOiBQcm9taXNlPFQ+IHtcbiAgY29uc3Qgc3RvcmFnZSA9IGdldFBpbGxvd2ZvcnQoKT8uc3RvcmFnZTtcbiAgaWYgKHN0b3JhZ2U/LnNldCkge1xuICAgIHRyeSB7XG4gICAgICByZXR1cm4gYXdhaXQgY2FsbEhvc3RTdG9yYWdlKHN0b3JhZ2UsICgpID0+IHN0b3JhZ2Uuc2V0KGtleSwgdmFsdWUpKTtcbiAgICB9IGNhdGNoIHtcbiAgICAgIC8vIEZhbGwgdGhyb3VnaCB0byBsb2NhbFN0b3JhZ2UgZmFsbGJhY2suXG4gICAgfVxuICB9XG4gIHdyaXRlTG9jYWxTdG9yYWdlKGtleSwgdmFsdWUpO1xuICByZXR1cm4gdmFsdWU7XG59XG5cbi8qKiBEZWxldGVzIGBrZXlgIGZyb20gcGxhdGZvcm0gc3RvcmFnZSAob3IgYGxvY2FsU3RvcmFnZWAgZmFsbGJhY2spLiAqL1xuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIGRlbGV0ZVN0YXRlKGtleTogc3RyaW5nKTogUHJvbWlzZTx2b2lkPiB7XG4gIGNvbnN0IHN0b3JhZ2UgPSBnZXRQaWxsb3dmb3J0KCk/LnN0b3JhZ2U7XG4gIGlmIChzdG9yYWdlPy5kZWxldGUpIHtcbiAgICB0cnkge1xuICAgICAgYXdhaXQgY2FsbEhvc3RTdG9yYWdlKHN0b3JhZ2UsICgpID0+IHN0b3JhZ2UuZGVsZXRlKGtleSkpO1xuICAgICAgcmV0dXJuO1xuICAgIH0gY2F0Y2gge1xuICAgICAgLy8gRmFsbCB0aHJvdWdoIHRvIGxvY2FsU3RvcmFnZSBmYWxsYmFjay5cbiAgICB9XG4gIH1cbiAgdHJ5IHtcbiAgICBnbG9iYWxUaGlzLmxvY2FsU3RvcmFnZT8ucmVtb3ZlSXRlbShrZXkpO1xuICB9IGNhdGNoIHtcbiAgICAvLyBJZ25vcmUgaW4gb3BhcXVlIGlmcmFtZXMuXG4gIH1cbn1cblxuZnVuY3Rpb24gbWlycm9yQXV0b1NhdmVUb0xvY2FsU3RvcmFnZShcbiAgZGF0YTogdW5rbm93bixcbiAgb3B0aW9uczogQXV0b1NhdmVPcHRpb25zLFxuKTogdm9pZCB7XG4gIGlmIChkYXRhID09PSB1bmRlZmluZWQgfHwgZGF0YSA9PT0gbnVsbCkgcmV0dXJuO1xuICBpZiAob3B0aW9ucy5rZXkpIHtcbiAgICB3cml0ZUxvY2FsU3RvcmFnZShvcHRpb25zLmtleSwgZGF0YSk7XG4gIH0gZWxzZSBpZiAodHlwZW9mIGRhdGEgPT09ICdvYmplY3QnICYmICFBcnJheS5pc0FycmF5KGRhdGEpKSB7XG4gICAgZm9yIChjb25zdCBbaywgdl0gb2YgT2JqZWN0LmVudHJpZXMoZGF0YSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPikpIHtcbiAgICAgIGlmICh2ICE9PSB1bmRlZmluZWQpIHdyaXRlTG9jYWxTdG9yYWdlKGssIHYpO1xuICAgIH1cbiAgfVxufVxuXG5hc3luYyBmdW5jdGlvbiBwZXJzaXN0QXV0b1NhdmVSZXN1bHQoXG4gIGRhdGE6IHVua25vd24sXG4gIG9wdGlvbnM6IEF1dG9TYXZlT3B0aW9ucyxcbik6IFByb21pc2U8dm9pZD4ge1xuICBpZiAoZGF0YSA9PT0gdW5kZWZpbmVkIHx8IGRhdGEgPT09IG51bGwpIHJldHVybjtcbiAgaWYgKG9wdGlvbnMua2V5KSB7XG4gICAgYXdhaXQgc2F2ZVN0YXRlKG9wdGlvbnMua2V5LCBkYXRhKTtcbiAgfSBlbHNlIGlmICh0eXBlb2YgZGF0YSA9PT0gJ29iamVjdCcgJiYgIUFycmF5LmlzQXJyYXkoZGF0YSkpIHtcbiAgICBhd2FpdCBQcm9taXNlLmFsbChcbiAgICAgIE9iamVjdC5lbnRyaWVzKGRhdGEgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pXG4gICAgICAgIC5maWx0ZXIoKFssIHZdKSA9PiB2ICE9PSB1bmRlZmluZWQpXG4gICAgICAgIC5tYXAoKFtrLCB2XSkgPT4gc2F2ZVN0YXRlKGssIHYpKSxcbiAgICApO1xuICB9XG59XG5cbi8qKlxuICogUmVnaXN0ZXJzIGFuIGF1dG8tc2F2ZSBjYWxsYmFjayB1c2luZyBgcGlsbG93Zm9ydC5zdG9yYWdlLm9uQXV0b1NhdmVgIHdoZW5cbiAqIGF2YWlsYWJsZSwgb3IgZmFsbHMgYmFjayB0byBgdmlzaWJpbGl0eWNoYW5nZWAsIGBwYWdlaGlkZWAsIGFuZCBhIHBlcmlvZGljXG4gKiB0aW1lciB3cml0aW5nIHRocm91Z2ggYHNhdmVTdGF0ZWAuIFJldHVybnMgYHVuc3Vic2NyaWJlKClgLlxuICovXG5leHBvcnQgZnVuY3Rpb24gcmVnaXN0ZXJBdXRvU2F2ZShcbiAgY2FsbGJhY2s6IEF1dG9TYXZlQ2FsbGJhY2ssXG4gIG9wdGlvbnM6IEF1dG9TYXZlT3B0aW9ucyA9IHt9LFxuKTogKCkgPT4gdm9pZCB7XG4gIGNvbnN0IHN0b3JhZ2UgPSBnZXRQaWxsb3dmb3J0KCk/LnN0b3JhZ2U7XG4gIGlmIChzdG9yYWdlPy5vbkF1dG9TYXZlICYmICF0aW1lZE91dFN0b3JhZ2VzLmhhcyhzdG9yYWdlKSkge1xuICAgIHJldHVybiBzdG9yYWdlLm9uQXV0b1NhdmUoYXN5bmMgKHJlYXNvbikgPT4ge1xuICAgICAgY29uc3QgZGF0YSA9IGF3YWl0IGNhbGxiYWNrKHJlYXNvbik7XG4gICAgICBpZiAodGltZWRPdXRTdG9yYWdlcy5oYXMoc3RvcmFnZSkpIHtcbiAgICAgICAgYXdhaXQgcGVyc2lzdEF1dG9TYXZlUmVzdWx0KGRhdGEsIG9wdGlvbnMpO1xuICAgICAgICByZXR1cm4gdW5kZWZpbmVkO1xuICAgICAgfVxuICAgICAgLy8gTWlycm9yIHRvIGxvY2FsU3RvcmFnZSAoY2F1Z2h0IG5vLW9wIGluIHJlYWwgUGlsbG93Zm9ydCBnYW1lIGlmcmFtZXMpXG4gICAgICAvLyBzbyBob3N0bGVzcyBpZnJhbWVzIHN0aWxsIHBlcnNpc3QgaWYgbm8gZWFybGllciByZWFkIHRpbWVkIG91dCwgd2hpbGVcbiAgICAgIC8vIHJldHVybmluZyBgZGF0YWAgcHJlc2VydmVzIHN0b3JhZ2UuanMncyBzZXRCYXRjaCArIGZsdXNoSW1tZWRpYXRlLlxuICAgICAgbWlycm9yQXV0b1NhdmVUb0xvY2FsU3RvcmFnZShkYXRhLCBvcHRpb25zKTtcbiAgICAgIHJldHVybiBkYXRhO1xuICAgIH0sIG9wdGlvbnMpO1xuICB9XG5cbiAgbGV0IGRpc3Bvc2VkID0gZmFsc2U7XG4gIGNvbnN0IHJ1biA9IGFzeW5jIChyZWFzb246IHN0cmluZykgPT4ge1xuICAgIGlmIChkaXNwb3NlZCkgcmV0dXJuO1xuICAgIHRyeSB7XG4gICAgICBjb25zdCBkYXRhID0gYXdhaXQgY2FsbGJhY2socmVhc29uKTtcbiAgICAgIGF3YWl0IHBlcnNpc3RBdXRvU2F2ZVJlc3VsdChkYXRhLCBvcHRpb25zKTtcbiAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgY29uc29sZS5lcnJvcignW3dlYi1raXRdIGF1dG8tc2F2ZTonLCBlcnJvcik7XG4gICAgfVxuICB9O1xuXG4gIGNvbnN0IGFib3J0ID0gbmV3IEFib3J0Q29udHJvbGxlcigpO1xuICBjb25zdCBsaXN0ZW5lck9wdHMgPSB7c2lnbmFsOiBhYm9ydC5zaWduYWx9O1xuICBjb25zdCBkb2MgPSAoZ2xvYmFsVGhpcyBhcyB7ZG9jdW1lbnQ/OiBEb2N1bWVudH0pLmRvY3VtZW50O1xuICBjb25zdCB3aW4gPSAoZ2xvYmFsVGhpcyBhcyB7d2luZG93PzogV2luZG93fSkud2luZG93O1xuICBkb2M/LmFkZEV2ZW50TGlzdGVuZXIoXG4gICAgJ3Zpc2liaWxpdHljaGFuZ2UnLFxuICAgICgpID0+IHtcbiAgICAgIGlmIChkb2M/LnZpc2liaWxpdHlTdGF0ZSA9PT0gJ2hpZGRlbicpIHZvaWQgcnVuKCd2aXNpYmlsaXR5Y2hhbmdlJyk7XG4gICAgfSxcbiAgICBsaXN0ZW5lck9wdHMsXG4gICk7XG4gIHdpbj8uYWRkRXZlbnRMaXN0ZW5lcigncGFnZWhpZGUnLCAoKSA9PiB2b2lkIHJ1bigncGFnZWhpZGUnKSwgbGlzdGVuZXJPcHRzKTtcblxuICBjb25zdCByYXdJbnRlcnZhbCA9IG9wdGlvbnMuaW50ZXJ2YWxNcyA/PyAxMDAwMDtcbiAgbGV0IHRpbWVyOiBSZXR1cm5UeXBlPHR5cGVvZiBzZXRJbnRlcnZhbD4gfCBudWxsID0gbnVsbDtcbiAgaWYgKE51bWJlci5pc0Zpbml0ZShyYXdJbnRlcnZhbCkgJiYgcmF3SW50ZXJ2YWwgPiAwKSB7XG4gICAgY29uc3QgY2xhbXBlZE1zID0gTWF0aC5tYXgoMTAwMCwgcmF3SW50ZXJ2YWwpO1xuICAgIHRpbWVyID0gc2V0SW50ZXJ2YWwoKCkgPT4gdm9pZCBydW4oJ2ludGVydmFsJyksIGNsYW1wZWRNcyk7XG4gIH1cblxuICByZXR1cm4gKCkgPT4ge1xuICAgIGRpc3Bvc2VkID0gdHJ1ZTtcbiAgICBhYm9ydC5hYm9ydCgpO1xuICAgIGlmICh0aW1lciAhPT0gbnVsbCkgY2xlYXJJbnRlcnZhbCh0aW1lcik7XG4gIH07XG59XG5cbi8qKlxuICogU2hvd3Mgb3IgdXBkYXRlcyB0b3VjaCBjb250cm9scyBvbiBwaG9uZXMsIG9yIGhpZGVzIHRoZW0gd2hlbiBgbnVsbGAuXG4gKiBTYWZlIG5vLW9wIHdoZW4gdGhlIHRvdWNoLWdhbWVwYWQgc2NyaXB0IGlzIG5vdCBsb2FkZWQuXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBzZXRUb3VjaENvbnRyb2xzKGNvbnRyb2xzOiBHYW1lcGFkQ29udHJvbHMgfCBudWxsKTogdm9pZCB7XG4gIHRyeSB7XG4gICAgKFxuICAgICAgZ2xvYmFsVGhpcyBhcyB7cGlsbG93Zm9ydD86IFBpbGxvd2ZvcnRHbG9iYWx9XG4gICAgKS5waWxsb3dmb3J0Py5nYW1lcGFkPy5zZXRDb250cm9scyhjb250cm9scyk7XG4gIH0gY2F0Y2gge1xuICAgIC8vIElnbm9yZSBpZiB0b3VjaC1nYW1lcGFkIGhvc3Qgc2NyaXB0IGlzIHVuYXZhaWxhYmxlLlxuICB9XG59XG4iLCAiLyoqXG4gKiBAZmlsZW92ZXJ2aWV3IEVuZ2luZS1hZ25vc3RpYyBXZWIgQXVkaW8gcGx1bWJpbmcgZm9yIFBpbGxvd2ZvcnQgV2ViIGdhbWVzLlxuICpcbiAqIEhhbmRsZXMgZmlyc3QtZ2VzdHVyZSBBdWRpb0NvbnRleHQgdW5sb2NrLCBpZnJhbWUtc2FmZSBgZmV0Y2goc3RyaW5nKWAgYXVkaW9cbiAqIGxvYWRpbmcsIGxvb3BpbmcgQkdNIHdpdGggY3Jvc3NmYWRlL3N0b3AsIHJhdGUtbGltaXRlZCBvbmUtc2hvdCBTRlgsIHZvbHVtZVxuICogYnVzZXMsIGFuZCBvcHRpb25hbCBtdXRlIHBlcnNpc3RlbmNlLiBDb250YWlucyBubyBwcmVzZXQgc291bmRzOyBleHBvc2VzXG4gKiBgY29udGV4dGAgYW5kIGBzZnhHYWluYC9gYmdtR2FpbmAgc28gZ2FtZXMgd2l0aCBjdXN0b20gV2ViIEF1ZGlvIHN5bnRocyBjYW5cbiAqIGNvbm5lY3QgaW50byB0aGUgc2FtZSB1bmxvY2tlZCwgbXV0ZS1hd2FyZSBidXMuXG4gKi9cblxuaW1wb3J0IHtsb2FkU3RhdGUsIHNhdmVTdGF0ZX0gZnJvbSAnQHBpbGxvd2ZvcnQvd2ViLWtpdC9wbGF0Zm9ybSc7XG5cbi8qKiBPcHRpb25zIGZvciBjcmVhdGVBdWRpbygpLiAqL1xuZXhwb3J0IGludGVyZmFjZSBBdWRpb09wdGlvbnMge1xuICAvKiogSW5pdGlhbCBCR00gYnVzIGdhaW4gaW4gWzAsIDFdLiBEZWZhdWx0IDAuNS4gKi9cbiAgYmdtVm9sdW1lPzogbnVtYmVyO1xuICAvKiogSW5pdGlhbCBTRlggYnVzIGdhaW4gaW4gWzAsIDFdLiBEZWZhdWx0IDAuOC4gKi9cbiAgc2Z4Vm9sdW1lPzogbnVtYmVyO1xuICAvKiogSW5pdGlhbCBtdXRlIHN0YXRlIChvdmVycmlkZGVuIGlmIGBtdXRlU3RvcmFnZUtleWAgaGFzIGEgc2F2ZWQgdmFsdWUpLiAqL1xuICBtdXRlZD86IGJvb2xlYW47XG4gIC8qKiBXaGVuIHNldCwgbG9hZHMgYW5kIHBlcnNpc3RzIHRoZSBtdXRlIGJvb2xlYW4gdW5kZXIgdGhpcyBzdG9yYWdlIGtleS4gKi9cbiAgbXV0ZVN0b3JhZ2VLZXk/OiBzdHJpbmc7XG4gIC8qKiBEZWZhdWx0IG1pbmltdW0gbXMgYmV0d2VlbiBpZGVudGljYWwgU0ZYIHBsYXlzLiBEZWZhdWx0IDQwLiAqL1xuICBkZWZhdWx0U2Z4TWluR2FwTXM/OiBudW1iZXI7XG4gIC8qKiBUZXN0IGhvb2sgZm9yIHN1cHBseWluZyBhIGZha2UgQXVkaW9Db250ZXh0LiAqL1xuICBjcmVhdGVDb250ZXh0PzogKCkgPT4gQXVkaW9Db250ZXh0O1xuICAvKiogVGVzdCBob29rIGZvciB0aGUgbW9ub3RvbmljIGNsb2NrIChtcykuIERlZmF1bHRzIHRvIGBwZXJmb3JtYW5jZS5ub3dgLiAqL1xuICBub3c/OiAoKSA9PiBudW1iZXI7XG59XG5cbi8qKiBPcHRpb25zIGZvciBwbGF5QmdtKCkuICovXG5leHBvcnQgaW50ZXJmYWNlIEJnbVBsYXlPcHRpb25zIHtcbiAgbG9vcD86IGJvb2xlYW47XG4gIC8qKiBQZXItdHJhY2sgZ2FpbiBtdWx0aXBsaWVyIGluIFswLCAxXS4gRGVmYXVsdCAxLiAqL1xuICB2b2x1bWU/OiBudW1iZXI7XG4gIC8qKiBPcHRpb25hbCBmYWRlLWluL291dCBkdXJhdGlvbiBpbiBtcy4gRGVmYXVsdCAwLiAqL1xuICBmYWRlTXM/OiBudW1iZXI7XG59XG5cbi8qKiBPcHRpb25zIGZvciBwbGF5U2Z4KCkuICovXG5leHBvcnQgaW50ZXJmYWNlIFNmeFBsYXlPcHRpb25zIHtcbiAgLyoqIFBlci1wbGF5IGdhaW4gbXVsdGlwbGllciBpbiBbMCwgMV0uIERlZmF1bHQgMS4gKi9cbiAgdm9sdW1lPzogbnVtYmVyO1xuICAvKiogQmFzZSBwbGF5YmFjayByYXRlLiBEZWZhdWx0IDEuICovXG4gIHJhdGU/OiBudW1iZXI7XG4gIC8qKiBSYW5kb20gXHUwMEIxIHBsYXliYWNrIHJhdGUgc3ByZWFkIChlLmcuIDAuMDggXHUyMTkyIFtyYXRlLTAuMDgsIHJhdGUrMC4wOF0pLiAqL1xuICBqaXR0ZXI/OiBudW1iZXI7XG4gIC8qKiBNaW5pbXVtIG1zIGJldHdlZW4gcGxheXMgb2YgdGhlIHNhbWUga2V5LiBEZWZhdWx0cyB0byBgZGVmYXVsdFNmeE1pbkdhcE1zYC4gKi9cbiAgbWluR2FwTXM/OiBudW1iZXI7XG59XG5cbi8qKiBIYW5kbGUgcmV0dXJuZWQgYnkgY3JlYXRlQXVkaW8oKS4gKi9cbmV4cG9ydCBpbnRlcmZhY2UgQXVkaW9NYW5hZ2VyIHtcbiAgLyoqIFVubG9ja2VkIEF1ZGlvQ29udGV4dCAobnVsbCBiZWZvcmUgZmlyc3QgdW5sb2NrIG9yIHdoZW4gdW5zdXBwb3J0ZWQpLiAqL1xuICByZWFkb25seSBjb250ZXh0OiBBdWRpb0NvbnRleHQgfCBudWxsO1xuICAvKiogQkdNIGdhaW4gYnVzIGZvciBjdXN0b20gcm91dGluZy4gKi9cbiAgcmVhZG9ubHkgYmdtR2FpbjogR2Fpbk5vZGUgfCBudWxsO1xuICAvKiogU0ZYIGdhaW4gYnVzIGZvciBjdXN0b20gV2ViIEF1ZGlvIHN5bnRocy4gKi9cbiAgcmVhZG9ubHkgc2Z4R2FpbjogR2Fpbk5vZGUgfCBudWxsO1xuICAvKiogTGF6aWx5IGNyZWF0ZXMgYW5kIHJlc3VtZXMgdGhlIEF1ZGlvQ29udGV4dDsgc2FmZSB0byBjYWxsIHJlcGVhdGVkbHkuICovXG4gIHVubG9jaygpOiBQcm9taXNlPHZvaWQ+O1xuICAvKiogUHJlbG9hZHMgbmFtZWQgYXVkaW8gVVJMcyBpbiBwYXJhbGxlbDsgbmV2ZXIgcmVqZWN0cyBvbiBtaXNzaW5nIGZpbGVzLiAqL1xuICBsb2FkKFxuICAgIHRyYWNrczogUmVjb3JkPHN0cmluZywgc3RyaW5nIHwgVVJMPixcbiAgKTogUHJvbWlzZTx7bG9hZGVkOiBzdHJpbmdbXTsgZmFpbGVkOiBzdHJpbmdbXX0+O1xuICAvKiogUGxheXMgYSBwcmVsb2FkZWQga2V5IG9yIFVSTCBhcyBsb29waW5nIEJHTS4gKi9cbiAgcGxheUJnbShrZXlPclVybDogc3RyaW5nLCBvcHRpb25zPzogQmdtUGxheU9wdGlvbnMpOiB2b2lkO1xuICAvKiogU3RvcHMgYWN0aXZlIEJHTSAod2l0aCBvcHRpb25hbCBmYWRlLW91dCBpbiBtcykuICovXG4gIHN0b3BCZ20oZmFkZU1zPzogbnVtYmVyKTogdm9pZDtcbiAgLyoqIFBsYXlzIGEgcHJlbG9hZGVkIGtleSBvciBVUkwgYXMgYSBvbmUtc2hvdCBTRlguICovXG4gIHBsYXlTZngoa2V5T3JVcmw6IHN0cmluZywgb3B0aW9ucz86IFNmeFBsYXlPcHRpb25zKTogdm9pZDtcbiAgc2V0TXV0ZWQobXV0ZWQ6IGJvb2xlYW4pOiB2b2lkO1xuICB0b2dnbGVNdXRlKCk6IGJvb2xlYW47XG4gIGlzTXV0ZWQoKTogYm9vbGVhbjtcbiAgc2V0QmdtVm9sdW1lKHZvbHVtZTogbnVtYmVyKTogdm9pZDtcbiAgc2V0U2Z4Vm9sdW1lKHZvbHVtZTogbnVtYmVyKTogdm9pZDtcbiAgLyoqIFN0b3BzIGF1ZGlvLCByZW1vdmVzIGdlc3R1cmUgbGlzdGVuZXJzLCBhbmQgY2xvc2VzIHRoZSBBdWRpb0NvbnRleHQuICovXG4gIGRpc3Bvc2UoKTogdm9pZDtcbn1cblxuZnVuY3Rpb24gY2xhbXAwMSh2OiBudW1iZXIpOiBudW1iZXIge1xuICByZXR1cm4gTnVtYmVyLmlzRmluaXRlKHYpID8gTWF0aC5taW4oMSwgTWF0aC5tYXgoMCwgdikpIDogMDtcbn1cblxuYXN5bmMgZnVuY3Rpb24gcmVhZFNhdmVkTXV0ZShrZXk6IHN0cmluZyk6IFByb21pc2U8Ym9vbGVhbiB8IG51bGw+IHtcbiAgY29uc3QgdmFsID0gYXdhaXQgbG9hZFN0YXRlPGJvb2xlYW4gfCBudWxsPihrZXksIG51bGwpO1xuICByZXR1cm4gdHlwZW9mIHZhbCA9PT0gJ2Jvb2xlYW4nID8gdmFsIDogbnVsbDtcbn1cblxuZnVuY3Rpb24gd3JpdGVTYXZlZE11dGUoa2V5OiBzdHJpbmcsIG11dGVkOiBib29sZWFuKTogdm9pZCB7XG4gIHZvaWQgc2F2ZVN0YXRlKGtleSwgbXV0ZWQpO1xufVxuXG4vKiogQ3JlYXRlcyBhbiBlbmdpbmUtYWdub3N0aWMgV2ViIEF1ZGlvIG1hbmFnZXIgd2l0aCBhdXRvbWF0aWMgZ2VzdHVyZSB1bmxvY2suICovXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlQXVkaW8ob3B0aW9uczogQXVkaW9PcHRpb25zID0ge30pOiBBdWRpb01hbmFnZXIge1xuICBsZXQgYmdtVm9sdW1lID0gY2xhbXAwMShvcHRpb25zLmJnbVZvbHVtZSA/PyAwLjUpO1xuICBsZXQgc2Z4Vm9sdW1lID0gY2xhbXAwMShvcHRpb25zLnNmeFZvbHVtZSA/PyAwLjgpO1xuICBsZXQgbXV0ZWQgPSBCb29sZWFuKG9wdGlvbnMubXV0ZWQgPz8gZmFsc2UpO1xuICBjb25zdCBtdXRlU3RvcmFnZUtleSA9IG9wdGlvbnMubXV0ZVN0b3JhZ2VLZXk7XG4gIGNvbnN0IGRlZmF1bHRTZnhNaW5HYXBNcyA9IE1hdGgubWF4KDAsIG9wdGlvbnMuZGVmYXVsdFNmeE1pbkdhcE1zID8/IDQwKTtcbiAgY29uc3Qgbm93ID0gb3B0aW9ucy5ub3cgPz8gKCgpID0+IHBlcmZvcm1hbmNlLm5vdygpKTtcblxuICBsZXQgY3R4OiBBdWRpb0NvbnRleHQgfCBudWxsID0gbnVsbDtcbiAgbGV0IG1hc3RlckdhaW46IEdhaW5Ob2RlIHwgbnVsbCA9IG51bGw7XG4gIGxldCBiZ21HYWluOiBHYWluTm9kZSB8IG51bGwgPSBudWxsO1xuICBsZXQgc2Z4R2FpbjogR2Fpbk5vZGUgfCBudWxsID0gbnVsbDtcbiAgbGV0IGRpc3Bvc2VkID0gZmFsc2U7XG4gIGxldCBtdXRlRXhwbGljaXRseVNldCA9IGZhbHNlO1xuXG4gIGNvbnN0IHJhd0J5dGVzID0gbmV3IE1hcDxzdHJpbmcsIEFycmF5QnVmZmVyPigpO1xuICBjb25zdCBkZWNvZGVkID0gbmV3IE1hcDxzdHJpbmcsIEF1ZGlvQnVmZmVyPigpO1xuICBjb25zdCBwZW5kaW5nTG9hZHMgPSBuZXcgTWFwPHN0cmluZywgUHJvbWlzZTx2b2lkPj4oKTtcbiAgY29uc3QgcmVnaXN0ZXJlZEtleXMgPSBuZXcgU2V0PHN0cmluZz4oKTtcbiAgY29uc3QgcGVuZGluZ0RlY29kZXMgPSBuZXcgTWFwPHN0cmluZywgUHJvbWlzZTxBdWRpb0J1ZmZlciB8IG51bGw+PigpO1xuICBjb25zdCBsYXN0U2Z4QXQgPSBuZXcgTWFwPHN0cmluZywgbnVtYmVyPigpO1xuXG4gIGxldCBjdXJyZW50QmdtOiB7XG4gICAga2V5OiBzdHJpbmc7XG4gICAgc291cmNlOiBBdWRpb0J1ZmZlclNvdXJjZU5vZGU7XG4gICAgZ2FpbjogR2Fpbk5vZGU7XG4gIH0gfCBudWxsID0gbnVsbDtcbiAgbGV0IHBlbmRpbmdCZ206IHtrZXk6IHN0cmluZzsgb3B0czogQmdtUGxheU9wdGlvbnN9IHwgbnVsbCA9IG51bGw7XG4gIGxldCBsb2FkaW5nQmdtS2V5OiBzdHJpbmcgfCBudWxsID0gbnVsbDtcbiAgbGV0IGJnbUdlbmVyYXRpb24gPSAwO1xuXG4gIGlmIChtdXRlU3RvcmFnZUtleSkge1xuICAgIHZvaWQgcmVhZFNhdmVkTXV0ZShtdXRlU3RvcmFnZUtleSkudGhlbigoc2F2ZWQpID0+IHtcbiAgICAgIGlmICghZGlzcG9zZWQgJiYgIW11dGVFeHBsaWNpdGx5U2V0ICYmIHNhdmVkICE9PSBudWxsKSB7XG4gICAgICAgIG11dGVkID0gc2F2ZWQ7XG4gICAgICAgIHN5bmNHYWlucygpO1xuICAgICAgfVxuICAgIH0pO1xuICB9XG5cbiAgZnVuY3Rpb24gc3luY0dhaW5zKCk6IHZvaWQge1xuICAgIGlmIChtYXN0ZXJHYWluKSBtYXN0ZXJHYWluLmdhaW4udmFsdWUgPSBtdXRlZCA/IDAgOiAxO1xuICAgIGlmIChiZ21HYWluKSBiZ21HYWluLmdhaW4udmFsdWUgPSBiZ21Wb2x1bWU7XG4gICAgaWYgKHNmeEdhaW4pIHNmeEdhaW4uZ2Fpbi52YWx1ZSA9IHNmeFZvbHVtZTtcbiAgfVxuXG4gIGZ1bmN0aW9uIGVuc3VyZUNvbnRleHQoKTogQXVkaW9Db250ZXh0IHwgbnVsbCB7XG4gICAgaWYgKGRpc3Bvc2VkKSByZXR1cm4gbnVsbDtcbiAgICBpZiAoY3R4KSByZXR1cm4gY3R4O1xuICAgIGNvbnN0IGN0b3IgPVxuICAgICAgb3B0aW9ucy5jcmVhdGVDb250ZXh0ID8/XG4gICAgICAoKCkgPT4ge1xuICAgICAgICBjb25zdCBBdWRpb0N0eCA9XG4gICAgICAgICAgZ2xvYmFsVGhpcy5BdWRpb0NvbnRleHQgPz9cbiAgICAgICAgICAoZ2xvYmFsVGhpcyBhcyB7d2Via2l0QXVkaW9Db250ZXh0PzogdHlwZW9mIEF1ZGlvQ29udGV4dH0pXG4gICAgICAgICAgICAud2Via2l0QXVkaW9Db250ZXh0O1xuICAgICAgICBpZiAoIUF1ZGlvQ3R4KSB0aHJvdyBuZXcgRXJyb3IoJ0F1ZGlvQ29udGV4dCB1bmF2YWlsYWJsZScpO1xuICAgICAgICByZXR1cm4gbmV3IEF1ZGlvQ3R4KCk7XG4gICAgICB9KTtcbiAgICB0cnkge1xuICAgICAgY3R4ID0gY3RvcigpO1xuICAgICAgbWFzdGVyR2FpbiA9IGN0eC5jcmVhdGVHYWluKCk7XG4gICAgICBiZ21HYWluID0gY3R4LmNyZWF0ZUdhaW4oKTtcbiAgICAgIHNmeEdhaW4gPSBjdHguY3JlYXRlR2FpbigpO1xuICAgICAgYmdtR2Fpbi5jb25uZWN0KG1hc3RlckdhaW4pO1xuICAgICAgc2Z4R2Fpbi5jb25uZWN0KG1hc3RlckdhaW4pO1xuICAgICAgbWFzdGVyR2Fpbi5jb25uZWN0KGN0eC5kZXN0aW5hdGlvbik7XG4gICAgICBzeW5jR2FpbnMoKTtcbiAgICAgIHJldHVybiBjdHg7XG4gICAgfSBjYXRjaCB7XG4gICAgICBjdHggPSBudWxsO1xuICAgICAgcmV0dXJuIG51bGw7XG4gICAgfVxuICB9XG5cbiAgYXN5bmMgZnVuY3Rpb24gZmV0Y2hCeXRlcyh1cmw6IHN0cmluZyB8IFVSTCk6IFByb21pc2U8QXJyYXlCdWZmZXIgfCBudWxsPiB7XG4gICAgdHJ5IHtcbiAgICAgIC8vIFBsYWluIHN0cmluZyBmZXRjaCgpIHdvcmtzIGluc2lkZSB0aGUgYmxvYjogcHJldmlldyBpZnJhbWUgYnJpZGdlLlxuICAgICAgY29uc3QgcmVzID0gYXdhaXQgZmV0Y2goU3RyaW5nKHVybCkpO1xuICAgICAgaWYgKCFyZXMub2spIHJldHVybiBudWxsO1xuICAgICAgcmV0dXJuIGF3YWl0IHJlcy5hcnJheUJ1ZmZlcigpO1xuICAgIH0gY2F0Y2gge1xuICAgICAgcmV0dXJuIG51bGw7XG4gICAgfVxuICB9XG5cbiAgYXN5bmMgZnVuY3Rpb24gcmVzb2x2ZUJ1ZmZlcihrZXlPclVybDogc3RyaW5nKTogUHJvbWlzZTxBdWRpb0J1ZmZlciB8IG51bGw+IHtcbiAgICBpZiAoZGlzcG9zZWQpIHJldHVybiBudWxsO1xuICAgIGNvbnN0IGNhY2hlZCA9IGRlY29kZWQuZ2V0KGtleU9yVXJsKTtcbiAgICBpZiAoY2FjaGVkKSByZXR1cm4gY2FjaGVkO1xuICAgIGNvbnN0IGluZmxpZ2h0ID0gcGVuZGluZ0RlY29kZXMuZ2V0KGtleU9yVXJsKTtcbiAgICBpZiAoaW5mbGlnaHQpIHJldHVybiBpbmZsaWdodDtcblxuICAgIGNvbnN0IHRhc2sgPSAoYXN5bmMgKCkgPT4ge1xuICAgICAgdHJ5IHtcbiAgICAgICAgY29uc3QgcGVuZGluZ0xvYWQgPSBwZW5kaW5nTG9hZHMuZ2V0KGtleU9yVXJsKTtcbiAgICAgICAgaWYgKHBlbmRpbmdMb2FkKSB7XG4gICAgICAgICAgYXdhaXQgcGVuZGluZ0xvYWQ7XG4gICAgICAgICAgaWYgKGRpc3Bvc2VkKSByZXR1cm4gbnVsbDtcbiAgICAgICAgICBjb25zdCBhZnRlckxvYWQgPSBkZWNvZGVkLmdldChrZXlPclVybCk7XG4gICAgICAgICAgaWYgKGFmdGVyTG9hZCkgcmV0dXJuIGFmdGVyTG9hZDtcbiAgICAgICAgfVxuICAgICAgICBjb25zdCBhdWRpb0N0eCA9IGVuc3VyZUNvbnRleHQoKTtcbiAgICAgICAgaWYgKCFhdWRpb0N0eCkgcmV0dXJuIG51bGw7XG4gICAgICAgIGxldCBieXRlcyA9IHJhd0J5dGVzLmdldChrZXlPclVybCk7XG4gICAgICAgIGlmICghYnl0ZXMpIHtcbiAgICAgICAgICBpZiAocmVnaXN0ZXJlZEtleXMuaGFzKGtleU9yVXJsKSkgcmV0dXJuIG51bGw7XG4gICAgICAgICAgY29uc3QgZmV0Y2hlZCA9IGF3YWl0IGZldGNoQnl0ZXMoa2V5T3JVcmwpO1xuICAgICAgICAgIGlmICghZmV0Y2hlZCB8fCBkaXNwb3NlZCkgcmV0dXJuIG51bGw7XG4gICAgICAgICAgYnl0ZXMgPSBmZXRjaGVkO1xuICAgICAgICB9XG4gICAgICAgIC8vIFNsaWNlIHNvIGRlY29kZUF1ZGlvRGF0YSBkZXRhY2hpbmcgdGhlIGJ1ZmZlciBkb2VzIG5vdCBjb3JydXB0IGNhY2hlLlxuICAgICAgICBjb25zdCBidWYgPSBhd2FpdCBhdWRpb0N0eC5kZWNvZGVBdWRpb0RhdGEoYnl0ZXMuc2xpY2UoMCkpO1xuICAgICAgICBpZiAoZGlzcG9zZWQpIHJldHVybiBudWxsO1xuICAgICAgICByYXdCeXRlcy5kZWxldGUoa2V5T3JVcmwpO1xuICAgICAgICBkZWNvZGVkLnNldChrZXlPclVybCwgYnVmKTtcbiAgICAgICAgcmV0dXJuIGJ1ZjtcbiAgICAgIH0gY2F0Y2gge1xuICAgICAgICByYXdCeXRlcy5kZWxldGUoa2V5T3JVcmwpO1xuICAgICAgICByZXR1cm4gbnVsbDtcbiAgICAgIH0gZmluYWxseSB7XG4gICAgICAgIHBlbmRpbmdEZWNvZGVzLmRlbGV0ZShrZXlPclVybCk7XG4gICAgICB9XG4gICAgfSkoKTtcbiAgICBwZW5kaW5nRGVjb2Rlcy5zZXQoa2V5T3JVcmwsIHRhc2spO1xuICAgIHJldHVybiB0YXNrO1xuICB9XG5cbiAgZnVuY3Rpb24gc3RvcEJnbShmYWRlTXMgPSAwKTogdm9pZCB7XG4gICAgYmdtR2VuZXJhdGlvbisrO1xuICAgIHBlbmRpbmdCZ20gPSBudWxsO1xuICAgIGxvYWRpbmdCZ21LZXkgPSBudWxsO1xuICAgIGlmICghY3VycmVudEJnbSkgcmV0dXJuO1xuICAgIGNvbnN0IGFjdGl2ZSA9IGN1cnJlbnRCZ207XG4gICAgY3VycmVudEJnbSA9IG51bGw7XG4gICAgdHJ5IHtcbiAgICAgIGlmIChmYWRlTXMgPiAwICYmIGN0eCAmJiBhY3RpdmUuZ2Fpbi5nYWluLmxpbmVhclJhbXBUb1ZhbHVlQXRUaW1lKSB7XG4gICAgICAgIGNvbnN0IHQgPSBjdHguY3VycmVudFRpbWU7XG4gICAgICAgIGFjdGl2ZS5nYWluLmdhaW4uY2FuY2VsU2NoZWR1bGVkVmFsdWVzPy4odCk7XG4gICAgICAgIGFjdGl2ZS5nYWluLmdhaW4uc2V0VmFsdWVBdFRpbWU/LihhY3RpdmUuZ2Fpbi5nYWluLnZhbHVlLCB0KTtcbiAgICAgICAgYWN0aXZlLmdhaW4uZ2Fpbi5saW5lYXJSYW1wVG9WYWx1ZUF0VGltZSgwLCB0ICsgZmFkZU1zIC8gMTAwMCk7XG4gICAgICAgIGFjdGl2ZS5zb3VyY2Uuc3RvcCh0ICsgZmFkZU1zIC8gMTAwMCk7XG4gICAgICB9IGVsc2Uge1xuICAgICAgICBhY3RpdmUuc291cmNlLnN0b3AoKTtcbiAgICAgIH1cbiAgICB9IGNhdGNoIHtcbiAgICAgIC8vIFNvdXJjZSBtYXkgYWxyZWFkeSBoYXZlIGVuZGVkLlxuICAgIH1cbiAgfVxuXG4gIGZ1bmN0aW9uIHN0YXJ0QmdtTm93KGtleTogc3RyaW5nLCBvcHRzOiBCZ21QbGF5T3B0aW9ucywgZ2VuOiBudW1iZXIpOiB2b2lkIHtcbiAgICBsb2FkaW5nQmdtS2V5ID0ga2V5O1xuICAgIHZvaWQgcmVzb2x2ZUJ1ZmZlcihrZXkpLnRoZW4oKGJ1ZmZlcikgPT4ge1xuICAgICAgaWYgKGdlbiA9PT0gYmdtR2VuZXJhdGlvbiAmJiBsb2FkaW5nQmdtS2V5ID09PSBrZXkpIHtcbiAgICAgICAgbG9hZGluZ0JnbUtleSA9IG51bGw7XG4gICAgICB9XG4gICAgICBpZiAoZGlzcG9zZWQgfHwgZ2VuICE9PSBiZ21HZW5lcmF0aW9uIHx8ICFidWZmZXIgfHwgIWN0eCB8fCAhYmdtR2Fpbikge1xuICAgICAgICByZXR1cm47XG4gICAgICB9XG4gICAgICBpZiAoY3R4LnN0YXRlID09PSAnc3VzcGVuZGVkJykge1xuICAgICAgICBwZW5kaW5nQmdtID0ge2tleSwgb3B0c307XG4gICAgICAgIHJldHVybjtcbiAgICAgIH1cbiAgICAgIGNvbnN0IHNvdXJjZSA9IGN0eC5jcmVhdGVCdWZmZXJTb3VyY2UoKTtcbiAgICAgIGNvbnN0IGdhaW4gPSBjdHguY3JlYXRlR2FpbigpO1xuICAgICAgY29uc3QgdGFyZ2V0Vm9sID0gY2xhbXAwMShvcHRzLnZvbHVtZSA/PyAxKTtcbiAgICAgIHNvdXJjZS5idWZmZXIgPSBidWZmZXI7XG4gICAgICBzb3VyY2UubG9vcCA9IG9wdHMubG9vcCA/PyB0cnVlO1xuICAgICAgc291cmNlLmNvbm5lY3QoZ2Fpbik7XG4gICAgICBnYWluLmNvbm5lY3QoYmdtR2Fpbik7XG4gICAgICBjb25zdCBmYWRlTXMgPSBNYXRoLm1heCgwLCBvcHRzLmZhZGVNcyA/PyAwKTtcbiAgICAgIGlmIChmYWRlTXMgPiAwICYmIGdhaW4uZ2Fpbi5saW5lYXJSYW1wVG9WYWx1ZUF0VGltZSkge1xuICAgICAgICBjb25zdCB0ID0gY3R4LmN1cnJlbnRUaW1lO1xuICAgICAgICBnYWluLmdhaW4uc2V0VmFsdWVBdFRpbWU/LigwLCB0KTtcbiAgICAgICAgZ2Fpbi5nYWluLmxpbmVhclJhbXBUb1ZhbHVlQXRUaW1lKHRhcmdldFZvbCwgdCArIGZhZGVNcyAvIDEwMDApO1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgZ2Fpbi5nYWluLnZhbHVlID0gdGFyZ2V0Vm9sO1xuICAgICAgfVxuICAgICAgc291cmNlLm9uZW5kZWQgPSAoKSA9PiB7XG4gICAgICAgIGlmIChjdXJyZW50QmdtPy5zb3VyY2UgPT09IHNvdXJjZSkge1xuICAgICAgICAgIGN1cnJlbnRCZ20gPSBudWxsO1xuICAgICAgICB9XG4gICAgICB9O1xuICAgICAgc291cmNlLnN0YXJ0KCk7XG4gICAgICBjdXJyZW50QmdtID0ge2tleSwgc291cmNlLCBnYWlufTtcbiAgICB9KTtcbiAgfVxuXG4gIGZ1bmN0aW9uIHBsYXlCZ20oa2V5T3JVcmw6IHN0cmluZywgb3B0czogQmdtUGxheU9wdGlvbnMgPSB7fSk6IHZvaWQge1xuICAgIGlmIChkaXNwb3NlZCkgcmV0dXJuO1xuICAgIGlmIChjdXJyZW50QmdtPy5rZXkgPT09IGtleU9yVXJsIHx8IGxvYWRpbmdCZ21LZXkgPT09IGtleU9yVXJsKSByZXR1cm47XG4gICAgc3RvcEJnbShvcHRzLmZhZGVNcyA/PyAwKTtcbiAgICBjb25zdCBnZW4gPSArK2JnbUdlbmVyYXRpb247XG4gICAgY29uc3QgYXVkaW9DdHggPSBlbnN1cmVDb250ZXh0KCk7XG4gICAgaWYgKCFhdWRpb0N0eCB8fCBhdWRpb0N0eC5zdGF0ZSA9PT0gJ3N1c3BlbmRlZCcpIHtcbiAgICAgIHBlbmRpbmdCZ20gPSB7a2V5OiBrZXlPclVybCwgb3B0c307XG4gICAgICByZXR1cm47XG4gICAgfVxuICAgIHN0YXJ0QmdtTm93KGtleU9yVXJsLCBvcHRzLCBnZW4pO1xuICB9XG5cbiAgYXN5bmMgZnVuY3Rpb24gdW5sb2NrKCk6IFByb21pc2U8dm9pZD4ge1xuICAgIGlmIChkaXNwb3NlZCkgcmV0dXJuO1xuICAgIGNvbnN0IGF1ZGlvQ3R4ID0gZW5zdXJlQ29udGV4dCgpO1xuICAgIGlmICghYXVkaW9DdHgpIHJldHVybjtcbiAgICBpZiAoYXVkaW9DdHguc3RhdGUgPT09ICdzdXNwZW5kZWQnKSB7XG4gICAgICB0cnkge1xuICAgICAgICBhd2FpdCBhdWRpb0N0eC5yZXN1bWUoKTtcbiAgICAgIH0gY2F0Y2gge1xuICAgICAgICByZXR1cm47XG4gICAgICB9XG4gICAgfVxuICAgIGlmIChhdWRpb0N0eC5zdGF0ZSA9PT0gJ3J1bm5pbmcnKSB7XG4gICAgICBhYm9ydC5hYm9ydCgpO1xuICAgICAgaWYgKHBlbmRpbmdCZ20gJiYgIWRpc3Bvc2VkKSB7XG4gICAgICAgIGNvbnN0IHtrZXksIG9wdHN9ID0gcGVuZGluZ0JnbTtcbiAgICAgICAgcGVuZGluZ0JnbSA9IG51bGw7XG4gICAgICAgIHN0YXJ0QmdtTm93KGtleSwgb3B0cywgYmdtR2VuZXJhdGlvbik7XG4gICAgICB9XG4gICAgfVxuICB9XG5cbiAgY29uc3QgYWJvcnQgPSBuZXcgQWJvcnRDb250cm9sbGVyKCk7XG4gIGNvbnN0IHdpbiA9IChnbG9iYWxUaGlzIGFzIHt3aW5kb3c/OiBXaW5kb3d9KS53aW5kb3c7XG4gIGlmICh3aW4/LmFkZEV2ZW50TGlzdGVuZXIpIHtcbiAgICBjb25zdCBvbkdlc3R1cmUgPSAoKSA9PiB7XG4gICAgICB2b2lkIHVubG9jaygpO1xuICAgIH07XG4gICAgd2luLmFkZEV2ZW50TGlzdGVuZXIoJ3BvaW50ZXJkb3duJywgb25HZXN0dXJlLCB7c2lnbmFsOiBhYm9ydC5zaWduYWx9KTtcbiAgICB3aW4uYWRkRXZlbnRMaXN0ZW5lcigna2V5ZG93bicsIG9uR2VzdHVyZSwge3NpZ25hbDogYWJvcnQuc2lnbmFsfSk7XG4gIH1cblxuICByZXR1cm4ge1xuICAgIGdldCBjb250ZXh0KCkge1xuICAgICAgcmV0dXJuIGN0eDtcbiAgICB9LFxuICAgIGdldCBiZ21HYWluKCkge1xuICAgICAgcmV0dXJuIGJnbUdhaW47XG4gICAgfSxcbiAgICBnZXQgc2Z4R2FpbigpIHtcbiAgICAgIHJldHVybiBzZnhHYWluO1xuICAgIH0sXG4gICAgdW5sb2NrLFxuICAgIGFzeW5jIGxvYWQodHJhY2tzKSB7XG4gICAgICBpZiAoZGlzcG9zZWQpIHJldHVybiB7bG9hZGVkOiBbXSwgZmFpbGVkOiBPYmplY3Qua2V5cyh0cmFja3MpfTtcbiAgICAgIGNvbnN0IGxvYWRlZDogc3RyaW5nW10gPSBbXTtcbiAgICAgIGNvbnN0IGZhaWxlZDogc3RyaW5nW10gPSBbXTtcbiAgICAgIGF3YWl0IFByb21pc2UuYWxsKFxuICAgICAgICBPYmplY3QuZW50cmllcyh0cmFja3MpLm1hcCgoW2tleSwgdXJsXSkgPT4ge1xuICAgICAgICAgIHJlZ2lzdGVyZWRLZXlzLmFkZChrZXkpO1xuICAgICAgICAgIGNvbnN0IHRhc2sgPSAoYXN5bmMgKCkgPT4ge1xuICAgICAgICAgICAgY29uc3QgYnl0ZXMgPSBhd2FpdCBmZXRjaEJ5dGVzKHVybCk7XG4gICAgICAgICAgICBpZiAoIWJ5dGVzIHx8IGRpc3Bvc2VkKSB7XG4gICAgICAgICAgICAgIGZhaWxlZC5wdXNoKGtleSk7XG4gICAgICAgICAgICAgIHJldHVybjtcbiAgICAgICAgICAgIH1cbiAgICAgICAgICAgIGlmIChjdHgpIHtcbiAgICAgICAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgICAgICBjb25zdCBidWYgPSBhd2FpdCBjdHguZGVjb2RlQXVkaW9EYXRhKGJ5dGVzLnNsaWNlKDApKTtcbiAgICAgICAgICAgICAgICBpZiAoZGlzcG9zZWQpIHtcbiAgICAgICAgICAgICAgICAgIGZhaWxlZC5wdXNoKGtleSk7XG4gICAgICAgICAgICAgICAgICByZXR1cm47XG4gICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgIGRlY29kZWQuc2V0KGtleSwgYnVmKTtcbiAgICAgICAgICAgICAgICBsb2FkZWQucHVzaChrZXkpO1xuICAgICAgICAgICAgICAgIHJldHVybjtcbiAgICAgICAgICAgICAgfSBjYXRjaCB7XG4gICAgICAgICAgICAgICAgZmFpbGVkLnB1c2goa2V5KTtcbiAgICAgICAgICAgICAgICByZXR1cm47XG4gICAgICAgICAgICAgIH1cbiAgICAgICAgICAgIH1cbiAgICAgICAgICAgIHJhd0J5dGVzLnNldChrZXksIGJ5dGVzKTtcbiAgICAgICAgICAgIGxvYWRlZC5wdXNoKGtleSk7XG4gICAgICAgICAgfSkoKTtcbiAgICAgICAgICBjb25zdCB0cmFja2VkID0gdGFzay5maW5hbGx5KCgpID0+IHtcbiAgICAgICAgICAgIGlmIChwZW5kaW5nTG9hZHMuZ2V0KGtleSkgPT09IHRyYWNrZWQpIHtcbiAgICAgICAgICAgICAgcGVuZGluZ0xvYWRzLmRlbGV0ZShrZXkpO1xuICAgICAgICAgICAgfVxuICAgICAgICAgIH0pO1xuICAgICAgICAgIHBlbmRpbmdMb2Fkcy5zZXQoa2V5LCB0cmFja2VkKTtcbiAgICAgICAgICByZXR1cm4gdHJhY2tlZDtcbiAgICAgICAgfSksXG4gICAgICApO1xuICAgICAgcmV0dXJuIHtsb2FkZWQsIGZhaWxlZH07XG4gICAgfSxcbiAgICBwbGF5QmdtLFxuICAgIHN0b3BCZ20sXG4gICAgcGxheVNmeChrZXlPclVybCwgb3B0cyA9IHt9KSB7XG4gICAgICBpZiAoZGlzcG9zZWQgfHwgbXV0ZWQpIHJldHVybjtcbiAgICAgIGNvbnN0IGF1ZGlvQ3R4ID0gZW5zdXJlQ29udGV4dCgpO1xuICAgICAgaWYgKCFhdWRpb0N0eCB8fCBhdWRpb0N0eC5zdGF0ZSA9PT0gJ3N1c3BlbmRlZCcgfHwgIXNmeEdhaW4pIHJldHVybjtcbiAgICAgIGNvbnN0IG1pbkdhcCA9IG9wdHMubWluR2FwTXMgPz8gZGVmYXVsdFNmeE1pbkdhcE1zO1xuICAgICAgY29uc3QgdCA9IG5vdygpO1xuICAgICAgY29uc3QgcHJldiA9IGxhc3RTZnhBdC5nZXQoa2V5T3JVcmwpO1xuICAgICAgaWYgKG1pbkdhcCA+IDAgJiYgcHJldiAhPT0gdW5kZWZpbmVkICYmIHQgLSBwcmV2IDwgbWluR2FwKSByZXR1cm47XG4gICAgICBsYXN0U2Z4QXQuc2V0KGtleU9yVXJsLCB0KTtcblxuICAgICAgdm9pZCByZXNvbHZlQnVmZmVyKGtleU9yVXJsKS50aGVuKChidWZmZXIpID0+IHtcbiAgICAgICAgaWYgKGRpc3Bvc2VkIHx8IG11dGVkIHx8ICFidWZmZXIgfHwgIWN0eCB8fCAhc2Z4R2FpbikgcmV0dXJuO1xuICAgICAgICBjb25zdCBzb3VyY2UgPSBjdHguY3JlYXRlQnVmZmVyU291cmNlKCk7XG4gICAgICAgIGNvbnN0IGdhaW4gPSBjdHguY3JlYXRlR2FpbigpO1xuICAgICAgICBzb3VyY2UuYnVmZmVyID0gYnVmZmVyO1xuICAgICAgICBjb25zdCBiYXNlUmF0ZSA9IG9wdHMucmF0ZSA/PyAxO1xuICAgICAgICBjb25zdCBqaXR0ZXIgPSBvcHRzLmppdHRlciA/PyAwO1xuICAgICAgICBpZiAoc291cmNlLnBsYXliYWNrUmF0ZSkge1xuICAgICAgICAgIHNvdXJjZS5wbGF5YmFja1JhdGUudmFsdWUgPVxuICAgICAgICAgICAgaml0dGVyID4gMFxuICAgICAgICAgICAgICA/IE1hdGgubWF4KDAuMjUsIGJhc2VSYXRlICsgKE1hdGgucmFuZG9tKCkgKiAyIC0gMSkgKiBqaXR0ZXIpXG4gICAgICAgICAgICAgIDogYmFzZVJhdGU7XG4gICAgICAgIH1cbiAgICAgICAgZ2Fpbi5nYWluLnZhbHVlID0gY2xhbXAwMShvcHRzLnZvbHVtZSA/PyAxKTtcbiAgICAgICAgc291cmNlLmNvbm5lY3QoZ2Fpbik7XG4gICAgICAgIGdhaW4uY29ubmVjdChzZnhHYWluKTtcbiAgICAgICAgc291cmNlLnN0YXJ0KCk7XG4gICAgICB9KTtcbiAgICB9LFxuICAgIHNldE11dGVkKG5leHQpIHtcbiAgICAgIG11dGVFeHBsaWNpdGx5U2V0ID0gdHJ1ZTtcbiAgICAgIG11dGVkID0gQm9vbGVhbihuZXh0KTtcbiAgICAgIHN5bmNHYWlucygpO1xuICAgICAgaWYgKG11dGVTdG9yYWdlS2V5KSB3cml0ZVNhdmVkTXV0ZShtdXRlU3RvcmFnZUtleSwgbXV0ZWQpO1xuICAgIH0sXG4gICAgdG9nZ2xlTXV0ZSgpIHtcbiAgICAgIG11dGVFeHBsaWNpdGx5U2V0ID0gdHJ1ZTtcbiAgICAgIG11dGVkID0gIW11dGVkO1xuICAgICAgc3luY0dhaW5zKCk7XG4gICAgICBpZiAobXV0ZVN0b3JhZ2VLZXkpIHdyaXRlU2F2ZWRNdXRlKG11dGVTdG9yYWdlS2V5LCBtdXRlZCk7XG4gICAgICByZXR1cm4gbXV0ZWQ7XG4gICAgfSxcbiAgICBpc011dGVkOiAoKSA9PiBtdXRlZCxcbiAgICBzZXRCZ21Wb2x1bWUodm9sdW1lKSB7XG4gICAgICBiZ21Wb2x1bWUgPSBjbGFtcDAxKHZvbHVtZSk7XG4gICAgICBzeW5jR2FpbnMoKTtcbiAgICB9LFxuICAgIHNldFNmeFZvbHVtZSh2b2x1bWUpIHtcbiAgICAgIHNmeFZvbHVtZSA9IGNsYW1wMDEodm9sdW1lKTtcbiAgICAgIHN5bmNHYWlucygpO1xuICAgIH0sXG4gICAgZGlzcG9zZSgpIHtcbiAgICAgIGRpc3Bvc2VkID0gdHJ1ZTtcbiAgICAgIHN0b3BCZ20oKTtcbiAgICAgIGFib3J0LmFib3J0KCk7XG4gICAgICBjb25zdCB0b0Nsb3NlID0gY3R4O1xuICAgICAgY3R4ID0gbnVsbDtcbiAgICAgIG1hc3RlckdhaW4gPSBudWxsO1xuICAgICAgYmdtR2FpbiA9IG51bGw7XG4gICAgICBzZnhHYWluID0gbnVsbDtcbiAgICAgIHZvaWQgdG9DbG9zZT8uY2xvc2U/LigpLmNhdGNoKCgpID0+IHt9KTtcbiAgICB9LFxuICB9O1xufVxuIiwgImltcG9ydCB0eXBlIHsgQ2VsbCwgTGVnYWxNb3ZlLCBQbGF5ZXJDb2xvciwgUG9zIH0gZnJvbSAnLi90eXBlcyc7XG5cbmV4cG9ydCBjb25zdCBCT0FSRF9TSVpFID0gODtcblxuY29uc3QgRElSUzogUmVhZG9ubHlBcnJheTxbbnVtYmVyLCBudW1iZXJdPiA9IFtcbiAgWy0xLCAtMV0sIFstMSwgMF0sIFstMSwgMV0sXG4gIFswLCAtMV0sICAgICAgICAgICBbMCwgMV0sXG4gIFsxLCAtMV0sICBbMSwgMF0sICBbMSwgMV0sXG5dO1xuXG5leHBvcnQgY29uc3QgQ09MX0xBQkVMUyA9IFsnQScsICdCJywgJ0MnLCAnRCcsICdFJywgJ0YnLCAnRycsICdIJ10gYXMgY29uc3Q7XG5cbmV4cG9ydCBmdW5jdGlvbiBvcHBvbmVudE9mKGNvbG9yOiBQbGF5ZXJDb2xvcik6IFBsYXllckNvbG9yIHtcbiAgcmV0dXJuIGNvbG9yID09PSAxID8gMiA6IDE7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVJbml0aWFsQm9hcmQoKTogQ2VsbFtdW10ge1xuICBjb25zdCBib2FyZDogQ2VsbFtdW10gPSBBcnJheS5mcm9tKHsgbGVuZ3RoOiBCT0FSRF9TSVpFIH0sICgpID0+XG4gICAgQXJyYXk8Q2VsbD4oQk9BUkRfU0laRSkuZmlsbCgwKVxuICApO1xuICBib2FyZFszXVszXSA9IDI7IC8vIFdoaXRlXG4gIGJvYXJkWzNdWzRdID0gMTsgLy8gQmxhY2tcbiAgYm9hcmRbNF1bM10gPSAxOyAvLyBCbGFja1xuICBib2FyZFs0XVs0XSA9IDI7IC8vIFdoaXRlXG4gIHJldHVybiBib2FyZDtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGNsb25lQm9hcmQoYm9hcmQ6IENlbGxbXVtdKTogQ2VsbFtdW10ge1xuICByZXR1cm4gYm9hcmQubWFwKChyb3cpID0+IHJvdy5zbGljZSgpKTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGdldEZsaXBzKGJvYXJkOiBDZWxsW11bXSwgcm93OiBudW1iZXIsIGNvbDogbnVtYmVyLCBjb2xvcjogUGxheWVyQ29sb3IpOiBQb3NbXSB7XG4gIGlmIChyb3cgPCAwIHx8IHJvdyA+PSBCT0FSRF9TSVpFIHx8IGNvbCA8IDAgfHwgY29sID49IEJPQVJEX1NJWkUpIHJldHVybiBbXTtcbiAgaWYgKGJvYXJkW3Jvd11bY29sXSAhPT0gMCkgcmV0dXJuIFtdO1xuXG4gIGNvbnN0IG9wcCA9IG9wcG9uZW50T2YoY29sb3IpO1xuICBjb25zdCBhbGxGbGlwczogUG9zW10gPSBbXTtcblxuICBmb3IgKGNvbnN0IFtkciwgZGNdIG9mIERJUlMpIHtcbiAgICBsZXQgciA9IHJvdyArIGRyO1xuICAgIGxldCBjID0gY29sICsgZGM7XG4gICAgY29uc3QgbGluZTogUG9zW10gPSBbXTtcblxuICAgIHdoaWxlIChyID49IDAgJiYgciA8IEJPQVJEX1NJWkUgJiYgYyA+PSAwICYmIGMgPCBCT0FSRF9TSVpFICYmIGJvYXJkW3JdW2NdID09PSBvcHApIHtcbiAgICAgIGxpbmUucHVzaCh7IHJvdzogciwgY29sOiBjIH0pO1xuICAgICAgciArPSBkcjtcbiAgICAgIGMgKz0gZGM7XG4gICAgfVxuXG4gICAgaWYgKGxpbmUubGVuZ3RoID4gMCAmJiByID49IDAgJiYgciA8IEJPQVJEX1NJWkUgJiYgYyA+PSAwICYmIGMgPCBCT0FSRF9TSVpFICYmIGJvYXJkW3JdW2NdID09PSBjb2xvcikge1xuICAgICAgZm9yIChjb25zdCBwIG9mIGxpbmUpIHtcbiAgICAgICAgYWxsRmxpcHMucHVzaChwKTtcbiAgICAgIH1cbiAgICB9XG4gIH1cblxuICByZXR1cm4gYWxsRmxpcHM7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBnZXRMZWdhbE1vdmVzKGJvYXJkOiBDZWxsW11bXSwgY29sb3I6IFBsYXllckNvbG9yKTogTGVnYWxNb3ZlW10ge1xuICBjb25zdCBtb3ZlczogTGVnYWxNb3ZlW10gPSBbXTtcbiAgZm9yIChsZXQgciA9IDA7IHIgPCBCT0FSRF9TSVpFOyByKyspIHtcbiAgICBmb3IgKGxldCBjID0gMDsgYyA8IEJPQVJEX1NJWkU7IGMrKykge1xuICAgICAgaWYgKGJvYXJkW3JdW2NdICE9PSAwKSBjb250aW51ZTtcbiAgICAgIGNvbnN0IGZsaXBzID0gZ2V0RmxpcHMoYm9hcmQsIHIsIGMsIGNvbG9yKTtcbiAgICAgIGlmIChmbGlwcy5sZW5ndGggPiAwKSB7XG4gICAgICAgIG1vdmVzLnB1c2goeyByb3c6IHIsIGNvbDogYywgZmxpcHMgfSk7XG4gICAgICB9XG4gICAgfVxuICB9XG4gIHJldHVybiBtb3Zlcztcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGFwcGx5TW92ZShcbiAgYm9hcmQ6IENlbGxbXVtdLFxuICByb3c6IG51bWJlcixcbiAgY29sOiBudW1iZXIsXG4gIGNvbG9yOiBQbGF5ZXJDb2xvclxuKTogeyBuZXh0Qm9hcmQ6IENlbGxbXVtdOyBmbGlwczogUG9zW10gfSB8IG51bGwge1xuICBjb25zdCBmbGlwcyA9IGdldEZsaXBzKGJvYXJkLCByb3csIGNvbCwgY29sb3IpO1xuICBpZiAoZmxpcHMubGVuZ3RoID09PSAwKSByZXR1cm4gbnVsbDtcblxuICBjb25zdCBuZXh0Qm9hcmQgPSBjbG9uZUJvYXJkKGJvYXJkKTtcbiAgbmV4dEJvYXJkW3Jvd11bY29sXSA9IGNvbG9yO1xuICBmb3IgKGNvbnN0IHAgb2YgZmxpcHMpIHtcbiAgICBuZXh0Qm9hcmRbcC5yb3ddW3AuY29sXSA9IGNvbG9yO1xuICB9XG4gIHJldHVybiB7IG5leHRCb2FyZCwgZmxpcHMgfTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGNvdW50RGlzY3MoYm9hcmQ6IENlbGxbXVtdKTogeyBibGFjazogbnVtYmVyOyB3aGl0ZTogbnVtYmVyOyBlbXB0eTogbnVtYmVyIH0ge1xuICBsZXQgYmxhY2sgPSAwO1xuICBsZXQgd2hpdGUgPSAwO1xuICBsZXQgZW1wdHkgPSAwO1xuICBmb3IgKGxldCByID0gMDsgciA8IEJPQVJEX1NJWkU7IHIrKykge1xuICAgIGZvciAobGV0IGMgPSAwOyBjIDwgQk9BUkRfU0laRTsgYysrKSB7XG4gICAgICBjb25zdCB2ID0gYm9hcmRbcl1bY107XG4gICAgICBpZiAodiA9PT0gMSkgYmxhY2srKztcbiAgICAgIGVsc2UgaWYgKHYgPT09IDIpIHdoaXRlKys7XG4gICAgICBlbHNlIGVtcHR5Kys7XG4gICAgfVxuICB9XG4gIHJldHVybiB7IGJsYWNrLCB3aGl0ZSwgZW1wdHkgfTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGlzR2FtZU92ZXIoYm9hcmQ6IENlbGxbXVtdKTogYm9vbGVhbiB7XG4gIHJldHVybiBnZXRMZWdhbE1vdmVzKGJvYXJkLCAxKS5sZW5ndGggPT09IDAgJiYgZ2V0TGVnYWxNb3Zlcyhib2FyZCwgMikubGVuZ3RoID09PSAwO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gY29vcmRUb0xhYmVsKHJvdzogbnVtYmVyLCBjb2w6IG51bWJlcik6IHN0cmluZyB7XG4gIHJldHVybiBgJHtDT0xfTEFCRUxTW2NvbF19JHtyb3cgKyAxfWA7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBpc0Nvcm5lcihyb3c6IG51bWJlciwgY29sOiBudW1iZXIpOiBib29sZWFuIHtcbiAgcmV0dXJuIChyb3cgPT09IDAgfHwgcm93ID09PSA3KSAmJiAoY29sID09PSAwIHx8IGNvbCA9PT0gNyk7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBpc1hTcXVhcmUocm93OiBudW1iZXIsIGNvbDogbnVtYmVyKTogYm9vbGVhbiB7XG4gIHJldHVybiAocm93ID09PSAxIHx8IHJvdyA9PT0gNikgJiYgKGNvbCA9PT0gMSB8fCBjb2wgPT09IDYpO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gaXNDU3F1YXJlKHJvdzogbnVtYmVyLCBjb2w6IG51bWJlcik6IGJvb2xlYW4ge1xuICByZXR1cm4gKFxuICAgICgocm93ID09PSAwIHx8IHJvdyA9PT0gNykgJiYgKGNvbCA9PT0gMSB8fCBjb2wgPT09IDYpKSB8fFxuICAgICgoY29sID09PSAwIHx8IGNvbCA9PT0gNykgJiYgKHJvdyA9PT0gMSB8fCByb3cgPT09IDYpKVxuICApO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gYWRqYWNlbnRDb3JuZXJGb3Iocm93OiBudW1iZXIsIGNvbDogbnVtYmVyKTogUG9zIHwgbnVsbCB7XG4gIGlmIChyb3cgPD0gMSAmJiBjb2wgPD0gMSAmJiAhKHJvdyA9PT0gMCAmJiBjb2wgPT09IDApKSByZXR1cm4geyByb3c6IDAsIGNvbDogMCB9O1xuICBpZiAocm93IDw9IDEgJiYgY29sID49IDYgJiYgIShyb3cgPT09IDAgJiYgY29sID09PSA3KSkgcmV0dXJuIHsgcm93OiAwLCBjb2w6IDcgfTtcbiAgaWYgKHJvdyA+PSA2ICYmIGNvbCA8PSAxICYmICEocm93ID09PSA3ICYmIGNvbCA9PT0gMCkpIHJldHVybiB7IHJvdzogNywgY29sOiAwIH07XG4gIGlmIChyb3cgPj0gNiAmJiBjb2wgPj0gNiAmJiAhKHJvdyA9PT0gNyAmJiBjb2wgPT09IDcpKSByZXR1cm4geyByb3c6IDcsIGNvbDogNyB9O1xuICByZXR1cm4gbnVsbDtcbn1cbiIsICJpbXBvcnQgdHlwZSB7XG4gIEFkdmljZVN1bW1hcnksXG4gIENlbGwsXG4gIERpZmZpY3VsdHksXG4gIEVuZGdhbWVJbmZvLFxuICBMZWdhbE1vdmUsXG4gIE1vdmVFdmFsdWF0aW9uLFxuICBNb3ZlTWFya2VyVHlwZSxcbiAgUGxheWVyQ29sb3IsXG59IGZyb20gJy4vdHlwZXMnO1xuaW1wb3J0IHtcbiAgYWRqYWNlbnRDb3JuZXJGb3IsXG4gIGFwcGx5TW92ZSxcbiAgQk9BUkRfU0laRSxcbiAgY29vcmRUb0xhYmVsLFxuICBjb3VudERpc2NzLFxuICBnZXRMZWdhbE1vdmVzLFxuICBpc0Nvcm5lcixcbiAgaXNDU3F1YXJlLFxuICBpc0dhbWVPdmVyLFxuICBpc1hTcXVhcmUsXG4gIG9wcG9uZW50T2YsXG59IGZyb20gJy4vcmV2ZXJzaSc7XG5cbi8vIFN0YXRpYyBwb3NpdGlvbmFsIHdlaWdodHMgKGFkanVzdGVkIGR5bmFtaWNhbGx5IHdoZW4gY29ybmVycyBhcmUgdGFrZW4pXG5jb25zdCBCQVNFX1dFSUdIVFM6IFJlYWRvbmx5QXJyYXk8UmVhZG9ubHlBcnJheTxudW1iZXI+PiA9IFtcbiAgWzEyMCwgLTI0LCAgMjAsICAgNiwgICA2LCAgMjAsIC0yNCwgMTIwXSxcbiAgWy0yNCwgLTQ1LCAgLTYsICAtNCwgIC00LCAgLTYsIC00NSwgLTI0XSxcbiAgWyAyMCwgIC02LCAgMTQsICAgNCwgICA0LCAgMTQsICAtNiwgIDIwXSxcbiAgWyAgNiwgIC00LCAgIDQsICAgMiwgICAyLCAgIDQsICAtNCwgICA2XSxcbiAgWyAgNiwgIC00LCAgIDQsICAgMiwgICAyLCAgIDQsICAtNCwgICA2XSxcbiAgWyAyMCwgIC02LCAgMTQsICAgNCwgICA0LCAgMTQsICAtNiwgIDIwXSxcbiAgWy0yNCwgLTQ1LCAgLTYsICAtNCwgIC00LCAgLTYsIC00NSwgLTI0XSxcbiAgWzEyMCwgLTI0LCAgMjAsICAgNiwgICA2LCAgMjAsIC0yNCwgMTIwXSxcbl07XG5cbmNvbnN0IENPUk5FUlM6IFJlYWRvbmx5QXJyYXk8W251bWJlciwgbnVtYmVyXT4gPSBbXG4gIFswLCAwXSwgWzAsIDddLCBbNywgMF0sIFs3LCA3XSxcbl07XG5cbmNvbnN0IE5FSUdIQk9SUzogUmVhZG9ubHlBcnJheTxbbnVtYmVyLCBudW1iZXJdPiA9IFtcbiAgWy0xLCAtMV0sIFstMSwgMF0sIFstMSwgMV0sXG4gIFswLCAtMV0sICAgICAgICAgICBbMCwgMV0sXG4gIFsxLCAtMV0sICBbMSwgMF0sICBbMSwgMV0sXG5dO1xuXG5mdW5jdGlvbiBldmFsdWF0ZUJvYXJkKGJvYXJkOiBDZWxsW11bXSwgcGVyc3BlY3RpdmU6IFBsYXllckNvbG9yKTogbnVtYmVyIHtcbiAgY29uc3Qgb3BwID0gb3Bwb25lbnRPZihwZXJzcGVjdGl2ZSk7XG4gIGNvbnN0IHsgYmxhY2ssIHdoaXRlLCBlbXB0eSB9ID0gY291bnREaXNjcyhib2FyZCk7XG4gIGNvbnN0IG15RGlzY3MgPSBwZXJzcGVjdGl2ZSA9PT0gMSA/IGJsYWNrIDogd2hpdGU7XG4gIGNvbnN0IG9wcERpc2NzID0gcGVyc3BlY3RpdmUgPT09IDEgPyB3aGl0ZSA6IGJsYWNrO1xuXG4gIGlmIChteURpc2NzID09PSAwKSByZXR1cm4gLTEwMDAwO1xuICBpZiAob3BwRGlzY3MgPT09IDApIHJldHVybiAxMDAwMDtcblxuICBpZiAoZW1wdHkgPT09IDApIHtcbiAgICByZXR1cm4gKG15RGlzY3MgLSBvcHBEaXNjcykgKiAyMDA7XG4gIH1cblxuICBsZXQgcG9zaXRpb25hbCA9IDA7XG4gIGxldCBteUZyb250aWVyID0gMDtcbiAgbGV0IG9wcEZyb250aWVyID0gMDtcblxuICBmb3IgKGxldCByID0gMDsgciA8IEJPQVJEX1NJWkU7IHIrKykge1xuICAgIGZvciAobGV0IGMgPSAwOyBjIDwgQk9BUkRfU0laRTsgYysrKSB7XG4gICAgICBjb25zdCBjZWxsID0gYm9hcmRbcl1bY107XG4gICAgICBpZiAoY2VsbCA9PT0gMCkgY29udGludWU7XG5cbiAgICAgIGxldCB3ID0gQkFTRV9XRUlHSFRTW3JdW2NdO1xuICAgICAgLy8gSWYgYWRqYWNlbnQgY29ybmVyIGlzIG9jY3VwaWVkLCBDLXNxdWFyZSAvIFgtc3F1YXJlIHBlbmFsdHkgZmxpcHNcbiAgICAgIGNvbnN0IGFkakNvcm5lciA9IGFkamFjZW50Q29ybmVyRm9yKHIsIGMpO1xuICAgICAgaWYgKGFkakNvcm5lcikge1xuICAgICAgICBjb25zdCBjb3JuZXJWYWwgPSBib2FyZFthZGpDb3JuZXIucm93XVthZGpDb3JuZXIuY29sXTtcbiAgICAgICAgaWYgKGNvcm5lclZhbCA9PT0gY2VsbCkge1xuICAgICAgICAgIHcgPSBpc1hTcXVhcmUociwgYykgPyAxOCA6IDI2O1xuICAgICAgICB9IGVsc2UgaWYgKGNvcm5lclZhbCAhPT0gMCkge1xuICAgICAgICAgIHcgPSAyO1xuICAgICAgICB9XG4gICAgICB9XG5cbiAgICAgIGlmIChjZWxsID09PSBwZXJzcGVjdGl2ZSkgcG9zaXRpb25hbCArPSB3O1xuICAgICAgZWxzZSBwb3NpdGlvbmFsIC09IHc7XG5cbiAgICAgIC8vIEZyb250aWVyIGRpc2MgY2hlY2sgKGFkamFjZW50IHRvIGFuIGVtcHR5IHNxdWFyZSlcbiAgICAgIGxldCBpc0Zyb250aWVyID0gZmFsc2U7XG4gICAgICBmb3IgKGNvbnN0IFtkciwgZGNdIG9mIE5FSUdIQk9SUykge1xuICAgICAgICBjb25zdCBuciA9IHIgKyBkcjtcbiAgICAgICAgY29uc3QgbmMgPSBjICsgZGM7XG4gICAgICAgIGlmIChuciA+PSAwICYmIG5yIDwgQk9BUkRfU0laRSAmJiBuYyA+PSAwICYmIG5jIDwgQk9BUkRfU0laRSAmJiBib2FyZFtucl1bbmNdID09PSAwKSB7XG4gICAgICAgICAgaXNGcm9udGllciA9IHRydWU7XG4gICAgICAgICAgYnJlYWs7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIGlmIChpc0Zyb250aWVyKSB7XG4gICAgICAgIGlmIChjZWxsID09PSBwZXJzcGVjdGl2ZSkgbXlGcm9udGllcisrO1xuICAgICAgICBlbHNlIG9wcEZyb250aWVyKys7XG4gICAgICB9XG4gICAgfVxuICB9XG5cbiAgLy8gRWRnZSBzdGFiaWxpdHkgYW5jaG9yZWQgdG8gb3duZWQgY29ybmVyc1xuICBsZXQgc3RhYmlsaXR5ID0gMDtcbiAgZm9yIChjb25zdCBbY3IsIGNjXSBvZiBDT1JORVJTKSB7XG4gICAgY29uc3Qgb3duZXIgPSBib2FyZFtjcl1bY2NdO1xuICAgIGlmIChvd25lciA9PT0gMCkgY29udGludWU7XG4gICAgY29uc3Qgc2lnbiA9IG93bmVyID09PSBwZXJzcGVjdGl2ZSA/IDEgOiAtMTtcbiAgICBjb25zdCBkciA9IGNyID09PSAwID8gMSA6IC0xO1xuICAgIGNvbnN0IGRjID0gY2MgPT09IDAgPyAxIDogLTE7XG4gICAgbGV0IHIgPSBjciArIGRyO1xuICAgIHdoaWxlIChyID49IDAgJiYgciA8IEJPQVJEX1NJWkUgJiYgYm9hcmRbcl1bY2NdID09PSBvd25lcikge1xuICAgICAgc3RhYmlsaXR5ICs9IHNpZ24gKiAxNjtcbiAgICAgIHIgKz0gZHI7XG4gICAgfVxuICAgIGxldCBjID0gY2MgKyBkYztcbiAgICB3aGlsZSAoYyA+PSAwICYmIGMgPCBCT0FSRF9TSVpFICYmIGJvYXJkW2NyXVtjXSA9PT0gb3duZXIpIHtcbiAgICAgIHN0YWJpbGl0eSArPSBzaWduICogMTY7XG4gICAgICBjICs9IGRjO1xuICAgIH1cbiAgfVxuXG4gIGNvbnN0IG15TW92ZXMgPSBnZXRMZWdhbE1vdmVzKGJvYXJkLCBwZXJzcGVjdGl2ZSkubGVuZ3RoO1xuICBjb25zdCBvcHBNb3ZlcyA9IGdldExlZ2FsTW92ZXMoYm9hcmQsIG9wcCkubGVuZ3RoO1xuICBpZiAobXlNb3ZlcyA9PT0gMCAmJiBvcHBNb3ZlcyA9PT0gMCkge1xuICAgIHJldHVybiAobXlEaXNjcyAtIG9wcERpc2NzKSAqIDIwMDtcbiAgfVxuXG4gIGNvbnN0IG1vYmlsaXR5ID0gKG15TW92ZXMgLSBvcHBNb3ZlcykgKiAoZW1wdHkgPiAyMCA/IDE0IDogOSk7XG4gIGNvbnN0IGZyb250aWVyU2NvcmUgPSAob3BwRnJvbnRpZXIgLSBteUZyb250aWVyKSAqIChlbXB0eSA+IDE4ID8gNyA6IDMpO1xuICBjb25zdCBkaXNjRGlmZldlaWdodCA9IGVtcHR5ID4gMzYgPyAtMS41IDogZW1wdHkgPiAxNiA/IDEuNSA6IDg7XG4gIGNvbnN0IGRpc2NTY29yZSA9IChteURpc2NzIC0gb3BwRGlzY3MpICogZGlzY0RpZmZXZWlnaHQ7XG5cbiAgcmV0dXJuIHBvc2l0aW9uYWwgKyBzdGFiaWxpdHkgKyBtb2JpbGl0eSArIGZyb250aWVyU2NvcmUgKyBkaXNjU2NvcmU7XG59XG5cbmZ1bmN0aW9uIG9yZGVyTW92ZXMobW92ZXM6IExlZ2FsTW92ZVtdLCBib2FyZDogQ2VsbFtdW10pOiBMZWdhbE1vdmVbXSB7XG4gIHJldHVybiBtb3Zlcy5zbGljZSgpLnNvcnQoKGEsIGIpID0+IHtcbiAgICBjb25zdCB3YSA9IEJBU0VfV0VJR0hUU1thLnJvd11bYS5jb2xdICsgKGlzQ29ybmVyKGEucm93LCBhLmNvbCkgPyAyMDAgOiAwKTtcbiAgICBjb25zdCB3YiA9IEJBU0VfV0VJR0hUU1tiLnJvd11bYi5jb2xdICsgKGlzQ29ybmVyKGIucm93LCBiLmNvbCkgPyAyMDAgOiAwKTtcbiAgICAvLyBBdm9pZCBnaXZpbmcgYXdheSBlbXB0eSBjb3JuZXJzIGluIG9yZGVyaW5nXG4gICAgY29uc3QgYWRqQSA9IGFkamFjZW50Q29ybmVyRm9yKGEucm93LCBhLmNvbCk7XG4gICAgY29uc3QgYWRqQiA9IGFkamFjZW50Q29ybmVyRm9yKGIucm93LCBiLmNvbCk7XG4gICAgY29uc3QgcGVuQSA9IGFkakEgJiYgYm9hcmRbYWRqQS5yb3ddW2FkakEuY29sXSA9PT0gMCA/IC01MCA6IDA7XG4gICAgY29uc3QgcGVuQiA9IGFkakIgJiYgYm9hcmRbYWRqQi5yb3ddW2FkakIuY29sXSA9PT0gMCA/IC01MCA6IDA7XG4gICAgcmV0dXJuICh3YiArIHBlbkIpIC0gKHdhICsgcGVuQSk7XG4gIH0pO1xufVxuXG5mdW5jdGlvbiBhbHBoYWJldGEoXG4gIGJvYXJkOiBDZWxsW11bXSxcbiAgZGVwdGg6IG51bWJlcixcbiAgYWxwaGE6IG51bWJlcixcbiAgYmV0YTogbnVtYmVyLFxuICBjdXJyZW50VHVybjogUGxheWVyQ29sb3IsXG4gIHBlcnNwZWN0aXZlOiBQbGF5ZXJDb2xvclxuKTogbnVtYmVyIHtcbiAgaWYgKGRlcHRoIDw9IDApIHtcbiAgICByZXR1cm4gZXZhbHVhdGVCb2FyZChib2FyZCwgcGVyc3BlY3RpdmUpO1xuICB9XG5cbiAgY29uc3QgbW92ZXMgPSBnZXRMZWdhbE1vdmVzKGJvYXJkLCBjdXJyZW50VHVybik7XG4gIGNvbnN0IG9wcCA9IG9wcG9uZW50T2YoY3VycmVudFR1cm4pO1xuXG4gIGlmIChtb3Zlcy5sZW5ndGggPT09IDApIHtcbiAgICBjb25zdCBvcHBNb3ZlcyA9IGdldExlZ2FsTW92ZXMoYm9hcmQsIG9wcCk7XG4gICAgaWYgKG9wcE1vdmVzLmxlbmd0aCA9PT0gMCkge1xuICAgICAgY29uc3QgeyBibGFjaywgd2hpdGUgfSA9IGNvdW50RGlzY3MoYm9hcmQpO1xuICAgICAgY29uc3QgZGlmZiA9IHBlcnNwZWN0aXZlID09PSAxID8gYmxhY2sgLSB3aGl0ZSA6IHdoaXRlIC0gYmxhY2s7XG4gICAgICByZXR1cm4gZGlmZiAqIDIwMDtcbiAgICB9XG4gICAgcmV0dXJuIGFscGhhYmV0YShib2FyZCwgZGVwdGggLSAxLCBhbHBoYSwgYmV0YSwgb3BwLCBwZXJzcGVjdGl2ZSk7XG4gIH1cblxuICBjb25zdCBvcmRlcmVkID0gb3JkZXJNb3Zlcyhtb3ZlcywgYm9hcmQpO1xuICBjb25zdCBtYXhpbWl6aW5nID0gY3VycmVudFR1cm4gPT09IHBlcnNwZWN0aXZlO1xuXG4gIGlmIChtYXhpbWl6aW5nKSB7XG4gICAgbGV0IGJlc3QgPSAtSW5maW5pdHk7XG4gICAgZm9yIChjb25zdCBtIG9mIG9yZGVyZWQpIHtcbiAgICAgIGNvbnN0IHJlcyA9IGFwcGx5TW92ZShib2FyZCwgbS5yb3csIG0uY29sLCBjdXJyZW50VHVybikhO1xuICAgICAgY29uc3QgdmFsID0gYWxwaGFiZXRhKHJlcy5uZXh0Qm9hcmQsIGRlcHRoIC0gMSwgYWxwaGEsIGJldGEsIG9wcCwgcGVyc3BlY3RpdmUpO1xuICAgICAgaWYgKHZhbCA+IGJlc3QpIGJlc3QgPSB2YWw7XG4gICAgICBpZiAoYmVzdCA+IGFscGhhKSBhbHBoYSA9IGJlc3Q7XG4gICAgICBpZiAoYmV0YSA8PSBhbHBoYSkgYnJlYWs7XG4gICAgfVxuICAgIHJldHVybiBiZXN0O1xuICB9IGVsc2Uge1xuICAgIGxldCBiZXN0ID0gSW5maW5pdHk7XG4gICAgZm9yIChjb25zdCBtIG9mIG9yZGVyZWQpIHtcbiAgICAgIGNvbnN0IHJlcyA9IGFwcGx5TW92ZShib2FyZCwgbS5yb3csIG0uY29sLCBjdXJyZW50VHVybikhO1xuICAgICAgY29uc3QgdmFsID0gYWxwaGFiZXRhKHJlcy5uZXh0Qm9hcmQsIGRlcHRoIC0gMSwgYWxwaGEsIGJldGEsIG9wcCwgcGVyc3BlY3RpdmUpO1xuICAgICAgaWYgKHZhbCA8IGJlc3QpIGJlc3QgPSB2YWw7XG4gICAgICBpZiAoYmVzdCA8IGJldGEpIGJldGEgPSBiZXN0O1xuICAgICAgaWYgKGJldGEgPD0gYWxwaGEpIGJyZWFrO1xuICAgIH1cbiAgICByZXR1cm4gYmVzdDtcbiAgfVxufVxuXG5pbnRlcmZhY2UgRXhhY3RSZXN1bHQge1xuICBkaWZmOiBudW1iZXI7XG4gIHBsaWVzOiBudW1iZXI7XG59XG5cbmZ1bmN0aW9uIGV4YWN0RW5kZ2FtZVNlYXJjaChcbiAgYm9hcmQ6IENlbGxbXVtdLFxuICBhbHBoYTogbnVtYmVyLFxuICBiZXRhOiBudW1iZXIsXG4gIGN1cnJlbnRUdXJuOiBQbGF5ZXJDb2xvcixcbiAgcGVyc3BlY3RpdmU6IFBsYXllckNvbG9yLFxuICBub2RlQnVkZ2V0OiB7IHJlbWFpbmluZzogbnVtYmVyIH1cbik6IEV4YWN0UmVzdWx0IHtcbiAgbm9kZUJ1ZGdldC5yZW1haW5pbmctLTtcbiAgY29uc3QgbW92ZXMgPSBnZXRMZWdhbE1vdmVzKGJvYXJkLCBjdXJyZW50VHVybik7XG4gIGNvbnN0IG9wcCA9IG9wcG9uZW50T2YoY3VycmVudFR1cm4pO1xuXG4gIGlmIChtb3Zlcy5sZW5ndGggPT09IDApIHtcbiAgICBjb25zdCBvcHBNb3ZlcyA9IGdldExlZ2FsTW92ZXMoYm9hcmQsIG9wcCk7XG4gICAgaWYgKG9wcE1vdmVzLmxlbmd0aCA9PT0gMCkge1xuICAgICAgY29uc3QgeyBibGFjaywgd2hpdGUgfSA9IGNvdW50RGlzY3MoYm9hcmQpO1xuICAgICAgY29uc3QgZGlmZiA9IHBlcnNwZWN0aXZlID09PSAxID8gYmxhY2sgLSB3aGl0ZSA6IHdoaXRlIC0gYmxhY2s7XG4gICAgICByZXR1cm4geyBkaWZmLCBwbGllczogMCB9O1xuICAgIH1cbiAgICByZXR1cm4gZXhhY3RFbmRnYW1lU2VhcmNoKGJvYXJkLCBhbHBoYSwgYmV0YSwgb3BwLCBwZXJzcGVjdGl2ZSwgbm9kZUJ1ZGdldCk7XG4gIH1cblxuICBpZiAobm9kZUJ1ZGdldC5yZW1haW5pbmcgPD0gMCkge1xuICAgIGNvbnN0IHsgYmxhY2ssIHdoaXRlIH0gPSBjb3VudERpc2NzKGJvYXJkKTtcbiAgICBjb25zdCBkaWZmID0gcGVyc3BlY3RpdmUgPT09IDEgPyBibGFjayAtIHdoaXRlIDogd2hpdGUgLSBibGFjaztcbiAgICByZXR1cm4geyBkaWZmLCBwbGllczogY291bnREaXNjcyhib2FyZCkuZW1wdHkgfTtcbiAgfVxuXG4gIGNvbnN0IG9yZGVyZWQgPSBvcmRlck1vdmVzKG1vdmVzLCBib2FyZCk7XG4gIGNvbnN0IG1heGltaXppbmcgPSBjdXJyZW50VHVybiA9PT0gcGVyc3BlY3RpdmU7XG5cbiAgaWYgKG1heGltaXppbmcpIHtcbiAgICBsZXQgYmVzdERpZmYgPSAtSW5maW5pdHk7XG4gICAgbGV0IGJlc3RQbGllcyA9IDA7XG4gICAgZm9yIChjb25zdCBtIG9mIG9yZGVyZWQpIHtcbiAgICAgIGNvbnN0IHJlcyA9IGFwcGx5TW92ZShib2FyZCwgbS5yb3csIG0uY29sLCBjdXJyZW50VHVybikhO1xuICAgICAgY29uc3QgY2hpbGQgPSBleGFjdEVuZGdhbWVTZWFyY2gocmVzLm5leHRCb2FyZCwgYWxwaGEsIGJldGEsIG9wcCwgcGVyc3BlY3RpdmUsIG5vZGVCdWRnZXQpO1xuICAgICAgY29uc3QgY2FuZFBsaWVzID0gY2hpbGQucGxpZXMgKyAxO1xuICAgICAgaWYgKGNoaWxkLmRpZmYgPiBiZXN0RGlmZiB8fCAoY2hpbGQuZGlmZiA9PT0gYmVzdERpZmYgJiYgY2FuZFBsaWVzIDwgYmVzdFBsaWVzKSkge1xuICAgICAgICBiZXN0RGlmZiA9IGNoaWxkLmRpZmY7XG4gICAgICAgIGJlc3RQbGllcyA9IGNhbmRQbGllcztcbiAgICAgIH1cbiAgICAgIGlmIChiZXN0RGlmZiA+IGFscGhhKSBhbHBoYSA9IGJlc3REaWZmO1xuICAgICAgaWYgKGJldGEgPD0gYWxwaGEpIGJyZWFrO1xuICAgIH1cbiAgICByZXR1cm4geyBkaWZmOiBiZXN0RGlmZiwgcGxpZXM6IGJlc3RQbGllcyB9O1xuICB9IGVsc2Uge1xuICAgIGxldCBiZXN0RGlmZiA9IEluZmluaXR5O1xuICAgIGxldCBiZXN0UGxpZXMgPSAwO1xuICAgIGZvciAoY29uc3QgbSBvZiBvcmRlcmVkKSB7XG4gICAgICBjb25zdCByZXMgPSBhcHBseU1vdmUoYm9hcmQsIG0ucm93LCBtLmNvbCwgY3VycmVudFR1cm4pITtcbiAgICAgIGNvbnN0IGNoaWxkID0gZXhhY3RFbmRnYW1lU2VhcmNoKHJlcy5uZXh0Qm9hcmQsIGFscGhhLCBiZXRhLCBvcHAsIHBlcnNwZWN0aXZlLCBub2RlQnVkZ2V0KTtcbiAgICAgIGNvbnN0IGNhbmRQbGllcyA9IGNoaWxkLnBsaWVzICsgMTtcbiAgICAgIGlmIChjaGlsZC5kaWZmIDwgYmVzdERpZmYgfHwgKGNoaWxkLmRpZmYgPT09IGJlc3REaWZmICYmIGNhbmRQbGllcyA+IGJlc3RQbGllcykpIHtcbiAgICAgICAgYmVzdERpZmYgPSBjaGlsZC5kaWZmO1xuICAgICAgICBiZXN0UGxpZXMgPSBjYW5kUGxpZXM7XG4gICAgICB9XG4gICAgICBpZiAoYmVzdERpZmYgPCBiZXRhKSBiZXRhID0gYmVzdERpZmY7XG4gICAgICBpZiAoYmV0YSA8PSBhbHBoYSkgYnJlYWs7XG4gICAgfVxuICAgIHJldHVybiB7IGRpZmY6IGJlc3REaWZmLCBwbGllczogYmVzdFBsaWVzIH07XG4gIH1cbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGNob29zZUFJTW92ZShcbiAgYm9hcmQ6IENlbGxbXVtdLFxuICBhaUNvbG9yOiBQbGF5ZXJDb2xvcixcbiAgZGlmZmljdWx0eTogRGlmZmljdWx0eVxuKTogTGVnYWxNb3ZlIHwgbnVsbCB7XG4gIGNvbnN0IG1vdmVzID0gZ2V0TGVnYWxNb3Zlcyhib2FyZCwgYWlDb2xvcik7XG4gIGlmIChtb3Zlcy5sZW5ndGggPT09IDApIHJldHVybiBudWxsO1xuICBpZiAobW92ZXMubGVuZ3RoID09PSAxKSByZXR1cm4gbW92ZXNbMF07XG5cbiAgY29uc3QgeyBlbXB0eSB9ID0gY291bnREaXNjcyhib2FyZCk7XG4gIGNvbnN0IG9wcCA9IG9wcG9uZW50T2YoYWlDb2xvcik7XG5cbiAgaWYgKGRpZmZpY3VsdHkgPT09ICdlYXN5Jykge1xuICAgIC8vIERlcHRoLTEgZXZhbHVhdGlvbiB3aXRoIGNvbnRyb2xsZWQgdmFyaWV0eSBzbyBiZWdpbm5lcnMgY2FuIHByYWN0aWNlIGFuZCB3aW5cbiAgICBjb25zdCBzY29yZWQgPSBtb3Zlcy5tYXAoKG0pID0+IHtcbiAgICAgIGNvbnN0IG5leHQgPSBhcHBseU1vdmUoYm9hcmQsIG0ucm93LCBtLmNvbCwgYWlDb2xvcikhLm5leHRCb2FyZDtcbiAgICAgIGNvbnN0IHNjb3JlID0gZXZhbHVhdGVCb2FyZChuZXh0LCBhaUNvbG9yKSArIChNYXRoLnJhbmRvbSgpIC0gMC41KSAqIDY1O1xuICAgICAgcmV0dXJuIHsgbW92ZTogbSwgc2NvcmUgfTtcbiAgICB9KTtcbiAgICBzY29yZWQuc29ydCgoYSwgYikgPT4gYi5zY29yZSAtIGEuc2NvcmUpO1xuICAgIC8vIFBpY2sgYW1vbmcgdG9wIDJcdTIwMTMzIG1vdmVzXG4gICAgY29uc3QgcG9vbCA9IE1hdGgubWluKHNjb3JlZC5sZW5ndGgsIDMpO1xuICAgIGNvbnN0IHBpY2tJZHggPSBNYXRoLnJhbmRvbSgpIDwgMC41NSA/IDAgOiBNYXRoLmZsb29yKE1hdGgucmFuZG9tKCkgKiBwb29sKTtcbiAgICByZXR1cm4gc2NvcmVkW3BpY2tJZHhdLm1vdmU7XG4gIH1cblxuICBpZiAoZGlmZmljdWx0eSA9PT0gJ2hhcmQnICYmIGVtcHR5IDw9IDkpIHtcbiAgICAvLyBFeGFjdCBlbmRnYW1lIHNvbHZlciBmb3IgSGFyZCBBSVxuICAgIGxldCBiZXN0TW92ZSA9IG1vdmVzWzBdO1xuICAgIGxldCBiZXN0VmFsID0gLUluZmluaXR5O1xuICAgIGNvbnN0IGJ1ZGdldCA9IHsgcmVtYWluaW5nOiAyODAwMCB9O1xuICAgIGZvciAoY29uc3QgbSBvZiBvcmRlck1vdmVzKG1vdmVzLCBib2FyZCkpIHtcbiAgICAgIGNvbnN0IG5leHQgPSBhcHBseU1vdmUoYm9hcmQsIG0ucm93LCBtLmNvbCwgYWlDb2xvcikhLm5leHRCb2FyZDtcbiAgICAgIGNvbnN0IHJlcyA9IGV4YWN0RW5kZ2FtZVNlYXJjaChuZXh0LCAtNjUsIDY1LCBvcHAsIGFpQ29sb3IsIGJ1ZGdldCk7XG4gICAgICBpZiAocmVzLmRpZmYgPiBiZXN0VmFsKSB7XG4gICAgICAgIGJlc3RWYWwgPSByZXMuZGlmZjtcbiAgICAgICAgYmVzdE1vdmUgPSBtO1xuICAgICAgfVxuICAgIH1cbiAgICByZXR1cm4gYmVzdE1vdmU7XG4gIH1cblxuICBjb25zdCBkZXB0aCA9IGRpZmZpY3VsdHkgPT09ICdub3JtYWwnID8gMyA6IDQ7XG4gIGxldCBiZXN0TW92ZSA9IG1vdmVzWzBdO1xuICBsZXQgYmVzdFNjb3JlID0gLUluZmluaXR5O1xuXG4gIGZvciAoY29uc3QgbSBvZiBvcmRlck1vdmVzKG1vdmVzLCBib2FyZCkpIHtcbiAgICBjb25zdCBuZXh0ID0gYXBwbHlNb3ZlKGJvYXJkLCBtLnJvdywgbS5jb2wsIGFpQ29sb3IpIS5uZXh0Qm9hcmQ7XG4gICAgY29uc3Qgaml0dGVyID0gZGlmZmljdWx0eSA9PT0gJ25vcm1hbCcgPyAoTWF0aC5yYW5kb20oKSAtIDAuNSkgKiA4IDogMDtcbiAgICBjb25zdCBzY29yZSA9IGFscGhhYmV0YShuZXh0LCBkZXB0aCAtIDEsIC1JbmZpbml0eSwgSW5maW5pdHksIG9wcCwgYWlDb2xvcikgKyBqaXR0ZXI7XG4gICAgaWYgKHNjb3JlID4gYmVzdFNjb3JlKSB7XG4gICAgICBiZXN0U2NvcmUgPSBzY29yZTtcbiAgICAgIGJlc3RNb3ZlID0gbTtcbiAgICB9XG4gIH1cblxuICByZXR1cm4gYmVzdE1vdmU7XG59XG5cbi8qKlxuICogRXZhbHVhdGVzIGFsbCBsZWdhbCBtb3ZlcyBmb3IgdGhlIGh1bWFuIHBsYXllciBhbmQgYXNzaWducyBlZHVjYXRpb25hbCBtYXJrZXJzOlxuICogLSAnZ2FtZW92ZXInIChcdTk3NTJcdTMwNkVcdTMwRDBcdTMwQzRcdTUzNzAgXHUwMEQ3KTogcGxhY2luZyBoZXJlIGltbWVkaWF0ZWx5IGVuZHMgdGhlIGdhbWVcbiAqIC0gJ2Jlc3QnICAgICAoXHU0RThDXHU5MUNEXHUzMDZFXHU4RDY0XHU0RTM4IFx1MjVDRSk6IG9wdGltYWwgbW92ZShzKVxuICogLSAnc2FmZScgICAgIChcdTRFMDBcdTkxQ0RcdTMwNkVcdThENjRcdTRFMzggXHUzMDA3KTogc29saWQgLyBzYWZlIG1vdmUocylcbiAqIC0gJ25vcm1hbCcgICAoc3VidGxlIGRvdCk6ICAgcmlza3kgLyBzdWJvcHRpbWFsIGxlZ2FsIG1vdmVcbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGV2YWx1YXRlTW92ZXNGb3JQbGF5ZXIoXG4gIGJvYXJkOiBDZWxsW11bXSxcbiAgcGxheWVyQ29sb3I6IFBsYXllckNvbG9yXG4pOiBNb3ZlRXZhbHVhdGlvbltdIHtcbiAgY29uc3QgbW92ZXMgPSBnZXRMZWdhbE1vdmVzKGJvYXJkLCBwbGF5ZXJDb2xvcik7XG4gIGlmIChtb3Zlcy5sZW5ndGggPT09IDApIHJldHVybiBbXTtcblxuICBjb25zdCBvcHAgPSBvcHBvbmVudE9mKHBsYXllckNvbG9yKTtcbiAgY29uc3QgeyBlbXB0eSB9ID0gY291bnREaXNjcyhib2FyZCk7XG4gIGNvbnN0IHVzZUV4YWN0ID0gZW1wdHkgPD0gODtcbiAgY29uc3Qgc2VhcmNoRGVwdGggPSBlbXB0eSA8PSAxMiA/IDQgOiAzO1xuXG4gIGNvbnN0IHJhdzogQXJyYXk8e1xuICAgIG1vdmU6IExlZ2FsTW92ZTtcbiAgICBzY29yZTogbnVtYmVyO1xuICAgIGVuZHNHYW1lOiBib29sZWFuO1xuICAgIGZpbmFsRGlmZklmRW5kZWQ6IG51bWJlciB8IG51bGw7XG4gIH0+ID0gW107XG5cbiAgZm9yIChjb25zdCBtIG9mIG1vdmVzKSB7XG4gICAgY29uc3QgbmV4dCA9IGFwcGx5TW92ZShib2FyZCwgbS5yb3csIG0uY29sLCBwbGF5ZXJDb2xvcikhLm5leHRCb2FyZDtcbiAgICBjb25zdCBlbmRzR2FtZSA9IGlzR2FtZU92ZXIobmV4dCk7XG4gICAgbGV0IGZpbmFsRGlmZklmRW5kZWQ6IG51bWJlciB8IG51bGwgPSBudWxsO1xuICAgIGxldCBzY29yZTogbnVtYmVyO1xuXG4gICAgaWYgKGVuZHNHYW1lKSB7XG4gICAgICBjb25zdCBjb3VudHMgPSBjb3VudERpc2NzKG5leHQpO1xuICAgICAgZmluYWxEaWZmSWZFbmRlZCA9IHBsYXllckNvbG9yID09PSAxID8gY291bnRzLmJsYWNrIC0gY291bnRzLndoaXRlIDogY291bnRzLndoaXRlIC0gY291bnRzLmJsYWNrO1xuICAgICAgc2NvcmUgPSBmaW5hbERpZmZJZkVuZGVkICogMjAwO1xuICAgIH0gZWxzZSBpZiAodXNlRXhhY3QpIHtcbiAgICAgIGNvbnN0IGJ1ZGdldCA9IHsgcmVtYWluaW5nOiAxNDAwMCB9O1xuICAgICAgY29uc3QgZXhhY3QgPSBleGFjdEVuZGdhbWVTZWFyY2gobmV4dCwgLTY1LCA2NSwgb3BwLCBwbGF5ZXJDb2xvciwgYnVkZ2V0KTtcbiAgICAgIHNjb3JlID0gZXhhY3QuZGlmZiAqIDEwMDtcbiAgICB9IGVsc2Uge1xuICAgICAgc2NvcmUgPSBhbHBoYWJldGEobmV4dCwgc2VhcmNoRGVwdGggLSAxLCAtSW5maW5pdHksIEluZmluaXR5LCBvcHAsIHBsYXllckNvbG9yKTtcbiAgICB9XG5cbiAgICByYXcucHVzaCh7IG1vdmU6IG0sIHNjb3JlLCBlbmRzR2FtZSwgZmluYWxEaWZmSWZFbmRlZCB9KTtcbiAgfVxuXG4gIC8vIERldGVybWluZSBiZXN0IHNjb3JlIGFtb25nIG5vbi1nYW1lLWVuZGluZyBtb3ZlcyAoc28gXHUyNUNFIGFuZCBcdTMwMDcgYXJlIHNob3duIG9uIGNvbnRpbnVpbmcgbW92ZXMpXG4gIGNvbnN0IG5vbkVuZGluZyA9IHJhdy5maWx0ZXIoKHIpID0+ICFyLmVuZHNHYW1lKTtcbiAgY29uc3QgYmVzdE5vbkVuZGluZ1Njb3JlID0gbm9uRW5kaW5nLmxlbmd0aCA+IDBcbiAgICA/IE1hdGgubWF4KC4uLm5vbkVuZGluZy5tYXAoKHIpID0+IHIuc2NvcmUpKVxuICAgIDogLUluZmluaXR5O1xuXG4gIGNvbnN0IGJlc3RUaHJlc2hvbGQgPSB1c2VFeGFjdCA/IDUwIDogNjtcbiAgY29uc3Qgc2FmZVRocmVzaG9sZCA9IHVzZUV4YWN0ID8gNDAwIDogMzg7XG5cbiAgcmV0dXJuIHJhdy5tYXAoKGl0ZW0pID0+IHtcbiAgICBsZXQgbWFya2VyOiBNb3ZlTWFya2VyVHlwZSA9ICdub3JtYWwnO1xuXG4gICAgaWYgKGl0ZW0uZW5kc0dhbWUpIHtcbiAgICAgIG1hcmtlciA9ICdnYW1lb3Zlcic7XG4gICAgfSBlbHNlIGlmIChpdGVtLnNjb3JlID49IGJlc3ROb25FbmRpbmdTY29yZSAtIGJlc3RUaHJlc2hvbGQpIHtcbiAgICAgIG1hcmtlciA9ICdiZXN0JztcbiAgICB9IGVsc2UgaWYgKGl0ZW0uc2NvcmUgPj0gYmVzdE5vbkVuZGluZ1Njb3JlIC0gc2FmZVRocmVzaG9sZCkge1xuICAgICAgLy8gQXZvaWQgbWFya2luZyBhbiBvYnZpb3VzIFgtc3F1YXJlIGJsdW5kZXIgaW50byBhbiBlbXB0eSBjb3JuZXIgYXMgXCJzYWZlXCIgdW5sZXNzIGZldyBjaG9pY2VzIGV4aXN0XG4gICAgICBjb25zdCBhZGogPSBhZGphY2VudENvcm5lckZvcihpdGVtLm1vdmUucm93LCBpdGVtLm1vdmUuY29sKTtcbiAgICAgIGNvbnN0IHJpc2t5WCA9IGlzWFNxdWFyZShpdGVtLm1vdmUucm93LCBpdGVtLm1vdmUuY29sKSAmJiBhZGogIT09IG51bGwgJiYgYm9hcmRbYWRqLnJvd11bYWRqLmNvbF0gPT09IDA7XG4gICAgICBpZiAoIXJpc2t5WCB8fCBub25FbmRpbmcubGVuZ3RoIDw9IDIpIHtcbiAgICAgICAgbWFya2VyID0gJ3NhZmUnO1xuICAgICAgfVxuICAgIH1cblxuICAgIHJldHVybiB7XG4gICAgICByb3c6IGl0ZW0ubW92ZS5yb3csXG4gICAgICBjb2w6IGl0ZW0ubW92ZS5jb2wsXG4gICAgICBzY29yZTogaXRlbS5zY29yZSxcbiAgICAgIG1hcmtlcixcbiAgICAgIGVuZHNHYW1lOiBpdGVtLmVuZHNHYW1lLFxuICAgICAgZmxpcHNDb3VudDogaXRlbS5tb3ZlLmZsaXBzLmxlbmd0aCxcbiAgICAgIGZpbmFsRGlmZklmRW5kZWQ6IGl0ZW0uZmluYWxEaWZmSWZFbmRlZCxcbiAgICB9O1xuICB9KTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGNvbXB1dGVFbmRnYW1lSW5mbyhcbiAgYm9hcmQ6IENlbGxbXVtdLFxuICBjdXJyZW50VHVybjogUGxheWVyQ29sb3IsXG4gIHBsYXllckNvbG9yOiBQbGF5ZXJDb2xvclxuKTogRW5kZ2FtZUluZm8ge1xuICBjb25zdCB7IGJsYWNrLCB3aGl0ZSwgZW1wdHkgfSA9IGNvdW50RGlzY3MoYm9hcmQpO1xuICBjb25zdCBnYW1lT3ZlciA9IGlzR2FtZU92ZXIoYm9hcmQpO1xuXG4gIGlmIChnYW1lT3Zlcikge1xuICAgIGNvbnN0IGRpZmYgPSBwbGF5ZXJDb2xvciA9PT0gMSA/IGJsYWNrIC0gd2hpdGUgOiB3aGl0ZSAtIGJsYWNrO1xuICAgIHJldHVybiB7XG4gICAgICBhY3RpdmU6IHRydWUsXG4gICAgICBtb3Zlc1JlbWFpbmluZzogMCxcbiAgICAgIGVtcHR5Q291bnQ6IGVtcHR5LFxuICAgICAgb3V0Y29tZTogZGlmZiA+IDAgPyAnd2luJyA6IGRpZmYgPCAwID8gJ2xvc2UnIDogJ2RyYXcnLFxuICAgICAgZmluYWxEaWZmOiBkaWZmLFxuICAgICAgZXhhY3Q6IHRydWUsXG4gICAgfTtcbiAgfVxuXG4gIC8vIEV4YWN0IGVuZGdhbWUgc29sdmUgd2hlbiA8PSA5IGVtcHR5IHNxdWFyZXNcbiAgaWYgKGVtcHR5IDw9IDkpIHtcbiAgICBjb25zdCBidWRnZXQgPSB7IHJlbWFpbmluZzogMjQwMDAgfTtcbiAgICBjb25zdCBleGFjdCA9IGV4YWN0RW5kZ2FtZVNlYXJjaChib2FyZCwgLTY1LCA2NSwgY3VycmVudFR1cm4sIHBsYXllckNvbG9yLCBidWRnZXQpO1xuICAgIGNvbnN0IGNvbXBsZXRlZCA9IGJ1ZGdldC5yZW1haW5pbmcgPiAwO1xuICAgIHJldHVybiB7XG4gICAgICBhY3RpdmU6IHRydWUsXG4gICAgICBtb3Zlc1JlbWFpbmluZzogTWF0aC5tYXgoMSwgZXhhY3QucGxpZXMpLFxuICAgICAgZW1wdHlDb3VudDogZW1wdHksXG4gICAgICBvdXRjb21lOiBleGFjdC5kaWZmID4gMCA/ICd3aW4nIDogZXhhY3QuZGlmZiA8IDAgPyAnbG9zZScgOiAnZHJhdycsXG4gICAgICBmaW5hbERpZmY6IGV4YWN0LmRpZmYsXG4gICAgICBleGFjdDogY29tcGxldGVkLFxuICAgIH07XG4gIH1cblxuICAvLyBOZWFyLWVuZGdhbWUgZXN0aW1hdGUgd2hlbiA8PSAxNCBlbXB0eSBzcXVhcmVzXG4gIGlmIChlbXB0eSA8PSAxNCkge1xuICAgIGNvbnN0IHNjb3JlID0gYWxwaGFiZXRhKGJvYXJkLCAzLCAtSW5maW5pdHksIEluZmluaXR5LCBjdXJyZW50VHVybiwgcGxheWVyQ29sb3IpO1xuICAgIGNvbnN0IG91dGNvbWUgPSBzY29yZSA+IDMwID8gJ3dpbicgOiBzY29yZSA8IC0zMCA/ICdsb3NlJyA6ICdkcmF3JztcbiAgICByZXR1cm4ge1xuICAgICAgYWN0aXZlOiB0cnVlLFxuICAgICAgbW92ZXNSZW1haW5pbmc6IGVtcHR5LFxuICAgICAgZW1wdHlDb3VudDogZW1wdHksXG4gICAgICBvdXRjb21lLFxuICAgICAgZmluYWxEaWZmOiBudWxsLFxuICAgICAgZXhhY3Q6IGZhbHNlLFxuICAgIH07XG4gIH1cblxuICAvLyBNaWRnYW1lIC8gb3BlbmluZyBldmFsdWF0aW9uIGZvciBzdGF0dXMgcGlsbFxuICBjb25zdCBldmFsU2NvcmUgPSBldmFsdWF0ZUJvYXJkKGJvYXJkLCBwbGF5ZXJDb2xvcik7XG4gIGNvbnN0IG91dGNvbWUgPSBldmFsU2NvcmUgPiA0NSA/ICd3aW4nIDogZXZhbFNjb3JlIDwgLTQ1ID8gJ2xvc2UnIDogJ2RyYXcnO1xuICByZXR1cm4ge1xuICAgIGFjdGl2ZTogZmFsc2UsXG4gICAgbW92ZXNSZW1haW5pbmc6IGVtcHR5LFxuICAgIGVtcHR5Q291bnQ6IGVtcHR5LFxuICAgIG91dGNvbWUsXG4gICAgZmluYWxEaWZmOiBudWxsLFxuICAgIGV4YWN0OiBmYWxzZSxcbiAgfTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGdlbmVyYXRlQWR2aWNlKFxuICBib2FyZDogQ2VsbFtdW10sXG4gIGN1cnJlbnRUdXJuOiBQbGF5ZXJDb2xvcixcbiAgcGxheWVyQ29sb3I6IFBsYXllckNvbG9yLFxuICBldmFsdWF0aW9uczogTW92ZUV2YWx1YXRpb25bXSxcbiAgZW5kZ2FtZTogRW5kZ2FtZUluZm9cbik6IEFkdmljZVN1bW1hcnkge1xuICBjb25zdCB7IGJsYWNrLCB3aGl0ZSwgZW1wdHkgfSA9IGNvdW50RGlzY3MoYm9hcmQpO1xuICBjb25zdCBwaGFzZTogJ1x1NUU4Rlx1NzZFNCcgfCAnXHU0RTJEXHU3NkU0JyB8ICdcdTdENDJcdTc2RTQnID0gZW1wdHkgPiA0MiA/ICdcdTVFOEZcdTc2RTQnIDogZW1wdHkgPiAxNiA/ICdcdTRFMkRcdTc2RTQnIDogJ1x1N0Q0Mlx1NzZFNCc7XG5cbiAgaWYgKGlzR2FtZU92ZXIoYm9hcmQpKSB7XG4gICAgY29uc3QgZGlmZiA9IHBsYXllckNvbG9yID09PSAxID8gYmxhY2sgLSB3aGl0ZSA6IHdoaXRlIC0gYmxhY2s7XG4gICAgY29uc3QgaGVhZGxpbmUgPVxuICAgICAgZGlmZiA+IDBcbiAgICAgICAgPyBgXHUzMDRBXHU4OThCXHU0RThCXHVGRjAxKyR7ZGlmZn1cdTc3RjNcdTVERUVcdTMwNjdcdTMwNDJcdTMwNkFcdTMwNUZcdTMwNkVcdTUyRERcdTUyMjlcdTMwNjdcdTMwNTlcdTMwMDJgXG4gICAgICAgIDogZGlmZiA8IDBcbiAgICAgICAgPyBgXHU2MERDXHU2NTU3XHVGRjA4JHtkaWZmfVx1NzdGM1x1NURFRVx1RkYwOVx1MzAwMlx1NEUwMFx1NjI0Qlx1NjIzQlx1MzA4Qlx1MzA2N1x1NTIwNlx1NUM5MFx1MzA5Mlx1NzgxNFx1N0E3Nlx1MzA1N1x1MzA3RVx1MzA1N1x1MzA4N1x1MzA0Nlx1MzAwMmBcbiAgICAgICAgOiAnXHU1RjE1XHUzMDREXHU1MjA2XHUzMDUxXHUzMDY3XHUzMDU5XHVGRjAxXHU0RTkyXHU4OUQyXHUzMDZFXHU1NDBEXHU1MkREXHU4Q0EwXHUzMDY3XHUzMDU3XHUzMDVGXHUzMDAyJztcbiAgICByZXR1cm4ge1xuICAgICAgcGhhc2U6ICdcdTdENDJcdTc2RTQnLFxuICAgICAgaGVhZGxpbmUsXG4gICAgICBwb2ludHM6IFtcbiAgICAgICAgJ1x1MzAwQ1x1NEUwMFx1NjI0Qlx1NjIzQlx1MzA4Qlx1MzAwRFx1MzA2N1x1N0Q0Mlx1NzZFNFx1MzA2RVx1NTIyNVx1MzBFQlx1MzBGQ1x1MzBDOFx1MzA5Mlx1OEE2Nlx1MzA1OVx1MzA2OFx1MzAwMVx1MzA1NVx1MzA4OVx1MzA2Qlx1OEFBRFx1MzA3Rlx1MzA0Q1x1NkRGMVx1MzA3RVx1MzA4QVx1MzA3RVx1MzA1OVx1MzAwMicsXG4gICAgICAgICdcdTg5RDJcdTMwNkVcdTc4QkFcdTRGRERcdTMwNjhcdTdENDJcdTc2RTRcdTMwNkVcdTZCOEJcdTMwOEFcdTMwREVcdTMwQjlcdTY1NzBcdUZGMDhcdTUwNzZcdTY1NzBcdTc0MDZcdThBRDZcdUZGMDlcdTMwOTJcdTYzMkZcdTMwOEFcdThGRDRcdTMwNjNcdTMwNjZcdTMwN0ZcdTMwN0VcdTMwNTdcdTMwODdcdTMwNDZcdTMwMDInLFxuICAgICAgXSxcbiAgICAgIGJlc3RNb3ZlQ29vcmQ6IG51bGwsXG4gICAgICBlbmRnYW1lLFxuICAgIH07XG4gIH1cblxuICBpZiAoY3VycmVudFR1cm4gIT09IHBsYXllckNvbG9yKSB7XG4gICAgcmV0dXJuIHtcbiAgICAgIHBoYXNlLFxuICAgICAgaGVhZGxpbmU6ICdBSVx1MzA0Q1x1NkIyMVx1MzA2RVx1NjI0Qlx1MzA5Mlx1ODAwM1x1MzA0OFx1MzA2Nlx1MzA0NFx1MzA3RVx1MzA1OS4uLicsXG4gICAgICBwb2ludHM6IFtcbiAgICAgICAgZW5kZ2FtZS5hY3RpdmVcbiAgICAgICAgICA/IGBcdTdENDJcdTc2RTRcdTYyMjZcdTMwNjdcdTMwNTlcdTMwMDJcdTMwNDJcdTMwNjhcdTdEMDQke2VuZGdhbWUubW92ZXNSZW1haW5pbmd9XHU2MjRCXHUzMDY3XHU3RDQyXHU1QzQwXHUzMDU3XHUzMDdFXHUzMDU5XHUzMDAyYFxuICAgICAgICAgIDogJ1x1NzZGOFx1NjI0Qlx1MzA0Q1x1ODlEMlx1MzA5Mlx1NzJEOVx1MzA2M1x1MzA2Nlx1MzA0NFx1MzA2QVx1MzA0NFx1MzA0Qlx1MzAwMVx1NzZFNFx1OTc2Mlx1MzA2RVx1NTkxNlx1NTQ2OFx1MzA5Mlx1NzhCQVx1OEE4RFx1MzA1N1x1MzA3RVx1MzA1N1x1MzA4N1x1MzA0Nlx1MzAwMicsXG4gICAgICBdLFxuICAgICAgYmVzdE1vdmVDb29yZDogbnVsbCxcbiAgICAgIGVuZGdhbWUsXG4gICAgfTtcbiAgfVxuXG4gIGlmIChldmFsdWF0aW9ucy5sZW5ndGggPT09IDApIHtcbiAgICByZXR1cm4ge1xuICAgICAgcGhhc2UsXG4gICAgICBoZWFkbGluZTogJ1x1NjI1M1x1MzA2Nlx1MzA4Qlx1NTgzNFx1NjI0MFx1MzA0Q1x1MzA2QVx1MzA0NFx1MzA1Rlx1MzA4MVx1MzBEMVx1MzBCOVx1MzA2Qlx1MzA2QVx1MzA4QVx1MzA3RVx1MzA1OVx1MzAwMicsXG4gICAgICBwb2ludHM6IFsnXHU3NkY4XHU2MjRCXHUzMDZFXHU2MjRCXHU3NTZBXHUzMDZCXHU3OUZCXHUzMDhBXHUzMDdFXHUzMDU5XHUzMDAyXHU2QjIxXHUzMDZFXHU1M0NEXHU2NDgzXHUzMEMxXHUzMEUzXHUzMEYzXHUzMEI5XHUzMDkyXHU1Rjg1XHUzMDYxXHUzMDdFXHUzMDU3XHUzMDg3XHUzMDQ2XHUzMDAyJ10sXG4gICAgICBiZXN0TW92ZUNvb3JkOiBudWxsLFxuICAgICAgZW5kZ2FtZSxcbiAgICB9O1xuICB9XG5cbiAgY29uc3Qgc29ydGVkID0gZXZhbHVhdGlvbnMuc2xpY2UoKS5zb3J0KChhLCBiKSA9PiBiLnNjb3JlIC0gYS5zY29yZSk7XG4gIGNvbnN0IHRvcCA9IHNvcnRlZFswXTtcbiAgY29uc3QgYmVzdENvb3JkID0gY29vcmRUb0xhYmVsKHRvcC5yb3csIHRvcC5jb2wpO1xuICBjb25zdCBwb2ludHM6IHN0cmluZ1tdID0gW107XG5cbiAgY29uc3QgZW5kaW5nTW92ZXMgPSBldmFsdWF0aW9ucy5maWx0ZXIoKGUpID0+IGUuZW5kc0dhbWUpO1xuICBjb25zdCBjb3JuZXJNb3ZlcyA9IGV2YWx1YXRpb25zLmZpbHRlcigoZSkgPT4gaXNDb3JuZXIoZS5yb3csIGUuY29sKSk7XG5cbiAgbGV0IGhlYWRsaW5lID0gJyc7XG5cbiAgaWYgKGVuZGluZ01vdmVzLmxlbmd0aCA+IDApIHtcbiAgICBjb25zdCBiZXN0RW5kID0gZW5kaW5nTW92ZXMuc2xpY2UoKS5zb3J0KChhLCBiKSA9PiAoYi5maW5hbERpZmZJZkVuZGVkID8/IDApIC0gKGEuZmluYWxEaWZmSWZFbmRlZCA/PyAwKSlbMF07XG4gICAgY29uc3QgZW5kQ29vcmQgPSBjb29yZFRvTGFiZWwoYmVzdEVuZC5yb3csIGJlc3RFbmQuY29sKTtcbiAgICBjb25zdCBkaWZmID0gYmVzdEVuZC5maW5hbERpZmZJZkVuZGVkID8/IDA7XG4gICAgaWYgKGRpZmYgPiAwKSB7XG4gICAgICBoZWFkbGluZSA9IGBcdTk3NTJcdTAwRDdcdUZGMDgke2VuZENvb3JkfVx1RkYwOVx1MzA2Qlx1N0Y2RVx1MzA0Rlx1MzA2OFx1NTM3M1x1N0Q0Mlx1NUM0MFx1MzA1N1x1MzAwMSske2RpZmZ9XHU3N0YzXHUzMDY3XHU1MkREXHU1MjI5XHU3OEJBXHU1QjlBXHUzMDY3XHUzMDU5XHVGRjAxYDtcbiAgICB9IGVsc2UgaWYgKGRpZmYgPT09IDApIHtcbiAgICAgIGhlYWRsaW5lID0gYFx1OTc1Mlx1MDBEN1x1RkYwOCR7ZW5kQ29vcmR9XHVGRjA5XHUzMDZCXHU3RjZFXHUzMDRGXHUzMDY4XHU1RjE1XHUzMDREXHU1MjA2XHUzMDUxXHUzMDY3XHU3RDQyXHU1QzQwXHUzMDU3XHUzMDdFXHUzMDU5XHUzMDAyYDtcbiAgICB9IGVsc2Uge1xuICAgICAgaGVhZGxpbmUgPSBgXHU2Q0U4XHU2MTBGXHVGRjFBXHU5NzUyXHUwMEQ3XHVGRjA4JHtlbmRDb29yZH1cdUZGMDlcdTMwNkZcdTdGNkVcdTMwNEZcdTMwNjhcdThDQTBcdTMwNTFcdUZGMDgke2RpZmZ9XHU3N0YzXHVGRjA5XHUzMDY3XHU3RDQyXHU1QzQwXHUzMDU3XHUzMDdFXHUzMDU5XHUzMDAyYDtcbiAgICB9XG4gICAgcG9pbnRzLnB1c2goJ1x1OTc1Mlx1MzA2RVx1MDBEN1x1NTM3MFx1MzA2Rlx1MzAwQ1x1N0Y2RVx1MzA0Rlx1MzA2OFx1MzA1RFx1MzA2RVx1MzA3RVx1MzA3RVx1MzBCMlx1MzBGQ1x1MzBFMFx1N0Q0Mlx1NEU4Nlx1MzAwRFx1MzA2Qlx1MzA2QVx1MzA4Qlx1MzBERVx1MzBCOVx1MzA2N1x1MzA1OVx1MzAwMicpO1xuICB9IGVsc2UgaWYgKGNvcm5lck1vdmVzLmxlbmd0aCA+IDApIHtcbiAgICBjb25zdCBjTGFiZWwgPSBjb29yZFRvTGFiZWwoY29ybmVyTW92ZXNbMF0ucm93LCBjb3JuZXJNb3Zlc1swXS5jb2wpO1xuICAgIGhlYWRsaW5lID0gYFx1NTkyN1x1MzBDMVx1MzBFM1x1MzBGM1x1MzBCOVx1RkYwMVx1ODlEMlx1RkYwOCR7Y0xhYmVsfVx1RkYwOVx1MzA5Mlx1NzhCQVx1NEZERFx1MzA2N1x1MzA0RFx1MzA3RVx1MzA1OVx1MzAwMmA7XG4gICAgcG9pbnRzLnB1c2goJ1x1ODlEMlx1MzA2Rlx1N0Q3Nlx1NUJGRVx1MzA2Qlx1MzA3Mlx1MzA2M1x1MzA0Rlx1MzA4QVx1OEZENFx1MzA1NVx1MzA4Q1x1MzA2QVx1MzA0NFx1NjcwMFx1NUYzN1x1MzA2RVx1NzhCQVx1NUI5QVx1NzdGM1x1MzA2Qlx1MzA2QVx1MzA4QVx1MzA3RVx1MzA1OVx1MzAwMicpO1xuICB9IGVsc2UgaWYgKGVuZGdhbWUuYWN0aXZlICYmIGVuZGdhbWUuZXhhY3QpIHtcbiAgICBjb25zdCBzaWduID0gKGVuZGdhbWUuZmluYWxEaWZmID8/IDApID4gMCA/IGArJHtlbmRnYW1lLmZpbmFsRGlmZn1gIDogYCR7ZW5kZ2FtZS5maW5hbERpZmYgPz8gMH1gO1xuICAgIGlmIChlbmRnYW1lLm91dGNvbWUgPT09ICd3aW4nKSB7XG4gICAgICBoZWFkbGluZSA9IGBcdTVCOENcdTUxNjhcdThBQURcdTMwN0ZcdUZGMUFcdTY3MDBcdTU1ODRcdTYyNEJcdUZGMDgke2Jlc3RDb29yZH1cdUZGMDlcdTMwNjdcdTMwNDJcdTMwNjgke2VuZGdhbWUubW92ZXNSZW1haW5pbmd9XHU2MjRCXHUzMDAxXHU1MkREXHU1MjI5XHU4OThCXHU4RkJDXHUzMDdGXHVGRjA4JHtzaWdufVx1NzdGM1x1RkYwOVx1RkYwMWA7XG4gICAgfSBlbHNlIGlmIChlbmRnYW1lLm91dGNvbWUgPT09ICdkcmF3Jykge1xuICAgICAgaGVhZGxpbmUgPSBgXHU1QjhDXHU1MTY4XHU4QUFEXHUzMDdGXHVGRjFBXHU2NzAwXHU1NTg0XHU2MjRCXHVGRjA4JHtiZXN0Q29vcmR9XHVGRjA5XHUzMDY3XHUzMDQyXHUzMDY4JHtlbmRnYW1lLm1vdmVzUmVtYWluaW5nfVx1NjI0Qlx1MzAwMVx1NUYxNVx1MzA0RFx1NTIwNlx1MzA1MVx1OTAzMlx1ODg0Q1x1MzA2N1x1MzA1OVx1MzAwMmA7XG4gICAgfSBlbHNlIHtcbiAgICAgIGhlYWRsaW5lID0gYFx1N0Q0Mlx1NzZFNFx1MzA2RVx1NkI2M1x1NUZGNVx1NTgzNFx1RkYxQVx1MzA0Mlx1MzA2OCR7ZW5kZ2FtZS5tb3Zlc1JlbWFpbmluZ31cdTYyNEJcdTMwNjdcdTdENDJcdTVDNDBcdUZGMDhcdTczRkVcdTU3MjggJHtzaWdufVx1NzdGM1x1ODk4Qlx1OEZCQ1x1MzA3Rlx1RkYwOVx1MzAwMmA7XG4gICAgfVxuICAgIHBvaW50cy5wdXNoKCdcdTdENDJcdTc2RTRcdTMwNkZcdTMwMENcdTc4QkFcdTVCOUFcdTc3RjNcdTMwOTJcdTU4OTdcdTMwODRcdTMwNTlcdTMwMERcdTMwNTNcdTMwNjhcdTMwNjhcdTMwMENcdTY3MDBcdTVGOENcdTMwNkJcdTYyNTNcdTMwNjRcdTZBMjlcdTUyMjlcdUZGMDhcdTUwNzZcdTY1NzBcdTc0MDZcdThBRDZcdUZGMDlcdTMwMERcdTMwNENcdTkzNzVcdTMwNjdcdTMwNTlcdTMwMDInKTtcbiAgfSBlbHNlIGlmIChwaGFzZSA9PT0gJ1x1NUU4Rlx1NzZFNCcpIHtcbiAgICBoZWFkbGluZSA9IGBcdTVFOEZcdTc2RTRcdTMwNkZcdTRFMkRcdTU5MkVcdTVCQzRcdTMwOEFcdTMwNkJcdTVDMEZcdTMwNTVcdTMwNEZcdTMwN0VcdTMwNjhcdTMwODFcdTMwOEJcdTMwNkVcdTMwNENcdTVCOUFcdTc3RjNcdTMwNjdcdTMwNTlcdUZGMDhcdTYzQThcdTU5Njg6ICR7YmVzdENvb3JkfVx1RkYwOVx1MzAwMmA7XG4gICAgcG9pbnRzLnB1c2goJ1x1MzA1Rlx1MzA0Rlx1MzA1NVx1MzA5M1x1OEZENFx1MzA1OVx1MzA4OFx1MzA4QVx1MzAwMVx1ODFFQVx1NTIwNlx1MzA2RVx1NzdGM1x1MzA5Mlx1NTE4NVx1NTA3NFx1MzA2Qlx1NEZERFx1MzA2MVx1NzZGOFx1NjI0Qlx1MzA2RVx1OTA3OFx1NjI5RVx1ODBBMlx1MzA5Mlx1NzJFRFx1MzA4MVx1MzA3RVx1MzA1N1x1MzA4N1x1MzA0Nlx1MzAwMicpO1xuICB9IGVsc2UgaWYgKHBoYXNlID09PSAnXHU0RTJEXHU3NkU0Jykge1xuICAgIGhlYWRsaW5lID0gYFx1NEUyRFx1NzZFNFx1MzA2RVx1ODk4MVx1NjI0MFx1RkYxQVx1MjVDRVx1RkYwOCR7YmVzdENvb3JkfVx1RkYwOVx1MzA2N1x1NEUzQlx1NUMwRVx1NkEyOVx1MzA5Mlx1NjNFMVx1MzA4QVx1MzA3RVx1MzA1N1x1MzA4N1x1MzA0Nlx1MzAwMmA7XG4gICAgcG9pbnRzLnB1c2goJ1x1OTU4Qlx1NjUzRVx1NUVBNlx1RkYwOFx1NTQ2OFx1NTZGMlx1MzA2RVx1N0E3QVx1MzA0RFx1MzBERVx1MzBCOVx1NjU3MFx1RkYwOVx1MzA0Q1x1NUMxMVx1MzA2QVx1MzA0NFx1NjI0Qlx1MzA5Mlx1OTA3OFx1MzA3Nlx1MzA2OFx1MzAwMVx1NzZGOFx1NjI0Qlx1MzA2Qlx1NTk3RFx1NjI0Qlx1MzA5Mlx1NEUwRVx1MzA0OFx1MzA2Qlx1MzA0Rlx1MzA0Rlx1MzA2QVx1MzA4QVx1MzA3RVx1MzA1OVx1MzAwMicpO1xuICB9IGVsc2Uge1xuICAgIGhlYWRsaW5lID0gYFx1N0Q0Mlx1NzZFNFx1NjIyNlx1RkYwMVx1MjVDRVx1RkYwOCR7YmVzdENvb3JkfVx1RkYwOVx1MzA0Qlx1MzA4OVx1NzhCQVx1NUI5Rlx1MzA2Qlx1NzdGM1x1NURFRVx1MzA5Mlx1NUU4M1x1MzA1Mlx1MzA3RVx1MzA1N1x1MzA4N1x1MzA0Nlx1MzAwMmA7XG4gICAgcG9pbnRzLnB1c2goYFx1NkI4Qlx1MzA4QSR7ZW1wdHl9XHUzMERFXHUzMEI5XHUzMDAyXHUzMEQxXHUzMEI5XHUzMDZFXHU2NzA5XHU3MTIxXHUzMDg0XHU4RkJBXHUzMDZFXHU3OEJBXHU1QjlBXHU3N0YzXHUzMDkyXHU2MTBGXHU4QjU4XHUzMDU3XHUzMDY2XHU4QUFEXHUzMDdGXHU1MjA3XHUzMDhBXHUzMDdFXHUzMDU3XHUzMDg3XHUzMDQ2XHUzMDAyYCk7XG4gIH1cblxuICAvLyBBZGRpdGlvbmFsIGNvbnRleHR1YWwgdGlwc1xuICBjb25zdCBoYXNSaXNreVggPSBldmFsdWF0aW9ucy5zb21lKChlKSA9PiB7XG4gICAgY29uc3QgYWRqID0gYWRqYWNlbnRDb3JuZXJGb3IoZS5yb3csIGUuY29sKTtcbiAgICByZXR1cm4gaXNYU3F1YXJlKGUucm93LCBlLmNvbCkgJiYgYWRqICE9PSBudWxsICYmIGJvYXJkW2Fkai5yb3ddW2Fkai5jb2xdID09PSAwICYmIGUubWFya2VyID09PSAnbm9ybWFsJztcbiAgfSk7XG4gIGlmIChoYXNSaXNreVggJiYgcG9pbnRzLmxlbmd0aCA8IDMpIHtcbiAgICBwb2ludHMucHVzaCgnXHU4OUQyXHUzMDRDXHU3QTdBXHUzMDQ0XHUzMDY2XHUzMDQ0XHUzMDhCXHU2NjQyXHUzMDZFWFx1NjI1M1x1MzA2MVx1RkYwOFx1ODlEMlx1MzA2RVx1NjU5Q1x1MzA4MVx1OTZBM1x1RkYwOVx1MzA2Rlx1NzZGOFx1NjI0Qlx1MzA2Qlx1ODlEMlx1MzA5Mlx1OEI3Mlx1MzA4Qlx1NTM3MVx1OTY3QVx1MzA0Q1x1MzA0Mlx1MzA4QVx1MzA3RVx1MzA1OVx1MzAwMicpO1xuICB9XG5cbiAgY29uc3QgaGFzQ1NxdWFyZVJpc2sgPSBldmFsdWF0aW9ucy5zb21lKChlKSA9PiB7XG4gICAgY29uc3QgYWRqID0gYWRqYWNlbnRDb3JuZXJGb3IoZS5yb3csIGUuY29sKTtcbiAgICByZXR1cm4gaXNDU3F1YXJlKGUucm93LCBlLmNvbCkgJiYgYWRqICE9PSBudWxsICYmIGJvYXJkW2Fkai5yb3ddW2Fkai5jb2xdID09PSAwICYmIGUubWFya2VyID09PSAnbm9ybWFsJztcbiAgfSk7XG4gIGlmIChoYXNDU3F1YXJlUmlzayAmJiBwb2ludHMubGVuZ3RoIDwgMykge1xuICAgIHBvaW50cy5wdXNoKCdcdTg5RDJcdTMwNkVcdTk2QTNcdUZGMDhDXHU2MjUzXHUzMDYxXHVGRjA5XHUzMDZGXHU4RkJBXHUzMDkyXHU1RDI5XHUzMDU1XHUzMDhDXHUzMDg0XHUzMDU5XHUzMDQ0XHUzMDVGXHUzMDgxXHUzMDAxXHUyNUNFXHUzMDg0XHUzMDA3XHUzMDZFXHUzMERFXHUzMEI5XHUzMDkyXHU1MTJBXHU1MTQ4XHUzMDU3XHUzMDdFXHUzMDU3XHUzMDg3XHUzMDQ2XHUzMDAyJyk7XG4gIH1cblxuICBpZiAocG9pbnRzLmxlbmd0aCA8IDIpIHtcbiAgICBjb25zdCBvcHBNb3ZlcyA9IGdldExlZ2FsTW92ZXMoYm9hcmQsIG9wcG9uZW50T2YocGxheWVyQ29sb3IpKS5sZW5ndGg7XG4gICAgaWYgKGV2YWx1YXRpb25zLmxlbmd0aCA+IG9wcE1vdmVzICsgMikge1xuICAgICAgcG9pbnRzLnB1c2goYFx1NzNGRVx1NTcyOFx1MzA2RVx1Nzc0MFx1NjI0Qlx1NTNFRlx1ODBGRFx1NjU3MFx1MzA2RiR7ZXZhbHVhdGlvbnMubGVuZ3RofVx1N0I4N1x1NjI0MFx1MzA2OFx1NTEyQVx1NTJFMlx1MzA2N1x1MzA1OVx1MzAwMlx1NEY1OVx1ODhENVx1MzA5Mlx1NEZERFx1MzA2MVx1MzA3RVx1MzA1N1x1MzA4N1x1MzA0Nlx1MzAwMmApO1xuICAgIH0gZWxzZSB7XG4gICAgICBwb2ludHMucHVzaCgnXHU0RThDXHU5MUNEXHUzMDZFXHU4RDY0XHU0RTM4XHVGRjA4XHUyNUNFXHVGRjA5XHUzMDRDXHU2NzAwXHU1NTg0XHU2MjRCXHUzMDAxXHU0RTAwXHU5MUNEXHUzMDZFXHU4RDY0XHU0RTM4XHVGRjA4XHUzMDA3XHVGRjA5XHUzMDRDXHU1Qjg5XHU1QjlBXHUzMDU3XHUzMDVGXHU3MTIxXHU5NkUzXHUzMDZBXHU2MjRCXHUzMDY3XHUzMDU5XHUzMDAyJyk7XG4gICAgfVxuICB9XG5cbiAgcmV0dXJuIHtcbiAgICBwaGFzZSxcbiAgICBoZWFkbGluZSxcbiAgICBwb2ludHM6IHBvaW50cy5zbGljZSgwLCAzKSxcbiAgICBiZXN0TW92ZUNvb3JkOiBiZXN0Q29vcmQsXG4gICAgZW5kZ2FtZSxcbiAgfTtcbn1cbiIsICJpbXBvcnQgdHlwZSB7IENlbGwsIEZsaXBBbmltLCBNb3ZlRXZhbHVhdGlvbiwgUGxhY2VBbmltLCBQbGF5ZXJDb2xvciwgUG9zIH0gZnJvbSAnLi90eXBlcyc7XG5pbXBvcnQgeyBCT0FSRF9TSVpFLCBDT0xfTEFCRUxTIH0gZnJvbSAnLi9yZXZlcnNpJztcblxuZXhwb3J0IGludGVyZmFjZSBCb2FyZFJlbmRlclN0YXRlIHtcbiAgYm9hcmQ6IENlbGxbXVtdO1xuICBldmFsdWF0aW9uczogTW92ZUV2YWx1YXRpb25bXTtcbiAgc2hvd0d1aWRlczogYm9vbGVhbjtcbiAgbGFzdE1vdmU6IHsgcm93OiBudW1iZXI7IGNvbDogbnVtYmVyOyBjb2xvcjogUGxheWVyQ29sb3IgfSB8IG51bGw7XG4gIGhvdmVyQ2VsbDogUG9zIHwgbnVsbDtcbiAgY3Vyc29yQ2VsbDogUG9zIHwgbnVsbDtcbiAgZmxpcEFuaW1zOiBGbGlwQW5pbVtdO1xuICBwbGFjZUFuaW06IFBsYWNlQW5pbSB8IG51bGw7XG4gIHRpbWU6IG51bWJlcjtcbn1cblxuZXhwb3J0IGNsYXNzIEJvYXJkUmVuZGVyZXIge1xuICBwcml2YXRlIGNhbnZhczogSFRNTENhbnZhc0VsZW1lbnQ7XG4gIHByaXZhdGUgY3R4OiBDYW52YXNSZW5kZXJpbmdDb250ZXh0MkQ7XG4gIHByaXZhdGUgY3NzU2l6ZSA9IDU2MDtcbiAgcHJpdmF0ZSBkcHIgPSAxO1xuICBwcml2YXRlIGZyYW1lUGFkID0gMzA7XG4gIHByaXZhdGUgZ3JpZE9yaWdpbiA9IDMwO1xuICBwcml2YXRlIGNlbGxTaXplID0gNjIuNTtcblxuICBjb25zdHJ1Y3RvcihjYW52YXM6IEhUTUxDYW52YXNFbGVtZW50KSB7XG4gICAgdGhpcy5jYW52YXMgPSBjYW52YXM7XG4gICAgY29uc3QgY3R4ID0gY2FudmFzLmdldENvbnRleHQoJzJkJyk7XG4gICAgaWYgKCFjdHgpIHRocm93IG5ldyBFcnJvcignQ291bGQgbm90IGluaXRpYWxpemUgMkQgY2FudmFzIGNvbnRleHQnKTtcbiAgICB0aGlzLmN0eCA9IGN0eDtcbiAgfVxuXG4gIHJlc2l6ZShhdmFpbGFibGVXaWR0aDogbnVtYmVyLCBhdmFpbGFibGVIZWlnaHQ6IG51bWJlcik6IHZvaWQge1xuICAgIGNvbnN0IHNpemUgPSBNYXRoLm1heCgyNDAsIE1hdGguZmxvb3IoTWF0aC5taW4oYXZhaWxhYmxlV2lkdGgsIGF2YWlsYWJsZUhlaWdodCkpKTtcbiAgICB0aGlzLmNzc1NpemUgPSBzaXplO1xuICAgIHRoaXMuZHByID0gTWF0aC5taW4od2luZG93LmRldmljZVBpeGVsUmF0aW8gfHwgMSwgMik7XG5cbiAgICB0aGlzLmNhbnZhcy5zdHlsZS53aWR0aCA9IGAke3NpemV9cHhgO1xuICAgIHRoaXMuY2FudmFzLnN0eWxlLmhlaWdodCA9IGAke3NpemV9cHhgO1xuICAgIHRoaXMuY2FudmFzLndpZHRoID0gTWF0aC5yb3VuZChzaXplICogdGhpcy5kcHIpO1xuICAgIHRoaXMuY2FudmFzLmhlaWdodCA9IE1hdGgucm91bmQoc2l6ZSAqIHRoaXMuZHByKTtcblxuICAgIHRoaXMuZnJhbWVQYWQgPSBNYXRoLm1heCgyMiwgTWF0aC5yb3VuZChzaXplICogMC4wNTYpKTtcbiAgICB0aGlzLmdyaWRPcmlnaW4gPSB0aGlzLmZyYW1lUGFkO1xuICAgIHRoaXMuY2VsbFNpemUgPSAoc2l6ZSAtIHRoaXMuZnJhbWVQYWQgKiAyKSAvIEJPQVJEX1NJWkU7XG4gIH1cblxuICBnZXRDZWxsRnJvbUNsaWVudFBvaW50KGNsaWVudFg6IG51bWJlciwgY2xpZW50WTogbnVtYmVyKTogUG9zIHwgbnVsbCB7XG4gICAgY29uc3QgcmVjdCA9IHRoaXMuY2FudmFzLmdldEJvdW5kaW5nQ2xpZW50UmVjdCgpO1xuICAgIGNvbnN0IHggPSBjbGllbnRYIC0gcmVjdC5sZWZ0O1xuICAgIGNvbnN0IHkgPSBjbGllbnRZIC0gcmVjdC50b3A7XG5cbiAgICBjb25zdCBjb2wgPSBNYXRoLmZsb29yKCh4IC0gdGhpcy5ncmlkT3JpZ2luKSAvIHRoaXMuY2VsbFNpemUpO1xuICAgIGNvbnN0IHJvdyA9IE1hdGguZmxvb3IoKHkgLSB0aGlzLmdyaWRPcmlnaW4pIC8gdGhpcy5jZWxsU2l6ZSk7XG4gICAgaWYgKHJvdyA8IDAgfHwgcm93ID49IEJPQVJEX1NJWkUgfHwgY29sIDwgMCB8fCBjb2wgPj0gQk9BUkRfU0laRSkge1xuICAgICAgcmV0dXJuIG51bGw7XG4gICAgfVxuICAgIHJldHVybiB7IHJvdywgY29sIH07XG4gIH1cblxuICByZW5kZXIoc3RhdGU6IEJvYXJkUmVuZGVyU3RhdGUpOiB2b2lkIHtcbiAgICBjb25zdCBjdHggPSB0aGlzLmN0eDtcbiAgICBjb25zdCBzaXplID0gdGhpcy5jc3NTaXplO1xuICAgIGN0eC5zYXZlKCk7XG4gICAgY3R4LnNjYWxlKHRoaXMuZHByLCB0aGlzLmRwcik7XG4gICAgY3R4LmNsZWFyUmVjdCgwLCAwLCBzaXplLCBzaXplKTtcblxuICAgIHRoaXMuZHJhd0JvYXJkRnJhbWUoY3R4LCBzaXplKTtcbiAgICB0aGlzLmRyYXdCb2FyZFN1cmZhY2UoY3R4LCBzaXplKTtcbiAgICB0aGlzLmRyYXdHcmlkQW5kU3RhcnMoY3R4KTtcbiAgICB0aGlzLmRyYXdDb29yZGluYXRlcyhjdHgpO1xuICAgIHRoaXMuZHJhd0hpZ2hsaWdodHMoY3R4LCBzdGF0ZSk7XG4gICAgdGhpcy5kcmF3R3VpZGVzKGN0eCwgc3RhdGUpO1xuICAgIHRoaXMuZHJhd0Rpc2NzKGN0eCwgc3RhdGUpO1xuXG4gICAgY3R4LnJlc3RvcmUoKTtcbiAgfVxuXG4gIHByaXZhdGUgZHJhd0JvYXJkRnJhbWUoY3R4OiBDYW52YXNSZW5kZXJpbmdDb250ZXh0MkQsIHNpemU6IG51bWJlcik6IHZvaWQge1xuICAgIGNvbnN0IHIgPSAxNDtcbiAgICAvLyBPdXRlciBkYXJrIG1vbGRlZCBwbGFzdGljIGZyYW1lIHdpdGggY2xhc3NpYyBiZXZlbFxuICAgIGNvbnN0IGZyYW1lR3JhZCA9IGN0eC5jcmVhdGVMaW5lYXJHcmFkaWVudCgwLCAwLCBzaXplLCBzaXplKTtcbiAgICBmcmFtZUdyYWQuYWRkQ29sb3JTdG9wKDAsICcjMmEyZTJjJyk7XG4gICAgZnJhbWVHcmFkLmFkZENvbG9yU3RvcCgwLjUsICcjMTkxYzFiJyk7XG4gICAgZnJhbWVHcmFkLmFkZENvbG9yU3RvcCgxLCAnIzBlMTAwZicpO1xuXG4gICAgdGhpcy5yb3VuZFJlY3RQYXRoKGN0eCwgMCwgMCwgc2l6ZSwgc2l6ZSwgcik7XG4gICAgY3R4LmZpbGxTdHlsZSA9IGZyYW1lR3JhZDtcbiAgICBjdHguZmlsbCgpO1xuXG4gICAgLy8gU3VidGxlIHRvcC1sZWZ0IHNwZWN1bGFyIGJldmVsIGVkZ2VcbiAgICB0aGlzLnJvdW5kUmVjdFBhdGgoY3R4LCAxLjUsIDEuNSwgc2l6ZSAtIDMsIHNpemUgLSAzLCByIC0gMSk7XG4gICAgY3R4LnN0cm9rZVN0eWxlID0gJ3JnYmEoMjU1LCAyNTUsIDI1NSwgMC4xNCknO1xuICAgIGN0eC5saW5lV2lkdGggPSAxLjU7XG4gICAgY3R4LnN0cm9rZSgpO1xuXG4gICAgLy8gQ2xhc3NpYyBmb2xkaW5nIGJvYXJkIHNpZGUgaGluZ2VzIChsZWZ0ICYgcmlnaHQgbWlkcG9pbnQpXG4gICAgY29uc3QgbWlkWSA9IHNpemUgLyAyO1xuICAgIGNvbnN0IGhpbmdlSCA9IE1hdGgubWF4KDIwLCBzaXplICogMC4wNTUpO1xuICAgIGNvbnN0IGhpbmdlVyA9IE1hdGgubWF4KDUsIHRoaXMuZnJhbWVQYWQgKiAwLjI0KTtcbiAgICBjdHguZmlsbFN0eWxlID0gJyMzMzM4MzYnO1xuICAgIGN0eC5zdHJva2VTdHlsZSA9ICdyZ2JhKDAsIDAsIDAsIDAuNjUpJztcbiAgICBjdHgubGluZVdpZHRoID0gMTtcbiAgICAvLyBMZWZ0IGhpbmdlXG4gICAgdGhpcy5yb3VuZFJlY3RQYXRoKGN0eCwgMiwgbWlkWSAtIGhpbmdlSCAvIDIsIGhpbmdlVywgaGluZ2VILCAyKTtcbiAgICBjdHguZmlsbCgpO1xuICAgIGN0eC5zdHJva2UoKTtcbiAgICAvLyBSaWdodCBoaW5nZVxuICAgIHRoaXMucm91bmRSZWN0UGF0aChjdHgsIHNpemUgLSBoaW5nZVcgLSAyLCBtaWRZIC0gaGluZ2VIIC8gMiwgaGluZ2VXLCBoaW5nZUgsIDIpO1xuICAgIGN0eC5maWxsKCk7XG4gICAgY3R4LnN0cm9rZSgpO1xuXG4gICAgLy8gUmVjZXNzZWQgaW5uZXIgbGlwIGFyb3VuZCBncmVlbiBwbGF5aW5nIGZpZWxkXG4gICAgY29uc3QgcGFkID0gdGhpcy5mcmFtZVBhZCAtIDM7XG4gICAgY29uc3QgaW5uZXIgPSBzaXplIC0gcGFkICogMjtcbiAgICBjdHguZmlsbFN0eWxlID0gJyMwNzFjMTAnO1xuICAgIHRoaXMucm91bmRSZWN0UGF0aChjdHgsIHBhZCwgcGFkLCBpbm5lciwgaW5uZXIsIDUpO1xuICAgIGN0eC5maWxsKCk7XG4gIH1cblxuICBwcml2YXRlIGRyYXdCb2FyZFN1cmZhY2UoY3R4OiBDYW52YXNSZW5kZXJpbmdDb250ZXh0MkQsIHNpemU6IG51bWJlcik6IHZvaWQge1xuICAgIGNvbnN0IG9yaWdpbiA9IHRoaXMuZ3JpZE9yaWdpbjtcbiAgICBjb25zdCBncmlkU2l6ZSA9IHRoaXMuY2VsbFNpemUgKiBCT0FSRF9TSVpFO1xuXG4gICAgLy8gRGVlcCBjbGFzc2ljIGZvcmVzdCBncmVlbiBwbGFzdGljIHN1cmZhY2Ugd2l0aCBzdWJ0bGUgb3ZlcmhlYWQgc3R1ZGlvIHNoZWVuXG4gICAgY29uc3Qgc3VyZkdyYWQgPSBjdHguY3JlYXRlUmFkaWFsR3JhZGllbnQoXG4gICAgICBzaXplICogMC40NCxcbiAgICAgIHNpemUgKiAwLjQyLFxuICAgICAgZ3JpZFNpemUgKiAwLjA4LFxuICAgICAgc2l6ZSAqIDAuNSxcbiAgICAgIHNpemUgKiAwLjUsXG4gICAgICBncmlkU2l6ZSAqIDAuNzhcbiAgICApO1xuICAgIHN1cmZHcmFkLmFkZENvbG9yU3RvcCgwLCAnIzE2N2Q0MScpO1xuICAgIHN1cmZHcmFkLmFkZENvbG9yU3RvcCgwLjU1LCAnIzExNjkzNScpO1xuICAgIHN1cmZHcmFkLmFkZENvbG9yU3RvcCgxLCAnIzBiNGQyNicpO1xuXG4gICAgY3R4LmZpbGxTdHlsZSA9IHN1cmZHcmFkO1xuICAgIGN0eC5maWxsUmVjdChvcmlnaW4sIG9yaWdpbiwgZ3JpZFNpemUsIGdyaWRTaXplKTtcblxuICAgIC8vIFN1YnRsZSBpbm5lciByaW0gc2hhZG93IGZvciByZWNlc3NlZCBtb2xkZWQgY2VsbHMgbG9va1xuICAgIGN0eC5zdHJva2VTdHlsZSA9ICdyZ2JhKDAsIDAsIDAsIDAuNDUpJztcbiAgICBjdHgubGluZVdpZHRoID0gMjtcbiAgICBjdHguc3Ryb2tlUmVjdChvcmlnaW4gKyAxLCBvcmlnaW4gKyAxLCBncmlkU2l6ZSAtIDIsIGdyaWRTaXplIC0gMik7XG4gIH1cblxuICBwcml2YXRlIGRyYXdHcmlkQW5kU3RhcnMoY3R4OiBDYW52YXNSZW5kZXJpbmdDb250ZXh0MkQpOiB2b2lkIHtcbiAgICBjb25zdCBvcmlnaW4gPSB0aGlzLmdyaWRPcmlnaW47XG4gICAgY29uc3QgY3MgPSB0aGlzLmNlbGxTaXplO1xuICAgIGNvbnN0IGdyaWRTaXplID0gY3MgKiBCT0FSRF9TSVpFO1xuXG4gICAgY3R4LnN0cm9rZVN0eWxlID0gJ3JnYmEoNCwgMjQsIDEyLCAwLjcyKSc7XG4gICAgY3R4LmxpbmVXaWR0aCA9IE1hdGgubWF4KDEuMiwgY3MgKiAwLjAyNSk7XG5cbiAgICBmb3IgKGxldCBpID0gMDsgaSA8PSBCT0FSRF9TSVpFOyBpKyspIHtcbiAgICAgIGNvbnN0IHBvcyA9IG9yaWdpbiArIGkgKiBjcztcbiAgICAgIC8vIFZlcnRpY2FsXG4gICAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgICBjdHgubW92ZVRvKHBvcywgb3JpZ2luKTtcbiAgICAgIGN0eC5saW5lVG8ocG9zLCBvcmlnaW4gKyBncmlkU2l6ZSk7XG4gICAgICBjdHguc3Ryb2tlKCk7XG5cbiAgICAgIC8vIEhvcml6b250YWxcbiAgICAgIGN0eC5iZWdpblBhdGgoKTtcbiAgICAgIGN0eC5tb3ZlVG8ob3JpZ2luLCBwb3MpO1xuICAgICAgY3R4LmxpbmVUbyhvcmlnaW4gKyBncmlkU2l6ZSwgcG9zKTtcbiAgICAgIGN0eC5zdHJva2UoKTtcbiAgICB9XG5cbiAgICAvLyBTdWJ0bGUgaG9yaXpvbnRhbCBmb2xkaW5nIGJvYXJkIGNlbnRlciBzZWFtIGFsb25nIHJvdyA0IGJvdW5kYXJ5XG4gICAgY29uc3QgZm9sZFkgPSBvcmlnaW4gKyA0ICogY3M7XG4gICAgY3R4LnN0cm9rZVN0eWxlID0gJ3JnYmEoMCwgMCwgMCwgMC41NSknO1xuICAgIGN0eC5saW5lV2lkdGggPSBNYXRoLm1heCgyLCBjcyAqIDAuMDQyKTtcbiAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgY3R4Lm1vdmVUbyhvcmlnaW4sIGZvbGRZKTtcbiAgICBjdHgubGluZVRvKG9yaWdpbiArIGdyaWRTaXplLCBmb2xkWSk7XG4gICAgY3R4LnN0cm9rZSgpO1xuXG4gICAgY3R4LnN0cm9rZVN0eWxlID0gJ3JnYmEoMjU1LCAyNTUsIDI1NSwgMC4wOCknO1xuICAgIGN0eC5saW5lV2lkdGggPSAxO1xuICAgIGN0eC5iZWdpblBhdGgoKTtcbiAgICBjdHgubW92ZVRvKG9yaWdpbiwgZm9sZFkgKyAxLjUpO1xuICAgIGN0eC5saW5lVG8ob3JpZ2luICsgZ3JpZFNpemUsIGZvbGRZICsgMS41KTtcbiAgICBjdHguc3Ryb2tlKCk7XG5cbiAgICAvLyA0IGNsYXNzaWMgUmV2ZXJzaSBzdGFyIHBvaW50cyAoaG9zaGkpIGF0IGludGVyc2VjdGlvbnMgKDIsMiksICg2LDIpLCAoMiw2KSwgKDYsNilcbiAgICBjb25zdCBzdGFyUmFkaXVzID0gTWF0aC5tYXgoMywgY3MgKiAwLjA2OCk7XG4gICAgY3R4LmZpbGxTdHlsZSA9ICcjMDYyMDEwJztcbiAgICBjb25zdCBzdGFyQ29vcmRzID0gW1xuICAgICAgWzIsIDJdLFxuICAgICAgWzYsIDJdLFxuICAgICAgWzIsIDZdLFxuICAgICAgWzYsIDZdLFxuICAgIF07XG4gICAgZm9yIChjb25zdCBbc2MsIHNyXSBvZiBzdGFyQ29vcmRzKSB7XG4gICAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgICBjdHguYXJjKG9yaWdpbiArIHNjICogY3MsIG9yaWdpbiArIHNyICogY3MsIHN0YXJSYWRpdXMsIDAsIE1hdGguUEkgKiAyKTtcbiAgICAgIGN0eC5maWxsKCk7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSBkcmF3Q29vcmRpbmF0ZXMoY3R4OiBDYW52YXNSZW5kZXJpbmdDb250ZXh0MkQpOiB2b2lkIHtcbiAgICBjb25zdCBvcmlnaW4gPSB0aGlzLmdyaWRPcmlnaW47XG4gICAgY29uc3QgY3MgPSB0aGlzLmNlbGxTaXplO1xuICAgIGNvbnN0IGZvbnRTaXplID0gTWF0aC5tYXgoMTAsIE1hdGgubWluKDEzLCBNYXRoLnJvdW5kKHRoaXMuZnJhbWVQYWQgKiAwLjQ0KSkpO1xuXG4gICAgY3R4LmZpbGxTdHlsZSA9ICdyZ2JhKDIyNCwgMjA4LCAxNzgsIDAuNzIpJztcbiAgICBjdHguZm9udCA9IGA3MDAgJHtmb250U2l6ZX1weCBTcGFjZU1vbm8sIG1vbm9zcGFjZWA7XG4gICAgY3R4LnRleHRBbGlnbiA9ICdjZW50ZXInO1xuICAgIGN0eC50ZXh0QmFzZWxpbmUgPSAnbWlkZGxlJztcblxuICAgIGZvciAobGV0IGkgPSAwOyBpIDwgQk9BUkRfU0laRTsgaSsrKSB7XG4gICAgICAvLyBDb2x1bW5zIEEtSCBhY3Jvc3MgdG9wIGZyYW1lXG4gICAgICBjdHguZmlsbFRleHQoQ09MX0xBQkVMU1tpXSwgb3JpZ2luICsgKGkgKyAwLjUpICogY3MsIHRoaXMuZnJhbWVQYWQgKiAwLjUpO1xuICAgICAgLy8gUm93cyAxLTggZG93biBsZWZ0IGZyYW1lXG4gICAgICBjdHguZmlsbFRleHQoU3RyaW5nKGkgKyAxKSwgdGhpcy5mcmFtZVBhZCAqIDAuNSwgb3JpZ2luICsgKGkgKyAwLjUpICogY3MpO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgZHJhd0hpZ2hsaWdodHMoY3R4OiBDYW52YXNSZW5kZXJpbmdDb250ZXh0MkQsIHN0YXRlOiBCb2FyZFJlbmRlclN0YXRlKTogdm9pZCB7XG4gICAgY29uc3Qgb3JpZ2luID0gdGhpcy5ncmlkT3JpZ2luO1xuICAgIGNvbnN0IGNzID0gdGhpcy5jZWxsU2l6ZTtcblxuICAgIC8vIExhc3QgbW92ZSBzdWJ0bGUgYW1iZXIgaGlnaGxpZ2h0IGZyYW1lXG4gICAgaWYgKHN0YXRlLmxhc3RNb3ZlKSB7XG4gICAgICBjb25zdCB4ID0gb3JpZ2luICsgc3RhdGUubGFzdE1vdmUuY29sICogY3M7XG4gICAgICBjb25zdCB5ID0gb3JpZ2luICsgc3RhdGUubGFzdE1vdmUucm93ICogY3M7XG4gICAgICBjdHguZmlsbFN0eWxlID0gJ3JnYmEoMjU1LCAyMTUsIDExMCwgMC4xNCknO1xuICAgICAgY3R4LmZpbGxSZWN0KHggKyAxLjUsIHkgKyAxLjUsIGNzIC0gMywgY3MgLSAzKTtcbiAgICAgIGN0eC5zdHJva2VTdHlsZSA9ICdyZ2JhKDI1NSwgMjE4LCAxMTgsIDAuNjUpJztcbiAgICAgIGN0eC5saW5lV2lkdGggPSAyO1xuICAgICAgY3R4LnN0cm9rZVJlY3QoeCArIDIsIHkgKyAyLCBjcyAtIDQsIGNzIC0gNCk7XG4gICAgfVxuXG4gICAgLy8gSG92ZXIgb3Iga2V5Ym9hcmQvZ2FtZXBhZCBjdXJzb3IgaGlnaGxpZ2h0XG4gICAgY29uc3QgYWN0aXZlQ2VsbCA9IHN0YXRlLmhvdmVyQ2VsbCA/PyBzdGF0ZS5jdXJzb3JDZWxsO1xuICAgIGlmIChhY3RpdmVDZWxsKSB7XG4gICAgICBjb25zdCBpc0xlZ2FsID0gc3RhdGUuZXZhbHVhdGlvbnMuc29tZShcbiAgICAgICAgKGUpID0+IGUucm93ID09PSBhY3RpdmVDZWxsLnJvdyAmJiBlLmNvbCA9PT0gYWN0aXZlQ2VsbC5jb2xcbiAgICAgICk7XG4gICAgICBjb25zdCB4ID0gb3JpZ2luICsgYWN0aXZlQ2VsbC5jb2wgKiBjcztcbiAgICAgIGNvbnN0IHkgPSBvcmlnaW4gKyBhY3RpdmVDZWxsLnJvdyAqIGNzO1xuICAgICAgY3R4LmZpbGxTdHlsZSA9IGlzTGVnYWwgPyAncmdiYSgyNTUsIDI1NSwgMjU1LCAwLjE2KScgOiAncmdiYSgyNTUsIDI1NSwgMjU1LCAwLjA2KSc7XG4gICAgICBjdHguZmlsbFJlY3QoeCArIDEuNSwgeSArIDEuNSwgY3MgLSAzLCBjcyAtIDMpO1xuICAgICAgaWYgKHN0YXRlLmN1cnNvckNlbGwpIHtcbiAgICAgICAgY3R4LnN0cm9rZVN0eWxlID0gaXNMZWdhbCA/ICcjZmZlMDgyJyA6ICdyZ2JhKDI1NSwgMjU1LCAyNTUsIDAuNDUpJztcbiAgICAgICAgY3R4LmxpbmVXaWR0aCA9IDI7XG4gICAgICAgIGN0eC5zdHJva2VSZWN0KHggKyAyLjUsIHkgKyAyLjUsIGNzIC0gNSwgY3MgLSA1KTtcbiAgICAgIH1cbiAgICB9XG4gIH1cblxuICBwcml2YXRlIGRyYXdHdWlkZXMoY3R4OiBDYW52YXNSZW5kZXJpbmdDb250ZXh0MkQsIHN0YXRlOiBCb2FyZFJlbmRlclN0YXRlKTogdm9pZCB7XG4gICAgaWYgKCFzdGF0ZS5zaG93R3VpZGVzKSByZXR1cm47XG5cbiAgICBjb25zdCBvcmlnaW4gPSB0aGlzLmdyaWRPcmlnaW47XG4gICAgY29uc3QgY3MgPSB0aGlzLmNlbGxTaXplO1xuICAgIGNvbnN0IHB1bHNlID0gMC41ICsgMC41ICogTWF0aC5zaW4oc3RhdGUudGltZSAqIDQuMik7XG5cbiAgICBmb3IgKGNvbnN0IGV2IG9mIHN0YXRlLmV2YWx1YXRpb25zKSB7XG4gICAgICAvLyBPbmx5IGRyYXcgbWFya2VycyBvbiBlbXB0eSBzcXVhcmVzIHNvIHRoZXkgbmV2ZXIgb2JzY3VyZSBkaXNjc1xuICAgICAgaWYgKHN0YXRlLmJvYXJkW2V2LnJvd11bZXYuY29sXSAhPT0gMCkgY29udGludWU7XG5cbiAgICAgIGNvbnN0IGN4ID0gb3JpZ2luICsgKGV2LmNvbCArIDAuNSkgKiBjcztcbiAgICAgIGNvbnN0IGN5ID0gb3JpZ2luICsgKGV2LnJvdyArIDAuNSkgKiBjcztcblxuICAgICAgaWYgKGV2Lm1hcmtlciA9PT0gJ2Jlc3QnKSB7XG4gICAgICAgIC8vIERvdWJsZSBSZWQgQ2lyY2xlIChcdTRFOENcdTkxQ0RcdTMwNkVcdThENjRcdTRFMzggLyBcdTI1Q0UpXG4gICAgICAgIGNvbnN0IG91dGVyUiA9IGNzICogKDAuMzUgKyBwdWxzZSAqIDAuMDIpO1xuICAgICAgICBjb25zdCBpbm5lclIgPSBjcyAqIDAuMjE7XG4gICAgICAgIGNvbnN0IGx3ID0gTWF0aC5tYXgoMi42LCBjcyAqIDAuMDU2KTtcblxuICAgICAgICAvLyBTb2Z0IGRhcmsgY29udHJhc3QgYmFja2luZyByaW5nIGZvciBjbGFyaXR5IG9uIGdyZWVuXG4gICAgICAgIGN0eC5zYXZlKCk7XG4gICAgICAgIGN0eC5zdHJva2VTdHlsZSA9ICdyZ2JhKDIwLCA0LCA2LCAwLjUyKSc7XG4gICAgICAgIGN0eC5saW5lV2lkdGggPSBsdyArIDIuNjtcbiAgICAgICAgY3R4LmJlZ2luUGF0aCgpO1xuICAgICAgICBjdHguYXJjKGN4LCBjeSwgb3V0ZXJSLCAwLCBNYXRoLlBJICogMik7XG4gICAgICAgIGN0eC5zdHJva2UoKTtcbiAgICAgICAgY3R4LmJlZ2luUGF0aCgpO1xuICAgICAgICBjdHguYXJjKGN4LCBjeSwgaW5uZXJSLCAwLCBNYXRoLlBJICogMik7XG4gICAgICAgIGN0eC5zdHJva2UoKTtcblxuICAgICAgICAvLyBDcmlzcCBicmlnaHQgY3JpbXNvbiBkb3VibGUgcmluZ3NcbiAgICAgICAgY3R4LnN0cm9rZVN0eWxlID0gJyNmZjJhMzgnO1xuICAgICAgICBjdHguc2hhZG93Q29sb3IgPSAncmdiYSgyNTUsIDYwLCA3NCwgMC42NSknO1xuICAgICAgICBjdHguc2hhZG93Qmx1ciA9IDYgKyBwdWxzZSAqIDQ7XG4gICAgICAgIGN0eC5saW5lV2lkdGggPSBsdztcbiAgICAgICAgY3R4LmJlZ2luUGF0aCgpO1xuICAgICAgICBjdHguYXJjKGN4LCBjeSwgb3V0ZXJSLCAwLCBNYXRoLlBJICogMik7XG4gICAgICAgIGN0eC5zdHJva2UoKTtcblxuICAgICAgICBjdHguc3Ryb2tlU3R5bGUgPSAnI2ZmNWE2NSc7XG4gICAgICAgIGN0eC5saW5lV2lkdGggPSBsdyAqIDAuOTI7XG4gICAgICAgIGN0eC5iZWdpblBhdGgoKTtcbiAgICAgICAgY3R4LmFyYyhjeCwgY3ksIGlubmVyUiwgMCwgTWF0aC5QSSAqIDIpO1xuICAgICAgICBjdHguc3Ryb2tlKCk7XG4gICAgICAgIGN0eC5yZXN0b3JlKCk7XG4gICAgICB9IGVsc2UgaWYgKGV2Lm1hcmtlciA9PT0gJ3NhZmUnKSB7XG4gICAgICAgIC8vIFNpbmdsZSBSZWQgQ2lyY2xlIChcdTRFMDBcdTkxQ0RcdTMwNkVcdThENjRcdTRFMzggLyBcdTMwMDcpXG4gICAgICAgIGNvbnN0IHIgPSBjcyAqIDAuMjk7XG4gICAgICAgIGNvbnN0IGx3ID0gTWF0aC5tYXgoMi40LCBjcyAqIDAuMDUyKTtcblxuICAgICAgICBjdHguc2F2ZSgpO1xuICAgICAgICBjdHguc3Ryb2tlU3R5bGUgPSAncmdiYSgyNCwgNiwgOCwgMC40NSknO1xuICAgICAgICBjdHgubGluZVdpZHRoID0gbHcgKyAyLjI7XG4gICAgICAgIGN0eC5iZWdpblBhdGgoKTtcbiAgICAgICAgY3R4LmFyYyhjeCwgY3ksIHIsIDAsIE1hdGguUEkgKiAyKTtcbiAgICAgICAgY3R4LnN0cm9rZSgpO1xuXG4gICAgICAgIGN0eC5zdHJva2VTdHlsZSA9ICcjZmY1ODYwJztcbiAgICAgICAgY3R4LmxpbmVXaWR0aCA9IGx3O1xuICAgICAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgICAgIGN0eC5hcmMoY3gsIGN5LCByLCAwLCBNYXRoLlBJICogMik7XG4gICAgICAgIGN0eC5zdHJva2UoKTtcbiAgICAgICAgY3R4LnJlc3RvcmUoKTtcbiAgICAgIH0gZWxzZSBpZiAoZXYubWFya2VyID09PSAnZ2FtZW92ZXInKSB7XG4gICAgICAgIC8vIEJsdWUgWCBtYXJrIChcdTk3NTJcdTMwNkVcdTMwRDBcdTMwQzRcdTUzNzAgLyBcdTAwRDcpXG4gICAgICAgIGNvbnN0IGFybSA9IGNzICogMC4yNTtcbiAgICAgICAgY29uc3QgbHcgPSBNYXRoLm1heCgzLjIsIGNzICogMC4wNjgpO1xuXG4gICAgICAgIGN0eC5zYXZlKCk7XG4gICAgICAgIGN0eC5saW5lQ2FwID0gJ3JvdW5kJztcbiAgICAgICAgLy8gRGFyayBuYXZ5IG91dGxpbmUgZm9yIGhpZ2ggY29udHJhc3Qgb24gZm9yZXN0IGdyZWVuXG4gICAgICAgIGN0eC5zdHJva2VTdHlsZSA9ICdyZ2JhKDQsIDE4LCAzNiwgMC43MiknO1xuICAgICAgICBjdHgubGluZVdpZHRoID0gbHcgKyAzO1xuICAgICAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgICAgIGN0eC5tb3ZlVG8oY3ggLSBhcm0sIGN5IC0gYXJtKTtcbiAgICAgICAgY3R4LmxpbmVUbyhjeCArIGFybSwgY3kgKyBhcm0pO1xuICAgICAgICBjdHgubW92ZVRvKGN4ICsgYXJtLCBjeSAtIGFybSk7XG4gICAgICAgIGN0eC5saW5lVG8oY3ggLSBhcm0sIGN5ICsgYXJtKTtcbiAgICAgICAgY3R4LnN0cm9rZSgpO1xuXG4gICAgICAgIC8vIEJyaWdodCB2aXZpZCBjeWFuLWJsdWUgWFxuICAgICAgICBjdHguc3Ryb2tlU3R5bGUgPSAnIzI5YzRmZic7XG4gICAgICAgIGN0eC5zaGFkb3dDb2xvciA9ICdyZ2JhKDQxLCAxOTYsIDI1NSwgMC41NSknO1xuICAgICAgICBjdHguc2hhZG93Qmx1ciA9IDY7XG4gICAgICAgIGN0eC5saW5lV2lkdGggPSBsdztcbiAgICAgICAgY3R4LmJlZ2luUGF0aCgpO1xuICAgICAgICBjdHgubW92ZVRvKGN4IC0gYXJtLCBjeSAtIGFybSk7XG4gICAgICAgIGN0eC5saW5lVG8oY3ggKyBhcm0sIGN5ICsgYXJtKTtcbiAgICAgICAgY3R4Lm1vdmVUbyhjeCArIGFybSwgY3kgLSBhcm0pO1xuICAgICAgICBjdHgubGluZVRvKGN4IC0gYXJtLCBjeSArIGFybSk7XG4gICAgICAgIGN0eC5zdHJva2UoKTtcbiAgICAgICAgY3R4LnJlc3RvcmUoKTtcbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIC8vIFN1YnRsZSBzbWFsbCBkb3QgZm9yIHJpc2t5L3N1Ym9wdGltYWwgbGVnYWwgbW92ZXNcbiAgICAgICAgY3R4LmZpbGxTdHlsZSA9ICdyZ2JhKDIyMCwgMjQ4LCAyMjgsIDAuMzQpJztcbiAgICAgICAgY3R4LmJlZ2luUGF0aCgpO1xuICAgICAgICBjdHguYXJjKGN4LCBjeSwgTWF0aC5tYXgoMy41LCBjcyAqIDAuMDgpLCAwLCBNYXRoLlBJICogMik7XG4gICAgICAgIGN0eC5maWxsKCk7XG4gICAgICB9XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSBkcmF3RGlzY3MoY3R4OiBDYW52YXNSZW5kZXJpbmdDb250ZXh0MkQsIHN0YXRlOiBCb2FyZFJlbmRlclN0YXRlKTogdm9pZCB7XG4gICAgY29uc3Qgb3JpZ2luID0gdGhpcy5ncmlkT3JpZ2luO1xuICAgIGNvbnN0IGNzID0gdGhpcy5jZWxsU2l6ZTtcbiAgICBjb25zdCByYWRpdXMgPSBjcyAqIDAuNDE1O1xuXG4gICAgLy8gTWFwIGFjdGl2ZSBmbGlwIGFuaW1hdGlvbnMgYnkgY2VsbCBrZXlcbiAgICBjb25zdCBmbGlwTWFwID0gbmV3IE1hcDxzdHJpbmcsIEZsaXBBbmltPigpO1xuICAgIGZvciAoY29uc3QgYW5pbSBvZiBzdGF0ZS5mbGlwQW5pbXMpIHtcbiAgICAgIGZsaXBNYXAuc2V0KGAke2FuaW0ucm93fSwke2FuaW0uY29sfWAsIGFuaW0pO1xuICAgIH1cblxuICAgIGZvciAobGV0IHIgPSAwOyByIDwgQk9BUkRfU0laRTsgcisrKSB7XG4gICAgICBmb3IgKGxldCBjID0gMDsgYyA8IEJPQVJEX1NJWkU7IGMrKykge1xuICAgICAgICBjb25zdCBjZWxsID0gc3RhdGUuYm9hcmRbcl1bY107XG4gICAgICAgIGlmIChjZWxsID09PSAwKSBjb250aW51ZTtcblxuICAgICAgICBjb25zdCBjeCA9IG9yaWdpbiArIChjICsgMC41KSAqIGNzO1xuICAgICAgICBjb25zdCBjeSA9IG9yaWdpbiArIChyICsgMC41KSAqIGNzO1xuICAgICAgICBjb25zdCBmbGlwID0gZmxpcE1hcC5nZXQoYCR7cn0sJHtjfWApO1xuXG4gICAgICAgIGlmIChmbGlwKSB7XG4gICAgICAgICAgY29uc3QgYWN0aXZlRWxhcHNlZCA9IGZsaXAuZWxhcHNlZCAtIGZsaXAuZGVsYXk7XG4gICAgICAgICAgaWYgKGFjdGl2ZUVsYXBzZWQgPD0gMCkge1xuICAgICAgICAgICAgLy8gU3RpbGwgd2FpdGluZyBmb3Igc3RhZ2dlciBkZWxheTogZHJhdyBvbGQgY29sb3JcbiAgICAgICAgICAgIHRoaXMuZHJhd1BsYXN0aWNEaXNjKGN0eCwgY3gsIGN5LCByYWRpdXMsIGZsaXAuZnJvbUNvbG9yLCAxLCAxLCAwKTtcbiAgICAgICAgICB9IGVsc2Uge1xuICAgICAgICAgICAgY29uc3QgdCA9IE1hdGgubWluKDEsIGFjdGl2ZUVsYXBzZWQgLyBmbGlwLmR1cmF0aW9uKTtcbiAgICAgICAgICAgIGNvbnN0IGFuZ2xlID0gdCAqIE1hdGguUEk7XG4gICAgICAgICAgICBjb25zdCBzY2FsZVggPSBNYXRoLm1heCgwLjA2LCBNYXRoLmFicyhNYXRoLmNvcyhhbmdsZSkpKTtcbiAgICAgICAgICAgIGNvbnN0IGxpZnQgPSBNYXRoLnNpbihhbmdsZSk7IC8vIHBlYWtzIGF0IDEuMCBtaWQtZmxpcFxuICAgICAgICAgICAgY29uc3Qgc2hvd25Db2xvciA9IHQgPCAwLjUgPyBmbGlwLmZyb21Db2xvciA6IGZsaXAudG9Db2xvcjtcbiAgICAgICAgICAgIHRoaXMuZHJhd1BsYXN0aWNEaXNjKGN0eCwgY3gsIGN5LCByYWRpdXMsIHNob3duQ29sb3IsIHNjYWxlWCwgMSArIGxpZnQgKiAwLjA4LCBsaWZ0KTtcbiAgICAgICAgICB9XG4gICAgICAgIH0gZWxzZSBpZiAoc3RhdGUucGxhY2VBbmltICYmIHN0YXRlLnBsYWNlQW5pbS5yb3cgPT09IHIgJiYgc3RhdGUucGxhY2VBbmltLmNvbCA9PT0gYykge1xuICAgICAgICAgIGNvbnN0IHQgPSBNYXRoLm1pbigxLCBzdGF0ZS5wbGFjZUFuaW0uZWxhcHNlZCAvIHN0YXRlLnBsYWNlQW5pbS5kdXJhdGlvbik7XG4gICAgICAgICAgLy8gU21vb3RoIGVhc2Utb3V0IGRyb3Agc2V0dGxlXG4gICAgICAgICAgY29uc3QgZWFzZSA9IDEgLSBNYXRoLnBvdygxIC0gdCwgMyk7XG4gICAgICAgICAgY29uc3Qgc2NhbGUgPSAxLjE4IC0gMC4xOCAqIGVhc2U7XG4gICAgICAgICAgY29uc3QgbGlmdCA9ICgxIC0gZWFzZSkgKiAwLjY1O1xuICAgICAgICAgIHRoaXMuZHJhd1BsYXN0aWNEaXNjKGN0eCwgY3gsIGN5LCByYWRpdXMsIGNlbGwsIHNjYWxlLCBzY2FsZSwgbGlmdCk7XG4gICAgICAgIH0gZWxzZSB7XG4gICAgICAgICAgdGhpcy5kcmF3UGxhc3RpY0Rpc2MoY3R4LCBjeCwgY3ksIHJhZGl1cywgY2VsbCwgMSwgMSwgMCk7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9XG4gIH1cblxuICBwcml2YXRlIGRyYXdQbGFzdGljRGlzYyhcbiAgICBjdHg6IENhbnZhc1JlbmRlcmluZ0NvbnRleHQyRCxcbiAgICBjeDogbnVtYmVyLFxuICAgIGN5OiBudW1iZXIsXG4gICAgcmFkaXVzOiBudW1iZXIsXG4gICAgY29sb3I6IFBsYXllckNvbG9yLFxuICAgIHNjYWxlWDogbnVtYmVyLFxuICAgIHNjYWxlWTogbnVtYmVyLFxuICAgIGxpZnQ6IG51bWJlclxuICApOiB2b2lkIHtcbiAgICBjdHguc2F2ZSgpO1xuXG4gICAgLy8gR3JvdW5kZWQgZHJvcCBzaGFkb3cgb250byBmb3Jlc3QgZ3JlZW4gYm9hcmRcbiAgICBjb25zdCBzaGFkb3dPZmZzZXRYID0gMS44ICsgbGlmdCAqIDQuNTtcbiAgICBjb25zdCBzaGFkb3dPZmZzZXRZID0gMi42ICsgbGlmdCAqIDcuMDtcbiAgICBjdHguc2F2ZSgpO1xuICAgIGN0eC50cmFuc2xhdGUoY3ggKyBzaGFkb3dPZmZzZXRYLCBjeSArIHNoYWRvd09mZnNldFkpO1xuICAgIGN0eC5zY2FsZShzY2FsZVgsIHNjYWxlWSAqICgxIC0gbGlmdCAqIDAuMDQpKTtcbiAgICBjdHguZmlsbFN0eWxlID0gYHJnYmEoMCwgMTIsIDUsICR7MC40NiAtIGxpZnQgKiAwLjE0fSlgO1xuICAgIGN0eC5iZWdpblBhdGgoKTtcbiAgICBjdHguYXJjKDAsIDAsIHJhZGl1cyAqIDEuMDEsIDAsIE1hdGguUEkgKiAyKTtcbiAgICBjdHguZmlsbCgpO1xuICAgIGN0eC5yZXN0b3JlKCk7XG5cbiAgICAvLyBEaXNjIGJvZHkgd2l0aCBzbGlnaHQgdXB3YXJkIGxpZnQgd2hlbiBmbGlwcGluZy9wbGFjaW5nXG4gICAgY3R4LnRyYW5zbGF0ZShjeCwgY3kgLSBsaWZ0ICogNS41KTtcbiAgICBjdHguc2NhbGUoc2NhbGVYLCBzY2FsZVkpO1xuXG4gICAgLy8gT3Bwb3NpdGUtY29sb3IgcGxhc3RpYyBzaWRlIGVkZ2UgdmlzaWJsZSBkdXJpbmcgZmxpcCAvIGJldmVsXG4gICAgY29uc3QgdGhpY2tuZXNzID0gTWF0aC5tYXgoMiwgcmFkaXVzICogMC4xMik7XG4gICAgY3R4LmZpbGxTdHlsZSA9IGNvbG9yID09PSAxID8gJyNkN2Q0Y2MnIDogJyMxYjFkMWYnO1xuICAgIGN0eC5iZWdpblBhdGgoKTtcbiAgICBjdHguYXJjKDAsIHRoaWNrbmVzcyAqIDAuNDUsIHJhZGl1cyAqIDAuOTksIDAsIE1hdGguUEkgKiAyKTtcbiAgICBjdHguZmlsbCgpO1xuXG4gICAgLy8gTWFpbiBnbG9zc3kgYWNyeWxpYyBmYWNlXG4gICAgY29uc3QgZmFjZUdyYWQgPSBjdHguY3JlYXRlUmFkaWFsR3JhZGllbnQoXG4gICAgICAtcmFkaXVzICogMC4zMixcbiAgICAgIC1yYWRpdXMgKiAwLjM0LFxuICAgICAgcmFkaXVzICogMC4wOCxcbiAgICAgIDAsXG4gICAgICAwLFxuICAgICAgcmFkaXVzICogMS4wNVxuICAgICk7XG5cbiAgICBpZiAoY29sb3IgPT09IDEpIHtcbiAgICAgIC8vIEdsb3NzeSBqZXQgYmxhY2sgcGxhc3RpY1xuICAgICAgZmFjZUdyYWQuYWRkQ29sb3JTdG9wKDAsICcjNWE2MDY2Jyk7XG4gICAgICBmYWNlR3JhZC5hZGRDb2xvclN0b3AoMC4yNCwgJyMyNDI3MmInKTtcbiAgICAgIGZhY2VHcmFkLmFkZENvbG9yU3RvcCgwLjcsICcjMGYxMTEzJyk7XG4gICAgICBmYWNlR3JhZC5hZGRDb2xvclN0b3AoMSwgJyMwNjA3MDgnKTtcbiAgICB9IGVsc2Uge1xuICAgICAgLy8gR2xvc3N5IHBlYXJsIGl2b3J5IHBsYXN0aWNcbiAgICAgIGZhY2VHcmFkLmFkZENvbG9yU3RvcCgwLCAnI2ZmZmZmZicpO1xuICAgICAgZmFjZUdyYWQuYWRkQ29sb3JTdG9wKDAuNDUsICcjZjRmMmVjJyk7XG4gICAgICBmYWNlR3JhZC5hZGRDb2xvclN0b3AoMC44MiwgJyNkOWQ1Y2InKTtcbiAgICAgIGZhY2VHcmFkLmFkZENvbG9yU3RvcCgxLCAnI2I2YjFhNScpO1xuICAgIH1cblxuICAgIGN0eC5maWxsU3R5bGUgPSBmYWNlR3JhZDtcbiAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgY3R4LmFyYygwLCAwLCByYWRpdXMsIDAsIE1hdGguUEkgKiAyKTtcbiAgICBjdHguZmlsbCgpO1xuXG4gICAgLy8gU3VidGxlIG1vbGRlZCBpbm5lciByaWRnZSByaW5nIChjbGFzc2ljIHBsYXN0aWMgUmV2ZXJzaSBkaXNjIGRldGFpbClcbiAgICBjdHguc3Ryb2tlU3R5bGUgPSBjb2xvciA9PT0gMSA/ICdyZ2JhKDI1NSwgMjU1LCAyNTUsIDAuMTEpJyA6ICdyZ2JhKDkwLCA4NiwgNzgsIDAuMTgpJztcbiAgICBjdHgubGluZVdpZHRoID0gTWF0aC5tYXgoMSwgcmFkaXVzICogMC4wNTUpO1xuICAgIGN0eC5iZWdpblBhdGgoKTtcbiAgICBjdHguYXJjKDAsIDAsIHJhZGl1cyAqIDAuNzgsIDAsIE1hdGguUEkgKiAyKTtcbiAgICBjdHguc3Ryb2tlKCk7XG5cbiAgICAvLyBDcmlzcCBnbG9zc3kgdG9wLWxlZnQgc3BlY3VsYXIgY3Jlc2NlbnQgaGlnaGxpZ2h0XG4gICAgY3R4LnNhdmUoKTtcbiAgICBjdHguZmlsbFN0eWxlID0gY29sb3IgPT09IDEgPyAncmdiYSgyNTUsIDI1NSwgMjU1LCAwLjIyKScgOiAncmdiYSgyNTUsIDI1NSwgMjU1LCAwLjY1KSc7XG4gICAgY3R4LmJlZ2luUGF0aCgpO1xuICAgIGN0eC5lbGxpcHNlKC1yYWRpdXMgKiAwLjI4LCAtcmFkaXVzICogMC4zNCwgcmFkaXVzICogMC4zNCwgcmFkaXVzICogMC4xNywgLU1hdGguUEkgLyA0LCAwLCBNYXRoLlBJICogMik7XG4gICAgY3R4LmZpbGwoKTtcbiAgICBjdHgucmVzdG9yZSgpO1xuXG4gICAgLy8gT3V0ZXIgY3Jpc3AgcmltIGJvcmRlclxuICAgIGN0eC5zdHJva2VTdHlsZSA9IGNvbG9yID09PSAxID8gJ3JnYmEoMjU1LCAyNTUsIDI1NSwgMC4xMiknIDogJ3JnYmEoNjAsIDU4LCA1MiwgMC4yOCknO1xuICAgIGN0eC5saW5lV2lkdGggPSAxO1xuICAgIGN0eC5iZWdpblBhdGgoKTtcbiAgICBjdHguYXJjKDAsIDAsIHJhZGl1cyAtIDAuNSwgMCwgTWF0aC5QSSAqIDIpO1xuICAgIGN0eC5zdHJva2UoKTtcblxuICAgIGN0eC5yZXN0b3JlKCk7XG4gIH1cblxuICBwcml2YXRlIHJvdW5kUmVjdFBhdGgoXG4gICAgY3R4OiBDYW52YXNSZW5kZXJpbmdDb250ZXh0MkQsXG4gICAgeDogbnVtYmVyLFxuICAgIHk6IG51bWJlcixcbiAgICB3OiBudW1iZXIsXG4gICAgaDogbnVtYmVyLFxuICAgIHI6IG51bWJlclxuICApOiB2b2lkIHtcbiAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgY3R4Lm1vdmVUbyh4ICsgciwgeSk7XG4gICAgY3R4LmFyY1RvKHggKyB3LCB5LCB4ICsgdywgeSArIGgsIHIpO1xuICAgIGN0eC5hcmNUbyh4ICsgdywgeSArIGgsIHgsIHkgKyBoLCByKTtcbiAgICBjdHguYXJjVG8oeCwgeSArIGgsIHgsIHksIHIpO1xuICAgIGN0eC5hcmNUbyh4LCB5LCB4ICsgdywgeSwgcik7XG4gICAgY3R4LmNsb3NlUGF0aCgpO1xuICB9XG59XG4iLCAiaW1wb3J0IHsgY3JlYXRlQXVkaW8gfSBmcm9tICdAcGlsbG93Zm9ydC93ZWIta2l0L2F1ZGlvJztcbmltcG9ydCB7XG4gIGNob29zZUFJTW92ZSxcbiAgY29tcHV0ZUVuZGdhbWVJbmZvLFxuICBldmFsdWF0ZU1vdmVzRm9yUGxheWVyLFxuICBnZW5lcmF0ZUFkdmljZSxcbn0gZnJvbSAnLi9haSc7XG5pbXBvcnQgeyBCb2FyZFJlbmRlcmVyIH0gZnJvbSAnLi9ib2FyZFJlbmRlcmVyJztcbmltcG9ydCB7XG4gIGFwcGx5TW92ZSxcbiAgQk9BUkRfU0laRSxcbiAgY2xvbmVCb2FyZCxcbiAgY291bnREaXNjcyxcbiAgY3JlYXRlSW5pdGlhbEJvYXJkLFxuICBnZXRMZWdhbE1vdmVzLFxuICBpc0dhbWVPdmVyLFxuICBvcHBvbmVudE9mLFxufSBmcm9tICcuL3JldmVyc2knO1xuaW1wb3J0IHR5cGUge1xuICBBZHZpY2VTdW1tYXJ5LFxuICBDZWxsLFxuICBEaWZmaWN1bHR5LFxuICBFbmRnYW1lSW5mbyxcbiAgRmxpcEFuaW0sXG4gIEdhbWVIYW5kbGUsXG4gIEhpc3RvcnlFbnRyeSxcbiAgTW92ZUV2YWx1YXRpb24sXG4gIFBsYWNlQW5pbSxcbiAgUGxheWVyQ29sb3IsXG4gIFBvcyxcbn0gZnJvbSAnLi90eXBlcyc7XG5cbmNsYXNzIFRhY3RpY2FsUmV2ZXJzaUFwcCB7XG4gIHByaXZhdGUgY2FudmFzOiBIVE1MQ2FudmFzRWxlbWVudDtcbiAgcHJpdmF0ZSBib2FyZFN0YWdlOiBIVE1MRWxlbWVudDtcbiAgcHJpdmF0ZSByZW5kZXJlcjogQm9hcmRSZW5kZXJlcjtcblxuICAvLyBBdWRpb1xuICBwcml2YXRlIGF1ZGlvID0gY3JlYXRlQXVkaW8oe1xuICAgIGJnbVZvbHVtZTogMC4yOCxcbiAgICBzZnhWb2x1bWU6IDAuNzIsXG4gICAgbXV0ZVN0b3JhZ2VLZXk6ICd0YWN0aWNhbF9yZXZlcnNpX211dGVkJyxcbiAgICBkZWZhdWx0U2Z4TWluR2FwTXM6IDI4LFxuICB9KTtcbiAgcHJpdmF0ZSBhdWRpb0xvYWRlZCA9IGZhbHNlO1xuICBwcml2YXRlIGJnbVN0YXJ0ZWQgPSBmYWxzZTtcblxuICAvLyBHYW1lIHN0YXRlXG4gIHByaXZhdGUgc2NyZWVuOiAndGl0bGUnIHwgJ3BsYXlpbmcnIHwgJ2dhbWVvdmVyJyA9ICd0aXRsZSc7XG4gIHByaXZhdGUgZGlmZmljdWx0eTogRGlmZmljdWx0eSA9ICdub3JtYWwnO1xuICBwcml2YXRlIHBsYXllckNvbG9yOiBQbGF5ZXJDb2xvciA9IDE7XG4gIHByaXZhdGUgaGlzdG9yeTogSGlzdG9yeUVudHJ5W10gPSBbXTtcbiAgcHJpdmF0ZSBoaXN0b3J5SW5kZXggPSAwO1xuXG4gIHByaXZhdGUgZXZhbHVhdGlvbnM6IE1vdmVFdmFsdWF0aW9uW10gPSBbXTtcbiAgcHJpdmF0ZSBlbmRnYW1lOiBFbmRnYW1lSW5mbyA9IHtcbiAgICBhY3RpdmU6IGZhbHNlLFxuICAgIG1vdmVzUmVtYWluaW5nOiA2MCxcbiAgICBlbXB0eUNvdW50OiA2MCxcbiAgICBvdXRjb21lOiAnZHJhdycsXG4gICAgZmluYWxEaWZmOiBudWxsLFxuICAgIGV4YWN0OiBmYWxzZSxcbiAgfTtcbiAgcHJpdmF0ZSBhZHZpY2U6IEFkdmljZVN1bW1hcnkgfCBudWxsID0gbnVsbDtcblxuICAvLyBJbnRlcmFjdGlvbiAmIGFuaW1hdGlvbnNcbiAgcHJpdmF0ZSBob3ZlckNlbGw6IFBvcyB8IG51bGwgPSBudWxsO1xuICBwcml2YXRlIGN1cnNvckNlbGw6IFBvcyB8IG51bGwgPSBudWxsO1xuICBwcml2YXRlIGZsaXBBbmltczogRmxpcEFuaW1bXSA9IFtdO1xuICBwcml2YXRlIHBsYWNlQW5pbTogUGxhY2VBbmltIHwgbnVsbCA9IG51bGw7XG4gIHByaXZhdGUgYWlUaW1lcjogbnVtYmVyIHwgbnVsbCA9IG51bGw7IC8vIHNlY29uZHMgcmVtYWluaW5nIGJlZm9yZSBBSSBwbGF5c1xuICBwcml2YXRlIHRvYXN0VGltZXIgPSAwO1xuICBwcml2YXRlIHRpbWUgPSAwO1xuICBwcml2YXRlIHBhdXNlZCA9IGZhbHNlO1xuICBwcml2YXRlIHJhZklkOiBudW1iZXIgfCBudWxsID0gbnVsbDtcbiAgcHJpdmF0ZSBsYXN0RnJhbWVNcyA9IDA7XG5cbiAgLy8gR2FtZXBhZCBwb2xsaW5nIHN0YXRlXG4gIHByaXZhdGUgZ3BDb29sZG93biA9IDA7XG4gIHByaXZhdGUgZ3BQcmV2QnV0dG9uczogYm9vbGVhbltdID0gW107XG5cbiAgLy8gRE9NIGVsZW1lbnRzXG4gIHByaXZhdGUgZWxUaXRsZU92ZXJsYXk6IEhUTUxFbGVtZW50O1xuICBwcml2YXRlIGVsR2FtZU92ZXJPdmVybGF5OiBIVE1MRWxlbWVudDtcbiAgcHJpdmF0ZSBlbEJvYXJkVG9hc3Q6IEhUTUxFbGVtZW50O1xuICBwcml2YXRlIGVsQ291bnRCbGFjazogSFRNTEVsZW1lbnQ7XG4gIHByaXZhdGUgZWxDb3VudFdoaXRlOiBIVE1MRWxlbWVudDtcbiAgcHJpdmF0ZSBlbExhYmVsQmxhY2tSb2xlOiBIVE1MRWxlbWVudDtcbiAgcHJpdmF0ZSBlbExhYmVsV2hpdGVSb2xlOiBIVE1MRWxlbWVudDtcbiAgcHJpdmF0ZSBlbFNjb3JlQmxhY2tCb3g6IEhUTUxFbGVtZW50O1xuICBwcml2YXRlIGVsU2NvcmVXaGl0ZUJveDogSFRNTEVsZW1lbnQ7XG4gIHByaXZhdGUgZWxUdXJuQmFkZ2U6IEhUTUxFbGVtZW50O1xuICBwcml2YXRlIGVsRW5kZ2FtZUNhcmQ6IEhUTUxFbGVtZW50O1xuICBwcml2YXRlIGVsUGhhc2VUYWc6IEhUTUxFbGVtZW50O1xuICBwcml2YXRlIGVsRW5kZ2FtZVRleHQ6IEhUTUxFbGVtZW50O1xuICBwcml2YXRlIGVsRW5kZ2FtZU91dGNvbWU6IEhUTUxFbGVtZW50O1xuICBwcml2YXRlIGVsQmVzdE1vdmVQaWxsOiBIVE1MRWxlbWVudDtcbiAgcHJpdmF0ZSBlbEFkdmljZUhlYWRsaW5lOiBIVE1MRWxlbWVudDtcbiAgcHJpdmF0ZSBlbEFkdmljZUxpc3Q6IEhUTUxFbGVtZW50O1xuICBwcml2YXRlIGVsTW92ZUNvdW50ZXI6IEhUTUxFbGVtZW50O1xuICBwcml2YXRlIGVsQnRuVW5kbzogSFRNTEJ1dHRvbkVsZW1lbnQ7XG4gIHByaXZhdGUgZWxCdG5SZWRvOiBIVE1MQnV0dG9uRWxlbWVudDtcbiAgcHJpdmF0ZSBlbEJ0bk11dGU6IEhUTUxCdXR0b25FbGVtZW50O1xuICBwcml2YXRlIGVsR2FtZU92ZXJUaXRsZTogSFRNTEVsZW1lbnQ7XG4gIHByaXZhdGUgZWxHYW1lT3ZlclNjb3JlOiBIVE1MRWxlbWVudDtcbiAgcHJpdmF0ZSBlbEdhbWVPdmVyRGVzYzogSFRNTEVsZW1lbnQ7XG5cbiAgY29uc3RydWN0b3IoKSB7XG4gICAgdGhpcy5jYW52YXMgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnYm9hcmQtY2FudmFzJykgYXMgSFRNTENhbnZhc0VsZW1lbnQ7XG4gICAgdGhpcy5ib2FyZFN0YWdlID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2JvYXJkLXN0YWdlJykgYXMgSFRNTEVsZW1lbnQ7XG4gICAgdGhpcy5yZW5kZXJlciA9IG5ldyBCb2FyZFJlbmRlcmVyKHRoaXMuY2FudmFzKTtcblxuICAgIHRoaXMuZWxUaXRsZU92ZXJsYXkgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgndGl0bGUtb3ZlcmxheScpITtcbiAgICB0aGlzLmVsR2FtZU92ZXJPdmVybGF5ID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2dhbWVvdmVyLW92ZXJsYXknKSE7XG4gICAgdGhpcy5lbEJvYXJkVG9hc3QgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnYm9hcmQtdG9hc3QnKSE7XG4gICAgdGhpcy5lbENvdW50QmxhY2sgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnY291bnQtYmxhY2snKSE7XG4gICAgdGhpcy5lbENvdW50V2hpdGUgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnY291bnQtd2hpdGUnKSE7XG4gICAgdGhpcy5lbExhYmVsQmxhY2tSb2xlID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2xhYmVsLWJsYWNrLXJvbGUnKSE7XG4gICAgdGhpcy5lbExhYmVsV2hpdGVSb2xlID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2xhYmVsLXdoaXRlLXJvbGUnKSE7XG4gICAgdGhpcy5lbFNjb3JlQmxhY2tCb3ggPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnc2NvcmUtYmxhY2stYm94JykhO1xuICAgIHRoaXMuZWxTY29yZVdoaXRlQm94ID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ3Njb3JlLXdoaXRlLWJveCcpITtcbiAgICB0aGlzLmVsVHVybkJhZGdlID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ3R1cm4tYmFkZ2UnKSE7XG4gICAgdGhpcy5lbEVuZGdhbWVDYXJkID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2VuZGdhbWUtY2FyZCcpITtcbiAgICB0aGlzLmVsUGhhc2VUYWcgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgncGhhc2UtdGFnJykhO1xuICAgIHRoaXMuZWxFbmRnYW1lVGV4dCA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdlbmRnYW1lLXRleHQnKSE7XG4gICAgdGhpcy5lbEVuZGdhbWVPdXRjb21lID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2VuZGdhbWUtb3V0Y29tZScpITtcbiAgICB0aGlzLmVsQmVzdE1vdmVQaWxsID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2Jlc3QtbW92ZS1waWxsJykhO1xuICAgIHRoaXMuZWxBZHZpY2VIZWFkbGluZSA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdhZHZpY2UtaGVhZGxpbmUnKSE7XG4gICAgdGhpcy5lbEFkdmljZUxpc3QgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnYWR2aWNlLWxpc3QnKSE7XG4gICAgdGhpcy5lbE1vdmVDb3VudGVyID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ21vdmUtY291bnRlcicpITtcbiAgICB0aGlzLmVsQnRuVW5kbyA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdidG4tdW5kbycpIGFzIEhUTUxCdXR0b25FbGVtZW50O1xuICAgIHRoaXMuZWxCdG5SZWRvID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2J0bi1yZWRvJykgYXMgSFRNTEJ1dHRvbkVsZW1lbnQ7XG4gICAgdGhpcy5lbEJ0bk11dGUgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnYnRuLW11dGUnKSBhcyBIVE1MQnV0dG9uRWxlbWVudDtcbiAgICB0aGlzLmVsR2FtZU92ZXJUaXRsZSA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdnYW1lb3Zlci10aXRsZScpITtcbiAgICB0aGlzLmVsR2FtZU92ZXJTY29yZSA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdnYW1lb3Zlci1zY29yZScpITtcbiAgICB0aGlzLmVsR2FtZU92ZXJEZXNjID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2dhbWVvdmVyLWRlc2MnKSE7XG5cbiAgICB0aGlzLmJpbmRVSSgpO1xuICAgIHRoaXMuYmluZENhbnZhc0V2ZW50cygpO1xuICAgIHRoaXMuYmluZEtleWJvYXJkKCk7XG4gICAgZG9jdW1lbnQuYm9keS5jbGFzc0xpc3QuYWRkKCd0aXRsZS1hY3RpdmUnKTtcbiAgICB0aGlzLmluaXRCb2FyZE9ubHkoKTtcbiAgICB0aGlzLnNldHVwUmVzaXplKCk7XG4gICAgdGhpcy5yZWdpc3RlcldpbmRvd0hhbmRsZSgpO1xuICAgIHRoaXMudXBkYXRlTXV0ZUJ1dHRvbigpO1xuXG4gICAgdm9pZCB0aGlzLnByZWxvYWRBdWRpbygpO1xuICAgIHRoaXMuc3RhcnRMb29wKCk7XG4gIH1cblxuICBwcml2YXRlIGFzeW5jIHByZWxvYWRBdWRpbygpOiBQcm9taXNlPHZvaWQ+IHtcbiAgICB0cnkge1xuICAgICAgYXdhaXQgdGhpcy5hdWRpby5sb2FkKHtcbiAgICAgICAgYmdtOiAnYXNzZXRzL2F1ZGlvL2JnbV9zdHVkeS5tcDMnLFxuICAgICAgICBwbGFjZTogJ2Fzc2V0cy9hdWRpby9wbGFjZV9zdG9uZS53YXYnLFxuICAgICAgICBmbGlwOiAnYXNzZXRzL2F1ZGlvL2ZsaXBfc3RvbmUud2F2JyxcbiAgICAgICAgY2xpY2s6ICdhc3NldHMvYXVkaW8vdWlfY2xpY2sud2F2JyxcbiAgICAgICAgcGFzczogJ2Fzc2V0cy9hdWRpby9wYXNzX2NoaW1lLndhdicsXG4gICAgICAgIHdpbjogJ2Fzc2V0cy9hdWRpby9nYW1lX3dpbi53YXYnLFxuICAgICAgICBsb3NlOiAnYXNzZXRzL2F1ZGlvL2dhbWVfbG9zZS53YXYnLFxuICAgICAgfSk7XG4gICAgICB0aGlzLmF1ZGlvTG9hZGVkID0gdHJ1ZTtcbiAgICB9IGNhdGNoIHtcbiAgICAgIC8vIEF1ZGlvIGZhaWx1cmUgaXMgbm9uLWZhdGFsXG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSB1bmxvY2tBbmRTdGFydEF1ZGlvKCk6IHZvaWQge1xuICAgIHRoaXMuYXVkaW8udW5sb2NrKCk7XG4gICAgaWYgKHRoaXMuYXVkaW9Mb2FkZWQgJiYgIXRoaXMuYmdtU3RhcnRlZCkge1xuICAgICAgdGhpcy5iZ21TdGFydGVkID0gdHJ1ZTtcbiAgICAgIHRoaXMuYXVkaW8ucGxheUJnbSgnYmdtJywgeyBsb29wOiB0cnVlLCB2b2x1bWU6IDAuMzUsIGZhZGVNczogNjAwIH0pO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgcGxheVNmeChrZXk6IHN0cmluZywgb3B0cz86IHsgdm9sdW1lPzogbnVtYmVyOyByYXRlPzogbnVtYmVyOyBqaXR0ZXI/OiBudW1iZXIgfSk6IHZvaWQge1xuICAgIGlmICghdGhpcy5hdWRpb0xvYWRlZCkgcmV0dXJuO1xuICAgIHRoaXMuYXVkaW8ucGxheVNmeChrZXksIG9wdHMpO1xuICB9XG5cbiAgcHJpdmF0ZSBjdXJyZW50RW50cnkoKTogSGlzdG9yeUVudHJ5IHtcbiAgICByZXR1cm4gdGhpcy5oaXN0b3J5W3RoaXMuaGlzdG9yeUluZGV4XTtcbiAgfVxuXG4gIHByaXZhdGUgaW5pdEJvYXJkT25seSgpOiB2b2lkIHtcbiAgICBjb25zdCBpbml0aWFsOiBIaXN0b3J5RW50cnkgPSB7XG4gICAgICBib2FyZDogY3JlYXRlSW5pdGlhbEJvYXJkKCksXG4gICAgICB0dXJuOiAxLFxuICAgICAgbGFzdE1vdmU6IG51bGwsXG4gICAgICBtb3ZlTnVtYmVyOiAwLFxuICAgICAgcGFzc2VkQnk6IG51bGwsXG4gICAgfTtcbiAgICB0aGlzLmhpc3RvcnkgPSBbaW5pdGlhbF07XG4gICAgdGhpcy5oaXN0b3J5SW5kZXggPSAwO1xuICAgIHRoaXMuZmxpcEFuaW1zID0gW107XG4gICAgdGhpcy5wbGFjZUFuaW0gPSBudWxsO1xuICAgIHRoaXMuYWlUaW1lciA9IG51bGw7XG4gICAgdGhpcy5yZWNvbXB1dGVBbmFseXNpcygpO1xuICAgIHRoaXMuc3luY1VJKCk7XG4gIH1cblxuICBwdWJsaWMgc3RhcnRHYW1lKGRpZmZpY3VsdHk/OiBEaWZmaWN1bHR5LCBwbGF5ZXJDb2xvcj86IFBsYXllckNvbG9yKTogdm9pZCB7XG4gICAgaWYgKGRpZmZpY3VsdHkpIHRoaXMuZGlmZmljdWx0eSA9IGRpZmZpY3VsdHk7XG4gICAgaWYgKHBsYXllckNvbG9yKSB0aGlzLnBsYXllckNvbG9yID0gcGxheWVyQ29sb3I7XG5cbiAgICB0aGlzLnN5bmNTZXR0aW5nQnV0dG9ucygpO1xuICAgIHRoaXMuc2NyZWVuID0gJ3BsYXlpbmcnO1xuICAgIGRvY3VtZW50LmJvZHkuY2xhc3NMaXN0LnJlbW92ZSgndGl0bGUtYWN0aXZlJyk7XG4gICAgdGhpcy5lbFRpdGxlT3ZlcmxheS5jbGFzc0xpc3QuYWRkKCdoaWRkZW4nKTtcbiAgICB0aGlzLmVsR2FtZU92ZXJPdmVybGF5LmNsYXNzTGlzdC5hZGQoJ2hpZGRlbicpO1xuICAgIHRoaXMuaGlkZVRvYXN0KCk7XG5cbiAgICBjb25zdCBpbml0aWFsOiBIaXN0b3J5RW50cnkgPSB7XG4gICAgICBib2FyZDogY3JlYXRlSW5pdGlhbEJvYXJkKCksXG4gICAgICB0dXJuOiAxLFxuICAgICAgbGFzdE1vdmU6IG51bGwsXG4gICAgICBtb3ZlTnVtYmVyOiAwLFxuICAgICAgcGFzc2VkQnk6IG51bGwsXG4gICAgfTtcbiAgICB0aGlzLmhpc3RvcnkgPSBbaW5pdGlhbF07XG4gICAgdGhpcy5oaXN0b3J5SW5kZXggPSAwO1xuICAgIHRoaXMuZmxpcEFuaW1zID0gW107XG4gICAgdGhpcy5wbGFjZUFuaW0gPSBudWxsO1xuICAgIHRoaXMuYWlUaW1lciA9IG51bGw7XG4gICAgdGhpcy5jdXJzb3JDZWxsID0gbnVsbDtcblxuICAgIHRoaXMucmVjb21wdXRlQW5hbHlzaXMoKTtcbiAgICB0aGlzLnN5bmNVSSgpO1xuICAgIHRoaXMuc2NoZWR1bGVBSUlmTmVlZGVkKCk7XG4gIH1cblxuICBwcml2YXRlIHNjaGVkdWxlQUlJZk5lZWRlZCgpOiB2b2lkIHtcbiAgICBpZiAodGhpcy5zY3JlZW4gIT09ICdwbGF5aW5nJykge1xuICAgICAgdGhpcy5haVRpbWVyID0gbnVsbDtcbiAgICAgIHJldHVybjtcbiAgICB9XG4gICAgY29uc3QgZW50cnkgPSB0aGlzLmN1cnJlbnRFbnRyeSgpO1xuICAgIGlmICghaXNHYW1lT3ZlcihlbnRyeS5ib2FyZCkgJiYgZW50cnkudHVybiAhPT0gdGhpcy5wbGF5ZXJDb2xvcikge1xuICAgICAgdGhpcy5haVRpbWVyID0gMC40MjtcbiAgICB9IGVsc2Uge1xuICAgICAgdGhpcy5haVRpbWVyID0gbnVsbDtcbiAgICB9XG4gIH1cblxuICBwdWJsaWMgcGxheU1vdmUocm93OiBudW1iZXIsIGNvbDogbnVtYmVyKTogYm9vbGVhbiB7XG4gICAgaWYgKHRoaXMuc2NyZWVuICE9PSAncGxheWluZycpIHJldHVybiBmYWxzZTtcbiAgICBjb25zdCBlbnRyeSA9IHRoaXMuY3VycmVudEVudHJ5KCk7XG4gICAgaWYgKGVudHJ5LnR1cm4gIT09IHRoaXMucGxheWVyQ29sb3IpIHJldHVybiBmYWxzZTtcbiAgICBpZiAodGhpcy5haVRpbWVyICE9PSBudWxsKSByZXR1cm4gZmFsc2U7XG5cbiAgICByZXR1cm4gdGhpcy5jb21taXRNb3ZlKHJvdywgY29sLCB0aGlzLnBsYXllckNvbG9yKTtcbiAgfVxuXG4gIHByaXZhdGUgY29tbWl0TW92ZShyb3c6IG51bWJlciwgY29sOiBudW1iZXIsIGNvbG9yOiBQbGF5ZXJDb2xvcik6IGJvb2xlYW4ge1xuICAgIGNvbnN0IGVudHJ5ID0gdGhpcy5jdXJyZW50RW50cnkoKTtcbiAgICBjb25zdCByZXMgPSBhcHBseU1vdmUoZW50cnkuYm9hcmQsIHJvdywgY29sLCBjb2xvcik7XG4gICAgaWYgKCFyZXMpIHJldHVybiBmYWxzZTtcblxuICAgIGNvbnN0IHsgbmV4dEJvYXJkLCBmbGlwcyB9ID0gcmVzO1xuICAgIGNvbnN0IG9wcCA9IG9wcG9uZW50T2YoY29sb3IpO1xuICAgIGNvbnN0IG9wcE1vdmVzID0gZ2V0TGVnYWxNb3ZlcyhuZXh0Qm9hcmQsIG9wcCk7XG4gICAgY29uc3QgbXlOZXh0TW92ZXMgPSBnZXRMZWdhbE1vdmVzKG5leHRCb2FyZCwgY29sb3IpO1xuXG4gICAgbGV0IG5leHRUdXJuOiBQbGF5ZXJDb2xvciA9IG9wcDtcbiAgICBsZXQgcGFzc2VkQnk6IFBsYXllckNvbG9yIHwgbnVsbCA9IG51bGw7XG4gICAgbGV0IGVuZGVkID0gZmFsc2U7XG5cbiAgICBpZiAob3BwTW92ZXMubGVuZ3RoID09PSAwICYmIG15TmV4dE1vdmVzLmxlbmd0aCA9PT0gMCkge1xuICAgICAgZW5kZWQgPSB0cnVlO1xuICAgIH0gZWxzZSBpZiAob3BwTW92ZXMubGVuZ3RoID09PSAwKSB7XG4gICAgICBuZXh0VHVybiA9IGNvbG9yO1xuICAgICAgcGFzc2VkQnkgPSBvcHA7XG4gICAgfVxuXG4gICAgLy8gVHJ1bmNhdGUgcmVkbyBzdGFjayBpZiBicmFuY2hpbmcgZnJvbSBlYXJsaWVyIGhpc3RvcnlcbiAgICBpZiAodGhpcy5oaXN0b3J5SW5kZXggPCB0aGlzLmhpc3RvcnkubGVuZ3RoIC0gMSkge1xuICAgICAgdGhpcy5oaXN0b3J5ID0gdGhpcy5oaXN0b3J5LnNsaWNlKDAsIHRoaXMuaGlzdG9yeUluZGV4ICsgMSk7XG4gICAgfVxuXG4gICAgY29uc3QgbmV4dEVudHJ5OiBIaXN0b3J5RW50cnkgPSB7XG4gICAgICBib2FyZDogbmV4dEJvYXJkLFxuICAgICAgdHVybjogbmV4dFR1cm4sXG4gICAgICBsYXN0TW92ZTogeyByb3csIGNvbCwgY29sb3IgfSxcbiAgICAgIG1vdmVOdW1iZXI6IGVudHJ5Lm1vdmVOdW1iZXIgKyAxLFxuICAgICAgcGFzc2VkQnksXG4gICAgfTtcbiAgICB0aGlzLmhpc3RvcnkucHVzaChuZXh0RW50cnkpO1xuICAgIHRoaXMuaGlzdG9yeUluZGV4ID0gdGhpcy5oaXN0b3J5Lmxlbmd0aCAtIDE7XG5cbiAgICAvLyBUcmlnZ2VyIHBsYWNlbWVudCArIHN0YWdnZXJlZCBmbGlwIGFuaW1hdGlvbnNcbiAgICB0aGlzLnBsYWNlQW5pbSA9IHsgcm93LCBjb2wsIGNvbG9yLCBlbGFwc2VkOiAwLCBkdXJhdGlvbjogMC4xNiB9O1xuICAgIHRoaXMuZmxpcEFuaW1zID0gZmxpcHMubWFwKChwKSA9PiB7XG4gICAgICBjb25zdCBkaXN0ID0gTWF0aC5oeXBvdChwLnJvdyAtIHJvdywgcC5jb2wgLSBjb2wpO1xuICAgICAgcmV0dXJuIHtcbiAgICAgICAgcm93OiBwLnJvdyxcbiAgICAgICAgY29sOiBwLmNvbCxcbiAgICAgICAgZnJvbUNvbG9yOiBvcHAsXG4gICAgICAgIHRvQ29sb3I6IGNvbG9yLFxuICAgICAgICBkZWxheTogMC4wNSArIGRpc3QgKiAwLjA0NSxcbiAgICAgICAgZWxhcHNlZDogMCxcbiAgICAgICAgZHVyYXRpb246IDAuMjYsXG4gICAgICAgIHNvdW5kUGxheWVkOiBmYWxzZSxcbiAgICAgIH07XG4gICAgfSk7XG5cbiAgICB0aGlzLnBsYXlTZngoJ3BsYWNlJywgeyB2b2x1bWU6IDAuODUsIGppdHRlcjogMC4wNSB9KTtcblxuICAgIGlmIChwYXNzZWRCeSAhPT0gbnVsbCAmJiAhZW5kZWQpIHtcbiAgICAgIGNvbnN0IHBhc3NlZE5hbWUgPSBwYXNzZWRCeSA9PT0gMSA/ICdcdTlFRDInIDogJ1x1NzY3RCc7XG4gICAgICB0aGlzLnNob3dUb2FzdChgJHtwYXNzZWROYW1lfVx1MzA2Rlx1NjI1M1x1MzA2Nlx1MzA4Qlx1NTgzNFx1NjI0MFx1MzA0Q1x1MzA2QVx1MzA0NFx1MzA1Rlx1MzA4MVx1MzBEMVx1MzBCOVx1RkYwMWAsIDEuOCk7XG4gICAgICB0aGlzLnBsYXlTZngoJ3Bhc3MnLCB7IHZvbHVtZTogMC42NSB9KTtcbiAgICB9XG5cbiAgICB0aGlzLnJlY29tcHV0ZUFuYWx5c2lzKCk7XG5cbiAgICBpZiAoZW5kZWQpIHtcbiAgICAgIHRoaXMuaGFuZGxlR2FtZU92ZXIobmV4dEJvYXJkKTtcbiAgICB9IGVsc2Uge1xuICAgICAgdGhpcy5zY2hlZHVsZUFJSWZOZWVkZWQoKTtcbiAgICB9XG5cbiAgICB0aGlzLnN5bmNVSSgpO1xuICAgIHJldHVybiB0cnVlO1xuICB9XG5cbiAgcHJpdmF0ZSBoYW5kbGVHYW1lT3Zlcihib2FyZDogQ2VsbFtdW10pOiB2b2lkIHtcbiAgICB0aGlzLnNjcmVlbiA9ICdnYW1lb3Zlcic7XG4gICAgdGhpcy5haVRpbWVyID0gbnVsbDtcbiAgICBjb25zdCB7IGJsYWNrLCB3aGl0ZSB9ID0gY291bnREaXNjcyhib2FyZCk7XG4gICAgY29uc3QgbXlDb3VudCA9IHRoaXMucGxheWVyQ29sb3IgPT09IDEgPyBibGFjayA6IHdoaXRlO1xuICAgIGNvbnN0IGFpQ291bnQgPSB0aGlzLnBsYXllckNvbG9yID09PSAxID8gd2hpdGUgOiBibGFjaztcblxuICAgIGxldCB0aXRsZSA9ICdcdTVGMTVcdTMwNERcdTUyMDZcdTMwNTEnO1xuICAgIGxldCBkZXNjID0gJ1x1NEU5Mlx1ODlEMlx1MzA2RVx1N0QyMFx1NjY3NFx1MzA4OVx1MzA1N1x1MzA0NFx1NTJERFx1OENBMFx1MzA2N1x1MzA1N1x1MzA1Rlx1RkYwMVx1NEUwMFx1NjI0Qlx1NjIzQlx1MzA4Qlx1MzBEQ1x1MzBCRlx1MzBGM1x1MzA2N1x1NTIwNlx1NUM5MFx1MzA5Mlx1NzgxNFx1N0E3Nlx1MzA2N1x1MzA0RFx1MzA3RVx1MzA1OVx1MzAwMic7XG4gICAgaWYgKG15Q291bnQgPiBhaUNvdW50KSB7XG4gICAgICB0aXRsZSA9ICdcdTMwNDJcdTMwNkFcdTMwNUZcdTMwNkVcdTUyRERcdTUyMjlcdUZGMDEnO1xuICAgICAgZGVzYyA9IGBcdTMwNEFcdTg5OEJcdTRFOEJcdUZGMDErJHtteUNvdW50IC0gYWlDb3VudH1cdTc3RjNcdTVERUVcdTMwNjdcdTUyRERcdTMwNjFcdTUyMDdcdTMwOEFcdTMwN0VcdTMwNTdcdTMwNUZcdTMwMDJcdTUyMjVcdTMwNkVcdTk2RTNcdTY2MTNcdTVFQTZcdTMwNkJcdTMwODJcdTYzMTFcdTYyMjZcdTMwNTdcdTMwNjZcdTMwN0ZcdTMwN0VcdTMwNTdcdTMwODdcdTMwNDZcdTMwMDJgO1xuICAgICAgdGhpcy5wbGF5U2Z4KCd3aW4nLCB7IHZvbHVtZTogMC43OCB9KTtcbiAgICB9IGVsc2UgaWYgKG15Q291bnQgPCBhaUNvdW50KSB7XG4gICAgICB0aXRsZSA9ICdBSVx1MzA2RVx1NTJERFx1NTIyOSc7XG4gICAgICBkZXNjID0gYCR7YWlDb3VudCAtIG15Q291bnR9XHU3N0YzXHU1REVFXHUzMDY3XHU2MERDXHU2NTU3XHUzMDAyXHUzMDBDXHU3NkU0XHU5NzYyXHUzMDkyXHU2MzJGXHUzMDhBXHU4RkQ0XHUzMDhCXHUzMDBEXHUzMDRCXHUzMDg5XHU0RTAwXHU2MjRCXHU2MjNCXHUzMDYzXHUzMDY2XHU1MjI1XHUzMDZFXHU2MjRCXHUzMDkyXHU4QTY2XHUzMDVCXHUzMDdFXHUzMDU5XHUzMDAyYDtcbiAgICAgIHRoaXMucGxheVNmeCgnbG9zZScsIHsgdm9sdW1lOiAwLjcyIH0pO1xuICAgIH0gZWxzZSB7XG4gICAgICB0aGlzLnBsYXlTZngoJ3Bhc3MnLCB7IHZvbHVtZTogMC43IH0pO1xuICAgIH1cblxuICAgIHRoaXMuZWxHYW1lT3ZlclRpdGxlLnRleHRDb250ZW50ID0gdGl0bGU7XG4gICAgdGhpcy5lbEdhbWVPdmVyU2NvcmUudGV4dENvbnRlbnQgPSBgXHU5RUQyICR7YmxhY2t9IC0gJHt3aGl0ZX0gXHU3NjdEYDtcbiAgICB0aGlzLmVsR2FtZU92ZXJEZXNjLnRleHRDb250ZW50ID0gZGVzYztcbiAgICB0aGlzLmVsR2FtZU92ZXJPdmVybGF5LmNsYXNzTGlzdC5yZW1vdmUoJ2hpZGRlbicpO1xuICB9XG5cbiAgcHVibGljIHVuZG8oKTogYm9vbGVhbiB7XG4gICAgaWYgKHRoaXMuaGlzdG9yeUluZGV4IDw9IDApIHJldHVybiBmYWxzZTtcbiAgICB0aGlzLmFpVGltZXIgPSBudWxsO1xuICAgIHRoaXMuZmxpcEFuaW1zID0gW107XG4gICAgdGhpcy5wbGFjZUFuaW0gPSBudWxsO1xuICAgIHRoaXMuZWxHYW1lT3Zlck92ZXJsYXkuY2xhc3NMaXN0LmFkZCgnaGlkZGVuJyk7XG4gICAgaWYgKHRoaXMuc2NyZWVuID09PSAnZ2FtZW92ZXInKSB7XG4gICAgICB0aGlzLnNjcmVlbiA9ICdwbGF5aW5nJztcbiAgICB9XG5cbiAgICAvLyBTdGVwIGJhY2sgdG8gcHJldmlvdXMgcGxheWVyIGRlY2lzaW9uIHBvaW50IHNvIHBsYXllciBjYW4gdGVzdCBhbHRlcm5hdGl2ZXMgaW1tZWRpYXRlbHlcbiAgICBsZXQgdGFyZ2V0ID0gdGhpcy5oaXN0b3J5SW5kZXggLSAxO1xuICAgIHdoaWxlICh0YXJnZXQgPiAwICYmIHRoaXMuaGlzdG9yeVt0YXJnZXRdLnR1cm4gIT09IHRoaXMucGxheWVyQ29sb3IpIHtcbiAgICAgIHRhcmdldC0tO1xuICAgIH1cblxuICAgIHRoaXMuaGlzdG9yeUluZGV4ID0gdGFyZ2V0O1xuICAgIHRoaXMucGxheVNmeCgnY2xpY2snLCB7IHZvbHVtZTogMC42LCByYXRlOiAwLjkyIH0pO1xuICAgIHRoaXMucmVjb21wdXRlQW5hbHlzaXMoKTtcbiAgICB0aGlzLnN5bmNVSSgpO1xuXG4gICAgLy8gSWYgd2UgbGFuZGVkIG9uIGluZGV4IDAgYW5kIEFJIG1vdmVzIGZpcnN0IChwbGF5ZXIgaXMgV2hpdGUpLCBsZXQgQUkgcGxheSBhZ2FpbiBpZiBkZXNpcmVkLFxuICAgIC8vIG9yIHdhaXQ6IGlmIHBsYXllciBpcyBXaGl0ZSBhbmQgaW5kZXggMCBpcyBCbGFjaydzIHR1cm4sIHN0ZXBwaW5nIGJhY2sgdG8gaW5kZXggMCB0cmlnZ2VycyBBSS5cbiAgICBpZiAodGhpcy5jdXJyZW50RW50cnkoKS50dXJuICE9PSB0aGlzLnBsYXllckNvbG9yKSB7XG4gICAgICB0aGlzLnNjaGVkdWxlQUlJZk5lZWRlZCgpO1xuICAgIH1cbiAgICByZXR1cm4gdHJ1ZTtcbiAgfVxuXG4gIHB1YmxpYyByZWRvKCk6IGJvb2xlYW4ge1xuICAgIGlmICh0aGlzLmhpc3RvcnlJbmRleCA+PSB0aGlzLmhpc3RvcnkubGVuZ3RoIC0gMSkgcmV0dXJuIGZhbHNlO1xuICAgIHRoaXMuYWlUaW1lciA9IG51bGw7XG4gICAgdGhpcy5mbGlwQW5pbXMgPSBbXTtcbiAgICB0aGlzLnBsYWNlQW5pbSA9IG51bGw7XG5cbiAgICAvLyBBZHZhbmNlIGZvcndhcmQgdG8gbmV4dCBwbGF5ZXIgZGVjaXNpb24gcG9pbnQgKG9yIGVuZCBvZiBoaXN0b3J5KVxuICAgIGxldCB0YXJnZXQgPSB0aGlzLmhpc3RvcnlJbmRleCArIDE7XG4gICAgd2hpbGUgKFxuICAgICAgdGFyZ2V0IDwgdGhpcy5oaXN0b3J5Lmxlbmd0aCAtIDEgJiZcbiAgICAgIHRoaXMuaGlzdG9yeVt0YXJnZXRdLnR1cm4gIT09IHRoaXMucGxheWVyQ29sb3JcbiAgICApIHtcbiAgICAgIHRhcmdldCsrO1xuICAgIH1cblxuICAgIHRoaXMuaGlzdG9yeUluZGV4ID0gdGFyZ2V0O1xuICAgIHRoaXMucGxheVNmeCgnY2xpY2snLCB7IHZvbHVtZTogMC42LCByYXRlOiAxLjA4IH0pO1xuICAgIHRoaXMucmVjb21wdXRlQW5hbHlzaXMoKTtcblxuICAgIGNvbnN0IGVudHJ5ID0gdGhpcy5jdXJyZW50RW50cnkoKTtcbiAgICBpZiAoaXNHYW1lT3ZlcihlbnRyeS5ib2FyZCkpIHtcbiAgICAgIHRoaXMuc2NyZWVuID0gJ2dhbWVvdmVyJztcbiAgICAgIHRoaXMuZWxHYW1lT3Zlck92ZXJsYXkuY2xhc3NMaXN0LnJlbW92ZSgnaGlkZGVuJyk7XG4gICAgfSBlbHNlIHtcbiAgICAgIHRoaXMuc2NyZWVuID0gJ3BsYXlpbmcnO1xuICAgICAgdGhpcy5lbEdhbWVPdmVyT3ZlcmxheS5jbGFzc0xpc3QuYWRkKCdoaWRkZW4nKTtcbiAgICAgIHRoaXMuc2NoZWR1bGVBSUlmTmVlZGVkKCk7XG4gICAgfVxuXG4gICAgdGhpcy5zeW5jVUkoKTtcbiAgICByZXR1cm4gdHJ1ZTtcbiAgfVxuXG4gIHByaXZhdGUgcmVjb21wdXRlQW5hbHlzaXMoKTogdm9pZCB7XG4gICAgY29uc3QgZW50cnkgPSB0aGlzLmN1cnJlbnRFbnRyeSgpO1xuICAgIGNvbnN0IGVuZGVkID0gaXNHYW1lT3ZlcihlbnRyeS5ib2FyZCk7XG5cbiAgICBpZiAoIWVuZGVkICYmIGVudHJ5LnR1cm4gPT09IHRoaXMucGxheWVyQ29sb3IpIHtcbiAgICAgIHRoaXMuZXZhbHVhdGlvbnMgPSBldmFsdWF0ZU1vdmVzRm9yUGxheWVyKGVudHJ5LmJvYXJkLCB0aGlzLnBsYXllckNvbG9yKTtcbiAgICB9IGVsc2Uge1xuICAgICAgdGhpcy5ldmFsdWF0aW9ucyA9IFtdO1xuICAgIH1cblxuICAgIHRoaXMuZW5kZ2FtZSA9IGNvbXB1dGVFbmRnYW1lSW5mbyhlbnRyeS5ib2FyZCwgZW50cnkudHVybiwgdGhpcy5wbGF5ZXJDb2xvcik7XG4gICAgdGhpcy5hZHZpY2UgPSBnZW5lcmF0ZUFkdmljZShcbiAgICAgIGVudHJ5LmJvYXJkLFxuICAgICAgZW50cnkudHVybixcbiAgICAgIHRoaXMucGxheWVyQ29sb3IsXG4gICAgICB0aGlzLmV2YWx1YXRpb25zLFxuICAgICAgdGhpcy5lbmRnYW1lXG4gICAgKTtcbiAgfVxuXG4gIHByaXZhdGUgc3luY1VJKCk6IHZvaWQge1xuICAgIGNvbnN0IGVudHJ5ID0gdGhpcy5jdXJyZW50RW50cnkoKTtcbiAgICBjb25zdCB7IGJsYWNrLCB3aGl0ZSwgZW1wdHkgfSA9IGNvdW50RGlzY3MoZW50cnkuYm9hcmQpO1xuICAgIGNvbnN0IGVuZGVkID0gaXNHYW1lT3ZlcihlbnRyeS5ib2FyZCk7XG5cbiAgICB0aGlzLmVsQ291bnRCbGFjay50ZXh0Q29udGVudCA9IFN0cmluZyhibGFjayk7XG4gICAgdGhpcy5lbENvdW50V2hpdGUudGV4dENvbnRlbnQgPSBTdHJpbmcod2hpdGUpO1xuICAgIHRoaXMuZWxMYWJlbEJsYWNrUm9sZS50ZXh0Q29udGVudCA9IHRoaXMucGxheWVyQ29sb3IgPT09IDEgPyAnXHU5RUQyXHVGRjA4XHUzMDQyXHUzMDZBXHUzMDVGXHVGRjA5JyA6ICdcdTlFRDJcdUZGMDhBSVx1RkYwOSc7XG4gICAgdGhpcy5lbExhYmVsV2hpdGVSb2xlLnRleHRDb250ZW50ID0gdGhpcy5wbGF5ZXJDb2xvciA9PT0gMiA/ICdcdTc2N0RcdUZGMDhcdTMwNDJcdTMwNkFcdTMwNUZcdUZGMDknIDogJ1x1NzY3RFx1RkYwOEFJXHVGRjA5JztcblxuICAgIHRoaXMuZWxTY29yZUJsYWNrQm94LmNsYXNzTGlzdC50b2dnbGUoJ2FjdGl2ZS10dXJuJywgIWVuZGVkICYmIGVudHJ5LnR1cm4gPT09IDEpO1xuICAgIHRoaXMuZWxTY29yZVdoaXRlQm94LmNsYXNzTGlzdC50b2dnbGUoJ2FjdGl2ZS10dXJuJywgIWVuZGVkICYmIGVudHJ5LnR1cm4gPT09IDIpO1xuXG4gICAgdGhpcy5lbFR1cm5CYWRnZS5jbGFzc0xpc3QucmVtb3ZlKCdhaS10dXJuJywgJ2ZpbmlzaGVkJyk7XG4gICAgaWYgKGVuZGVkKSB7XG4gICAgICB0aGlzLmVsVHVybkJhZGdlLnRleHRDb250ZW50ID0gJ1x1N0Q0Mlx1NUM0MCc7XG4gICAgICB0aGlzLmVsVHVybkJhZGdlLmNsYXNzTGlzdC5hZGQoJ2ZpbmlzaGVkJyk7XG4gICAgfSBlbHNlIGlmIChlbnRyeS50dXJuID09PSB0aGlzLnBsYXllckNvbG9yKSB7XG4gICAgICB0aGlzLmVsVHVybkJhZGdlLnRleHRDb250ZW50ID0gJ1x1MzA0Mlx1MzA2QVx1MzA1Rlx1MzA2RVx1NjI0Qlx1NzU2QSc7XG4gICAgfSBlbHNlIHtcbiAgICAgIHRoaXMuZWxUdXJuQmFkZ2UudGV4dENvbnRlbnQgPSAnQUlcdTYwMURcdTgwMDNcdTRFMkQuLi4nO1xuICAgICAgdGhpcy5lbFR1cm5CYWRnZS5jbGFzc0xpc3QuYWRkKCdhaS10dXJuJyk7XG4gICAgfVxuXG4gICAgLy8gRW5kZ2FtZSAvIE1hdGUgQ291bnRkb3duIGNhcmRcbiAgICBjb25zdCBwaGFzZSA9IHRoaXMuYWR2aWNlPy5waGFzZSA/PyAnXHU1RThGXHU3NkU0JztcbiAgICBjb25zdCBoYXNJbW1lZGlhdGVFbmRNb3ZlID0gdGhpcy5ldmFsdWF0aW9ucy5zb21lKChlKSA9PiBlLmVuZHNHYW1lKTtcbiAgICBjb25zdCBpc01hdGVBbGVydCA9IHRoaXMuZW5kZ2FtZS5hY3RpdmUgfHwgaGFzSW1tZWRpYXRlRW5kTW92ZSB8fCBlbmRlZDtcbiAgICB0aGlzLmVsRW5kZ2FtZUNhcmQuY2xhc3NMaXN0LnRvZ2dsZSgnbWF0ZS1hbGVydCcsIGlzTWF0ZUFsZXJ0KTtcblxuICAgIGlmIChlbmRlZCkge1xuICAgICAgdGhpcy5lbFBoYXNlVGFnLnRleHRDb250ZW50ID0gJ1x1NUJGRVx1NUM0MFx1N0Q0Mlx1NEU4Nic7XG4gICAgICB0aGlzLmVsRW5kZ2FtZVRleHQudGV4dENvbnRlbnQgPSBgXHU2NzAwXHU3RDQyXHUzMEI5XHUzMEIzXHUzMEEyXHVGRjFBXHU5RUQyICR7YmxhY2t9IC0gXHU3NjdEICR7d2hpdGV9YDtcbiAgICB9IGVsc2UgaWYgKGhhc0ltbWVkaWF0ZUVuZE1vdmUpIHtcbiAgICAgIHRoaXMuZWxQaGFzZVRhZy50ZXh0Q29udGVudCA9IGAke3BoYXNlfVx1MzBGQlx1N0Q0Mlx1NUM0MFx1NjI0Qlx1MzA0Mlx1MzA4QVx1RkYwOFx1OTc1Mlx1MDBEN1x1RkYwOWA7XG4gICAgICB0aGlzLmVsRW5kZ2FtZVRleHQudGV4dENvbnRlbnQgPSBgXHUzMDQyXHUzMDY4IDEgXHU2MjRCXHUzMDY3XHU3RDQyXHU1QzQwXHU1M0VGXHU4MEZEXHVGRjA4XHU2QjhCXHUzMDhBJHtlbXB0eX1cdTMwREVcdTMwQjlcdUZGMDlgO1xuICAgIH0gZWxzZSBpZiAodGhpcy5lbmRnYW1lLmFjdGl2ZSkge1xuICAgICAgY29uc3QgZXhhY3RUYWcgPSB0aGlzLmVuZGdhbWUuZXhhY3QgPyAnXHU1QjhDXHU1MTY4XHU4QUFEXHUzMDdGJyA6ICdcdTdENDJcdTc2RTRcdTRFODhcdTZFMkMnO1xuICAgICAgdGhpcy5lbFBoYXNlVGFnLnRleHRDb250ZW50ID0gYCR7cGhhc2V9XHUzMEZCJHtleGFjdFRhZ31gO1xuICAgICAgdGhpcy5lbEVuZGdhbWVUZXh0LnRleHRDb250ZW50ID0gYFx1MzA0Mlx1MzA2OCAke3RoaXMuZW5kZ2FtZS5tb3Zlc1JlbWFpbmluZ30gXHU2MjRCXHUzMDY3XHU3RDQyXHU1QzQwXHU4OThCXHU4RkJDXHUzMDdGYDtcbiAgICB9IGVsc2Uge1xuICAgICAgdGhpcy5lbFBoYXNlVGFnLnRleHRDb250ZW50ID0gYCR7cGhhc2V9XHUzMEZCXHU2QjhCXHUzMDhBICR7ZW1wdHl9IFx1MzBERVx1MzBCOWA7XG4gICAgICB0aGlzLmVsRW5kZ2FtZVRleHQudGV4dENvbnRlbnQgPVxuICAgICAgICB0aGlzLmVuZGdhbWUub3V0Y29tZSA9PT0gJ3dpbidcbiAgICAgICAgICA/ICdcdTVGNjJcdTUyRTJcdUZGMUFcdTMwNDJcdTMwNkFcdTMwNUZcdTMwODRcdTMwODRcdTUxMkFcdTUyRTInXG4gICAgICAgICAgOiB0aGlzLmVuZGdhbWUub3V0Y29tZSA9PT0gJ2xvc2UnXG4gICAgICAgICAgPyAnXHU1RjYyXHU1MkUyXHVGRjFBQUlcdTMwODRcdTMwODRcdTUxMkFcdTUyRTInXG4gICAgICAgICAgOiAnXHU1RjYyXHU1MkUyXHVGRjFBXHU0RTkyXHU4OUQyXHUzMDZFXHU1QzU1XHU5NThCJztcbiAgICB9XG5cbiAgICB0aGlzLmVsRW5kZ2FtZU91dGNvbWUuY2xhc3NOYW1lID0gJ2VuZGdhbWUtb3V0Y29tZSc7XG4gICAgaWYgKHRoaXMuZW5kZ2FtZS5vdXRjb21lID09PSAnd2luJykge1xuICAgICAgdGhpcy5lbEVuZGdhbWVPdXRjb21lLmNsYXNzTGlzdC5hZGQoJ3dpbicpO1xuICAgICAgdGhpcy5lbEVuZGdhbWVPdXRjb21lLnRleHRDb250ZW50ID1cbiAgICAgICAgdGhpcy5lbmRnYW1lLmZpbmFsRGlmZiAhPT0gbnVsbCA/IGBcdTUyRERcdTUyRTIgKCske3RoaXMuZW5kZ2FtZS5maW5hbERpZmZ9KWAgOiAnXHU1MTJBXHU1MkUyJztcbiAgICB9IGVsc2UgaWYgKHRoaXMuZW5kZ2FtZS5vdXRjb21lID09PSAnbG9zZScpIHtcbiAgICAgIHRoaXMuZWxFbmRnYW1lT3V0Y29tZS5jbGFzc0xpc3QuYWRkKCdsb3NlJyk7XG4gICAgICB0aGlzLmVsRW5kZ2FtZU91dGNvbWUudGV4dENvbnRlbnQgPVxuICAgICAgICB0aGlzLmVuZGdhbWUuZmluYWxEaWZmICE9PSBudWxsID8gYFx1NTJBM1x1NTJFMiAoJHt0aGlzLmVuZGdhbWUuZmluYWxEaWZmfSlgIDogJ1x1NTJBM1x1NTJFMic7XG4gICAgfSBlbHNlIHtcbiAgICAgIHRoaXMuZWxFbmRnYW1lT3V0Y29tZS5jbGFzc0xpc3QuYWRkKCdkcmF3Jyk7XG4gICAgICB0aGlzLmVsRW5kZ2FtZU91dGNvbWUudGV4dENvbnRlbnQgPSAnXHU0RTkyXHU4OUQyJztcbiAgICB9XG5cbiAgICAvLyBUYWN0aWNhbCBBZHZpY2UgY2FyZFxuICAgIGlmICh0aGlzLmFkdmljZSkge1xuICAgICAgdGhpcy5lbEJlc3RNb3ZlUGlsbC50ZXh0Q29udGVudCA9IHRoaXMuYWR2aWNlLmJlc3RNb3ZlQ29vcmRcbiAgICAgICAgPyBgXHU2M0E4XHU1OTY4OiAke3RoaXMuYWR2aWNlLmJlc3RNb3ZlQ29vcmR9YFxuICAgICAgICA6ICdcdTYzQThcdTU5Njg6IC0tJztcbiAgICAgIHRoaXMuZWxBZHZpY2VIZWFkbGluZS50ZXh0Q29udGVudCA9IHRoaXMuYWR2aWNlLmhlYWRsaW5lO1xuICAgICAgdGhpcy5lbEFkdmljZUxpc3QuaW5uZXJIVE1MID0gJyc7XG4gICAgICBmb3IgKGNvbnN0IHB0IG9mIHRoaXMuYWR2aWNlLnBvaW50cykge1xuICAgICAgICBjb25zdCBsaSA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2xpJyk7XG4gICAgICAgIGxpLnRleHRDb250ZW50ID0gcHQ7XG4gICAgICAgIHRoaXMuZWxBZHZpY2VMaXN0LmFwcGVuZENoaWxkKGxpKTtcbiAgICAgIH1cbiAgICB9XG5cbiAgICAvLyBIaXN0b3J5IGNvbnRyb2xzXG4gICAgdGhpcy5lbE1vdmVDb3VudGVyLnRleHRDb250ZW50ID0gYCR7ZW50cnkubW92ZU51bWJlcn1cdTYyNEJcdTc2RUVgO1xuICAgIHRoaXMuZWxCdG5VbmRvLmRpc2FibGVkID0gdGhpcy5oaXN0b3J5SW5kZXggPD0gMDtcbiAgICB0aGlzLmVsQnRuUmVkby5kaXNhYmxlZCA9IHRoaXMuaGlzdG9yeUluZGV4ID49IHRoaXMuaGlzdG9yeS5sZW5ndGggLSAxO1xuICB9XG5cbiAgcHJpdmF0ZSBzeW5jU2V0dGluZ0J1dHRvbnMoKTogdm9pZCB7XG4gICAgZG9jdW1lbnQucXVlcnlTZWxlY3RvckFsbDxIVE1MQnV0dG9uRWxlbWVudD4oJ1tkYXRhLWRpZmZdJykuZm9yRWFjaCgoYnRuKSA9PiB7XG4gICAgICBidG4uY2xhc3NMaXN0LnRvZ2dsZSgnYWN0aXZlJywgYnRuLmRhdGFzZXQuZGlmZiA9PT0gdGhpcy5kaWZmaWN1bHR5KTtcbiAgICB9KTtcbiAgICBkb2N1bWVudC5xdWVyeVNlbGVjdG9yQWxsPEhUTUxCdXR0b25FbGVtZW50PignW2RhdGEtb3JkZXJdJykuZm9yRWFjaCgoYnRuKSA9PiB7XG4gICAgICBidG4uY2xhc3NMaXN0LnRvZ2dsZSgnYWN0aXZlJywgTnVtYmVyKGJ0bi5kYXRhc2V0Lm9yZGVyKSA9PT0gdGhpcy5wbGF5ZXJDb2xvcik7XG4gICAgfSk7XG4gIH1cblxuICBwcml2YXRlIHVwZGF0ZU11dGVCdXR0b24oKTogdm9pZCB7XG4gICAgY29uc3QgbXV0ZWQgPSB0aGlzLmF1ZGlvLmlzTXV0ZWQoKTtcbiAgICB0aGlzLmVsQnRuTXV0ZS50ZXh0Q29udGVudCA9IG11dGVkID8gJ1x1RDgzRFx1REQwNyBcdTk3RjNPRkYnIDogJ1x1RDgzRFx1REQwQSBcdTk3RjNPTic7XG4gIH1cblxuICBwcml2YXRlIHNob3dUb2FzdCh0ZXh0OiBzdHJpbmcsIGR1cmF0aW9uU2VjOiBudW1iZXIpOiB2b2lkIHtcbiAgICB0aGlzLmVsQm9hcmRUb2FzdC50ZXh0Q29udGVudCA9IHRleHQ7XG4gICAgdGhpcy5lbEJvYXJkVG9hc3QuY2xhc3NMaXN0LmFkZCgndmlzaWJsZScpO1xuICAgIHRoaXMudG9hc3RUaW1lciA9IGR1cmF0aW9uU2VjO1xuICB9XG5cbiAgcHJpdmF0ZSBoaWRlVG9hc3QoKTogdm9pZCB7XG4gICAgdGhpcy5lbEJvYXJkVG9hc3QuY2xhc3NMaXN0LnJlbW92ZSgndmlzaWJsZScpO1xuICAgIHRoaXMudG9hc3RUaW1lciA9IDA7XG4gIH1cblxuICBwcml2YXRlIGJpbmRVSSgpOiB2b2lkIHtcbiAgICBjb25zdCB1bmxvY2tPbmNlID0gKCkgPT4gdGhpcy51bmxvY2tBbmRTdGFydEF1ZGlvKCk7XG4gICAgd2luZG93LmFkZEV2ZW50TGlzdGVuZXIoJ3BvaW50ZXJkb3duJywgdW5sb2NrT25jZSwgeyBwYXNzaXZlOiB0cnVlIH0pO1xuICAgIHdpbmRvdy5hZGRFdmVudExpc3RlbmVyKCdrZXlkb3duJywgdW5sb2NrT25jZSwgeyBwYXNzaXZlOiB0cnVlIH0pO1xuXG4gICAgLy8gU3RhcnQgQ1RBXG4gICAgY29uc3QgYnRuU3RhcnQgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnYnRuLXN0YXJ0JykhO1xuICAgIGJ0blN0YXJ0LmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4ge1xuICAgICAgdGhpcy51bmxvY2tBbmRTdGFydEF1ZGlvKCk7XG4gICAgICB0aGlzLnBsYXlTZngoJ2NsaWNrJywgeyB2b2x1bWU6IDAuNyB9KTtcbiAgICAgIHRoaXMuc3RhcnRHYW1lKHRoaXMuZGlmZmljdWx0eSwgdGhpcy5wbGF5ZXJDb2xvcik7XG4gICAgfSk7XG5cbiAgICAvLyBEaWZmaWN1bHR5IGJ1dHRvbnMgKGJvdGggdGl0bGUgJiBzaWRlIHBhbmVsKVxuICAgIGRvY3VtZW50LnF1ZXJ5U2VsZWN0b3JBbGw8SFRNTEJ1dHRvbkVsZW1lbnQ+KCdbZGF0YS1kaWZmXScpLmZvckVhY2goKGJ0bikgPT4ge1xuICAgICAgYnRuLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4ge1xuICAgICAgICB0aGlzLnVubG9ja0FuZFN0YXJ0QXVkaW8oKTtcbiAgICAgICAgdGhpcy5wbGF5U2Z4KCdjbGljaycsIHsgdm9sdW1lOiAwLjU1IH0pO1xuICAgICAgICBjb25zdCBkaWZmID0gYnRuLmRhdGFzZXQuZGlmZiBhcyBEaWZmaWN1bHR5O1xuICAgICAgICB0aGlzLmRpZmZpY3VsdHkgPSBkaWZmO1xuICAgICAgICB0aGlzLnN5bmNTZXR0aW5nQnV0dG9ucygpO1xuICAgICAgfSk7XG4gICAgfSk7XG5cbiAgICAvLyBUdXJuIG9yZGVyIGJ1dHRvbnMgKGJvdGggdGl0bGUgJiBzaWRlIHBhbmVsKVxuICAgIGRvY3VtZW50LnF1ZXJ5U2VsZWN0b3JBbGw8SFRNTEJ1dHRvbkVsZW1lbnQ+KCdbZGF0YS1vcmRlcl0nKS5mb3JFYWNoKChidG4pID0+IHtcbiAgICAgIGJ0bi5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHtcbiAgICAgICAgdGhpcy51bmxvY2tBbmRTdGFydEF1ZGlvKCk7XG4gICAgICAgIHRoaXMucGxheVNmeCgnY2xpY2snLCB7IHZvbHVtZTogMC41NSB9KTtcbiAgICAgICAgY29uc3Qgb3JkZXIgPSBOdW1iZXIoYnRuLmRhdGFzZXQub3JkZXIpIGFzIFBsYXllckNvbG9yO1xuICAgICAgICBjb25zdCBjaGFuZ2VkID0gb3JkZXIgIT09IHRoaXMucGxheWVyQ29sb3I7XG4gICAgICAgIHRoaXMucGxheWVyQ29sb3IgPSBvcmRlcjtcbiAgICAgICAgdGhpcy5zeW5jU2V0dGluZ0J1dHRvbnMoKTtcbiAgICAgICAgaWYgKGNoYW5nZWQgJiYgdGhpcy5zY3JlZW4gIT09ICd0aXRsZScpIHtcbiAgICAgICAgICB0aGlzLnN0YXJ0R2FtZSh0aGlzLmRpZmZpY3VsdHksIHRoaXMucGxheWVyQ29sb3IpO1xuICAgICAgICB9XG4gICAgICB9KTtcbiAgICB9KTtcblxuICAgIC8vIFJlc3RhcnQgLyBOZXcgR2FtZVxuICAgIGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdidG4tcmVzdGFydCcpIS5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHtcbiAgICAgIHRoaXMudW5sb2NrQW5kU3RhcnRBdWRpbygpO1xuICAgICAgdGhpcy5wbGF5U2Z4KCdjbGljaycsIHsgdm9sdW1lOiAwLjY1IH0pO1xuICAgICAgdGhpcy5zdGFydEdhbWUodGhpcy5kaWZmaWN1bHR5LCB0aGlzLnBsYXllckNvbG9yKTtcbiAgICB9KTtcblxuICAgIC8vIFVuZG8gLyBSZWRvXG4gICAgdGhpcy5lbEJ0blVuZG8uYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgICB0aGlzLnVubG9ja0FuZFN0YXJ0QXVkaW8oKTtcbiAgICAgIHRoaXMudW5kbygpO1xuICAgIH0pO1xuICAgIHRoaXMuZWxCdG5SZWRvLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4ge1xuICAgICAgdGhpcy51bmxvY2tBbmRTdGFydEF1ZGlvKCk7XG4gICAgICB0aGlzLnJlZG8oKTtcbiAgICB9KTtcblxuICAgIC8vIE11dGUgdG9nZ2xlXG4gICAgdGhpcy5lbEJ0bk11dGUuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgICB0aGlzLnVubG9ja0FuZFN0YXJ0QXVkaW8oKTtcbiAgICAgIHRoaXMuYXVkaW8udG9nZ2xlTXV0ZSgpO1xuICAgICAgdGhpcy51cGRhdGVNdXRlQnV0dG9uKCk7XG4gICAgICBpZiAoIXRoaXMuYXVkaW8uaXNNdXRlZCgpKSB7XG4gICAgICAgIHRoaXMucGxheVNmeCgnY2xpY2snLCB7IHZvbHVtZTogMC41NSB9KTtcbiAgICAgIH1cbiAgICB9KTtcblxuICAgIC8vIEdhbWUgT3ZlciBtb2RhbCBidXR0b25zXG4gICAgZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2J0bi1yZXZpZXcnKSEuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgICB0aGlzLnBsYXlTZngoJ2NsaWNrJywgeyB2b2x1bWU6IDAuNiB9KTtcbiAgICAgIHRoaXMuZWxHYW1lT3Zlck92ZXJsYXkuY2xhc3NMaXN0LmFkZCgnaGlkZGVuJyk7XG4gICAgfSk7XG4gICAgZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2J0bi1wbGF5LWFnYWluJykhLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4ge1xuICAgICAgdGhpcy5wbGF5U2Z4KCdjbGljaycsIHsgdm9sdW1lOiAwLjcgfSk7XG4gICAgICB0aGlzLnN0YXJ0R2FtZSh0aGlzLmRpZmZpY3VsdHksIHRoaXMucGxheWVyQ29sb3IpO1xuICAgIH0pO1xuICB9XG5cbiAgcHJpdmF0ZSBiaW5kQ2FudmFzRXZlbnRzKCk6IHZvaWQge1xuICAgIHRoaXMuY2FudmFzLmFkZEV2ZW50TGlzdGVuZXIoJ3BvaW50ZXJtb3ZlJywgKGUpID0+IHtcbiAgICAgIGlmIChlLnBvaW50ZXJUeXBlID09PSAndG91Y2gnKSByZXR1cm47XG4gICAgICB0aGlzLmhvdmVyQ2VsbCA9IHRoaXMucmVuZGVyZXIuZ2V0Q2VsbEZyb21DbGllbnRQb2ludChlLmNsaWVudFgsIGUuY2xpZW50WSk7XG4gICAgfSk7XG5cbiAgICB0aGlzLmNhbnZhcy5hZGRFdmVudExpc3RlbmVyKCdwb2ludGVybGVhdmUnLCAoKSA9PiB7XG4gICAgICB0aGlzLmhvdmVyQ2VsbCA9IG51bGw7XG4gICAgfSk7XG5cbiAgICB0aGlzLmNhbnZhcy5hZGRFdmVudExpc3RlbmVyKCdwb2ludGVyZG93bicsIChlKSA9PiB7XG4gICAgICBlLnByZXZlbnREZWZhdWx0KCk7XG4gICAgICB0aGlzLnVubG9ja0FuZFN0YXJ0QXVkaW8oKTtcbiAgICAgIGNvbnN0IGNlbGwgPSB0aGlzLnJlbmRlcmVyLmdldENlbGxGcm9tQ2xpZW50UG9pbnQoZS5jbGllbnRYLCBlLmNsaWVudFkpO1xuICAgICAgaWYgKCFjZWxsKSByZXR1cm47XG4gICAgICB0aGlzLmhvdmVyQ2VsbCA9IGNlbGw7XG4gICAgICBpZiAodGhpcy5zY3JlZW4gPT09ICdwbGF5aW5nJykge1xuICAgICAgICB0aGlzLnBsYXlNb3ZlKGNlbGwucm93LCBjZWxsLmNvbCk7XG4gICAgICB9XG4gICAgfSk7XG4gIH1cblxuICBwcml2YXRlIGJpbmRLZXlib2FyZCgpOiB2b2lkIHtcbiAgICB3aW5kb3cuYWRkRXZlbnRMaXN0ZW5lcigna2V5ZG93bicsIChlKSA9PiB7XG4gICAgICBpZiAodGhpcy5zY3JlZW4gPT09ICd0aXRsZScgJiYgKGUua2V5ID09PSAnRW50ZXInIHx8IGUua2V5ID09PSAnICcpKSB7XG4gICAgICAgIGUucHJldmVudERlZmF1bHQoKTtcbiAgICAgICAgdGhpcy5zdGFydEdhbWUodGhpcy5kaWZmaWN1bHR5LCB0aGlzLnBsYXllckNvbG9yKTtcbiAgICAgICAgcmV0dXJuO1xuICAgICAgfVxuXG4gICAgICBpZiAoZS5rZXkgPT09ICdtJyB8fCBlLmtleSA9PT0gJ00nKSB7XG4gICAgICAgIHRoaXMuYXVkaW8udG9nZ2xlTXV0ZSgpO1xuICAgICAgICB0aGlzLnVwZGF0ZU11dGVCdXR0b24oKTtcbiAgICAgICAgcmV0dXJuO1xuICAgICAgfVxuXG4gICAgICBpZiAoZS5rZXkgPT09ICd6JyB8fCBlLmtleSA9PT0gJ1onKSB7XG4gICAgICAgIHRoaXMudW5kbygpO1xuICAgICAgICByZXR1cm47XG4gICAgICB9XG5cbiAgICAgIGlmIChlLmtleSA9PT0gJ3knIHx8IGUua2V5ID09PSAnWScpIHtcbiAgICAgICAgdGhpcy5yZWRvKCk7XG4gICAgICAgIHJldHVybjtcbiAgICAgIH1cblxuICAgICAgaWYgKHRoaXMuc2NyZWVuICE9PSAncGxheWluZycpIHJldHVybjtcblxuICAgICAgY29uc3QgbW92ZUN1cnNvciA9IChkcjogbnVtYmVyLCBkYzogbnVtYmVyKSA9PiB7XG4gICAgICAgIGlmICghdGhpcy5jdXJzb3JDZWxsKSB7XG4gICAgICAgICAgdGhpcy5jdXJzb3JDZWxsID0geyByb3c6IDMsIGNvbDogMyB9O1xuICAgICAgICB9IGVsc2Uge1xuICAgICAgICAgIHRoaXMuY3Vyc29yQ2VsbCA9IHtcbiAgICAgICAgICAgIHJvdzogKHRoaXMuY3Vyc29yQ2VsbC5yb3cgKyBkciArIEJPQVJEX1NJWkUpICUgQk9BUkRfU0laRSxcbiAgICAgICAgICAgIGNvbDogKHRoaXMuY3Vyc29yQ2VsbC5jb2wgKyBkYyArIEJPQVJEX1NJWkUpICUgQk9BUkRfU0laRSxcbiAgICAgICAgICB9O1xuICAgICAgICB9XG4gICAgICB9O1xuXG4gICAgICBpZiAoZS5rZXkgPT09ICdBcnJvd1VwJyB8fCBlLmtleSA9PT0gJ3cnIHx8IGUua2V5ID09PSAnVycpIHtcbiAgICAgICAgZS5wcmV2ZW50RGVmYXVsdCgpO1xuICAgICAgICBtb3ZlQ3Vyc29yKC0xLCAwKTtcbiAgICAgIH0gZWxzZSBpZiAoZS5rZXkgPT09ICdBcnJvd0Rvd24nIHx8IGUua2V5ID09PSAncycgfHwgZS5rZXkgPT09ICdTJykge1xuICAgICAgICBlLnByZXZlbnREZWZhdWx0KCk7XG4gICAgICAgIG1vdmVDdXJzb3IoMSwgMCk7XG4gICAgICB9IGVsc2UgaWYgKGUua2V5ID09PSAnQXJyb3dMZWZ0JyB8fCBlLmtleSA9PT0gJ2EnIHx8IGUua2V5ID09PSAnQScpIHtcbiAgICAgICAgZS5wcmV2ZW50RGVmYXVsdCgpO1xuICAgICAgICBtb3ZlQ3Vyc29yKDAsIC0xKTtcbiAgICAgIH0gZWxzZSBpZiAoZS5rZXkgPT09ICdBcnJvd1JpZ2h0JyB8fCBlLmtleSA9PT0gJ2QnIHx8IGUua2V5ID09PSAnRCcpIHtcbiAgICAgICAgZS5wcmV2ZW50RGVmYXVsdCgpO1xuICAgICAgICBtb3ZlQ3Vyc29yKDAsIDEpO1xuICAgICAgfSBlbHNlIGlmIChlLmtleSA9PT0gJ0VudGVyJyB8fCBlLmtleSA9PT0gJyAnKSB7XG4gICAgICAgIGlmICh0aGlzLmN1cnNvckNlbGwpIHtcbiAgICAgICAgICBlLnByZXZlbnREZWZhdWx0KCk7XG4gICAgICAgICAgdGhpcy5wbGF5TW92ZSh0aGlzLmN1cnNvckNlbGwucm93LCB0aGlzLmN1cnNvckNlbGwuY29sKTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgIH0pO1xuICB9XG5cbiAgcHJpdmF0ZSBwb2xsR2FtZXBhZChkdDogbnVtYmVyKTogdm9pZCB7XG4gICAgY29uc3QgcGFkcyA9IG5hdmlnYXRvci5nZXRHYW1lcGFkcyA/IG5hdmlnYXRvci5nZXRHYW1lcGFkcygpIDogW107XG4gICAgY29uc3QgcGFkID0gcGFkc1swXTtcbiAgICBpZiAoIXBhZCkgcmV0dXJuO1xuXG4gICAgdGhpcy5ncENvb2xkb3duID0gTWF0aC5tYXgoMCwgdGhpcy5ncENvb2xkb3duIC0gZHQpO1xuICAgIGNvbnN0IHByZXNzZWQgPSAoaWR4OiBudW1iZXIpID0+IEJvb2xlYW4ocGFkLmJ1dHRvbnNbaWR4XT8ucHJlc3NlZCk7XG4gICAgY29uc3QganVzdFByZXNzZWQgPSAoaWR4OiBudW1iZXIpID0+IHByZXNzZWQoaWR4KSAmJiAhdGhpcy5ncFByZXZCdXR0b25zW2lkeF07XG5cbiAgICBpZiAodGhpcy5zY3JlZW4gPT09ICd0aXRsZScgJiYgKGp1c3RQcmVzc2VkKDApIHx8IGp1c3RQcmVzc2VkKDkpKSkge1xuICAgICAgdGhpcy5zdGFydEdhbWUodGhpcy5kaWZmaWN1bHR5LCB0aGlzLnBsYXllckNvbG9yKTtcbiAgICB9IGVsc2UgaWYgKHRoaXMuc2NyZWVuID09PSAncGxheWluZycpIHtcbiAgICAgIGNvbnN0IGF4WCA9IHBhZC5heGVzWzBdID8/IDA7XG4gICAgICBjb25zdCBheFkgPSBwYWQuYXhlc1sxXSA/PyAwO1xuICAgICAgaWYgKHRoaXMuZ3BDb29sZG93biA8PSAwKSB7XG4gICAgICAgIGxldCBkciA9IDA7XG4gICAgICAgIGxldCBkYyA9IDA7XG4gICAgICAgIGlmIChwcmVzc2VkKDEyKSB8fCBheFkgPCAtMC41KSBkciA9IC0xO1xuICAgICAgICBlbHNlIGlmIChwcmVzc2VkKDEzKSB8fCBheFkgPiAwLjUpIGRyID0gMTtcbiAgICAgICAgaWYgKHByZXNzZWQoMTQpIHx8IGF4WCA8IC0wLjUpIGRjID0gLTE7XG4gICAgICAgIGVsc2UgaWYgKHByZXNzZWQoMTUpIHx8IGF4WCA+IDAuNSkgZGMgPSAxO1xuXG4gICAgICAgIGlmIChkciAhPT0gMCB8fCBkYyAhPT0gMCkge1xuICAgICAgICAgIGlmICghdGhpcy5jdXJzb3JDZWxsKSB0aGlzLmN1cnNvckNlbGwgPSB7IHJvdzogMywgY29sOiAzIH07XG4gICAgICAgICAgZWxzZSB7XG4gICAgICAgICAgICB0aGlzLmN1cnNvckNlbGwgPSB7XG4gICAgICAgICAgICAgIHJvdzogKHRoaXMuY3Vyc29yQ2VsbC5yb3cgKyBkciArIEJPQVJEX1NJWkUpICUgQk9BUkRfU0laRSxcbiAgICAgICAgICAgICAgY29sOiAodGhpcy5jdXJzb3JDZWxsLmNvbCArIGRjICsgQk9BUkRfU0laRSkgJSBCT0FSRF9TSVpFLFxuICAgICAgICAgICAgfTtcbiAgICAgICAgICB9XG4gICAgICAgICAgdGhpcy5ncENvb2xkb3duID0gMC4xODtcbiAgICAgICAgfVxuICAgICAgfVxuXG4gICAgICBpZiAoanVzdFByZXNzZWQoMCkgJiYgdGhpcy5jdXJzb3JDZWxsKSB7XG4gICAgICAgIHRoaXMucGxheU1vdmUodGhpcy5jdXJzb3JDZWxsLnJvdywgdGhpcy5jdXJzb3JDZWxsLmNvbCk7XG4gICAgICB9IGVsc2UgaWYgKGp1c3RQcmVzc2VkKDQpKSB7XG4gICAgICAgIHRoaXMudW5kbygpO1xuICAgICAgfSBlbHNlIGlmIChqdXN0UHJlc3NlZCg1KSkge1xuICAgICAgICB0aGlzLnJlZG8oKTtcbiAgICAgIH1cbiAgICB9XG5cbiAgICB0aGlzLmdwUHJldkJ1dHRvbnMgPSBwYWQuYnV0dG9ucy5tYXAoKGIpID0+IEJvb2xlYW4oYi5wcmVzc2VkKSk7XG4gIH1cblxuICBwcml2YXRlIHNldHVwUmVzaXplKCk6IHZvaWQge1xuICAgIGNvbnN0IGRvUmVzaXplID0gKCkgPT4ge1xuICAgICAgY29uc3QgcmVjdCA9IHRoaXMuYm9hcmRTdGFnZS5nZXRCb3VuZGluZ0NsaWVudFJlY3QoKTtcbiAgICAgIGNvbnN0IGF2YWlsVyA9IE1hdGgubWF4KDI0MCwgcmVjdC53aWR0aCAtIDgpO1xuICAgICAgY29uc3QgYXZhaWxIID0gTWF0aC5tYXgoMjQwLCByZWN0LmhlaWdodCAtIDgpO1xuICAgICAgdGhpcy5yZW5kZXJlci5yZXNpemUoYXZhaWxXLCBhdmFpbEgpO1xuICAgICAgdGhpcy5yZW5kZXJGcmFtZSgpO1xuICAgIH07XG5cbiAgICBjb25zdCBybyA9IG5ldyBSZXNpemVPYnNlcnZlcigoKSA9PiBkb1Jlc2l6ZSgpKTtcbiAgICByby5vYnNlcnZlKHRoaXMuYm9hcmRTdGFnZSk7XG4gICAgd2luZG93LmFkZEV2ZW50TGlzdGVuZXIoJ3Jlc2l6ZScsIGRvUmVzaXplKTtcbiAgICBpZiAoZG9jdW1lbnQuZm9udHMgJiYgZG9jdW1lbnQuZm9udHMucmVhZHkpIHtcbiAgICAgIHZvaWQgZG9jdW1lbnQuZm9udHMucmVhZHkudGhlbigoKSA9PiBkb1Jlc2l6ZSgpKTtcbiAgICB9XG4gICAgZG9SZXNpemUoKTtcbiAgfVxuXG4gIHByaXZhdGUgc3RhcnRMb29wKCk6IHZvaWQge1xuICAgIHRoaXMubGFzdEZyYW1lTXMgPSBwZXJmb3JtYW5jZS5ub3coKTtcbiAgICBjb25zdCB0aWNrID0gKG5vdzogbnVtYmVyKSA9PiB7XG4gICAgICBjb25zdCBkdCA9IE1hdGgubWluKDAuMDUsIE1hdGgubWF4KDAsIChub3cgLSB0aGlzLmxhc3RGcmFtZU1zKSAvIDEwMDApKTtcbiAgICAgIHRoaXMubGFzdEZyYW1lTXMgPSBub3c7XG4gICAgICBpZiAoIXRoaXMucGF1c2VkKSB7XG4gICAgICAgIHRoaXMuc3RlcChkdCk7XG4gICAgICB9XG4gICAgICB0aGlzLnJlbmRlckZyYW1lKCk7XG4gICAgICB0aGlzLnJhZklkID0gcmVxdWVzdEFuaW1hdGlvbkZyYW1lKHRpY2spO1xuICAgIH07XG4gICAgdGhpcy5yYWZJZCA9IHJlcXVlc3RBbmltYXRpb25GcmFtZSh0aWNrKTtcbiAgfVxuXG4gIHB1YmxpYyBzdGVwKGR0OiBudW1iZXIpOiB2b2lkIHtcbiAgICB0aGlzLnRpbWUgKz0gZHQ7XG4gICAgdGhpcy5wb2xsR2FtZXBhZChkdCk7XG5cbiAgICAvLyBUb2FzdCB0aW1lclxuICAgIGlmICh0aGlzLnRvYXN0VGltZXIgPiAwKSB7XG4gICAgICB0aGlzLnRvYXN0VGltZXIgLT0gZHQ7XG4gICAgICBpZiAodGhpcy50b2FzdFRpbWVyIDw9IDApIHtcbiAgICAgICAgdGhpcy5oaWRlVG9hc3QoKTtcbiAgICAgIH1cbiAgICB9XG5cbiAgICAvLyBQbGFjZSBhbmltYXRpb25cbiAgICBpZiAodGhpcy5wbGFjZUFuaW0pIHtcbiAgICAgIHRoaXMucGxhY2VBbmltLmVsYXBzZWQgKz0gZHQ7XG4gICAgICBpZiAodGhpcy5wbGFjZUFuaW0uZWxhcHNlZCA+PSB0aGlzLnBsYWNlQW5pbS5kdXJhdGlvbikge1xuICAgICAgICB0aGlzLnBsYWNlQW5pbSA9IG51bGw7XG4gICAgICB9XG4gICAgfVxuXG4gICAgLy8gRmxpcCBhbmltYXRpb25zXG4gICAgaWYgKHRoaXMuZmxpcEFuaW1zLmxlbmd0aCA+IDApIHtcbiAgICAgIGNvbnN0IHJlbWFpbmluZzogRmxpcEFuaW1bXSA9IFtdO1xuICAgICAgZm9yIChjb25zdCBhbmltIG9mIHRoaXMuZmxpcEFuaW1zKSB7XG4gICAgICAgIGFuaW0uZWxhcHNlZCArPSBkdDtcbiAgICAgICAgaWYgKCFhbmltLnNvdW5kUGxheWVkICYmIGFuaW0uZWxhcHNlZCA+PSBhbmltLmRlbGF5ICsgYW5pbS5kdXJhdGlvbiAqIDAuNDUpIHtcbiAgICAgICAgICBhbmltLnNvdW5kUGxheWVkID0gdHJ1ZTtcbiAgICAgICAgICB0aGlzLnBsYXlTZngoJ2ZsaXAnLCB7IHZvbHVtZTogMC40OCwgaml0dGVyOiAwLjA4IH0pO1xuICAgICAgICB9XG4gICAgICAgIGlmIChhbmltLmVsYXBzZWQgPCBhbmltLmRlbGF5ICsgYW5pbS5kdXJhdGlvbikge1xuICAgICAgICAgIHJlbWFpbmluZy5wdXNoKGFuaW0pO1xuICAgICAgICB9XG4gICAgICB9XG4gICAgICB0aGlzLmZsaXBBbmltcyA9IHJlbWFpbmluZztcbiAgICB9XG5cbiAgICAvLyBBSSBtb3ZlIHRpbWVyXG4gICAgaWYgKHRoaXMuYWlUaW1lciAhPT0gbnVsbCAmJiB0aGlzLnNjcmVlbiA9PT0gJ3BsYXlpbmcnKSB7XG4gICAgICB0aGlzLmFpVGltZXIgLT0gZHQ7XG4gICAgICBpZiAodGhpcy5haVRpbWVyIDw9IDApIHtcbiAgICAgICAgdGhpcy5haVRpbWVyID0gbnVsbDtcbiAgICAgICAgY29uc3QgZW50cnkgPSB0aGlzLmN1cnJlbnRFbnRyeSgpO1xuICAgICAgICBpZiAoIWlzR2FtZU92ZXIoZW50cnkuYm9hcmQpICYmIGVudHJ5LnR1cm4gIT09IHRoaXMucGxheWVyQ29sb3IpIHtcbiAgICAgICAgICBjb25zdCBhaU1vdmUgPSBjaG9vc2VBSU1vdmUoZW50cnkuYm9hcmQsIGVudHJ5LnR1cm4sIHRoaXMuZGlmZmljdWx0eSk7XG4gICAgICAgICAgaWYgKGFpTW92ZSkge1xuICAgICAgICAgICAgdGhpcy5jb21taXRNb3ZlKGFpTW92ZS5yb3csIGFpTW92ZS5jb2wsIGVudHJ5LnR1cm4pO1xuICAgICAgICAgIH1cbiAgICAgICAgfVxuICAgICAgfVxuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgcmVuZGVyRnJhbWUoKTogdm9pZCB7XG4gICAgY29uc3QgZW50cnkgPSB0aGlzLmN1cnJlbnRFbnRyeSgpO1xuICAgIGNvbnN0IHNob3dHdWlkZXMgPVxuICAgICAgdGhpcy5zY3JlZW4gPT09ICdwbGF5aW5nJyAmJlxuICAgICAgZW50cnkudHVybiA9PT0gdGhpcy5wbGF5ZXJDb2xvciAmJlxuICAgICAgIWlzR2FtZU92ZXIoZW50cnkuYm9hcmQpO1xuXG4gICAgdGhpcy5yZW5kZXJlci5yZW5kZXIoe1xuICAgICAgYm9hcmQ6IGVudHJ5LmJvYXJkLFxuICAgICAgZXZhbHVhdGlvbnM6IHRoaXMuZXZhbHVhdGlvbnMsXG4gICAgICBzaG93R3VpZGVzLFxuICAgICAgbGFzdE1vdmU6IGVudHJ5Lmxhc3RNb3ZlLFxuICAgICAgaG92ZXJDZWxsOiB0aGlzLmhvdmVyQ2VsbCxcbiAgICAgIGN1cnNvckNlbGw6IHRoaXMuY3Vyc29yQ2VsbCxcbiAgICAgIGZsaXBBbmltczogdGhpcy5mbGlwQW5pbXMsXG4gICAgICBwbGFjZUFuaW06IHRoaXMucGxhY2VBbmltLFxuICAgICAgdGltZTogdGhpcy50aW1lLFxuICAgIH0pO1xuICB9XG5cbiAgcHJpdmF0ZSByZWdpc3RlcldpbmRvd0hhbmRsZSgpOiB2b2lkIHtcbiAgICBjb25zdCBzZWxmID0gdGhpcztcbiAgICBjb25zdCBoYW5kbGU6IEdhbWVIYW5kbGUgPSB7XG4gICAgICBnZXQgc3RhdGUoKSB7XG4gICAgICAgIGNvbnN0IGVudHJ5ID0gc2VsZi5jdXJyZW50RW50cnkoKTtcbiAgICAgICAgY29uc3QgeyBibGFjaywgd2hpdGUgfSA9IGNvdW50RGlzY3MoZW50cnkuYm9hcmQpO1xuICAgICAgICBjb25zdCBteUNvdW50ID0gc2VsZi5wbGF5ZXJDb2xvciA9PT0gMSA/IGJsYWNrIDogd2hpdGU7XG4gICAgICAgIHJldHVybiB7XG4gICAgICAgICAgc2NyZWVuOiBzZWxmLnNjcmVlbixcbiAgICAgICAgICBzY29yZTogbXlDb3VudCxcbiAgICAgICAgICBsaXZlczogMSxcbiAgICAgICAgICBwbGF5ZXI6IHsgY29sb3I6IHNlbGYucGxheWVyQ29sb3IsIGRpZmZpY3VsdHk6IHNlbGYuZGlmZmljdWx0eSB9LFxuICAgICAgICAgIGJsYWNrQ291bnQ6IGJsYWNrLFxuICAgICAgICAgIHdoaXRlQ291bnQ6IHdoaXRlLFxuICAgICAgICAgIHR1cm46IGVudHJ5LnR1cm4sXG4gICAgICAgICAgaGlzdG9yeUluZGV4OiBzZWxmLmhpc3RvcnlJbmRleCxcbiAgICAgICAgICBoaXN0b3J5TGVuZ3RoOiBzZWxmLmhpc3RvcnkubGVuZ3RoLFxuICAgICAgICAgIGxlZ2FsTW92ZXNDb3VudDogc2VsZi5ldmFsdWF0aW9ucy5sZW5ndGgsXG4gICAgICAgICAgbWFya2Vyczogc2VsZi5ldmFsdWF0aW9ucy5tYXAoKGUpID0+ICh7XG4gICAgICAgICAgICByb3c6IGUucm93LFxuICAgICAgICAgICAgY29sOiBlLmNvbCxcbiAgICAgICAgICAgIG1hcmtlcjogZS5tYXJrZXIsXG4gICAgICAgICAgICBlbmRzR2FtZTogZS5lbmRzR2FtZSxcbiAgICAgICAgICB9KSksXG4gICAgICAgICAgZW5kZ2FtZTogc2VsZi5lbmRnYW1lLFxuICAgICAgICAgIGFpVGhpbmtpbmc6IHNlbGYuYWlUaW1lciAhPT0gbnVsbCxcbiAgICAgICAgfTtcbiAgICAgIH0sXG4gICAgICBzaW0oc2Vjb25kczogbnVtYmVyKSB7XG4gICAgICAgIGNvbnN0IHN0ZXBzID0gTWF0aC5tYXgoMSwgTWF0aC5jZWlsKHNlY29uZHMgLyAoMSAvIDYwKSkpO1xuICAgICAgICBjb25zdCBkdCA9IHNlY29uZHMgLyBzdGVwcztcbiAgICAgICAgZm9yIChsZXQgaSA9IDA7IGkgPCBzdGVwczsgaSsrKSB7XG4gICAgICAgICAgc2VsZi5zdGVwKGR0KTtcbiAgICAgICAgfVxuICAgICAgICBzZWxmLnJlbmRlckZyYW1lKCk7XG4gICAgICB9LFxuICAgICAgcGF1c2UoKSB7XG4gICAgICAgIHNlbGYucGF1c2VkID0gdHJ1ZTtcbiAgICAgIH0sXG4gICAgICByZXN1bWUoKSB7XG4gICAgICAgIHNlbGYucGF1c2VkID0gZmFsc2U7XG4gICAgICB9LFxuICAgICAgc3RhcnRHYW1lKGRpZmZpY3VsdHk/OiBEaWZmaWN1bHR5LCBwbGF5ZXJDb2xvcj86IFBsYXllckNvbG9yKSB7XG4gICAgICAgIHNlbGYuc3RhcnRHYW1lKGRpZmZpY3VsdHksIHBsYXllckNvbG9yKTtcbiAgICAgIH0sXG4gICAgICBwbGF5TW92ZShyb3c6IG51bWJlciwgY29sOiBudW1iZXIpIHtcbiAgICAgICAgcmV0dXJuIHNlbGYucGxheU1vdmUocm93LCBjb2wpO1xuICAgICAgfSxcbiAgICAgIHVuZG8oKSB7XG4gICAgICAgIHJldHVybiBzZWxmLnVuZG8oKTtcbiAgICAgIH0sXG4gICAgICByZWRvKCkge1xuICAgICAgICByZXR1cm4gc2VsZi5yZWRvKCk7XG4gICAgICB9LFxuICAgIH07XG4gICAgd2luZG93LmdhbWUgPSBoYW5kbGU7XG4gIH1cblxuICBwdWJsaWMgZGlzcG9zZSgpOiB2b2lkIHtcbiAgICBpZiAodGhpcy5yYWZJZCAhPT0gbnVsbCkgY2FuY2VsQW5pbWF0aW9uRnJhbWUodGhpcy5yYWZJZCk7XG4gIH1cbn1cblxud2luZG93LmFkZEV2ZW50TGlzdGVuZXIoJ0RPTUNvbnRlbnRMb2FkZWQnLCAoKSA9PiB7XG4gIG5ldyBUYWN0aWNhbFJldmVyc2lBcHAoKTtcbn0pO1xuIl0sCiAgIm1hcHBpbmdzIjogIjs7QUE0REEsTUFBTSwwQkFBMEI7QUFHaEMsTUFBTSxtQkFBbUIsb0JBQUksUUFBMkI7QUFFeEQsV0FBUyxnQkFBOEM7QUFDckQsV0FBUSxXQUErQztBQUFBLEVBQ3pEO0FBRUEsV0FBUyxnQkFDUCxTQUNBLElBQ1k7QUFDWixRQUFJLGlCQUFpQixJQUFJLE9BQU8sR0FBRztBQUNqQyxhQUFPLFFBQVEsT0FBTyxJQUFJLE1BQU0sd0JBQXdCLENBQUM7QUFBQSxJQUMzRDtBQUNBLFdBQU8sSUFBSSxRQUFXLENBQUMsU0FBUyxXQUFXO0FBQ3pDLFVBQUksVUFBVTtBQUNkLFlBQU0sUUFBUSxXQUFXLE1BQU07QUFDN0IsWUFBSSxRQUFTO0FBQ2Isa0JBQVU7QUFDVix5QkFBaUIsSUFBSSxPQUFPO0FBQzVCLGdCQUFRO0FBQUEsVUFDTjtBQUFBLFFBQ0Y7QUFDQSxlQUFPLElBQUksTUFBTSx3QkFBd0IsQ0FBQztBQUFBLE1BQzVDLEdBQUcsdUJBQXVCO0FBRTFCLGNBQVEsUUFBUSxFQUNiLEtBQUssRUFBRSxFQUNQO0FBQUEsUUFDQyxDQUFDLFVBQVU7QUFDVCx1QkFBYSxLQUFLO0FBQ2xCLGNBQUksQ0FBQyxTQUFTO0FBQ1osc0JBQVU7QUFDVixvQkFBUSxLQUFLO0FBQUEsVUFDZjtBQUFBLFFBQ0Y7QUFBQSxRQUNBLENBQUMsUUFBUTtBQUNQLHVCQUFhLEtBQUs7QUFDbEIsY0FBSSxDQUFDLFNBQVM7QUFDWixzQkFBVTtBQUNWLG1CQUFPLEdBQUc7QUFBQSxVQUNaO0FBQUEsUUFDRjtBQUFBLE1BQ0Y7QUFBQSxJQUNKLENBQUM7QUFBQSxFQUNIO0FBRUEsV0FBUyxpQkFBb0IsS0FBYSxjQUFvQjtBQUM1RCxRQUFJO0FBQ0YsWUFBTSxNQUFNLFdBQVcsY0FBYyxRQUFRLEdBQUc7QUFDaEQsVUFBSSxRQUFRLFFBQVEsUUFBUSxPQUFXLFFBQU87QUFDOUMsYUFBTyxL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
