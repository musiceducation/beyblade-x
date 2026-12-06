/* ==========================================================================
   Beyblade X International Broadcast Stage, 3on3 Entrance & Live Active-Bey HUD
   ========================================================================== */
(function () {
  'use strict';

  const DECK_STORAGE_KEY = 'beyblade-x-stage-decks-v1';
  const STEP_DURATIONS = { 0: 2100, 1: 2200, 2: 2200, 3: 2200 }; // 0: Profile STANDBY -> 1..3: Blades 01..03 -> 4: Profile LOCKED

  let catalog = [];
  let assetPrefix = './';
  let catalogLoaded = false;

  const ui = {
    open: false,
    mode: 'climax',      // 'climax' | 'entrance'
    activePlayer: 1,     // 1 | 2
    step: 0,             // 0..2: blade 1..3, 3: profile
    activeBey: { 1: 0, 2: 0 }, // Which Beyblade (0..2) each player is currently fielding
    openPopoverSide: 0,  // 0 | 1 | 2
    sfxEnabled: true,
    timer: null,
    clockTimer: null,
    overlay: null,
    editor: null,
    liveHudP1: null,
    liveHudP2: null,
    audioCtx: null,
    reverbNode: null,
    compNode: null,
  };

  const DEFAULT_P1_CODES = ['UX-01', 'BX-01', 'BX-53-03'];
  const DEFAULT_P2_CODES = ['UX-03', 'BX-14-01', 'UX-02'];

  const SPARK_POSITIONS = [
    { left: '12%', top: '76%', delay: '0s' },
    { left: '24%', top: '34%', delay: '0.4s' },
    { left: '36%', top: '82%', delay: '0.9s' },
    { left: '64%', top: '28%', delay: '0.2s' },
    { left: '76%', top: '78%', delay: '0.7s' },
    { left: '86%', top: '42%', delay: '1.1s' },
    { left: '18%', top: '52%', delay: '1.5s' },
    { left: '82%', top: '64%', delay: '0.5s' },
  ];

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function normKey(s) {
    return String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
  }

  function guessBladeType(prod, bitOverride) {
    const bit = String(bitOverride || prod?.parts?.bit || '').toUpperCase();
    const name = String(prod?.nameEn || prod?.nameZh || '').toLowerCase();
    if (/\b(B|O|LO|GB|DB|FB|E)\b/.test(bit) || name.includes('wizard') || name.includes('rod') || name.includes('arrow')) {
      return { key: 'sta', label: '持久型', short: 'STA' };
    }
    if (/\b(N|HN|MN|BS|D|S)\b/.test(bit) || name.includes('shield') || name.includes('knight') || name.includes('leon') || name.includes('golem')) {
      return { key: 'def', label: '防禦型', short: 'DEF' };
    }
    if (/\b(T|HT|P|GP|TP|U|Z)\b/.test(bit) || name.includes('scythe') || name.includes('unicorn') || name.includes('weiss')) {
      return { key: 'bal', label: '平衡型', short: 'BAL' };
    }
    return { key: 'atk', label: '攻擊型', short: 'ATK' };
  }

  function resolveImgUrl(imgPath) {
    if (!imgPath) return '';
    if (/^(https?:|data:|blob:)/.test(imgPath)) return imgPath;
    const clean = String(imgPath).replace(/^\.\//, '');
    return assetPrefix + clean;
  }

  async function ensureCatalog() {
    if (catalogLoaded && catalog.length) return catalog;
    const candidates = [
      { url: '../beyblade-x-catalog.json', prefix: '../' },
      { url: './beyblade-x-catalog.json', prefix: './' },
    ];
    for (const c of candidates) {
      try {
        const res = await fetch(c.url, { cache: 'force-cache' });
        if (!res.ok) continue;
        const data = await res.json();
        const products = Array.isArray(data?.products) ? data.products : [];
        if (products.length) {
          catalog = products.filter((p) => p && p.code && p.img);
          assetPrefix = c.prefix;
          catalogLoaded = true;
          return catalog;
        }
      } catch (_) {}
    }
    return catalog;
  }

  function loadSavedDecks() {
    try {
      const raw = localStorage.getItem(DECK_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function savePlayerDeck(playerName, profile) {
    const all = loadSavedDecks();
    all[String(playerName || '').trim() || 'Blader'] = profile;
    try {
      localStorage.setItem(DECK_STORAGE_KEY, JSON.stringify(all));
    } catch (_) {}
  }

  function findBladeByCodeOrName(code, nameHint, fallbackIndex) {
    if (code) {
      const exact = catalog.find((p) => String(p.code).toUpperCase() === String(code).toUpperCase());
      if (exact) return exact;
    }
    if (nameHint) {
      const q = normKey(nameHint);
      const byName = catalog.find((p) =>
        normKey(p.nameZh).includes(q) ||
        normKey(p.nameEn).includes(q) ||
        normKey(p.parts?.blade).includes(q)
      );
      if (byName) return byName;
    }
    if (typeof fallbackIndex === 'number' && catalog.length) {
      return catalog[fallbackIndex % catalog.length];
    }
    return null;
  }

  function getRoomLoadoutForPlayer(playerName) {
    const map = typeof window !== 'undefined' ? window.__mmRoomLoadouts : null;
    if (!map || typeof map !== 'object') return null;
    const item = map[normKey(playerName)];
    if (!item) return null;
    const beys = Array.isArray(item.beys) && item.beys.length
      ? item.beys
      : (item.product_code || item.parts ? [item] : []);
    return beys.length ? beys : null;
  }

  function buildBladeViewFromRoomEntry(entry) {
    const code = entry.product_code || entry.productCode || entry.code || '';
    const bladePart = entry.parts?.mainBlade || entry.parts?.blade || entry.product_name || entry.nameZh || '';
    const prod = findBladeByCodeOrName(code, bladePart);
    const ratchet = entry.parts?.ratchet || prod?.parts?.ratchet || '';
    const bitRaw = entry.parts?.bit || prod?.parts?.bit || '';
    const bitShort = String(bitRaw).split(' ')[0];
    const comboStr = [ratchet, bitShort].filter(Boolean).join(' ');
    const displayName = entry.product_name || prod?.nameZh || bladePart || code || '未命名陀螺';
    const type = guessBladeType(prod, bitRaw);
    return {
      empty: false,
      code: code || prod?.code || 'CUSTOM',
      fullName: displayName,
      shortName: String(displayName).split(' ')[0],
      combo: comboStr,
      img: resolveImgUrl(prod?.img || ''),
      type,
    };
  }

  function getPlayerInfo(side) {
    const nameInput = document.getElementById(side === 1 ? 'name-p1' : 'name-p2');
    const scoreEl = document.getElementById(side === 1 ? 'score-p1' : 'score-p2');
    const name = String(nameInput?.value || (side === 1 ? 'Blader 1' : 'Blader 2')).trim() || `Blader ${side}`;
    const score = Number(scoreEl?.textContent || 0) || 0;
    const saved = loadSavedDecks()[name] || {};
    const roomBeys = getRoomLoadoutForPlayer(name);
    const inRoom = Boolean(typeof window !== 'undefined' && window.__mmRoomConnected);

    let blades = [];
    let source = 'demo';

    if (roomBeys && roomBeys.length) {
      source = 'room';
      for (let i = 0; i < 3; i++) {
        if (roomBeys[i]) {
          blades.push(buildBladeViewFromRoomEntry(roomBeys[i]));
        } else {
          blades.push({ empty: true, code: `SLOT ${i + 1}`, fullName: '未配置', shortName: '未配置', combo: '', img: '', type: { key: 'atk', label: '待定', short: '--' } });
        }
      }
    } else if (Array.isArray(saved.codes) && saved.codes.length === 3) {
      source = 'manual';
      blades = saved.codes.map((c, idx) => {
        const prod = findBladeByCodeOrName(c, '', idx + (side === 1 ? 0 : 5));
        const type = guessBladeType(prod);
        const ratchet = prod?.parts?.ratchet || '';
        const bitShort = String(prod?.parts?.bit || '').split(' ')[0];
        const fullName = prod?.nameZh || prod?.nameEn || c;
        return {
          empty: false,
          code: prod?.code || c,
          fullName,
          shortName: String(fullName).split(' ')[0],
          combo: [ratchet, bitShort].filter(Boolean).join(' '),
          img: resolveImgUrl(prod?.img || ''),
          type,
        };
      });
    } else if (inRoom) {
      source = 'pending';
      blades = [0, 1, 2].map((i) => ({
        empty: true,
        code: `SLOT ${i + 1}`,
        fullName: '待選手於房間選陀螺',
        shortName: '待選陀螺',
        combo: '',
        img: '',
        type: { key: 'atk', label: '待定', short: 'WAIT' },
      }));
    } else {
      source = 'demo';
      const defaults = side === 1 ? DEFAULT_P1_CODES : DEFAULT_P2_CODES;
      blades = defaults.map((c, idx) => {
        const prod = findBladeByCodeOrName(c, '', idx + (side === 1 ? 0 : 5));
        const type = guessBladeType(prod);
        const ratchet = prod?.parts?.ratchet || '';
        const bitShort = String(prod?.parts?.bit || '').split(' ')[0];
        const fullName = prod?.nameZh || prod?.nameEn || c;
        return {
          empty: false,
          code: prod?.code || c,
          fullName,
          shortName: String(fullName).split(' ')[0],
          combo: [ratchet, bitShort].filter(Boolean).join(' '),
          img: resolveImgUrl(prod?.img || ''),
          type,
        };
      });
    }

    const activeIdx = Math.max(0, Math.min(2, Number(ui.activeBey[side]) || 0));
    return {
      side,
      name,
      score,
      source,
      activeIdx,
      activeBlade: blades[activeIdx] || blades[0],
      quote: saved.quote || (side === 1 ? '「全力出擊！」' : '「決勝一擊！」'),
      avatar: saved.avatar || '',
      codes: blades.map((b) => (b.empty ? '' : b.code)),
      blades,
    };
  }

  /* ─── Real Studio Gaming & Esports SFX Player (Mixkit Royalty-Free MP3) ─── */
  const SFX_FILES = {
    profile: 'sfx-stage-profile.mp3',
    blade: 'sfx-stage-blade.mp3',
    lock: 'sfx-stage-lock.mp3',
    start: 'sfx-stage-start.mp3',
  };
  const sfxCache = {};

  function playSfxFile(key, volume = 0.85) {
    if (!ui.sfxEnabled) return;
    const src = SFX_FILES[key];
    if (!src) return;
    try {
      if (!sfxCache[key]) {
        const a = new Audio(src);
        a.preload = 'auto';
        sfxCache[key] = a;
      }
      const audio = sfxCache[key];
      audio.volume = volume;
      audio.currentTime = 0;
      const p = audio.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch (_) {}
  }

  function preloadStageSfx() {
    Object.keys(SFX_FILES).forEach((k) => {
      if (!sfxCache[k]) {
        const a = new Audio(SFX_FILES[k]);
        a.preload = 'auto';
        sfxCache[k] = a;
      }
    });
  }

  function playProfileIntroSfx() { playSfxFile('profile', 0.82); }
  function playBladeSfx() { playSfxFile('blade', 0.9); }
  function playLockInSfx() { playSfxFile('lock', 0.78); }
  function playBattleStartSfx() { playSfxFile('start', 0.92); }

  function broadcastActiveBeys() {
    const p1 = getPlayerInfo(1);
    const p2 = getPlayerInfo(2);
    const payload = {
      p1: {
        name: p1.name,
        slot: p1.activeIdx + 1,
        code: p1.activeBlade?.code || '',
        bladeName: p1.activeBlade?.fullName || '',
        combo: p1.activeBlade?.combo || '',
        img: p1.activeBlade?.img || '',
      },
      p2: {
        name: p2.name,
        slot: p2.activeIdx + 1,
        code: p2.activeBlade?.code || '',
        bladeName: p2.activeBlade?.fullName || '',
        combo: p2.activeBlade?.combo || '',
        img: p2.activeBlade?.img || '',
      },
      updatedAt: Date.now(),
    };
    window.__mmActiveBeys = payload;
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: 'mm-active-beys', activeBeys: payload }, '*');
      }
    } catch (_) {}
    try {
      window.dispatchEvent(new CustomEvent('mm-active-beys-updated', { detail: payload }));
    } catch (_) {}
    if (typeof window.pushArenaLiveState === 'function') {
      try { window.pushArenaLiveState(); } catch (_) {}
    }
  }

  function renderInlineScoreboardDecks() {
    [1, 2].forEach((side) => {
      const host = document.getElementById(side === 1 ? 'p1-stage-deck' : 'p2-stage-deck');
      const syncSlot = document.getElementById(side === 1 ? 'p1-room-sync-slot' : 'p2-room-sync-slot');
      const avEl = document.getElementById(side === 1 ? 'inline-avatar-p1' : 'inline-avatar-p2');
      const p = getPlayerInfo(side);
      if (syncSlot) syncSlot.innerHTML = sourceBadgeHtml(p);
      if (avEl) {
        avEl.textContent = (p.name || 'B').slice(0, 1).toUpperCase();
      }
      if (!host) return;
      host.innerHTML = p.blades.map((b, idx) => {
        const isSel = idx === p.activeIdx;
        if (b.empty) {
          return `
            <div class="stage-inline-card is-empty" data-inline-edit="1" title="選手尚未於房間選擇陀螺，點擊可手動代選">
              <div class="deck-mini-top"><span>#${idx + 1}</span><span>--</span></div>
              <div style="font-size:26px;color:#64748b;margin:auto 0">?</div>
              <div class="stage-inline-name" style="color:#94a3b8">待選陀螺</div>
            </div>`;
        }
        return `
          <div class="stage-inline-card ${isSel ? 'is-selected-bey' : ''}" data-inline-pick-side="${side}" data-inline-pick-idx="${idx}" title="點擊設為本局出戰陀螺（${escapeHtml(b.fullName)}）">
            <div class="deck-mini-top">
              <span>#${idx + 1}</span>
              ${isSel ? '<span class="active-bey-badge">⚡出戰</span>' : `<span class="type-badge ${b.type.key}">${b.type.short}</span>`}
            </div>
            ${b.img ? `<img class="stage-inline-img" src="${escapeHtml(b.img)}" alt="${escapeHtml(b.shortName)}">` : '<span style="font-size:32px">🌀</span>'}
            <div class="stage-inline-name">${escapeHtml(b.shortName)}</div>
            <div class="stage-inline-combo">${escapeHtml(b.combo || b.code)}</div>
          </div>`;
      }).join('');
    });
    const cs1 = document.getElementById('climax-score-p1');
    const cs2 = document.getElementById('climax-score-p2');
    const s1 = document.getElementById('score-p1');
    const s2 = document.getElementById('score-p2');
    if (cs1 && s1) cs1.textContent = s1.textContent;
    if (cs2 && s2) cs2.textContent = s2.textContent;
  }

  function selectActiveBey(side, idx, { playSfx = true } = {}) {
    const cleanSide = Number(side) === 2 ? 2 : 1;
    const cleanIdx = Math.max(0, Math.min(2, Number(idx) || 0));
    ui.activeBey[cleanSide] = cleanIdx;
    ui.openPopoverSide = 0;
    if (playSfx) playLockInSfx();
    renderInlineScoreboardDecks();
    renderLiveActiveBeyHuds();
    broadcastActiveBeys();
    if (ui.open) renderStage();
  }

  function clearStepTimer() {
    if (ui.timer) {
      clearTimeout(ui.timer);
      ui.timer = null;
    }
  }

  function scheduleNextStep() {
    clearStepTimer();
    if (!ui.open || ui.mode !== 'entrance') return;
    if (ui.step < 4) {
      const wait = STEP_DURATIONS[ui.step] || 2200;
      ui.timer = setTimeout(() => {
        ui.step += 1;
        renderStage();
      }, wait);
    }
  }

  function avatarHtml(player, extraClass = '') {
    const sideCls = player.side === 2 ? 'is-p2' : '';
    const initial = escapeHtml((player.name || 'B').slice(0, 1).toUpperCase());
    if (player.avatar) {
      return `<div class="stage-avatar ${sideCls} ${extraClass}"><img src="${escapeHtml(player.avatar)}" alt="${escapeHtml(player.name)}"></div>`;
    }
    return `<div class="stage-avatar ${sideCls} ${extraClass}">${initial}</div>`;
  }

  function sourceBadgeHtml(p) {
    if (p.source === 'room') return '<span class="room-sync-pill">✓ 房間已登記陀螺</span>';
    if (p.source === 'pending') return '<span class="room-sync-pill is-pending">⏳ 待選手於房間選擇</span>';
    if (p.source === 'manual') return '<span class="room-sync-pill">⚙ 已自訂陣容</span>';
    return '';
  }

  /* ─── Live Camera Recording Active-Bey Broadcast HUD (International Style) ─── */
  function ensureLiveHuds() {
    if (!ui.liveHudP1) {
      ui.liveHudP1 = document.createElement('div');
      ui.liveHudP1.id = 'live-active-bey-p1';
      ui.liveHudP1.className = 'live-active-bey-hud is-p1';
      document.body.appendChild(ui.liveHudP1);
    }
    if (!ui.liveHudP2) {
      ui.liveHudP2 = document.createElement('div');
      ui.liveHudP2.id = 'live-active-bey-p2';
      ui.liveHudP2.className = 'live-active-bey-hud is-p2';
      document.body.appendChild(ui.liveHudP2);
    }
  }

  function renderLiveActiveBeyHuds() {
    ensureLiveHuds();
    [1, 2].forEach((side) => {
      const host = side === 1 ? ui.liveHudP1 : ui.liveHudP2;
      if (!host) return;
      const p = getPlayerInfo(side);
      const cur = p.activeBlade;
      const isPopOpen = ui.openPopoverSide === side;
      const optsHtml = p.blades.map((b, idx) => {
        const isSel = idx === p.activeIdx;
        return `
          <button type="button" class="live-bey-opt ${isSel ? 'is-selected' : ''}" data-live-pick-side="${side}" data-live-pick-idx="${idx}">
            ${b.img ? `<img src="${escapeHtml(b.img)}" alt="${escapeHtml(b.shortName)}">` : '<span style="font-size:22px;width:34px;text-align:center">🌀</span>'}
            <div style="min-width:0;flex:1">
              <div style="font-size:12.5px;font-weight:800;color:#fff">#${idx + 1} · ${escapeHtml(b.shortName)}</div>
              <div style="font-size:10.5px;color:#fde047">${escapeHtml(b.combo || b.code)}</div>
            </div>
            ${isSel ? '<span class="active-bey-badge">出戰</span>' : ''}
          </button>`;
      }).join('');

      host.innerHTML = `
        <button type="button" class="live-bey-pill" data-live-toggle-pop="${side}" title="點擊切換${side === 1 ? '紅方' : '藍方'}出戰陀螺">
          ${cur?.img ? `<img class="live-bey-thumb" src="${escapeHtml(cur.img)}" alt="${escapeHtml(cur.shortName)}">` : '<span style="font-size:26px">🌀</span>'}
          <div class="live-bey-meta">
            <span class="live-bey-kicker">ON DECK · #${p.activeIdx + 1} ▾</span>
            <span class="live-bey-name">${escapeHtml(cur?.shortName || '未選擇')}</span>
            <span class="live-bey-combo">${escapeHtml(cur?.combo || cur?.code || '')}</span>
          </div>
        </button>
        <div class="live-bey-popover" ${isPopOpen ? '' : 'hidden'}>
          <div style="font-size:11px;font-weight:800;color:#94a3b8;padding:2px 4px">切換 ${escapeHtml(p.name)} 出戰陀螺</div>
          ${optsHtml}
        </div>`;
    });
  }

  function renderClimaxBoard(p1, p2) {
    const target = typeof window.getMatchTarget === 'function' ? window.getMatchTarget() : 4;
    const renderSide = (p, isRight) => {
      const cards = p.blades.map((b, idx) => {
        const isSelected = idx === p.activeIdx;
        if (b.empty) {
          return `
            <div class="climax-blade-card is-empty" data-open-editor="1" title="選手尚未於房間選擇陀螺，點擊可手動代選">
              <div class="climax-card-top"><span>#${idx + 1}</span><span>--</span></div>
              <div class="climax-empty-icon">?</div>
              <div class="climax-blade-name" style="color:#94a3b8;font-size:0.8rem">${escapeHtml(b.fullName)}</div>
            </div>`;
        }
        return `
          <div class="climax-blade-card ${isSelected ? 'is-selected-bey' : ''}" data-pick-active-side="${p.side}" data-pick-active-idx="${idx}" title="點擊設為本局出戰陀螺">
            <div class="climax-card-top">
              <span>#${idx + 1} BLADE</span>
              ${isSelected ? '<span class="active-bey-badge">⚡ 出戰中</span>' : `<span class="type-badge ${b.type.key}">${b.type.short}</span>`}
            </div>
            <div class="climax-blade-img-wrap">
              ${b.img ? `<img src="${escapeHtml(b.img)}" alt="${escapeHtml(b.fullName)}">` : '<span style="font-size:48px">🌀</span>'}
            </div>
            <div style="text-align:center">
              <div class="climax-blade-name">${escapeHtml(b.fullName)}</div>
              ${b.combo ? `<div class="combo-parts-pill">${escapeHtml(b.combo)}</div>` : ''}
              <div class="climax-blade-meta" style="justify-content:center">
                <span>${escapeHtml(b.code)}</span>
                <span class="type-badge ${b.type.key}">${b.type.short}</span>
              </div>
            </div>
          </div>`;
      }).join('');
      return `
        <div class="climax-side ${isRight ? 'is-right' : ''}">
          <div class="climax-player-head" data-launch-entrance="${p.side}" title="點擊播放選手 3on3 進場動畫">
            ${avatarHtml(p)}
            <div>
              <div style="display:flex;align-items:center;gap:8px;justify-content:${isRight ? 'flex-end' : 'flex-start'}">
                <span class="climax-finalist-tag">PLAYER ${p.side}</span>
                ${sourceBadgeHtml(p)}
              </div>
              <div class="climax-player-name">${escapeHtml(p.name)}</div>
            </div>
          </div>
          <div class="climax-deck-row">${cards}</div>
        </div>`;
    };

    return `
      <div class="climax-board">
        <div class="climax-header-row">
          <div class="climax-pills">
            <span class="climax-pill-hot">🔥 焦點對戰 LIVE</span>
            <span class="climax-pill-sub">點擊陀螺即可指定本局出戰（無需固定順序）</span>
          </div>
          <span class="climax-pill-sub">⚡ 先達 ${target} 分勝</span>
        </div>
        <div class="climax-grid">
          ${renderSide(p1, false)}
          <div class="climax-center">
            <div class="climax-center-label">🔥 MATCHUP 🔥</div>
            <div class="climax-score-num">${p1.score} : ${p2.score}</div>
            <div class="climax-tag-pill">3on3 BATTLE</div>
            <button type="button" class="climax-entrance-cta" data-launch-entrance="1">🎬 播放選手入場</button>
            <button type="button" class="stage-ctrl-btn is-accent" style="width:100%;justify-content:center;padding:10px 14px" data-start-battle-rec="1">🚀 進入計分錄影</button>
          </div>
          ${renderSide(p2, true)}
        </div>
      </div>`;
  }

  function renderEntranceView(p1, p2) {
    const active = ui.activePlayer === 1 ? p1 : p2;
    const other = ui.activePlayer === 1 ? p2 : p1;

    // STEP 0: Challenger Profile STANDBY Intro (matches t_01-t_03 in reference video!)
    if (ui.step === 0) {
      playProfileIntroSfx();
      scheduleNextStep();
      const standbyCards = [1, 2, 3].map((n) => `
        <div class="profile-standby-card">
          <strong>SLOT #${n}</strong>
          <span>STANDBY</span>
        </div>`).join('');
      return `
        <div class="profile-stage">
          <div class="profile-hero">
            <div class="profile-avatar-wrap">
              <span class="profile-avatar-ring"></span>
              <span class="profile-avatar-ring is-outer"></span>
              ${avatarHtml(active, 'profile-avatar')}
            </div>
            <div>
              <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px">
                <span class="profile-kicker" style="margin:0">✦ CHALLENGER PROFILE</span>
                ${sourceBadgeHtml(active)}
              </div>
              <div class="profile-name">${escapeHtml(active.name)}</div>
              <div class="profile-quote">${escapeHtml(active.quote)}</div>
            </div>
          </div>
          <div class="profile-deck-header">
            <span class="profile-deck-title">🌀 3ON3 應戰陀螺陣容</span>
            <div class="profile-lock-pills">
              <span class="lock-pill">#1 WAIT</span>
              <span class="lock-pill">#2 WAIT</span>
              <span class="lock-pill">#3 WAIT</span>
            </div>
          </div>
          <div class="profile-deck-grid">${standbyCards}</div>
        </div>`;
    }

    // STEPS 1, 2, 3: Solo Blade Reveals (gentle floating pulse, NO spin!)
    if (ui.step >= 1 && ui.step <= 3) {
      const idx = ui.step - 1;
      const b = active.blades[idx];
      const topLabel = `🔥 NO.0${idx + 1} // BATTLE BLADE`;
      playBladeSfx();
      scheduleNextStep();
      const sparks = SPARK_POSITIONS.map((s) =>
        `<span class="reveal-spark" style="left:${s.left};top:${s.top};animation-delay:${s.delay}"></span>`
      ).join('');
      return `
        <div class="reveal-stage">
          <div class="reveal-flash"></div>
          <div class="reveal-sunburst"></div>
          <span class="reveal-telemetry-left">${escapeHtml(active.name)} // 3ON3 LAUNCH</span>
          <span class="reveal-telemetry-right">BLADE 0${idx + 1} DEPLOYMENT</span>
          <div class="reveal-watermark">${escapeHtml(active.name)}</div>
          <div class="reveal-slash"></div>
          <div class="reveal-shockwave"></div>
          <div class="reveal-shockwave-2"></div>
          <div class="reveal-sparks">${sparks}</div>
          <div class="reveal-content">
            <div class="reveal-top-pill">${topLabel}</div>
            <div class="reveal-blade-halo">
              ${b.img ? `<img src="${escapeHtml(b.img)}" alt="${escapeHtml(b.fullName)}">` : '<span style="font-size:110px">🌀</span>'}
            </div>
            <div class="reveal-badges">
              <span class="type-badge ${b.type.key}">${b.type.label}</span>
              <span class="reveal-code-pill">${escapeHtml(b.code)}</span>
              ${b.combo ? `<span class="reveal-code-pill" style="color:#7dd3fc">${escapeHtml(b.combo)}</span>` : ''}
            </div>
            <div class="reveal-blade-title">${escapeHtml(b.fullName)}</div>
            <div class="reveal-step-bar">
              <button type="button" class="reveal-step-pill ${idx === 0 ? 'active' : ''}" data-jump-step="1">01 BLADE</button>
              <button type="button" class="reveal-step-pill ${idx === 1 ? 'active' : ''}" data-jump-step="2">02 BLADE</button>
              <button type="button" class="reveal-step-pill ${idx === 2 ? 'active' : ''}" data-jump-step="3">03 BLADE</button>
              <button type="button" class="reveal-step-pill" data-jump-step="4">選擇出戰</button>
            </div>
          </div>
        </div>`;
    }

    // STEP 4: Challenger Profile LOCKED (All 3 slots revealed + click any to set Active Bey!)
    clearStepTimer();
    playLockInSfx();
    const cards = active.blades.map((b, idx) => {
      const isSelected = idx === active.activeIdx;
      return `
        <div class="profile-blade-card ${isSelected ? 'is-selected-bey' : ''} ${b.empty ? 'is-empty' : ''}" data-pick-active-side="${active.side}" data-pick-active-idx="${idx}" title="點擊設為本局出戰陀螺">
          <div class="climax-card-top">
            <span>#${idx + 1} BLADE</span>
            ${isSelected ? '<span class="active-bey-badge">⚡ 本局出戰</span>' : `<span class="type-badge ${b.type.key}">${b.type.label}</span>`}
          </div>
          ${b.img ? `<img class="profile-blade-img" src="${escapeHtml(b.img)}" alt="${escapeHtml(b.fullName)}">` : '<div class="climax-empty-icon">?</div>'}
          <div style="text-align:center">
            <div class="climax-blade-name" style="font-size:1.15rem">${escapeHtml(b.fullName)}</div>
            ${b.combo ? `<div class="combo-parts-pill">${escapeHtml(b.combo)}</div>` : ''}
            <div class="climax-blade-meta" style="justify-content:center"><span>${escapeHtml(b.code)}</span></div>
          </div>
        </div>`;
    }).join('');

    return `
      <div class="profile-stage">
        <div class="profile-hero">
          ${avatarHtml(active, 'profile-avatar')}
          <div>
            <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px">
              <span class="profile-kicker" style="margin:0">✦ CHALLENGER PROFILE</span>
              ${sourceBadgeHtml(active)}
            </div>
            <div class="profile-name">${escapeHtml(active.name)}</div>
            <div class="profile-quote">${escapeHtml(active.quote)}</div>
          </div>
        </div>
        <div class="profile-deck-header">
          <span class="profile-deck-title">🌀 3ON3 應戰陀螺陣容 · 點擊可指定本局出戰</span>
          <div class="profile-lock-pills">
            <span class="lock-pill">#1 LOCKED</span>
            <span class="lock-pill">#2 LOCKED</span>
            <span class="lock-pill">#3 LOCKED</span>
          </div>
        </div>
        <div class="profile-deck-grid">${cards}</div>
        <div style="display:flex;align-items:center;justify-content:center;gap:14px;flex-wrap:wrap">
          <button type="button" class="profile-next-btn" data-launch-entrance="${other.side}">
            下一位對手登場：${escapeHtml(other.name)} ›
          </button>
          <button type="button" class="climax-entrance-cta" style="margin:0;padding:12px 28px;font-size:16px" data-start-battle-rec="1">
            🚀 開始對戰・進入計分錄影
          </button>
        </div>
      </div>`;
  }

  function isBgmPlaying() {
    const audio = document.getElementById('arena-bgm');
    return Boolean(audio && !audio.paused);
  }

  function toggleStageBgm() {
    const toggle = document.getElementById('arena-bgm-toggle');
    if (toggle) {
      toggle.checked = !toggle.checked;
      toggle.dispatchEvent(new Event('change', { bubbles: true }));
    } else if (typeof window.setBgmEnabled === 'function') {
      window.setBgmEnabled(!isBgmPlaying());
    }
    renderStage();
  }

  function renderStage() {
    if (!ui.overlay) return;
    const p1 = getPlayerInfo(1);
    const p2 = getPlayerInfo(2);
    const other = ui.activePlayer === 1 ? p2 : p1;
    const bgmOn = isBgmPlaying();
    const nowStr = new Date().toLocaleTimeString('zh-HK', { hour12: true });

    ui.overlay.innerHTML = `
      <div class="stage-topbar">
        <div class="stage-topbar-left">
          <span class="stage-badge-live">🔥 BATTLE STAGE</span>
          <button type="button" class="stage-tab-btn ${ui.mode === 'climax' ? 'active' : ''}" data-stage-mode="climax">焦點對戰</button>
          <button type="button" class="stage-tab-btn ${ui.mode === 'entrance' ? 'active' : ''}" data-stage-mode="entrance">選手入場</button>
        </div>
        <div class="stage-topbar-right">
          ${ui.mode === 'entrance' ? `<button type="button" class="stage-ctrl-btn is-accent" data-launch-entrance="${other.side}">⇄ 切換：${escapeHtml(other.name)} (←/→)</button>` : ''}
          ${ui.mode === 'entrance' ? `<button type="button" class="stage-ctrl-btn" data-replay-entrance="1">↺ 重播進場動畫</button>` : ''}
          <button type="button" class="stage-ctrl-btn" data-open-editor="1">⚙ 編輯陣容</button>
          <button type="button" class="stage-ctrl-btn ${ui.sfxEnabled ? 'is-playing' : ''}" data-toggle-sfx="1">${ui.sfxEnabled ? '💥 進場音效開' : '🔇 進場音效關'}</button>
          <button type="button" class="stage-ctrl-btn ${bgmOn ? 'is-playing' : ''}" data-toggle-bgm="1">${bgmOn ? '🔊 BGM 播放中' : '🎵 專屬 BGM'}</button>
          <button type="button" class="stage-tab-btn active" data-start-battle-rec="1">🚀 進入計分錄影</button>
          <span class="stage-clock" id="stage-live-clock">LIVE · ${escapeHtml(nowStr)}</span>
          <button type="button" class="stage-ctrl-btn" data-close-stage="1">✕ 關閉 (ESC)</button>
        </div>
      </div>
      <div class="stage-body">
        ${ui.mode === 'climax' ? renderClimaxBoard(p1, p2) : renderEntranceView(p1, p2)}
      </div>`;
  }

  function openDeckEditor() {
    if (!ui.editor) return;
    clearStepTimer();
    const p1 = getPlayerInfo(1);
    const p2 = getPlayerInfo(2);
    const optionsHtml = (selectedCode) =>
      catalog.map((p) => {
        const sel = p.code === selectedCode ? 'selected' : '';
        return `<option value="${escapeHtml(p.code)}" ${sel}>${escapeHtml(p.code)} · ${escapeHtml(p.nameZh || p.nameEn)}</option>`;
      }).join('');

    const colHtml = (p) => `
      <div class="stage-editor-col">
        <div style="font-size:15px;font-weight:900;color:${p.side === 1 ? '#7dd3fc' : '#fde047'}">PLAYER ${p.side} · ${escapeHtml(p.name)}</div>
        <label class="stage-editor-field">
          <span>登場台詞</span>
          <input type="text" id="stage-edit-quote-${p.side}" value="${escapeHtml(p.quote)}" maxlength="40">
        </label>
        <label class="stage-editor-field">
          <span>#1 BATTLE BLADE</span>
          <select id="stage-edit-b-${p.side}-0">${optionsHtml(p.codes[0] || DEFAULT_P1_CODES[0])}</select>
        </label>
        <label class="stage-editor-field">
          <span>#2 BATTLE BLADE</span>
          <select id="stage-edit-b-${p.side}-1">${optionsHtml(p.codes[1] || DEFAULT_P1_CODES[1])}</select>
        </label>
        <label class="stage-editor-field">
          <span>#3 BATTLE BLADE</span>
          <select id="stage-edit-b-${p.side}-2">${optionsHtml(p.codes[2] || DEFAULT_P1_CODES[2])}</select>
        </label>
      </div>`;

    ui.editor.innerHTML = `
      <div class="stage-editor-card">
        <div style="display:flex;justify-content:space-between;align-items:center">
          <strong style="font-size:18px">⚙ 編輯 3on3 陣容與登場台詞</strong>
          <button type="button" class="stage-ctrl-btn" id="stage-editor-cancel">✕</button>
        </div>
        <p style="font-size:12px;color:#94a3b8;margin:0">若選手已在 MatchMaster 房間內登記陀螺配置，舞台與錄影 HUD 會優先自動讀取房間陣容；此處可隨時手動代選或改台詞。</p>
        <div class="stage-editor-grid">
          ${colHtml(p1)}
          ${colHtml(p2)}
        </div>
        <div style="display:flex;justify-content:flex-end;gap:10px">
          <button type="button" class="stage-ctrl-btn" id="stage-editor-cancel-2">取消</button>
          <button type="button" class="stage-tab-btn active" id="stage-editor-save">儲存並更新</button>
        </div>
      </div>`;
    ui.editor.hidden = false;

    const closeEd = () => { ui.editor.hidden = true; };
    ui.editor.querySelector('#stage-editor-cancel')?.addEventListener('click', closeEd);
    ui.editor.querySelector('#stage-editor-cancel-2')?.addEventListener('click', closeEd);
    ui.editor.querySelector('#stage-editor-save')?.addEventListener('click', () => {
      [p1, p2].forEach((p) => {
        const quote = ui.editor.querySelector(`#stage-edit-quote-${p.side}`)?.value?.trim() || p.quote;
        const codes = [0, 1, 2].map((i) => ui.editor.querySelector(`#stage-edit-b-${p.side}-${i}`)?.value || p.codes[i]);
        savePlayerDeck(p.name, { quote, codes, avatar: p.avatar || '' });
      });
      closeEd();
      renderInlineScoreboardDecks();
      renderLiveActiveBeyHuds();
      broadcastActiveBeys();
      if (ui.open) renderStage();
    });
  }

  function ensureDom() {
    if (!ui.overlay) {
      ui.overlay = document.createElement('div');
      ui.overlay.id = 'stage-entrance-overlay';
      ui.overlay.className = 'stage-overlay';
      ui.overlay.hidden = true;
      document.body.appendChild(ui.overlay);

      ui.overlay.addEventListener('click', (e) => {
        const target = e.target.closest('[data-stage-mode],[data-launch-entrance],[data-pick-active-side],[data-jump-step],[data-replay-entrance],[data-open-editor],[data-toggle-bgm],[data-toggle-sfx],[data-start-battle-rec],[data-close-stage]');
        if (!target) return;
        if (target.dataset.closeStage) {
          closeStageOverlay();
        } else if (target.dataset.startBattleRec) {
          launchBattleAndRecord();
        } else if (target.dataset.stageMode) {
          ui.mode = target.dataset.stageMode;
          if (ui.mode === 'entrance') ui.step = 0;
          else clearStepTimer();
          renderStage();
        } else if (target.dataset.launchEntrance) {
          ui.activePlayer = Number(target.dataset.launchEntrance) === 2 ? 2 : 1;
          ui.mode = 'entrance';
          ui.step = 0;
          renderStage();
        } else if (target.dataset.pickActiveSide) {
          selectActiveBey(target.dataset.pickActiveSide, target.dataset.pickActiveIdx);
        } else if (target.dataset.jumpStep !== undefined) {
          ui.step = Number(target.dataset.jumpStep) || 0;
          renderStage();
        } else if (target.dataset.replayEntrance) {
          ui.mode = 'entrance';
          ui.step = 0;
          renderStage();
        } else if (target.dataset.openEditor) {
          openDeckEditor();
        } else if (target.dataset.toggleBgm) {
          toggleStageBgm();
        } else if (target.dataset.toggleSfx) {
          ui.sfxEnabled = !ui.sfxEnabled;
          renderStage();
        }
      });
    }

    if (!ui.editor) {
      ui.editor = document.createElement('div');
      ui.editor.id = 'stage-deck-editor';
      ui.editor.className = 'stage-editor-modal';
      ui.editor.hidden = true;
      document.body.appendChild(ui.editor);
    }
  }

  async function openStageOverlay(initialMode = 'climax') {
    ensureDom();
    await ensureCatalog();
    ui.open = true;
    ui.mode = initialMode;
    ui.activePlayer = 1;
    ui.step = 0;
    ui.overlay.hidden = false;
    renderStage();
    renderLiveActiveBeyHuds();
    if (ui.clockTimer) clearInterval(ui.clockTimer);
    ui.clockTimer = setInterval(() => {
      const el = document.getElementById('stage-live-clock');
      if (el) el.textContent = `LIVE · ${new Date().toLocaleTimeString('zh-HK', { hour12: true })}`;
    }, 1000);
  }

  function closeStageOverlay() {
    ui.open = false;
    clearStepTimer();
    if (ui.clockTimer) {
      clearInterval(ui.clockTimer);
      ui.clockTimer = null;
    }
    if (ui.editor) ui.editor.hidden = true;
    if (ui.overlay) ui.overlay.hidden = true;
  }

  function launchBattleAndRecord() {
    playBattleStartSfx();
    closeStageOverlay();
    renderLiveActiveBeyHuds();
    broadcastActiveBeys();
    const battleNavBtn = document.querySelector('.app-nav-btn[data-view="battle"]');
    if (battleNavBtn && !battleNavBtn.classList.contains('active')) {
      battleNavBtn.click();
    }
    setTimeout(() => {
      const launchBtn = document.getElementById('btn-launch');
      if (launchBtn && !launchBtn.disabled) {
        launchBtn.click();
      }
    }, 80);
  }

  window.addEventListener('mm-loadouts-updated', () => {
    renderInlineScoreboardDecks();
    renderLiveActiveBeyHuds();
    if (ui.open && ui.mode === 'climax') renderStage();
  });

  document.addEventListener('click', (e) => {
    const inlinePick = e.target.closest('[data-inline-pick-side]');
    if (inlinePick) {
      selectActiveBey(inlinePick.dataset.inlinePickSide, inlinePick.dataset.inlinePickIdx);
      return;
    }
    const inlineEnt = e.target.closest('[data-inline-entrance]');
    if (inlineEnt) {
      openStageOverlay('entrance').then(() => {
        ui.activePlayer = Number(inlineEnt.dataset.inlineEntrance) === 2 ? 2 : 1;
        ui.step = 0;
        renderStage();
      });
      return;
    }
    if (e.target.closest('[data-inline-edit]')) {
      ensureDom();
      ensureCatalog().then(() => openDeckEditor());
      return;
    }
    const togglePop = e.target.closest('[data-live-toggle-pop]');
    if (togglePop) {
      const side = Number(togglePop.dataset.liveTogglePop) === 2 ? 2 : 1;
      ui.openPopoverSide = ui.openPopoverSide === side ? 0 : side;
      renderLiveActiveBeyHuds();
      return;
    }
    const pickOpt = e.target.closest('[data-live-pick-side]');
    if (pickOpt) {
      selectActiveBey(pickOpt.dataset.livePickSide, pickOpt.dataset.livePickIdx);
      return;
    }
    if (ui.openPopoverSide && !e.target.closest('.live-active-bey-hud')) {
      ui.openPopoverSide = 0;
      renderLiveActiveBeyHuds();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (!ui.open) return;
    if (ui.editor && !ui.editor.hidden) {
      if (e.key === 'Escape') ui.editor.hidden = true;
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      closeStageOverlay();
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      if (ui.mode === 'climax') {
        ui.mode = 'entrance';
        ui.activePlayer = 1;
        ui.step = 0;
      } else if (ui.step < 4) {
        ui.step += 1;
      } else {
        ui.activePlayer = ui.activePlayer === 1 ? 2 : 1;
        ui.step = 0;
      }
      renderStage();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      if (ui.mode === 'entrance') {
        if (ui.step > 0) ui.step -= 1;
        else {
          ui.activePlayer = ui.activePlayer === 1 ? 2 : 1;
          ui.step = 4;
        }
        renderStage();
      }
    }
  });

  document.addEventListener('DOMContentLoaded', async () => {
    preloadStageSfx();
    await ensureCatalog();
    renderInlineScoreboardDecks();
    renderLiveActiveBeyHuds();
    document.getElementById('btn-open-stage-entrance')?.addEventListener('click', () => {
      openStageOverlay('entrance');
    });
    document.getElementById('btn-toggle-manual-score')?.addEventListener('click', (e) => {
      const on = document.body.classList.toggle('show-manual-score');
      e.currentTarget.classList.toggle('is-accent', on);
    });
    ['name-p1', 'name-p2'].forEach((id) => {
      const el = document.getElementById(id);
      el?.addEventListener('input', () => { renderInlineScoreboardDecks(); renderLiveActiveBeyHuds(); });
      el?.addEventListener('change', () => { renderInlineScoreboardDecks(); renderLiveActiveBeyHuds(); });
    });
    // Live-sync center 0:0 score and programmatic match name loads
    let lastSig = '';
    setInterval(() => {
      const s1 = document.getElementById('score-p1')?.textContent || '0';
      const s2 = document.getElementById('score-p2')?.textContent || '0';
      const n1 = document.getElementById('name-p1')?.value || '';
      const n2 = document.getElementById('name-p2')?.value || '';
      const cs1 = document.getElementById('climax-score-p1');
      const cs2 = document.getElementById('climax-score-p2');
      if (cs1 && cs1.textContent !== s1) cs1.textContent = s1;
      if (cs2 && cs2.textContent !== s2) cs2.textContent = s2;
      const sig = `${n1}|${n2}`;
      if (sig !== lastSig) {
        lastSig = sig;
        renderInlineScoreboardDecks();
        renderLiveActiveBeyHuds();
      }
    }, 350);
  });

  window.openBeybladeStageEntrance = openStageOverlay;
  window.closeBeybladeStageEntrance = closeStageOverlay;
  window.refreshLiveActiveBeyHuds = renderLiveActiveBeyHuds;
})();
