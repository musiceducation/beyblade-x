/**
 * Sync local Beyblade X arena scoring & replays ↔ MatchMaster API (default) or BEYBATTLE cloud rooms API.
 * Supports:
 *   - MatchMaster: ?mmRoom=CODE&mmRoomId=ID&mmToken=JWT&mmApi=URL (or 6-digit share code + optional referee password)
 *   - BEYBATTLE:   ?platformRoom=CODE&refereeToken=TOKEN&roomsApi=URL
 */
(function () {
  const STORAGE_KEY = 'bex-platform-room-bind-v2';
  const LEGACY_STORAGE_KEY = 'bex-platform-room-bind-v1';
  const MM_DEVICE_ID_KEY = 'bex-mm-device-id-v1';
  const DEFAULT_MM_API_BASE = 'https://matchmaster-api.matchmaster-mm.workers.dev';
  const LIVE_DEBOUNCE_MS = 220;
  const SESSION_DEBOUNCE_MS = 600;
  const MM_POLL_MS = 3000;
  let lastReadOnlyWarnAt = 0;

  const roomSync = {
    enabled: false,
    provider: 'matchmaster', // 'matchmaster' | 'beybattle'
    code: '',
    roomId: '',
    token: '',
    apiBase: '',
    session: 'junior',
    canEdit: false,
    stateVersion: 0,
    mmRoomTitle: '',
    mmRawState: null,
    mmMatchScores: [],
    mmPollTimer: null,
    liveTimer: null,
    sessionTimer: null,
    lastError: '',
    pushing: false,
  };

  function getBeybattleConfigBase() {
    const c = typeof window !== 'undefined' ? window.ARENA_CONFIG : null;
    const raw = (c && (c.roomsApiBase || c.playerPortalUrl)) || '';
    return String(raw || '').replace(/\/$/, '');
  }

  function getMatchMasterConfigBase() {
    const c = typeof window !== 'undefined' ? window.ARENA_CONFIG : null;
    const raw = (c && c.matchMasterApiBase) || DEFAULT_MM_API_BASE;
    return String(raw || DEFAULT_MM_API_BASE).replace(/\/$/, '');
  }

  function getConfigBase(provider) {
    return (provider || roomSync.provider) === 'matchmaster'
      ? getMatchMasterConfigBase()
      : getBeybattleConfigBase();
  }

  function getOrCreateMmDeviceId() {
    try {
      let id = localStorage.getItem(MM_DEVICE_ID_KEY);
      if (id && id.length >= 8) return id;
      const rand = typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
      id = `bex-arena-${rand}`;
      localStorage.setItem(MM_DEVICE_ID_KEY, id);
      return id;
    } catch {
      return `bex-arena-${Date.now().toString(36)}`;
    }
  }

  function loadStored() {
    try {
      const raw =
        sessionStorage.getItem(STORAGE_KEY) ||
        localStorage.getItem(STORAGE_KEY) ||
        sessionStorage.getItem(LEGACY_STORAGE_KEY) ||
        localStorage.getItem(LEGACY_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed.provider) parsed.provider = 'beybattle';
      return parsed;
    } catch {
      return null;
    }
  }

  function saveStored() {
    const payload = {
      provider: roomSync.provider,
      code: roomSync.code,
      roomId: roomSync.roomId,
      token: roomSync.token,
      apiBase: roomSync.apiBase,
      session: roomSync.session,
      canEdit: roomSync.canEdit,
    };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      /* ignore */
    }
  }

  function clearStored() {
    try {
      localStorage.removeItem(STORAGE_KEY);
      sessionStorage.removeItem(STORAGE_KEY);
      localStorage.removeItem(LEGACY_STORAGE_KEY);
      sessionStorage.removeItem(LEGACY_STORAGE_KEY);
    } catch {
      /* ignore */
    }
  }

  function syncBodyModeClasses() {
    if (typeof document === 'undefined' || !document.body) return;
    const mmOn = isMatchMasterConnected();
    const isStaticCloud = typeof isLocalArenaHost === 'function' && !isLocalArenaHost();
    const isEmbedded = new URLSearchParams(window.location.search).get('embedded') === '1';
    document.body.classList.toggle('mm-connected', mmOn);
    document.body.classList.toggle('mm-embedded', isEmbedded);
    document.body.classList.toggle('cloud-static-host', isStaticCloud);
    const syncEl = document.getElementById('tournament-sync-status');
    if (syncEl && mmOn) {
      syncEl.textContent =
        roomSync.provider === 'mm-local' ? 'MatchMaster 本機' : `MatchMaster ${roomSync.code}`;
      syncEl.dataset.status = 'synced';
    }
  }

  function setStatus(msg, ok) {
    roomSync.lastError = ok === false ? msg : '';
    const el = document.getElementById('platform-room-status');
    if (el) {
      el.textContent = msg;
      el.dataset.ok = ok === true ? '1' : ok === false ? '0' : '';
    }
    const badge = document.getElementById('platform-room-badge');
    if (badge) {
      badge.hidden = !roomSync.enabled;
      if (roomSync.enabled) {
        if (roomSync.provider === 'mm-local') {
          badge.textContent = 'MatchMaster 本機';
          badge.title = '已內建連接 MatchMaster 本機賽事';
        } else if (roomSync.provider === 'matchmaster') {
          badge.textContent = roomSync.canEdit
            ? `MM ${roomSync.code} · 裁判`
            : `MM ${roomSync.code} · 🔒 解鎖裁判`;
          badge.title = roomSync.canEdit
            ? '已啟用 MatchMaster 裁判即時同步（點擊開啟設定面板）'
            : '目前為唯讀狀態，點擊輸入裁判密碼解鎖同步計分';
          badge.style.cursor = 'pointer';
        } else {
          badge.textContent = `雲端房 ${roomSync.code}`;
        }
      } else {
        badge.textContent = '';
      }
    }
    syncBodyModeClasses();
  }

  function warnReadOnlyIfNeeded() {
    if (!isMatchMasterConnected() || roomSync.canEdit) return false;
    const now = Date.now();
    if (now - lastReadOnlyWarnAt > 5000) {
      lastReadOnlyWarnAt = now;
      if (typeof showToast === 'function') {
        showToast('目前為唯讀連線，請點擊右上角「🔒 解鎖裁判」輸入密碼以啟用同步計分');
      }
    }
    return true;
  }

  async function promptUnlockMatchMasterReferee() {
    if (!isMatchMasterConnected()) return false;
    if (roomSync.canEdit) return true;
    const pass = window.prompt(`請輸入 MatchMaster 房間 ${roomSync.code} 的裁判密碼：`, '');
    if (!pass || !pass.trim()) return false;
    try {
      await joinMatchMasterRoom({
        code: roomSync.code,
        password: pass.trim(),
        apiBase: roomSync.apiBase,
      });
      if (!roomSync.canEdit) {
        setStatus('未能取得裁判權限，請確認房間已設定裁判密碼', false);
        return false;
      }
      if (typeof showToast === 'function') showToast('已解鎖裁判權限，即時同步計分已啟用');
      return true;
    } catch (e) {
      setStatus(e.message || '裁判密碼錯誤', false);
      if (typeof showToast === 'function') showToast(e.message || '裁判密碼錯誤');
      return false;
    }
  }

  function apiUrl(path) {
    const base = roomSync.apiBase || getConfigBase(roomSync.provider);
    if (!base) throw new Error('未設定平台 API 網址');
    return `${base}${path.startsWith('/') ? path : `/${path}`}`;
  }

  async function roomFetch(path, options = {}) {
    const headers = {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    };
    if (roomSync.token) {
      if (roomSync.provider === 'matchmaster') {
        headers.Authorization = `Bearer ${roomSync.token}`;
      } else {
        headers['x-referee-token'] = roomSync.token;
      }
    }
    const res = await fetch(apiUrl(path), { ...options, headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.message || data.error || `HTTP ${res.status}`);
      err.status = res.status;
      err.code = data.error || '';
      err.data = data;
      throw err;
    }
    return data;
  }

  async function roomPatch(action, payload = {}) {
    if (!roomSync.enabled || roomSync.provider !== 'beybattle' || !roomSync.code || !roomSync.token) {
      return null;
    }
    return roomFetch(`/api/rooms/${encodeURIComponent(roomSync.code)}`, {
      method: 'PATCH',
      body: JSON.stringify({
        action,
        session: roomSync.session,
        ...payload,
      }),
    });
  }

  function currentSessionKey() {
    const el = document.getElementById('session-select');
    return el?.value === 'senior' ? 'senior' : 'junior';
  }

  function syncSessionFromUi() {
    roomSync.session = currentSessionKey();
  }

  function isMatchMasterConnected() {
    return Boolean(
      roomSync.enabled &&
      (roomSync.provider === 'mm-local' ||
        (roomSync.provider === 'matchmaster' && roomSync.roomId && roomSync.token)),
    );
  }

  // =========================================================================
  // MatchMaster State Parsing, Mapping & Sync Helpers
  // =========================================================================

  function parseMmStateObject(raw) {
    if (!raw) return {};
    if (typeof raw === 'string') {
      try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? parsed : {};
      } catch {
        return {};
      }
    }
    return typeof raw === 'object' ? raw : {};
  }

  function parseMmMatchId(matchId) {
    const m = /^R(\d+)_M(\d+)$/i.exec(String(matchId || '').trim());
    if (!m) return null;
    const roundNum = Number(m[1]);
    const matchNum = Number(m[2]);
    if (!roundNum || !matchNum) return null;
    return {
      matchId: `R${roundNum}_M${matchNum}`,
      roundNum,
      roundIndex: roundNum - 1,
      matchIndex: matchNum - 1,
    };
  }

  function applyMmScoreRowsToRecord(record, scores) {
    if (!record || !Array.isArray(scores) || !scores.length) return;
    const byId = new Map(scores.map((row) => [String(row.match_id || ''), row]));
    const applyToRounds = (rounds) => {
      if (!Array.isArray(rounds)) return;
      rounds.forEach((round, ri) => {
        (round?.matches || []).forEach((match, mi) => {
          if (!match) return;
          const row = byId.get(`R${ri + 1}_M${mi + 1}`);
          if (!row) return;
          const p1 = Number(row.player1_score);
          const p2 = Number(row.player2_score);
          if (Number.isFinite(p1)) match.p1Games = p1;
          if (Number.isFinite(p2)) match.p2Games = p2;
          if (row.winner_id === 'p1') match.result = 'p1';
          else if (row.winner_id === 'p2') match.result = 'p2';
          else if (row.status === 'completed' && !row.winner_id && p1 === p2 && (p1 || p2)) {
            match.result = 'tie';
          }
        });
      });
    };
    applyToRounds(record.rounds);
    applyToRounds(record.gameState?.rounds);
  }

  function convertMatchMasterRoomToSession(room) {
    const stateObj = parseMmStateObject(room?.state_json);
    const clonedState = JSON.parse(JSON.stringify(stateObj));
    const record =
      clonedState.record && typeof clonedState.record === 'object'
        ? clonedState.record
        : clonedState.rounds || clonedState.gameState
          ? clonedState
          : {};
    applyMmScoreRowsToRecord(record, room?.match_scores || []);

    const players = [];
    const nameToId = new Map();
    const rawIdToId = new Map();
    const ensurePlayer = (rawNameOrId, preferredId) => {
      const val = String(rawNameOrId || '').trim();
      if (!val) return null;
      if (rawIdToId.has(val)) return rawIdToId.get(val);
      const key = val.toLowerCase();
      if (nameToId.has(key)) return nameToId.get(key);
      const id = String(preferredId || val);
      nameToId.set(key, id);
      rawIdToId.set(id, id);
      if (preferredId) rawIdToId.set(String(preferredId), id);
      players.push({ id, name: val });
      return id;
    };

    const rosterCandidates = Array.isArray(record?.gameState?.players)
      ? record.gameState.players
      : Array.isArray(record?.players)
        ? record.players
        : [];
    rosterCandidates.forEach((p, idx) => {
      if (typeof p === 'string') {
        ensurePlayer(p, `mm-p-${idx + 1}`);
      } else if (p && typeof p === 'object') {
        const rawId = p.id ? String(p.id).trim() : `mm-p-${idx + 1}`;
        const name = String(p.name || rawId).trim();
        const assignedId = ensurePlayer(name, rawId);
        if (assignedId && rawId) rawIdToId.set(rawId, assignedId);
      }
    });

    const rounds = Array.isArray(record?.rounds) && record.rounds.length
      ? record.rounds
      : Array.isArray(record?.gameState?.rounds)
        ? record.gameState.rounds
        : [];

    const allMatches = [];
    const mmRoundsMeta = [];

    rounds.forEach((round, ri) => {
      const roundName = String(round?.name || round?.title || round?.label || `第 ${ri + 1} 輪`);
      const isKnockout = ['ko', 'de', 'wb', 'lb', 'gf', 'bronze', 'consol', 'po', 'cut', 'gsl', 'page', 'chain'].includes(round?.kind);
      const roundMatchIds = [];
      const rawMatches = Array.isArray(round?.matches) ? round.matches : [];
      rawMatches.forEach((m, mi) => {
        if (!m) return;
        if (!m.p1 && !m.p2 && !isKnockout) return;
        const p1Id = m.p1 ? ensurePlayer(m.p1) : null;
        const p2Id = m.p2 ? ensurePlayer(m.p2) : null;
        const matchId = `R${ri + 1}_M${mi + 1}`;
        const p1Score = Number(m.p1Games) || 0;
        const p2Score = Number(m.p2Games) || 0;
        const isDone = Boolean(m.result);
        let winnerId = null;
        if (m.result === 'p1' || m.result === 'bye') winnerId = p1Id;
        else if (m.result === 'p2') winnerId = p2Id;

        allMatches.push({
          id: matchId,
          phase: 'prelim',
          label: `${roundName} · 第 ${mi + 1} 場`,
          p1Id,
          p2Id,
          sidesSwapped: Boolean(m.sidesSwapped),
          status: isDone ? 'done' : 'pending',
          winnerId,
          scores: isDone ? [p1Score, p2Score] : null,
          liveScores: !isDone && (p1Score > 0 || p2Score > 0) ? [p1Score, p2Score] : null,
          battles: null,
          mmMatchId: matchId,
          mmRoundIndex: ri,
          mmMatchIndex: mi,
          mmRoundNum: ri + 1,
          mmRoundName: roundName,
          mmRoundKind: round?.kind || 'swiss',
        });
        roundMatchIds.push(matchId);
      });
      if (roundMatchIds.length > 0) {
        mmRoundsMeta.push({
          roundIndex: ri,
          roundNum: ri + 1,
          name: roundName,
          kind: round?.kind || 'swiss',
          matchIds: roundMatchIds,
        });
      }
    });

    const prevActive = typeof tournamentState !== 'undefined' ? tournamentState.activeMatchId : null;
    const activeMatchId = prevActive && allMatches.some((m) => m.id === prevActive) ? prevActive : null;
    const title = String(room?.title || record?.eventName || room?.share_code || 'MatchMaster').trim();
    const permText = room?.can_edit ? '裁判可寫入' : '唯讀（可上傳回放影片）';

    return {
      players,
      drawn: allMatches.length > 0,
      matches: {
        prelim: allMatches,
        quarter: [],
        revival: [],
        challenge: null,
        semi: [],
        final: null,
        mmSource: true,
        mmRoundsMeta,
      },
      eliminatedIds: [],
      revivalWinnerId: null,
      activeMatchId,
      scheduleRules: `MatchMaster 同步 · ${title}（房號 ${room?.share_code || roomSync.code} · ${permText}）`,
    };
  }

  let initialMatchAutoLoaded = false;
  let lastMmPayloadSig = '';
  let lastMmLoadoutsSig = '';

  function applyMatchMasterRoomPayload(room) {
    if (!room) return;
    const prevRoomId = roomSync.roomId;
    roomSync.roomId = room.id || roomSync.roomId;
    if (prevRoomId !== roomSync.roomId) {
      lastMmPayloadSig = '';
      lastMmLoadoutsSig = '';
      roomSync.mmLoadoutsRaw = null;
    }
    roomSync.code = String(room.share_code || roomSync.code || '').trim().toUpperCase();
    roomSync.stateVersion = Number(room.state_version) || roomSync.stateVersion || 1;
    roomSync.canEdit = Boolean(room.can_edit);
    roomSync.mmRoomTitle = String(room.title || '');
    roomSync.mmRawState = parseMmStateObject(room.state_json);
    roomSync.mmMatchScores = Array.isArray(room.match_scores) ? room.match_scores : [];
    if (room.loadouts !== undefined) {
      roomSync.mmLoadoutsRaw = room.loadouts;
    }
    const effectiveLoadouts = room.loadouts !== undefined ? room.loadouts : roomSync.mmLoadoutsRaw;
    const normLoadoutMap = {};
    const normKey = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
    if (Array.isArray(effectiveLoadouts)) {
      effectiveLoadouts.forEach((item) => {
        if (!item || typeof item !== 'object') return;
        const k = normKey(item.player_key || item.player_name);
        if (k) normLoadoutMap[k] = item;
      });
    } else if (effectiveLoadouts && typeof effectiveLoadouts === 'object') {
      Object.entries(effectiveLoadouts).forEach(([k, item]) => {
        const nk = normKey(item?.player_name || item?.player_key || k);
        if (nk && item) normLoadoutMap[nk] = item;
      });
    }
    const rawRec = roomSync.mmRawState?.record || roomSync.mmRawState || {};
    const stateLoadouts = rawRec.loadouts || rawRec.gameState?.loadouts;
    if (stateLoadouts && typeof stateLoadouts === 'object' && !Array.isArray(stateLoadouts)) {
      Object.entries(stateLoadouts).forEach(([k, item]) => {
        const nk = normKey(item?.player_name || item?.player_key || k);
        if (nk && item && !normLoadoutMap[nk]) normLoadoutMap[nk] = item;
      });
    }
    const nextLoadoutsSig = JSON.stringify(normLoadoutMap);
    const loadoutsChanged = nextLoadoutsSig !== lastMmLoadoutsSig;
    if (typeof window !== 'undefined') {
      window.__mmRoomLoadouts = normLoadoutMap;
      window.__mmRoomConnected = true;
      if (loadoutsChanged) {
        lastMmLoadoutsSig = nextLoadoutsSig;
        try { window.dispatchEvent(new CustomEvent('mm-loadouts-updated', { detail: normLoadoutMap })); } catch (_) {}
      }
    }
    const nextPayloadSig = JSON.stringify({
      id: roomSync.roomId,
      sv: roomSync.stateVersion,
      ce: roomSync.canEdit,
      scores: roomSync.mmMatchScores,
      loadouts: nextLoadoutsSig,
    });
    const payloadChanged = nextPayloadSig !== lastMmPayloadSig;
    if (payloadChanged) {
      lastMmPayloadSig = nextPayloadSig;
      saveStored();
    }

    if (payloadChanged) {
      const sessionData = convertMatchMasterRoomToSession(room);
      const recordObj = roomSync.mmRawState?.record || roomSync.mmRawState || {};
      const mmRaceTo = Number(recordObj.raceTo ?? recordObj.gameState?.raceTo);
      const mmBestOf = Number(recordObj.bestOf ?? recordObj.gameState?.bestOf);
      const derivedTarget =
        Number.isFinite(mmRaceTo) && mmRaceTo >= 1
          ? mmRaceTo
          : Number.isFinite(mmBestOf) && mmBestOf > 1
            ? Math.ceil(mmBestOf / 2)
            : 0;
      if (
        derivedTarget >= 1 &&
        derivedTarget <= 99 &&
        typeof setMatchTarget === 'function'
      ) {
        setMatchTarget(derivedTarget);
        if (typeof updateMatchTargetUI === 'function') updateMatchTargetUI();
      }
      if (typeof applySessionData === 'function' && typeof persistSession === 'function') {
        applySessionData(sessionData);
        persistSession({ skipPush: true });
        if (typeof renderTournamentUI === 'function') renderTournamentUI();
      }
    }
    if (Array.isArray(room.clips) && typeof syncMatchMasterClipsToReplays === 'function') {
      syncMatchMasterClipsToReplays(room.clips, roomSync.mmRawState);
    }
    if (!initialMatchAutoLoaded) {
      const targetMatchId = new URLSearchParams(window.location.search).get('matchId');
      if (targetMatchId && typeof loadMatchToScoreboard === 'function') {
        initialMatchAutoLoaded = true;
        setTimeout(() => {
          loadMatchToScoreboard(targetMatchId).catch(() => {});
        }, 60);
      }
    }
  }

  function stopMmPolling() {
    if (roomSync.mmPollTimer) {
      clearInterval(roomSync.mmPollTimer);
      roomSync.mmPollTimer = null;
    }
  }

  function startMmPolling() {
    stopMmPolling();
    if (!isMatchMasterConnected()) return;
    roomSync.mmPollTimer = setInterval(() => {
      if (!isMatchMasterConnected() || document.hidden || roomSync.pushing) return;
      pullMatchMasterRoom({ silent: true }).catch(() => {});
    }, MM_POLL_MS);
  }

  async function pullMatchMasterRoom({ silent = false } = {}) {
    if (!isMatchMasterConnected()) return null;
    const query = silent && roomSync.stateVersion ? `?since_version=${roomSync.stateVersion}` : '';
    const data = await roomFetch(`/v1/rooms/${encodeURIComponent(roomSync.roomId)}${query}`, {
      method: 'GET',
    });
    if (data.not_modified) {
      if (Array.isArray(data.clips) && typeof syncMatchMasterClipsToReplays === 'function') {
        syncMatchMasterClipsToReplays(data.clips, roomSync.mmRawState);
      }
      // Even when state_json is unchanged, match_scores may still update
      if (Array.isArray(data.match_scores)) {
        const prevSig = JSON.stringify(roomSync.mmMatchScores || []);
        const nextSig = JSON.stringify(data.match_scores);
        if (prevSig !== nextSig && roomSync.mmRawState) {
          applyMatchMasterRoomPayload({
            id: roomSync.roomId,
            share_code: roomSync.code,
            title: roomSync.mmRoomTitle,
            state_version: roomSync.stateVersion,
            can_edit: roomSync.canEdit,
            state_json: roomSync.mmRawState,
            match_scores: data.match_scores,
          });
        }
      }
      return data;
    }
    if (data.room) {
      applyMatchMasterRoomPayload(data.room);
    }
    return data;
  }

  async function mutateMatchMasterState(mutator, attempt = 0) {
    if (!isMatchMasterConnected() || !roomSync.canEdit) return null;
    if (!roomSync.mmRawState) {
      await pullMatchMasterRoom();
    }
    const baseState = JSON.parse(JSON.stringify(roomSync.mmRawState || {}));
    const changed = mutator(baseState);
    if (changed === false) return null;

    roomSync.pushing = true;
    try {
      const res = await roomFetch(`/v1/rooms/${encodeURIComponent(roomSync.roomId)}/state`, {
        method: 'PATCH',
        body: JSON.stringify({
          expected_version: roomSync.stateVersion || 1,
          state_json: baseState,
        }),
      });
      if (res.state_version) roomSync.stateVersion = Number(res.state_version);
      else roomSync.stateVersion += 1;
      roomSync.mmRawState = baseState;
      return res;
    } catch (err) {
      if (err.status === 409 && attempt < 2) {
        const latestVer = Number(err.data?.current_version);
        if (latestVer) roomSync.stateVersion = latestVer;
        if (err.data?.server_state_json) {
          roomSync.mmRawState = parseMmStateObject(err.data.server_state_json);
        } else {
          await pullMatchMasterRoom();
        }
        return mutateMatchMasterState(mutator, attempt + 1);
      }
      throw err;
    } finally {
      roomSync.pushing = false;
    }
  }

  async function patchMatchMasterScore(matchId, scores, winnerSide, status) {
    if (!isMatchMasterConnected() || !roomSync.canEdit) return null;
    const parsed = parseMmMatchId(matchId);
    if (!parsed) return null;
    const p1 = Number(scores?.[0]) || 0;
    const p2 = Number(scores?.[1]) || 0;
    const winnerId = winnerSide === 1 ? 'p1' : winnerSide === 2 ? 'p2' : null;
    return roomFetch(
      `/v1/rooms/${encodeURIComponent(roomSync.roomId)}/matches/${encodeURIComponent(parsed.matchId)}/score`,
      {
        method: 'PATCH',
        body: JSON.stringify({
          round_num: parsed.roundNum,
          player1_score: p1,
          player2_score: p2,
          winner_id: winnerId,
          status: status || (winnerId ? 'completed' : 'in_progress'),
        }),
      },
    );
  }

  /**
   * Upload a recorded replay video Blob directly to MatchMaster's R2 bucket
   * via Two-Phase Upload (init-upload -> direct R2 PUT -> complete),
   * and register the clip inside state_json so it appears on the MatchMaster match card.
   */
  async function uploadReplayToMatchMaster(session, blob) {
    if (!isMatchMasterConnected()) return null;
    if (!blob || !blob.size) return null;

    const rawMatchId =
      session?.tournamentMatchId ||
      (typeof tournamentState !== 'undefined' ? tournamentState.activeMatchId : null) ||
      'R1_M1';
    const parsed = parseMmMatchId(rawMatchId) || {
      matchId: String(rawMatchId).slice(0, 64),
      roundNum: 1,
      roundIndex: 0,
      matchIndex: 0,
    };

    const rawMime = String(blob.type || session?.videoMime || 'video/webm')
      .split(';')[0]
      .trim()
      .toLowerCase();
    const mimeType = ['video/mp4', 'video/quicktime', 'video/webm'].includes(rawMime)
      ? rawMime
      : 'video/webm';

    const names = [session?.p1Name, session?.p2Name].filter(Boolean).join(' vs ');
    const battleTag = session?.battleNum ? ` B${session.battleNum}` : '';
    const title = `${names || parsed.matchId}${battleTag}`.slice(0, 100);
    const startMs = session?.startedAt ? Date.parse(session.startedAt) : 0;
    const endMs = session?.endedAt ? Date.parse(session.endedAt) : 0;
    const durationSec =
      startMs && endMs && endMs > startMs ? Math.max(1, Math.round((endMs - startMs) / 1000)) : undefined;

    if (roomSync.provider === 'mm-local') {
      const localClipId = String(session?.id || `bex-${Date.now()}`);
      if (window.parent && window.parent !== window) {
        window.parent.postMessage(
          {
            type: 'mm-clip-save',
            clipId: localClipId,
            matchId: parsed.matchId,
            roundIndex: parsed.roundIndex,
            matchIndex: parsed.matchIndex,
            p1: session?.p1Name || '',
            p2: session?.p2Name || '',
            title,
            mimeType,
            durationMs: durationSec ? durationSec * 1000 : 0,
            blob,
          },
          '*',
        );
      }
      session.mmSynced = true;
      session.mmClipId = localClipId;
      session.mmSyncError = null;
      return { clipId: localClipId, playbackUrl: '' };
    }

    // Step 1: Init upload & obtain Presigned R2 PUT URL
    const initData = await roomFetch(
      `/v1/rooms/${encodeURIComponent(roomSync.roomId)}/clips/init-upload`,
      {
        method: 'POST',
        body: JSON.stringify({
          match_id: parsed.matchId,
          round_num: parsed.roundNum,
          title,
          uploader_name: 'Beyblade X 計分台',
          size_bytes: blob.size,
          ...(durationSec ? { duration_sec: durationSec } : {}),
          mime_type: mimeType,
        }),
      },
    );

    const clipId = initData.clip_id;
    const uploadUrl = initData.upload_url;
    const requiredHeaders = initData.required_headers || { 'Content-Type': mimeType };

    // Step 2: Direct PUT to R2 Presigned URL
    let etag;
    try {
      const putRes = await fetch(uploadUrl, {
        method: 'PUT',
        headers: requiredHeaders,
        body: blob,
      });
      if (!putRes.ok) {
        throw new Error(`R2 上傳失敗 (${putRes.status})`);
      }
      etag = putRes.headers.get('ETag') || undefined;
    } catch (err) {
      // Clean up pending_upload reservation on failure
      roomFetch(
        `/v1/rooms/${encodeURIComponent(roomSync.roomId)}/clips/${encodeURIComponent(clipId)}`,
        { method: 'DELETE' },
      ).catch(() => {});
      throw err;
    }

    // Step 3: Complete & verify R2 object
    const completeData = await roomFetch(
      `/v1/rooms/${encodeURIComponent(roomSync.roomId)}/clips/${encodeURIComponent(clipId)}/complete`,
      {
        method: 'POST',
        body: JSON.stringify({ ...(etag ? { etag } : {}) }),
      },
    );

    const remoteClip = completeData.clip || completeData;
    const remoteClipId = remoteClip.id || clipId;
    const playbackUrl = remoteClip.playback_url || '';

    // Step 4: Attach clip metadata to MatchMaster state_json so it renders inside the match card
    if (roomSync.canEdit) {
      const localClipId = String(session?.id || `bex-${remoteClipId}`);
      await mutateMatchMasterState((stateObj) => {
        const record =
          stateObj.record && typeof stateObj.record === 'object' ? stateObj.record : stateObj;
        const clipMeta = {
          id: localClipId,
          p1: session?.p1Name || '',
          p2: session?.p2Name || '',
          title,
          mime: mimeType,
          durationMs: durationSec ? durationSec * 1000 : 0,
          createdAt: session?.endedAt || new Date().toISOString(),
          source: 'beyblade-x',
        };
        const attachToRounds = (rounds) => {
          const match = rounds?.[parsed.roundIndex]?.matches?.[parsed.matchIndex];
          if (!match) return;
          if (!Array.isArray(match.clips)) match.clips = [];
          if (!match.clips.some((c) => c?.id === localClipId)) {
            match.clips.push(clipMeta);
          }
        };
        attachToRounds(record.rounds);
        attachToRounds(record.gameState?.rounds);

        if (!stateObj.clipIndex || typeof stateObj.clipIndex !== 'object') stateObj.clipIndex = {};
        stateObj.clipIndex[localClipId] = { clipId: remoteClipId, matchId: parsed.matchId };

        if (!stateObj.clips || typeof stateObj.clips !== 'object') stateObj.clips = {};
        stateObj.clips[localClipId] = playbackUrl || `cf:${remoteClipId}`;
        return true;
      }).catch((e) => {
        console.warn('[MatchMaster] Clip uploaded to R2, state attach skipped:', e.message);
      });
    }

    session.mmSynced = true;
    session.mmClipId = remoteClipId;
    session.mmSyncError = null;
    return { clipId: remoteClipId, playbackUrl };
  }

  // =========================================================================
  // Bind / Auth / Unbind (Supports both MatchMaster and BEYBATTLE)
  // =========================================================================

  async function bindMatchMasterWithToken({ code, roomId, token, apiBase }) {
    const nextCode = String(code || '').trim().toUpperCase();
    const nextRoomId = String(roomId || '').trim();
    const nextToken = String(token || '').trim();
    const nextBase = String(apiBase || getMatchMasterConfigBase()).replace(/\/$/, '');
    if (!nextRoomId || !nextToken) throw new Error('缺少 MatchMaster 房間憑證');

    roomSync.provider = 'matchmaster';
    roomSync.code = nextCode;
    roomSync.roomId = nextRoomId;
    roomSync.token = nextToken;
    roomSync.apiBase = nextBase;
    roomSync.enabled = true;
    roomSync.stateVersion = 0;

    await pullMatchMasterRoom({ silent: false });
    if (!roomSync.canEdit) {
      stopMmPolling();
      roomSync.enabled = false;
      roomSync.token = '';
      setStatus('權限不足：需要主持或裁判密碼', false);
      throw new Error('僅限賽事主持或已輸入裁判密碼的裁判開啟 X 計分台');
    }
    startMmPolling();

    setStatus(`已連接 MatchMaster ${roomSync.code}（主持／裁判同步）`, true);
    if (typeof showToast === 'function') showToast(`已連接 MatchMaster 房 ${roomSync.code}`);
    if (typeof retryPendingReplayUploads === 'function') {
      retryPendingReplayUploads().catch(() => {});
    }
    return true;
  }

  async function joinMatchMasterRoom({ code, password, apiBase }) {
    const nextCode = String(code || '').trim().toUpperCase();
    const nextBase = String(apiBase || getMatchMasterConfigBase()).replace(/\/$/, '');
    const cleanPass = String(password || '').trim();
    if (!nextCode) throw new Error('請輸入 MatchMaster 6 位房號');
    if (!cleanPass) throw new Error('請輸入裁判密碼（X 計分台僅限賽事主持或裁判使用）');

    roomSync.provider = 'matchmaster';
    roomSync.apiBase = nextBase;
    roomSync.token = '';
    const data = await roomFetch('/v1/rooms/join', {
      method: 'POST',
      body: JSON.stringify({
        share_code: nextCode,
        device_id: getOrCreateMmDeviceId(),
        display_name: 'Beyblade X 計分台',
        referee_password: cleanPass,
      }),
    });

    if (!data?.room?.id || !data?.room_token) {
      throw new Error('MatchMaster 回應缺少房間資料');
    }

    roomSync.code = String(data.room.share_code || nextCode).toUpperCase();
    roomSync.roomId = data.room.id;
    roomSync.token = data.room_token;
    roomSync.enabled = true;
    roomSync.stateVersion = 0;

    applyMatchMasterRoomPayload(data.room);
    if (!roomSync.canEdit) {
      stopMmPolling();
      roomSync.enabled = false;
      roomSync.token = '';
      setStatus('裁判密碼不正確或無裁判權限', false);
      throw new Error('裁判密碼不正確，或房間未設定裁判密碼（X 計分台僅限賽事主持或裁判開啟）');
    }
    startMmPolling();

    setStatus(`已連接 MatchMaster ${roomSync.code}（裁判同步）`, true);
    if (typeof showToast === 'function') showToast(`已連接 MatchMaster 房 ${roomSync.code}`);
    if (typeof retryPendingReplayUploads === 'function') {
      retryPendingReplayUploads().catch(() => {});
    }
    return true;
  }

  async function bindRoom({ code, token, apiBase, pull = true, push = false }) {
    const nextCode = String(code || '').trim().toUpperCase();
    const nextToken = String(token || '').trim();
    const nextBase = String(apiBase || getBeybattleConfigBase() || '').replace(/\/$/, '');
    if (!nextCode || !nextToken) throw new Error('需要房號與裁判 token');
    if (!nextBase) throw new Error('請在 arena-config 設定 roomsApiBase 或 playerPortalUrl');

    stopMmPolling();
    roomSync.provider = 'beybattle';
    roomSync.code = nextCode;
    roomSync.roomId = '';
    roomSync.token = nextToken;
    roomSync.apiBase = nextBase;
    roomSync.canEdit = true;
    syncSessionFromUi();
    roomSync.enabled = true;
    saveStored();

    await roomFetch(`/api/rooms/${encodeURIComponent(nextCode)}`);

    if (pull && typeof applyRoomSessionToLocal === 'function') {
      await applyRoomSessionToLocal();
    } else if (push && typeof pushLocalSessionToRoom === 'function') {
      await pushLocalSessionToRoom();
    }

    setStatus(`已連接雲端房 ${nextCode}`, true);
    if (typeof showToast === 'function') showToast(`已連接雲端房 ${nextCode}`);
    return true;
  }

  async function authAndBind({ code, password, apiBase, provider, pull = true }) {
    const chosenProvider =
      provider ||
      (String(apiBase || '').includes('matchmaster') ? 'matchmaster' : roomSync.provider || 'matchmaster');

    if (chosenProvider === 'matchmaster') {
      return joinMatchMasterRoom({ code, password, apiBase });
    }

    const nextCode = String(code || '').trim().toUpperCase();
    const nextBase = String(apiBase || getBeybattleConfigBase() || '').replace(/\/$/, '');
    if (!nextBase) throw new Error('請設定 roomsApiBase / playerPortalUrl');
    roomSync.provider = 'beybattle';
    roomSync.apiBase = nextBase;
    const data = await roomFetch(`/api/rooms/${encodeURIComponent(nextCode)}/auth`, {
      method: 'POST',
      body: JSON.stringify({ refereePassword: password }),
    });
    return bindRoom({
      code: nextCode,
      token: data.refereeToken,
      apiBase: nextBase,
      pull,
    });
  }

  function unbindRoom() {
    stopMmPolling();
    roomSync.enabled = false;
    roomSync.code = '';
    roomSync.roomId = '';
    roomSync.token = '';
    roomSync.canEdit = false;
    roomSync.stateVersion = 0;
    roomSync.mmRawState = null;
    roomSync.mmMatchScores = [];
    clearStored();
    setStatus('未連接雲端房', null);
  }

  // =========================================================================
  // Unified Session & Score Sync API (called by tournament.js / app.js)
  // =========================================================================

  function postToMatchMasterParent(payload) {
    if (typeof window === 'undefined' || !window.parent || window.parent === window) return;
    try {
      window.parent.postMessage(payload, '*');
    } catch {
      /* ignore */
    }
  }

  function applyLocalBridgeRoom(payload) {
    if (!payload || typeof payload !== 'object') return;
    roomSync.provider = 'mm-local';
    roomSync.enabled = true;
    roomSync.canEdit = true;
    roomSync.code = payload.shareCode || 'LOCAL';
    roomSync.roomId = payload.roomId || 'local';
    roomSync.mmRoomTitle = payload.title || 'MatchMaster 本機賽事';
    roomSync.mmRawState = {
      record: {
        eventName: payload.title || 'MatchMaster 本機賽事',
        raceTo: payload.raceTo,
        bestOf: payload.bestOf,
        beybladeX: payload.beybladeX,
        players: payload.players || [],
        rounds: payload.rounds || [],
      },
    };
    const fakeRoom = {
      id: roomSync.roomId,
      share_code: roomSync.code,
      title: roomSync.mmRoomTitle,
      can_edit: true,
      state_version: Number(payload.stateVersion) || 1,
      state_json: roomSync.mmRawState,
      loadouts: payload.loadouts || {},
      match_scores: [],
      clips: Array.isArray(payload.clips) ? payload.clips : [],
    };
    applyMatchMasterRoomPayload(fakeRoom);
    setStatus('已連接 MatchMaster 本機賽事', true);
  }

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('message', (ev) => {
      const data = ev?.data;
      if (!data || typeof data !== 'object') return;
      if (data.type === 'mm-state') {
        applyLocalBridgeRoom(data);
      }
    });
  }

  async function applyRoomSessionToLocal() {
    if (!roomSync.enabled) return;
    if (roomSync.provider === 'mm-local') {
      postToMatchMasterParent({ type: 'mm-request-state' });
      return;
    }
    if (roomSync.provider === 'matchmaster') {
      await pullMatchMasterRoom({ silent: false });
      return;
    }

    const data = await roomFetch(`/api/rooms/${encodeURIComponent(roomSync.code)}`);
    const room = data.room;
    if (!room) return;
    syncSessionFromUi();
    const sessionData = room[roomSync.session];
    if (!sessionData) return;

    if (typeof applySessionData === 'function' && typeof persistSession === 'function') {
      const hadLocal =
        typeof sessionHasData === 'function' &&
        typeof getSessionData === 'function' &&
        sessionHasData(getSessionData());
      const hadRemote =
        sessionData.drawn ||
        (sessionData.players && sessionData.players.length > 0);

      if (hadRemote) {
        applySessionData(sessionData);
        if (typeof advanceWinners === 'function') advanceWinners();
        persistSession({ skipPush: true });
        if (typeof renderTournamentUI === 'function') renderTournamentUI();
      } else if (hadLocal) {
        await pushLocalSessionToRoom();
      }
    }
  }

  async function pushLocalSessionToRoom() {
    if (!roomSync.enabled) return;
    if (roomSync.provider === 'matchmaster') {
      // MatchMaster owns bracket generation; push all completed/live match scores instead
      if (!roomSync.canEdit) throw new Error('目前為唯讀連線，請先解鎖裁判權限再上傳比分');
      const all = typeof getAllMatchesFlat === 'function' ? getAllMatchesFlat() : [];
      for (const m of all) {
        if (!m?.mmMatchId) continue;
        if (m.status === 'done' && m.scores) {
          const side = m.winnerId === m.p1Id ? 1 : m.winnerId === m.p2Id ? 2 : null;
          await patchMatchMasterScore(m.id, m.scores, side, 'completed');
        } else if (m.liveScores && (m.liveScores[0] > 0 || m.liveScores[1] > 0)) {
          await patchMatchMasterScore(m.id, m.liveScores, null, 'in_progress');
        }
      }
      return;
    }

    if (typeof buildSessionPayload !== 'function') return;
    syncSessionFromUi();
    await roomPatch('replace_session', { sessionData: buildSessionPayload() });
  }

  function scheduleRoomLiveScores(scores, battles) {
    if (!roomSync.enabled) return;
    const matchId =
      typeof tournamentState !== 'undefined' ? tournamentState.activeMatchId : null;
    if (!matchId) return;
    clearTimeout(roomSync.liveTimer);
    roomSync.liveTimer = setTimeout(() => {
      if (roomSync.provider === 'mm-local') {
        const parsed = parseMmMatchId(matchId);
        if (parsed) {
          postToMatchMasterParent({
            type: 'mm-score-update',
            matchId: parsed.matchId,
            roundIndex: parsed.roundIndex,
            matchIndex: parsed.matchIndex,
            scores: [Number(scores?.[0]) || 0, Number(scores?.[1]) || 0],
            battles: battles != null ? Number(battles) : undefined,
          });
        }
        return;
      }
      if (roomSync.provider === 'matchmaster') {
        if (warnReadOnlyIfNeeded()) return;
        const parsed = parseMmMatchId(matchId);
        if (parsed) {
          postToMatchMasterParent({
            type: 'mm-score-update',
            matchId: parsed.matchId,
            roundIndex: parsed.roundIndex,
            matchIndex: parsed.matchIndex,
            scores: [Number(scores?.[0]) || 0, Number(scores?.[1]) || 0],
            battles: battles != null ? Number(battles) : undefined,
          });
        }
        patchMatchMasterScore(matchId, scores, null, 'in_progress').catch((e) =>
          setStatus(e.message || 'MatchMaster 推送比分失敗', false),
        );
        return;
      }
      syncSessionFromUi();
      roomPatch('set_live_scores', {
        matchId,
        scores: [Number(scores[0]) || 0, Number(scores[1]) || 0],
        battles: battles != null ? Number(battles) : undefined,
      }).catch((e) => setStatus(e.message || '推送比分失敗', false));
    }, LIVE_DEBOUNCE_MS);
  }

  function scheduleRoomSessionPush() {
    if (!roomSync.enabled || roomSync.provider === 'matchmaster') return;
    clearTimeout(roomSync.sessionTimer);
    roomSync.sessionTimer = setTimeout(() => {
      pushLocalSessionToRoom().catch((e) => setStatus(e.message || '同步賽程失敗', false));
    }, SESSION_DEBOUNCE_MS);
  }

  async function roomSetActive(matchId) {
    if (!roomSync.enabled) return;
    if (roomSync.provider === 'matchmaster') return;
    syncSessionFromUi();
    try {
      await roomPatch('set_active', { matchId: matchId || null });
    } catch (e) {
      setStatus(e.message || '設定進行場次失敗', false);
    }
  }

  async function roomRecordWinner(matchId, winnerSide, scores, battles, finishesPayload) {
    if (!roomSync.enabled) return;
    if (roomSync.provider === 'mm-local') {
      const parsed = parseMmMatchId(matchId);
      if (!parsed) return;
      const p1 = Number(scores?.[0]) || 0;
      const p2 = Number(scores?.[1]) || 0;
      postToMatchMasterParent({
        type: 'mm-match-winner',
        matchId: parsed.matchId,
        roundIndex: parsed.roundIndex,
        matchIndex: parsed.matchIndex,
        winnerSide: winnerSide === 2 ? 2 : 1,
        scores: [p1, p2],
        battles,
        ...(finishesPayload?.finishes ? { finishes: finishesPayload.finishes } : {}),
        ...(finishesPayload?.finishLog ? { finishLog: finishesPayload.finishLog } : {}),
      });
      setStatus(`已同步賽果到 MatchMaster (${parsed.matchId})`, true);
      return;
    }
    if (roomSync.provider === 'matchmaster') {
      if (warnReadOnlyIfNeeded()) return;
      const parsed = parseMmMatchId(matchId);
      if (!parsed) return;
      const p1 = Number(scores?.[0]) || 0;
      const p2 = Number(scores?.[1]) || 0;
      const resultVal = winnerSide === 1 ? 'p1' : winnerSide === 2 ? 'p2' : null;
      try {
        await patchMatchMasterScore(matchId, [p1, p2], winnerSide, 'completed');
        await mutateMatchMasterState((stateObj) => {
          const record =
            stateObj.record && typeof stateObj.record === 'object' ? stateObj.record : stateObj;
          const updateMatch = (rounds) => {
            const m = rounds?.[parsed.roundIndex]?.matches?.[parsed.matchIndex];
            if (!m) return;
            m.p1Games = p1;
            m.p2Games = p2;
            if (finishesPayload?.finishes) m.finishes = finishesPayload.finishes;
            if (finishesPayload?.finishLog) m.finishLog = finishesPayload.finishLog;
            if (resultVal) {
              m.result = resultVal;
              const winnerName = resultVal === 'p1' ? m.p1 : m.p2;
              const loserName = resultVal === 'p1' ? m.p2 : m.p1;
              if (m.winnerTo && winnerName) {
                const target = rounds?.[m.winnerTo.ri]?.matches?.[m.winnerTo.mi];
                if (target && (m.winnerTo.slot === 'p1' || m.winnerTo.slot === 'p2')) {
                  target[m.winnerTo.slot] = winnerName;
                }
              }
              if (m.loserTo && !m.loserTo.out && loserName) {
                const target = rounds?.[m.loserTo.ri]?.matches?.[m.loserTo.mi];
                if (target && (m.loserTo.slot === 'p1' || m.loserTo.slot === 'p2')) {
                  target[m.loserTo.slot] = loserName;
                }
              }
            }
          };
          updateMatch(record.rounds);
          updateMatch(record.gameState?.rounds);
          return true;
        });
        // Immediately reflect winnerTo/loserTo advancement in local Beyblade X bracket
        if (roomSync.mmRawState) {
          applyMatchMasterRoomPayload({
            id: roomSync.roomId,
            share_code: roomSync.code,
            title: roomSync.mmRoomTitle,
            state_version: roomSync.stateVersion,
            can_edit: roomSync.canEdit,
            state_json: roomSync.mmRawState,
            match_scores: roomSync.mmMatchScores,
          });
        }
        setStatus(`已同步賽果到 MatchMaster (${parsed.matchId})`, true);
      } catch (e) {
        setStatus(e.message || 'MatchMaster 完場同步失敗', false);
      }
      return;
    }

    syncSessionFromUi();
    try {
      await roomPatch('record_winner', {
        matchId,
        winnerSide,
        scores,
        battles,
        autoAdvance: false,
      });
    } catch (e) {
      setStatus(e.message || '完場同步失敗', false);
    }
  }

  async function roomRevertMatch(matchId) {
    if (!roomSync.enabled) return;
    if (roomSync.provider === 'mm-local') {
      const parsed = parseMmMatchId(matchId);
      if (!parsed) return;
      postToMatchMasterParent({
        type: 'mm-match-revert',
        matchId: parsed.matchId,
        roundIndex: parsed.roundIndex,
        matchIndex: parsed.matchIndex,
      });
      setStatus(`已撤銷場次 (${parsed.matchId})`, true);
      return;
    }
    if (roomSync.provider === 'matchmaster') {
      if (warnReadOnlyIfNeeded()) return;
      const parsed = parseMmMatchId(matchId);
      if (!parsed) return;
      try {
        await patchMatchMasterScore(matchId, [0, 0], null, 'pending');
        await mutateMatchMasterState((stateObj) => {
          const record =
            stateObj.record && typeof stateObj.record === 'object' ? stateObj.record : stateObj;
          const clearMatch = (rounds) => {
            const m = rounds?.[parsed.roundIndex]?.matches?.[parsed.matchIndex];
            if (!m) return;
            m.p1Games = 0;
            m.p2Games = 0;
            m.result = null;
          };
          clearMatch(record.rounds);
          clearMatch(record.gameState?.rounds);
          return true;
        });
        setStatus(`已撤銷 MatchMaster 場次 (${parsed.matchId})`, true);
      } catch (e) {
        setStatus(e.message || 'MatchMaster 撤銷場次失敗', false);
      }
      return;
    }
    scheduleRoomSessionPush();
  }

  async function roomSwapMatchSides(matchId, sidesSwapped) {
    if (!roomSync.enabled) return;
    const parsed = parseMmMatchId(matchId);
    if (roomSync.provider === 'mm-local') {
      if (!parsed) return;
      postToMatchMasterParent({
        type: 'mm-swap-sides',
        matchId: parsed.matchId,
        roundIndex: parsed.roundIndex,
        matchIndex: parsed.matchIndex,
        sidesSwapped: Boolean(sidesSwapped),
      });
      setStatus(`已同步換位到 MatchMaster (${parsed.matchId})`, true);
      return;
    }
    if (roomSync.provider === 'matchmaster') {
      if (warnReadOnlyIfNeeded() || !parsed) return;
      try {
        await mutateMatchMasterState((stateObj) => {
          const record =
            stateObj.record && typeof stateObj.record === 'object' ? stateObj.record : stateObj;
          const setSwap = (rounds) => {
            const m = rounds?.[parsed.roundIndex]?.matches?.[parsed.matchIndex];
            if (!m) return;
            if (sidesSwapped) m.sidesSwapped = true;
            else delete m.sidesSwapped;
          };
          setSwap(record.rounds);
          setSwap(record.gameState?.rounds);
          return true;
        });
        setStatus(`已同步換位到 MatchMaster (${parsed.matchId})`, true);
      } catch (e) {
        setStatus(e.message || 'MatchMaster 換位同步失敗', false);
      }
      return;
    }
    scheduleRoomSessionPush();
  }

  async function roomSyncBracketScores(matchId, scores, isDone, winnerSide) {
    if (!roomSync.enabled) return;
    if (roomSync.provider === 'mm-local') {
      const parsed = parseMmMatchId(matchId);
      if (!parsed) return;
      const p1 = Number(scores?.[0]) || 0;
      const p2 = Number(scores?.[1]) || 0;
      postToMatchMasterParent({
        type: isDone ? 'mm-match-winner' : 'mm-score-update',
        matchId: parsed.matchId,
        roundIndex: parsed.roundIndex,
        matchIndex: parsed.matchIndex,
        winnerSide: winnerSide === 2 ? 2 : 1,
        scores: [p1, p2],
      });
      setStatus(`已同步比分到 MatchMaster (${parsed.matchId}: ${p1}:${p2})`, true);
      return;
    }
    if (roomSync.provider === 'matchmaster') {
      if (warnReadOnlyIfNeeded()) return;
      const parsed = parseMmMatchId(matchId);
      if (!parsed) return;
      const p1 = Number(scores?.[0]) || 0;
      const p2 = Number(scores?.[1]) || 0;
      const status = isDone ? 'completed' : 'in_progress';
      try {
        await patchMatchMasterScore(matchId, [p1, p2], isDone ? winnerSide : null, status);
        if (isDone) {
          await mutateMatchMasterState((stateObj) => {
            const record =
              stateObj.record && typeof stateObj.record === 'object' ? stateObj.record : stateObj;
            const setScores = (rounds) => {
              const m = rounds?.[parsed.roundIndex]?.matches?.[parsed.matchIndex];
              if (!m) return;
              m.p1Games = p1;
              m.p2Games = p2;
            };
            setScores(record.rounds);
            setScores(record.gameState?.rounds);
            return true;
          });
        }
        setStatus(`已同步比分到 MatchMaster (${parsed.matchId}: ${p1}:${p2})`, true);
      } catch (e) {
        setStatus(e.message || 'MatchMaster 同步比分失敗', false);
      }
      return;
    }
    scheduleRoomLiveScores(scores);
  }

  // =========================================================================
  // Initialization & Panel UI Wiring
  // =========================================================================

  function syncPanelInputs() {
    const providerSel = document.getElementById('platform-room-provider');
    const codeInput = document.getElementById('platform-room-code');
    const apiInput = document.getElementById('platform-room-api');
    if (providerSel) providerSel.value = roomSync.provider || 'matchmaster';
    if (codeInput && roomSync.code) codeInput.value = roomSync.code;
    if (apiInput) apiInput.value = roomSync.apiBase || getConfigBase(roomSync.provider);
  }

  function initRoomSyncFromQuery() {
    const params = new URLSearchParams(window.location.search);
    const isEmbedded = params.get('embedded') === '1';

    // 1. MatchMaster deep-link launch (?mmRoom=CODE&mmRoomId=ID&mmToken=JWT&mmApi=URL)
    const mmRoom = params.get('mmRoom') || params.get('mmCode');
    const mmRoomId = params.get('mmRoomId');
    const mmToken = params.get('mmToken');
    const mmApi = params.get('mmApi');
    const mmPassword = params.get('mmPassword') || params.get('mmPass');

    if (isEmbedded && !mmRoom && !mmRoomId) {
      roomSync.provider = 'mm-local';
      roomSync.enabled = true;
      roomSync.canEdit = true;
      syncBodyModeClasses();
      setStatus('正在同步 MatchMaster 本機賽事…', null);
      postToMatchMasterParent({ type: 'mm-ready' });
      return;
    }

    if (mmRoomId && mmToken) {
      // Remove sensitive token from address bar immediately
      try {
        const cleanUrl = new URL(window.location.href);
        cleanUrl.searchParams.delete('mmToken');
        cleanUrl.searchParams.delete('mmPassword');
        cleanUrl.searchParams.delete('mmPass');
        window.history.replaceState({}, '', cleanUrl.toString());
      } catch {
        /* ignore */
      }
      bindMatchMasterWithToken({
        code: mmRoom || '',
        roomId: mmRoomId,
        token: mmToken,
        apiBase: mmApi || getMatchMasterConfigBase(),
      })
        .then(syncPanelInputs)
        .catch((e) => setStatus(e.message || 'MatchMaster 連接失敗', false));
      return;
    }

    if (mmRoom) {
      joinMatchMasterRoom({
        code: mmRoom,
        password: mmPassword || '',
        apiBase: mmApi || getMatchMasterConfigBase(),
      })
        .then(syncPanelInputs)
        .catch((e) => {
          setStatus(e.message || 'MatchMaster 連接失敗，請輸入裁判密碼', false);
          const panel = document.getElementById('platform-room-panel');
          const codeInput = document.getElementById('platform-room-code');
          if (codeInput) codeInput.value = mmRoom.toUpperCase();
          if (panel) panel.open = true;
        });
      return;
    }

    // 2. BEYBATTLE deep-link (?platformRoom=CODE&refereeToken=TOKEN)
    const code = params.get('platformRoom') || params.get('room');
    const token = params.get('refereeToken') || params.get('token');
    const api = params.get('roomsApi') || params.get('api');
    if (code && token) {
      bindRoom({ code, token, apiBase: api || getBeybattleConfigBase(), pull: true })
        .then(syncPanelInputs)
        .catch((e) => setStatus(e.message || '連接失敗', false));
      return;
    }

    // 3. Restore stored session
    const stored = loadStored();
    if (stored?.provider === 'matchmaster' && stored?.roomId && stored?.token) {
      bindMatchMasterWithToken({
        code: stored.code,
        roomId: stored.roomId,
        token: stored.token,
        apiBase: stored.apiBase || getMatchMasterConfigBase(),
      })
        .then(syncPanelInputs)
        .catch(() => {
          unbindRoom();
        });
    } else if (stored?.code && stored?.token) {
      bindRoom({
        code: stored.code,
        token: stored.token,
        apiBase: stored.apiBase || getBeybattleConfigBase(),
        pull: true,
      })
        .then(syncPanelInputs)
        .catch(() => {
          unbindRoom();
        });
    } else {
      setStatus('未連接雲端房', null);
    }
  }

  function wireRoomBindUi() {
    const form = document.getElementById('platform-room-form');
    const panel = document.getElementById('platform-room-panel');
    const providerSel = document.getElementById('platform-room-provider');
    const apiInput = document.getElementById('platform-room-api');

    document.getElementById('btn-platform-room')?.addEventListener('click', () => {
      if (!panel) return;
      panel.open = !panel.open;
      if (panel.open) {
        document.getElementById('platform-room-code')?.focus();
      }
    });

    document.getElementById('platform-room-badge')?.addEventListener('click', () => {
      if (isMatchMasterConnected() && !roomSync.canEdit) {
        promptUnlockMatchMasterReferee().catch(() => {});
        return;
      }
      if (panel) panel.open = !panel.open;
    });

    if (providerSel) {
      providerSel.addEventListener('change', () => {
        const nextProvider = providerSel.value === 'beybattle' ? 'beybattle' : 'matchmaster';
        if (apiInput) {
          apiInput.value = getConfigBase(nextProvider);
          apiInput.placeholder =
            nextProvider === 'matchmaster'
              ? DEFAULT_MM_API_BASE
              : 'http://localhost:3000 或 Vercel 網址';
        }
      });
    }

    if (!form) return;
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const provider = providerSel?.value === 'beybattle' ? 'beybattle' : 'matchmaster';
      const code = document.getElementById('platform-room-code')?.value;
      const password = document.getElementById('platform-room-password')?.value;
      const apiBase = apiInput?.value || getConfigBase(provider);
      setStatus('連接中…', null);
      authAndBind({ code, password, apiBase, provider, pull: true })
        .then(() => {
          if (panel) panel.open = false;
        })
        .catch((err) => setStatus(err.message || '連接失敗', false));
    });

    document.getElementById('btn-platform-room-unbind')?.addEventListener('click', () => {
      unbindRoom();
    });

    document.getElementById('btn-platform-room-push')?.addEventListener('click', () => {
      pushLocalSessionToRoom()
        .then(() => {
          setStatus(`已上傳比分／賽程到 ${roomSync.code}`, true);
          if (typeof showToast === 'function') showToast('已上傳到雲端房');
        })
        .catch((e) => setStatus(e.message || '上傳失敗', false));
    });

    document.getElementById('btn-platform-room-pull')?.addEventListener('click', () => {
      applyRoomSessionToLocal()
        .then(() => {
          setStatus(`已從 ${roomSync.code} 同步賽程`, true);
          if (typeof showToast === 'function') showToast('已從雲端房同步賽程');
        })
        .catch((e) => setStatus(e.message || '同步失敗', false));
    });

    document.getElementById('btn-mm-sync-now')?.addEventListener('click', () => {
      applyRoomSessionToLocal()
        .then(() => {
          setStatus(`已從 MatchMaster ${roomSync.code} 同步最新賽程`, true);
          if (typeof showToast === 'function') showToast('已同步 MatchMaster 最新賽程');
        })
        .catch((e) => setStatus(e.message || '同步失敗', false));
    });

    syncBodyModeClasses();

    if (apiInput && !apiInput.value) {
      const initialProvider = providerSel?.value === 'beybattle' ? 'beybattle' : 'matchmaster';
      apiInput.value = getConfigBase(initialProvider);
    }
  }

  window.roomSync = roomSync;
  window.isMatchMasterConnected = isMatchMasterConnected;
  window.uploadReplayToMatchMaster = uploadReplayToMatchMaster;
  window.bindPlatformRoom = bindRoom;
  window.authAndBindPlatformRoom = authAndBind;
  window.joinMatchMasterRoom = joinMatchMasterRoom;
  window.unbindPlatformRoom = unbindRoom;
  window.scheduleRoomLiveScores = scheduleRoomLiveScores;
  window.scheduleRoomSessionPush = scheduleRoomSessionPush;
  window.roomSetActive = roomSetActive;
  window.roomRecordWinner = roomRecordWinner;
  window.roomRevertMatch = roomRevertMatch;
  window.roomSwapMatchSides = roomSwapMatchSides;
  window.roomSyncBracketScores = roomSyncBracketScores;
  window.promptUnlockMatchMasterReferee = promptUnlockMatchMasterReferee;
  window.pushLocalSessionToRoom = pushLocalSessionToRoom;
  window.applyRoomSessionToLocal = applyRoomSessionToLocal;
  window.initRoomSyncFromQuery = initRoomSyncFromQuery;
  window.wireRoomBindUi = wireRoomBindUi;
})();
