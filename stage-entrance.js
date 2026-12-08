/* ==========================================================================
   Beyblade X International Broadcast Stage, 3on3 Entrance & Live Active-Bey HUD
   ========================================================================== */
(function () {
  'use strict';

  const DECK_STORAGE_KEY = 'beyblade-x-stage-decks-v1';
  const THEME_STORAGE_KEY = 'beyblade-x-stage-theme-v1';
  const ORG_LOGO_STORAGE_KEY = 'beyblade-x-org-logo-v1';
  const STEP_DURATIONS = { 0: 2100, 1: 2200, 2: 2200, 3: 2200 }; // 0: Profile STANDBY -> 1..3: Blades 01..03 -> 4: Profile LOCKED

  let catalog = [];
  let catalogParts = { assistBlades: [], ratchets: [], bits: [] };
  let catalogPartImages = { blade: {}, lockChip: {}, mainBlade: {}, overBlade: {}, assistBlade: {}, ratchet: {}, bit: {} };
  let assetPrefix = './';
  let catalogLoaded = false;

  const ui = {
    open: false,
    mode: 'climax',      // 'climax' | 'entrance' | 'roster'
    activePlayer: 1,     // 1 | 2
    step: 0,             // 0: profile standby, 1..3: blades, 4: profile locked
    activeBey: { 1: 0, 2: 0 }, // Which Beyblade (0..2) each player is currently fielding
    openPopoverSide: 0,  // 0 | 1 | 2
    sfxEnabled: true,
    directScoreOpen: false,
    roundLog: [],        // [{ r: 1, side: 1|2, label: '藍持久+1' }]
    rosterSearch: '',
    paradeQueue: [],
    paradeIndex: -1,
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
    const ver = '20261208b';
    const candidates = [
      { url: `../beyblade-x-catalog.json?v=${ver}`, prefix: '../' },
      { url: `./beyblade-x-catalog.json?v=${ver}`, prefix: './' },
    ];
    for (const c of candidates) {
      try {
        const res = await fetch(c.url, { cache: 'no-cache' });
        if (!res.ok) continue;
        const data = await res.json();
        const products = Array.isArray(data?.products) ? data.products : [];
        if (products.length) {
          catalog = products.filter((p) => p && p.code && p.img);
          catalogParts = {
            assistBlades: Array.isArray(data?.parts?.assistBlades) ? data.parts.assistBlades : [],
            ratchets: Array.isArray(data?.parts?.ratchets) ? data.parts.ratchets : [],
            bits: Array.isArray(data?.parts?.bits) ? data.parts.bits : [],
          };
          catalogPartImages = (data?.partImages && typeof data.partImages === 'object') ? data.partImages : catalogPartImages;
          assetPrefix = c.prefix;
          catalogLoaded = true;
          return catalog;
        }
      } catch (_) {}
    }
    return catalog;
  }

  function isCxBlade(prod, entry) {
    if (String(prod?.series || '').toUpperCase() === 'CX') return true;
    if (String(entry?.series || '').toUpperCase() === 'CX') return true;
    if (entry?.assistBlade || entry?.parts?.assistBlade || prod?.parts?.assistBlade) return true;
    return false;
  }

  function shortAssistCode(val) {
    return String(val || '').trim().split(/\s+/)[0] || '';
  }

  function formatComboText(assistBlade, ratchet, bitRaw) {
    const assistShort = shortAssistCode(assistBlade);
    const bitShort = String(bitRaw || '').trim().split(/\s+/)[0];
    return [assistShort, ratchet, bitShort].filter(Boolean).join(' ');
  }

  function renderPartsStripHtml(b, extraClass = '') {
    if (!b || b.empty) return '';
    const isCx = b.series === 'CX' || Boolean(b.assistBlade);
    const aShort = shortAssistCode(b.assistBlade);
    const aImg = isCx ? resolvePartThumb('assistBlade', b.assistBlade) : '';
    const rImg = resolvePartThumb('ratchet', b.ratchet);
    const bImg = resolvePartThumb('bit', b.bit);
    const bShort = String(b.bit || '').trim().split(/\s+/)[0];
    if (!aImg && !rImg && !bImg) return '';
    return `
      <div class="climax-parts-strip ${extraClass}">
        ${isCx && (aShort || aImg) ? `<div class="climax-part-chip is-assist" title="輔助戰刃：${escapeHtml(b.assistBlade || aShort)}">${aImg ? `<img src="${escapeHtml(aImg)}" alt="${escapeHtml(b.assistBlade || aShort)}">` : ''}<span>輔助 ${escapeHtml(aShort)}</span></div>` : ''}
        ${b.ratchet ? `<div class="climax-part-chip" title="棘輪：${escapeHtml(b.ratchet)}">${rImg ? `<img src="${escapeHtml(rImg)}" alt="${escapeHtml(b.ratchet)}">` : ''}<span>${escapeHtml(b.ratchet)}</span></div>` : ''}
        ${bShort ? `<div class="climax-part-chip" title="軸心：${escapeHtml(b.bit || bShort)}">${bImg ? `<img src="${escapeHtml(bImg)}" alt="${escapeHtml(bShort)}">` : ''}<span>${escapeHtml(bShort)}</span></div>` : ''}
      </div>`;
  }

  function resolvePartThumb(slot, rawVal) {
    if (!rawVal) return '';
    const map = catalogPartImages?.[slot];
    if (!map || typeof map !== 'object') return '';
    const v = String(rawVal).trim();
    if (map[v]) return resolveImgUrl(map[v]);
    const shortCode = v.split(/\s+/)[0].toUpperCase();
    for (const [k, img] of Object.entries(map)) {
      if (k.toUpperCase() === v.toUpperCase() || k.split(/\s+/)[0].toUpperCase() === shortCode) {
        return resolveImgUrl(img);
      }
    }
    return '';
  }

  function getOrganizerLogo() {
    if (typeof window !== 'undefined' && window.__mmOrganizerLogo) return window.__mmOrganizerLogo;
    try { return localStorage.getItem(ORG_LOGO_STORAGE_KEY) || ''; } catch (_) { return ''; }
  }

  function applyStageTheme(theme) {
    const t = ['flame', 'energy', 'neon'].includes(theme) ? theme : 'flame';
    document.body.classList.remove('stage-theme-energy', 'stage-theme-neon');
    if (t === 'energy') document.body.classList.add('stage-theme-energy');
    if (t === 'neon') document.body.classList.add('stage-theme-neon');
    try { localStorage.setItem(THEME_STORAGE_KEY, t); } catch (_) {}
    const sel = document.getElementById('stage-theme-select');
    if (sel && sel.value !== t) sel.value = t;
  }

  function reorderPlayerBlade(side, idx, dir) {
    const s = Number(side) === 2 ? 2 : 1;
    const from = Number(idx);
    const to = from + Number(dir);
    if (to < 0 || to > 2) return;
    const p = getPlayerInfo(s);
    const beys = p.blades.map((b) => ({ code: b.code, assistBlade: b.assistBlade || '', ratchet: b.ratchet || '', bit: b.bit || '' }));
    const tmp = beys[from];
    beys[from] = beys[to];
    beys[to] = tmp;
    const saved = loadSavedDecks()[p.name] || {};
    savePlayerDeck(p.name, {
      ...saved,
      beys,
      codes: beys.map((x) => x.code),
      quote: p.quote,
      avatar: p.avatar,
      manualOverride: true,
    });
    if (ui.activeBey[s] === from) ui.activeBey[s] = to;
    else if (ui.activeBey[s] === to) ui.activeBey[s] = from;
    renderInlineScoreboardDecks();
    renderLiveActiveBeyHuds();
    if (ui.open) renderStage();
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

  function getRoomLoadoutMetaForPlayer(playerName) {
    const map = typeof window !== 'undefined' ? window.__mmRoomLoadouts : null;
    if (!map || typeof map !== 'object') return null;
    return map[normKey(playerName)] || null;
  }

  function getRoomLoadoutForPlayer(playerName) {
    const item = getRoomLoadoutMetaForPlayer(playerName);
    if (!item) return null;
    const beys = Array.isArray(item.beys) && item.beys.length
      ? item.beys
      : (item.product_code || item.parts ? [item] : []);
    return beys.length ? beys : null;
  }

  function resizeImageToDataUrl(file, maxSize = 160) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('讀取圖片失敗'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('圖片格式不支援'));
        img.onload = () => {
          const canvas = document.createElement('canvas');
          canvas.width = maxSize;
          canvas.height = maxSize;
          const ctx = canvas.getContext('2d');
          const s = Math.min(img.width, img.height);
          const sx = (img.width - s) / 2;
          const sy = (img.height - s) / 2;
          ctx.drawImage(img, sx, sy, s, s, 0, 0, maxSize, maxSize);
          resolve(canvas.toDataURL('image/jpeg', 0.82));
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function buildBladeViewFromRoomEntry(entry) {
    const code = entry.product_code || entry.productCode || entry.code || '';
    const bladePart = entry.parts?.mainBlade || entry.parts?.blade || entry.product_name || entry.nameZh || '';
    const prod = findBladeByCodeOrName(code, bladePart);
    const isCx = isCxBlade(prod, entry);
    const series = isCx ? 'CX' : String(entry.series || prod?.series || 'BX').toUpperCase();
    const assistBlade = isCx ? (entry.parts?.assistBlade || entry.assistBlade || prod?.parts?.assistBlade || '') : '';
    const ratchet = entry.parts?.ratchet || prod?.parts?.ratchet || '';
    const bitRaw = entry.parts?.bit || prod?.parts?.bit || '';
    const comboStr = formatComboText(assistBlade, ratchet, bitRaw);
    const rawName = String(entry.product_name || prod?.nameZh || bladePart || code || '未命名陀螺').trim();
    const baseName = rawName.replace(/\s+(?:[A-Z]{1,2})?\d-\d{2}[A-Za-z0-9\-]*.*$/, '').replace(/\s+[A-Z]\s*$/, '').trim() || rawName;
    const displayName = comboStr ? `${baseName} ${comboStr}` : baseName;
    const type = guessBladeType(prod, bitRaw);
    return {
      empty: false,
      series,
      code: code || prod?.code || 'CUSTOM',
      fullName: displayName,
      shortName: baseName,
      assistBlade,
      ratchet,
      bit: bitRaw,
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
    const roomMeta = getRoomLoadoutMetaForPlayer(name);
    const roomBeys = getRoomLoadoutForPlayer(name);
    const inRoom = Boolean(typeof window !== 'undefined' && window.__mmRoomConnected);

    const buildFromSavedEntry = (entry, idx) => {
      const codeVal = typeof entry === 'string' ? entry : entry.code;
      const prod = findBladeByCodeOrName(codeVal, '', idx + (side === 1 ? 0 : 5));
      const isCx = isCxBlade(prod, typeof entry === 'object' ? entry : null);
      const series = isCx ? 'CX' : String(prod?.series || 'BX').toUpperCase();
      const assistBlade = isCx ? ((typeof entry === 'object' ? (entry.assistBlade || entry.parts?.assistBlade) : '') || prod?.parts?.assistBlade || '') : '';
      const ratchet = (typeof entry === 'object' ? entry.ratchet : '') || prod?.parts?.ratchet || '';
      const bitRaw = (typeof entry === 'object' ? entry.bit : '') || prod?.parts?.bit || '';
      const type = guessBladeType(prod, bitRaw);
      const combo = formatComboText(assistBlade, ratchet, bitRaw);
      const rawName = String(prod?.nameZh || prod?.nameEn || codeVal || '未命名陀螺').trim();
      const baseName = rawName.replace(/\s+(?:[A-Z]{1,2})?\d-\d{2}[A-Za-z0-9\-]*.*$/, '').replace(/\s+[A-Z]\s*$/, '').trim() || rawName;
      const fullName = combo ? `${baseName} ${combo}` : baseName;
      return {
        empty: false,
        series,
        code: prod?.code || codeVal,
        fullName,
        shortName: baseName,
        assistBlade,
        ratchet,
        bit: bitRaw,
        combo,
        img: resolveImgUrl(prod?.img || ''),
        type,
      };
    };

    let blades = [];
    let source = 'demo';

    if (Array.isArray(saved.beys) && saved.beys.length === 3 && saved.manualOverride) {
      source = 'manual';
      blades = saved.beys.map((entry, idx) => buildFromSavedEntry(entry, idx));
    } else if (roomBeys && roomBeys.length) {
      source = 'room';
      for (let i = 0; i < 3; i++) {
        if (roomBeys[i]) {
          blades.push(buildBladeViewFromRoomEntry(roomBeys[i]));
        } else {
          blades.push({ empty: true, series: 'BX', code: `SLOT ${i + 1}`, fullName: '未配置', shortName: '未配置', assistBlade: '', ratchet: '', bit: '', combo: '', img: '', type: { key: 'atk', label: '待定', short: '--' } });
        }
      }
    } else if (Array.isArray(saved.beys) && saved.beys.length === 3) {
      source = 'manual';
      blades = saved.beys.map((entry, idx) => buildFromSavedEntry(entry, idx));
    } else if (Array.isArray(saved.codes) && saved.codes.length === 3) {
      source = 'manual';
      blades = saved.codes.map((c, idx) => buildFromSavedEntry(c, idx));
    } else if (inRoom) {
      source = 'pending';
      blades = [0, 1, 2].map((i) => ({
        empty: true,
        series: 'BX',
        code: `SLOT ${i + 1}`,
        fullName: '待選手於房間選陀螺',
        shortName: '待選陀螺',
        assistBlade: '',
        ratchet: '',
        bit: '',
        combo: '',
        img: '',
        type: { key: 'atk', label: '待定', short: 'WAIT' },
      }));
    } else {
      source = 'demo';
      const defaults = side === 1 ? DEFAULT_P1_CODES : DEFAULT_P2_CODES;
      blades = defaults.map((c, idx) => buildFromSavedEntry(c, idx));
    }

    const activeIdx = Math.max(0, Math.min(2, Number(ui.activeBey[side]) || 0));
    const roomQuote = roomMeta?.quote || roomMeta?.parts?.quote || '';
    const roomAvatar = roomMeta?.avatar || roomMeta?.parts?.avatar || '';
    return {
      side,
      name,
      score,
      source,
      activeIdx,
      activeBlade: blades[activeIdx] || blades[0],
      quote: saved.quote || roomQuote || (side === 1 ? '「全力出擊！」' : '「決勝一擊！」'),
      avatar: saved.avatar || roomAvatar || '',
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
    const mount = document.getElementById('inline-climax-mount');
    const p1 = getPlayerInfo(1);
    const p2 = getPlayerInfo(2);
    if (mount) {
      const nextHtml = renderClimaxBoard(p1, p2);
      if (mount.dataset.lastClimaxHtml !== nextHtml) {
        mount.dataset.lastClimaxHtml = nextHtml;
        mount.innerHTML = nextHtml;
      }
    }
    const cs1 = document.getElementById('climax-score-p1');
    const cs2 = document.getElementById('climax-score-p2');
    const s1 = document.getElementById('score-p1');
    const s2 = document.getElementById('score-p2');
    if (cs1 && s1 && cs1.textContent !== s1.textContent) cs1.textContent = s1.textContent;
    if (cs2 && s2 && cs2.textContent !== s2.textContent) cs2.textContent = s2.textContent;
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
        if (ui.step === 4 && ui.paradeQueue.length && ui.paradeIndex >= 0 && ui.paradeIndex < ui.paradeQueue.length - 1) {
          ui.timer = setTimeout(() => {
            ui.paradeIndex += 1;
            const nextName = ui.paradeQueue[ui.paradeIndex];
            const n1 = document.getElementById('name-p1');
            if (n1 && nextName) {
              n1.value = nextName.slice(0, 16);
              n1.dispatchEvent(new Event('input', { bubbles: true }));
            }
            ui.activePlayer = 1;
            ui.step = 0;
            renderStage();
          }, 2800);
        }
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
        const optAssistImg = (b.series === 'CX' || b.assistBlade) ? resolvePartThumb('assistBlade', b.assistBlade) : '';
        return `
          <button type="button" class="live-bey-opt ${isSel ? 'is-selected' : ''}" data-live-pick-side="${side}" data-live-pick-idx="${idx}">
            ${b.img ? `<img src="${escapeHtml(b.img)}" alt="${escapeHtml(b.shortName)}">` : '<span style="font-size:22px;width:34px;text-align:center">🌀</span>'}
            ${optAssistImg ? `<img class="live-bey-assist-mini" src="${escapeHtml(optAssistImg)}" alt="輔助 ${escapeHtml(shortAssistCode(b.assistBlade))}" title="輔助戰刃 ${escapeHtml(b.assistBlade)}">` : ''}
            <div style="min-width:0;flex:1">
              <div style="font-size:12.5px;font-weight:800;color:#fff">#${idx + 1} · ${escapeHtml(b.shortName)}</div>
              <div style="font-size:10.5px;color:#fde047">${escapeHtml(b.combo || b.code)}</div>
            </div>
            ${isSel ? '<span class="active-bey-badge">出戰</span>' : ''}
          </button>`;
      }).join('');

      const curAssistImg = cur && (cur.series === 'CX' || cur.assistBlade) ? resolvePartThumb('assistBlade', cur.assistBlade) : '';
      const nextHtml = `
        <button type="button" class="live-bey-pill" data-live-toggle-pop="${side}" title="點擊切換${side === 1 ? '紅方' : '藍方'}出戰陀螺">
          <span class="live-bey-thumb-stack">
            ${cur?.img ? `<img class="live-bey-thumb" src="${escapeHtml(cur.img)}" alt="${escapeHtml(cur.shortName)}">` : '<span style="font-size:26px">🌀</span>'}
            ${curAssistImg ? `<img class="live-bey-assist-badge" src="${escapeHtml(curAssistImg)}" alt="輔助 ${escapeHtml(shortAssistCode(cur.assistBlade))}" title="輔助戰刃 ${escapeHtml(cur.assistBlade)}">` : ''}
          </span>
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
      if (host.dataset.lastHudHtml !== nextHtml) {
        host.dataset.lastHudHtml = nextHtml;
        host.innerHTML = nextHtml;
      }
    });
  }

  function renderClimaxBoard(p1, p2) {
    const target = typeof window.getMatchTarget === 'function' ? window.getMatchTarget() : 4;
    const orgLogo = getOrganizerLogo();
    const renderPartsStrip = (b) => renderPartsStripHtml(b);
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
          <div class="climax-blade-card ${isSelected ? 'is-selected-bey' : ''}" data-pick-active-side="${p.side}" data-pick-active-idx="${idx}" title="點擊放大編輯配件或設為出戰陀螺">
            <div class="climax-card-top">
              <span>#${idx + 1} BLADE</span>
              ${isSelected ? '<span class="active-bey-badge">⚡ 出戰中</span>' : `<span class="type-badge ${b.type.key}">${b.type.short}</span>`}
            </div>
            <div class="climax-blade-img-wrap">
              ${b.img ? `<img src="${escapeHtml(b.img)}" alt="${escapeHtml(b.fullName)}">` : '<span style="font-size:48px">🌀</span>'}
            </div>
            <div style="text-align:center;width:100%">
              <div class="climax-blade-name">${escapeHtml(b.fullName)}</div>
              ${b.combo ? `<div class="combo-parts-pill">${escapeHtml(b.combo)}</div>` : ''}
              <div class="climax-blade-meta" style="justify-content:center">
                <span>${escapeHtml(b.code)}</span>
                <span class="type-badge ${b.type.key}">${b.type.short}</span>
              </div>
              ${renderPartsStrip(b)}
              <div class="climax-reorder-row">
                <button type="button" class="climax-reorder-btn" data-reorder-side="${p.side}" data-reorder-idx="${idx}" data-reorder-dir="-1" ${idx === 0 ? 'disabled' : ''}>◀ 前移</button>
                <button type="button" class="climax-reorder-btn" data-reorder-side="${p.side}" data-reorder-idx="${idx}" data-reorder-dir="1" ${idx === 2 ? 'disabled' : ''}>後移 ▶</button>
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
              <div class="climax-player-name" data-inline-rename="${p.side}" title="點擊直接更改選手名稱">${escapeHtml(p.name)}</div>
            </div>
          </div>
          <div class="climax-deck-row">${cards}</div>
        </div>`;
    };

    const roundPillsHtml = ui.roundLog.length
      ? `<div class="climax-round-pills">${ui.roundLog.slice(-6).map((item) => `<span class="climax-round-pill is-p${item.side}">R${item.r} ${escapeHtml(item.label)}</span>`).join('')}</div>`
      : '';

    const directScoreHtml = ui.directScoreOpen ? `
      <div class="climax-direct-score-panel">
        <div class="climax-direct-score-cols">
          <div class="climax-direct-col is-p1">
            <div class="climax-direct-col-head">P1 得分</div>
            <button type="button" class="climax-score-btn" data-direct-score="1:spin"><span>🌀 持久</span><strong>+1</strong></button>
            <button type="button" class="climax-score-btn" data-direct-score="1:over"><span>⬆ 擊飛</span><strong>+2</strong></button>
            <button type="button" class="climax-score-btn" data-direct-score="1:burst"><span>💥 爆裂</span><strong>+2</strong></button>
            <button type="button" class="climax-score-btn" data-direct-score="1:extreme"><span>⚡ 極限</span><strong>+3</strong></button>
          </div>
          <div class="climax-direct-col is-p2">
            <div class="climax-direct-col-head">P2 得分</div>
            <button type="button" class="climax-score-btn" data-direct-score="2:spin"><span>🌀 持久</span><strong>+1</strong></button>
            <button type="button" class="climax-score-btn" data-direct-score="2:over"><span>⬆ 擊飛</span><strong>+2</strong></button>
            <button type="button" class="climax-score-btn" data-direct-score="2:burst"><span>💥 爆裂</span><strong>+2</strong></button>
            <button type="button" class="climax-score-btn" data-direct-score="2:extreme"><span>⚡ 極限</span><strong>+3</strong></button>
          </div>
        </div>
        <div class="climax-direct-util-row">
          <button type="button" class="climax-direct-util-btn" data-direct-undo="1">↩ 撤銷</button>
          <button type="button" class="climax-direct-util-btn" data-direct-reset="1">↺ 0:0</button>
        </div>
        ${roundPillsHtml}
      </div>` : roundPillsHtml;

    return `
      <div class="climax-board">
        <div class="climax-header-row">
          <div class="climax-pills">
            ${orgLogo ? `<img class="climax-org-logo" src="${escapeHtml(orgLogo)}" alt="主辦標誌">` : ''}
            <span class="climax-pill-hot">🔥 焦點對戰 LIVE</span>
            <span class="climax-pill-sub climax-pill-hint">點擊陀螺可放大改配件或設為出戰</span>
          </div>
          <span class="climax-pill-sub">⚡ 先達 ${target} 分勝</span>
        </div>
        <div class="climax-grid">
          ${renderSide(p1, false)}
          <div class="climax-center">
            <div class="climax-center-label">🔥 MATCHUP 🔥</div>
            <div class="climax-score-num">${p1.score} : ${p2.score}</div>
            <div class="climax-tag-pill">3on3 BATTLE</div>
            <button type="button" class="climax-direct-score-toggle ${ui.directScoreOpen ? 'is-open' : ''}" data-toggle-direct-score="1">${ui.directScoreOpen ? '▲ 收起直接計分' : '⚡ 直接計分'}</button>
            ${directScoreHtml}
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
            ${renderPartsStripHtml(b, 'is-reveal')}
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
            ${renderPartsStripHtml(b)}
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

  function collectAllStagePlayers() {
    const p1 = getPlayerInfo(1);
    const p2 = getPlayerInfo(2);
    const map = new Map();
    const addOne = (name, meta = {}) => {
      const n = String(name || '').trim();
      if (!n) return;
      const key = normKey(n);
      if (map.has(key)) return;
      const saved = loadSavedDecks()[n] || {};
      const roomMeta = getRoomLoadoutMetaForPlayer(n) || {};
      const hasDeck = Boolean((saved.beys && saved.beys.length) || (roomMeta.beys && roomMeta.beys.length) || roomMeta.product_code);
      map.set(key, {
        name: n,
        avatar: meta.avatar || saved.avatar || roomMeta.avatar || roomMeta.parts?.avatar || '',
        quote: meta.quote || saved.quote || roomMeta.quote || roomMeta.parts?.quote || '',
        hasDeck,
      });
    };
    addOne(p1.name, { avatar: p1.avatar, quote: p1.quote });
    addOne(p2.name, { avatar: p2.avatar, quote: p2.quote });
    const roomMap = (typeof window !== 'undefined' && window.__mmRoomLoadouts) || {};
    Object.values(roomMap).forEach((item) => addOne(item?.player_name || item?.name, item));
    const savedAll = loadSavedDecks();
    Object.keys(savedAll).forEach((k) => addOne(k, savedAll[k]));
    return Array.from(map.values());
  }

  function renderRosterStageView() {
    const all = collectAllStagePlayers();
    const q = normKey(ui.rosterSearch);
    const list = q ? all.filter((p) => normKey(p.name).includes(q)) : all;
    const cards = list.map((p, idx) => {
      const av = p.avatar ? `<img src="${escapeHtml(p.avatar)}" alt="${escapeHtml(p.name)}">` : escapeHtml(p.name.slice(0, 1).toUpperCase());
      const num = String(idx + 1).padStart(2, '0');
      return `
        <button type="button" class="roster-player-card" data-roster-play="${escapeHtml(p.name)}">
          <span class="roster-player-num">${num}</span>
          <div class="roster-player-av">${av}</div>
          <div class="roster-player-meta">
            <div class="roster-player-name">${escapeHtml(p.name)}</div>
            <div class="roster-player-tags">${p.hasDeck ? '🌀 3on3 配置' : '⚔ 參賽選手'}</div>
          </div>
        </button>`;
    }).join('');

    return `
      <div class="roster-stage-wall">
        <div class="roster-stage-top">
          <div>
            <div class="roster-stage-title">🏟 選手入場介紹舞台（共 ${all.length} 位）</div>
            <div class="roster-stage-sub">點擊任何選手即時播放個人 3on3 入場動畫，或按「依序入場秀」全場輪播</div>
          </div>
          <div class="roster-stage-actions">
            <input type="text" id="roster-stage-search" class="roster-stage-search" value="${escapeHtml(ui.rosterSearch)}" placeholder="🔍 搜尋選手名稱…">
            <button type="button" class="climax-entrance-cta" style="margin:0;padding:9px 20px;font-size:14px" data-start-parade="1">🚀 依序入場秀</button>
            <button type="button" class="stage-ctrl-btn" data-stage-mode="climax">⚔ 返回焦點對戰</button>
          </div>
        </div>
        <div class="roster-stage-grid">${cards || '<div style="color:#94a3b8;padding:24px">找不到相符的選手</div>'}</div>
      </div>`;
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
          <button type="button" class="stage-tab-btn ${ui.mode === 'roster' ? 'active' : ''}" data-stage-mode="roster">🏟 選手舞台</button>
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
        ${ui.mode === 'climax' ? renderClimaxBoard(p1, p2) : (ui.mode === 'roster' ? renderRosterStageView() : renderEntranceView(p1, p2))}
      </div>`;
  }

  function openSingleBladeZoomEditor(side, idx) {
    ensureDom();
    if (!ui.editor) return;
    clearStepTimer();
    const cleanSide = Number(side) === 2 ? 2 : 1;
    const cleanIdx = Math.max(0, Math.min(2, Number(idx) || 0));
    const p = getPlayerInfo(cleanSide);
    const curBlade = p.blades[cleanIdx] || {};
    const fallbackCode = (cleanSide === 1 ? DEFAULT_P1_CODES : DEFAULT_P2_CODES)[cleanIdx];
    let selCode = curBlade.empty ? fallbackCode : (curBlade.code || fallbackCode);
    const initProd = findBladeByCodeOrName(selCode) || catalog[0];
    let selAssist = isCxBlade(initProd, curBlade) ? (curBlade.assistBlade || initProd?.parts?.assistBlade || catalogParts.assistBlades[0] || '') : '';
    let selRatchet = curBlade.ratchet || initProd?.parts?.ratchet || catalogParts.ratchets[0] || '';
    let selBit = curBlade.bit || initProd?.parts?.bit || catalogParts.bits[0] || '';

    const bladeOptsHtml = (code) =>
      catalog.map((item) => {
        const sel = item.code === code ? 'selected' : '';
        return `<option value="${escapeHtml(item.code)}" ${sel}>${escapeHtml(item.code)} · ${escapeHtml(String(item.nameZh || item.nameEn).split(' ')[0])}</option>`;
      }).join('');
    const partOptsHtml = (list, val) => {
      const opts = list.includes(val) || !val ? list : [val, ...list];
      return opts.map((v) => `<option value="${escapeHtml(v)}"${v === val ? ' selected' : ''}>${escapeHtml(v)}</option>`).join('');
    };

    const renderZoomBody = () => {
      const prod = findBladeByCodeOrName(selCode) || catalog[0];
      const imgUrl = resolveImgUrl(prod?.img || '');
      const fullName = prod?.nameZh || prod?.nameEn || selCode;
      const isCx = isCxBlade(prod, { assistBlade: selAssist });
      const activeAssist = isCx ? (selAssist || prod?.parts?.assistBlade || catalogParts.assistBlades[0] || '') : '';
      const combo = formatComboText(activeAssist, selRatchet, selBit);
      const type = guessBladeType(prod, selBit);
      const isActive = cleanIdx === p.activeIdx;
      const assistImg = isCx ? resolvePartThumb('assistBlade', activeAssist) : '';
      const ratchetImg = resolvePartThumb('ratchet', selRatchet);
      const bitImg = resolvePartThumb('bit', selBit);
      const bitShort = String(selBit).trim().split(/\s+/)[0];

      const partTilesHtml = `
        <div class="blade-zoom-parts-strip${isCx ? ' is-cx' : ''}">
          ${isCx ? `
            <div class="blade-zoom-part-tile is-assist">
              <div class="blade-zoom-part-img-box">
                ${assistImg ? `<img src="${escapeHtml(assistImg)}" alt="${escapeHtml(activeAssist)}">` : '<span>⚙</span>'}
              </div>
              <span class="blade-zoom-part-kicker">輔助戰刃</span>
              <span class="blade-zoom-part-val">${escapeHtml(activeAssist || '--')}</span>
            </div>` : ''}
          <div class="blade-zoom-part-tile">
            <div class="blade-zoom-part-img-box">
              ${ratchetImg ? `<img src="${escapeHtml(ratchetImg)}" alt="${escapeHtml(selRatchet)}">` : '<span>◎</span>'}
            </div>
            <span class="blade-zoom-part-kicker">棘輪</span>
            <span class="blade-zoom-part-val">${escapeHtml(selRatchet || '--')}</span>
          </div>
          <div class="blade-zoom-part-tile">
            <div class="blade-zoom-part-img-box">
              ${bitImg ? `<img src="${escapeHtml(bitImg)}" alt="${escapeHtml(bitShort)}">` : '<span>▼</span>'}
            </div>
            <span class="blade-zoom-part-kicker">軸心</span>
            <span class="blade-zoom-part-val">${escapeHtml(bitShort || '--')}</span>
          </div>
        </div>`;

      ui.editor.innerHTML = `
        <div class="blade-zoom-card">
          <div style="width:100%;display:flex;align-items:center;justify-content:space-between;gap:8px">
            <div style="display:flex;align-items:center;gap:8px">
              <span style="font-size:13px;font-weight:900;color:${cleanSide === 1 ? '#7dd3fc' : '#fde047'}">${escapeHtml(p.name)} · #${cleanIdx + 1} BLADE</span>
              ${isCx ? '<span class="cx-series-pill">CX</span>' : ''}
              ${isActive ? '<span class="active-bey-badge">⚡ 出戰中</span>' : ''}
            </div>
            <button type="button" class="stage-ctrl-btn" id="bz-close">✕</button>
          </div>
          <div class="blade-zoom-hero">
            ${imgUrl ? `<img src="${escapeHtml(imgUrl)}" alt="${escapeHtml(fullName)}">` : '<span style="font-size:72px">🌀</span>'}
          </div>
          <div style="text-align:center">
            <div style="font-size:1.35rem;font-weight:900;color:#fff">${escapeHtml(String(fullName).split(' ')[0])}</div>
            <div style="display:flex;align-items:center;justify-content:center;gap:8px;margin-top:4px;flex-wrap:wrap">
              <span class="reveal-code-pill">${escapeHtml(prod?.code || selCode)}</span>
              <span class="combo-parts-pill" style="margin:0;font-size:13px">${escapeHtml(combo)}</span>
              <span class="type-badge ${type.key}">${type.label}</span>
            </div>
          </div>
          ${partTilesHtml}
          <div class="blade-zoom-form">
            <label class="stage-editor-field">
              <span>上蓋（Blade）</span>
              <select id="bz-blade">${bladeOptsHtml(selCode)}</select>
            </label>
            ${isCx ? `
            <label class="stage-editor-field">
              <span>輔助戰刃（Assist Blade · CX 專用）</span>
              <select id="bz-assist">${partOptsHtml(catalogParts.assistBlades, activeAssist)}</select>
            </label>` : ''}
            <div class="blade-zoom-subrow">
              <label class="stage-editor-field">
                <span>棘輪（Ratchet）</span>
                <select id="bz-ratchet">${partOptsHtml(catalogParts.ratchets, selRatchet)}</select>
              </label>
              <label class="stage-editor-field">
                <span>軸心（Bit）</span>
                <select id="bz-bit">${partOptsHtml(catalogParts.bits, selBit)}</select>
              </label>
            </div>
          </div>
          <div style="width:100%;display:flex;justify-content:space-between;gap:10px;margin-top:4px">
            <button type="button" class="stage-ctrl-btn is-accent" id="bz-set-active" style="flex:1;justify-content:center">⚡ 儲存並設為出戰</button>
            <button type="button" class="stage-tab-btn active" id="bz-save" style="flex:1;justify-content:center">✓ 儲存配件</button>
          </div>
        </div>`;

      const commitSlot = (makeActive) => {
        const nextBeys = [0, 1, 2].map((i) => {
          if (i === cleanIdx) {
            return { code: selCode, assistBlade: isCx ? activeAssist : '', ratchet: selRatchet, bit: selBit };
          }
          const b = p.blades[i] || {};
          const fb = (cleanSide === 1 ? DEFAULT_P1_CODES : DEFAULT_P2_CODES)[i];
          const c = b.empty ? fb : (b.code || fb);
          const pr = findBladeByCodeOrName(c);
          return {
            code: c,
            assistBlade: isCxBlade(pr, b) ? (b.assistBlade || pr?.parts?.assistBlade || '') : '',
            ratchet: b.ratchet || pr?.parts?.ratchet || '',
            bit: b.bit || pr?.parts?.bit || '',
          };
        });
        savePlayerDeck(p.name, {
          quote: p.quote,
          avatar: p.avatar || '',
          beys: nextBeys,
          codes: nextBeys.map((x) => x.code),
          manualOverride: true,
        });
        ui.editor.hidden = true;
        if (makeActive) {
          selectActiveBey(cleanSide, cleanIdx, { playSfx: true });
        } else {
          playLockInSfx();
          renderInlineScoreboardDecks();
          renderLiveActiveBeyHuds();
          broadcastActiveBeys();
          if (ui.open) renderStage();
        }
      };

      ui.editor.querySelector('#bz-close')?.addEventListener('click', () => { ui.editor.hidden = true; });
      ui.editor.querySelector('#bz-blade')?.addEventListener('change', (ev) => {
        selCode = ev.target.value;
        const np = findBladeByCodeOrName(selCode);
        selAssist = isCxBlade(np) ? (np?.parts?.assistBlade || catalogParts.assistBlades[0] || '') : '';
        if (np?.parts) {
          if (np.parts.ratchet) selRatchet = np.parts.ratchet;
          if (np.parts.bit) selBit = np.parts.bit;
        }
        renderZoomBody();
      });
      ui.editor.querySelector('#bz-assist')?.addEventListener('change', (ev) => {
        selAssist = ev.target.value;
        renderZoomBody();
      });
      ui.editor.querySelector('#bz-ratchet')?.addEventListener('change', (ev) => {
        selRatchet = ev.target.value;
        renderZoomBody();
      });
      ui.editor.querySelector('#bz-bit')?.addEventListener('change', (ev) => {
        selBit = ev.target.value;
        renderZoomBody();
      });
      ui.editor.querySelector('#bz-set-active')?.addEventListener('click', () => commitSlot(true));
      ui.editor.querySelector('#bz-save')?.addEventListener('click', () => commitSlot(false));
    };

    ui.editor.hidden = false;
    renderZoomBody();
  }

  function openDeckEditor() {
    if (!ui.editor) return;
    clearStepTimer();
    const p1 = getPlayerInfo(1);
    const p2 = getPlayerInfo(2);
    const draftAvatars = { 1: p1.avatar || '', 2: p2.avatar || '' };

    const bladeOptsHtml = (selectedCode) =>
      catalog.map((p) => {
        const sel = p.code === selectedCode ? 'selected' : '';
        return `<option value="${escapeHtml(p.code)}" ${sel}>${escapeHtml(p.code)} · ${escapeHtml(String(p.nameZh || p.nameEn).split(' ')[0])}</option>`;
      }).join('');

    const partOptsHtml = (list, selectedVal) => {
      const opts = list.includes(selectedVal) || !selectedVal ? list : [selectedVal, ...list];
      return opts.map((v) => `<option value="${escapeHtml(v)}"${v === selectedVal ? ' selected' : ''}>${escapeHtml(v)}</option>`).join('');
    };

    const colHtml = (p) => {
      const avInit = escapeHtml((p.name || 'B').slice(0, 1).toUpperCase());
      const avContent = p.avatar ? `<img src="${escapeHtml(p.avatar)}" alt="">` : avInit;
      const slots = [0, 1, 2].map((i) => {
        const b = p.blades[i] || {};
        const fallbackCode = (p.side === 1 ? DEFAULT_P1_CODES : DEFAULT_P2_CODES)[i];
        const code = b.empty ? fallbackCode : (b.code || fallbackCode);
        const prod = findBladeByCodeOrName(code);
        const slotIsCx = isCxBlade(prod, b);
        const curAssist = slotIsCx ? (b.assistBlade || prod?.parts?.assistBlade || catalogParts.assistBlades[0] || '') : '';
        const curRatchet = b.ratchet || prod?.parts?.ratchet || catalogParts.ratchets[0] || '';
        const curBit = b.bit || prod?.parts?.bit || catalogParts.bits[0] || '';
        return `
          <div class="stage-editor-field">
            <span>#${i + 1} 陀螺（上蓋 / ${slotIsCx ? '輔助戰刃 / ' : ''}棘輪 / 軸心）</span>
            <div class="stage-editor-parts-row">
              <select id="stage-edit-b-${p.side}-${i}" data-ed-blade-side="${p.side}" data-ed-blade-idx="${i}">${bladeOptsHtml(code)}</select>
              <select id="stage-edit-a-${p.side}-${i}" style="${slotIsCx ? '' : 'display:none'}" title="CX 輔助戰刃">${partOptsHtml(catalogParts.assistBlades, curAssist || catalogParts.assistBlades[0] || '')}</select>
              <select id="stage-edit-r-${p.side}-${i}">${partOptsHtml(catalogParts.ratchets, curRatchet)}</select>
              <select id="stage-edit-t-${p.side}-${i}">${partOptsHtml(catalogParts.bits, curBit)}</select>
            </div>
          </div>`;
      }).join('');

      return `
        <div class="stage-editor-col">
          <div style="font-size:15px;font-weight:900;color:${p.side === 1 ? '#7dd3fc' : '#fde047'}">PLAYER ${p.side} · ${escapeHtml(p.name)}</div>
          <div class="stage-editor-avatar-row">
            <div class="stage-editor-avatar-preview" id="stage-ed-av-prev-${p.side}">${avContent}</div>
            <div style="display:flex;flex-direction:column;gap:5px;flex:1;min-width:0">
              <div style="display:flex;gap:6px;flex-wrap:wrap">
                <label class="deck-mini-btn" style="cursor:pointer">📷 上傳頭像<input type="file" accept="image/*" id="stage-ed-av-file-${p.side}" hidden></label>
                <button type="button" class="deck-mini-btn" id="stage-ed-av-clear-${p.side}">清除頭像</button>
              </div>
              <input type="text" id="stage-edit-quote-${p.side}" value="${escapeHtml(p.quote)}" maxlength="40" placeholder="登場台詞（例如：全力出擊！）" style="width:100%;box-sizing:border-box;padding:6px 9px;border-radius:9px;border:1px solid rgba(255,255,255,0.2);background:#070b16;color:#f8fafc;font-size:12.5px">
            </div>
          </div>
          ${slots}
        </div>`;
    };

    ui.editor.innerHTML = `
      <div class="stage-editor-card">
        <div style="display:flex;justify-content:space-between;align-items:center">
          <strong style="font-size:17px">⚙ 編輯 3on3 陀螺配件、頭像與登場台詞</strong>
          <button type="button" class="stage-ctrl-btn" id="stage-editor-cancel">✕</button>
        </div>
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

    // Auto-update Assist Blade, Ratchet & Bit when changing Blade
    ui.editor.querySelectorAll('[data-ed-blade-side]').forEach((sel) => {
      sel.addEventListener('change', () => {
        const s = sel.dataset.edBladeSide;
        const idx = sel.dataset.edBladeIdx;
        const prod = findBladeByCodeOrName(sel.value);
        const aEl = ui.editor.querySelector(`#stage-edit-a-${s}-${idx}`);
        const rEl = ui.editor.querySelector(`#stage-edit-r-${s}-${idx}`);
        const tEl = ui.editor.querySelector(`#stage-edit-t-${s}-${idx}`);
        const cx = isCxBlade(prod);
        if (aEl) {
          aEl.style.display = cx ? '' : 'none';
          if (cx && prod?.parts?.assistBlade) aEl.value = prod.parts.assistBlade;
        }
        if (prod?.parts) {
          if (rEl && prod.parts.ratchet) rEl.value = prod.parts.ratchet;
          if (tEl && prod.parts.bit) tEl.value = prod.parts.bit;
        }
      });
    });

    // Avatar upload & clear
    [1, 2].forEach((side) => {
      const fileInput = ui.editor.querySelector(`#stage-ed-av-file-${side}`);
      const prevEl = ui.editor.querySelector(`#stage-ed-av-prev-${side}`);
      const clearBtn = ui.editor.querySelector(`#stage-ed-av-clear-${side}`);
      fileInput?.addEventListener('change', async () => {
        const file = fileInput.files?.[0];
        if (!file) return;
        try {
          const dataUrl = await resizeImageToDataUrl(file, 160);
          draftAvatars[side] = dataUrl;
          if (prevEl) prevEl.innerHTML = `<img src="${escapeHtml(dataUrl)}" alt="">`;
        } catch (err) {
          alert(err?.message || '頭像讀取失敗');
        }
      });
      clearBtn?.addEventListener('click', () => {
        draftAvatars[side] = '';
        const p = side === 1 ? p1 : p2;
        if (prevEl) prevEl.textContent = (p.name || 'B').slice(0, 1).toUpperCase();
      });
    });

    const closeEd = () => { ui.editor.hidden = true; };
    ui.editor.querySelector('#stage-editor-cancel')?.addEventListener('click', closeEd);
    ui.editor.querySelector('#stage-editor-cancel-2')?.addEventListener('click', closeEd);
    ui.editor.querySelector('#stage-editor-save')?.addEventListener('click', () => {
      [p1, p2].forEach((p) => {
        const quote = ui.editor.querySelector(`#stage-edit-quote-${p.side}`)?.value?.trim() || p.quote;
        const beys = [0, 1, 2].map((i) => {
          const code = ui.editor.querySelector(`#stage-edit-b-${p.side}-${i}`)?.value || p.codes[i];
          const prod = findBladeByCodeOrName(code);
          const assistBlade = isCxBlade(prod) ? (ui.editor.querySelector(`#stage-edit-a-${p.side}-${i}`)?.value || prod?.parts?.assistBlade || '') : '';
          return {
            code,
            assistBlade,
            ratchet: ui.editor.querySelector(`#stage-edit-r-${p.side}-${i}`)?.value || '',
            bit: ui.editor.querySelector(`#stage-edit-t-${p.side}-${i}`)?.value || '',
          };
        });
        savePlayerDeck(p.name, {
          quote,
          avatar: draftAvatars[p.side] || '',
          beys,
          codes: beys.map((x) => x.code),
          manualOverride: true,
        });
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
    ui.paradeQueue = [];
    ui.paradeIndex = -1;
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
    const moreMenu = document.getElementById('header-more-menu');
    if (moreMenu && moreMenu.open) {
      if (!e.target.closest('#header-more-menu')) {
        moreMenu.open = false;
      } else if (e.target.closest('.header-more-popover button')) {
        setTimeout(() => { moreMenu.open = false; }, 0);
      }
    }

    // Handle clicks inside the inline Climax Board (#inline-climax-mount) OR inside the stage overlay
    const reorderBtn = e.target.closest('[data-reorder-side]');
    if (reorderBtn) {
      e.stopPropagation();
      reorderPlayerBlade(reorderBtn.dataset.reorderSide, reorderBtn.dataset.reorderIdx, reorderBtn.dataset.reorderDir);
      return;
    }

    if (e.target.closest('[data-toggle-direct-score]')) {
      ui.directScoreOpen = !ui.directScoreOpen;
      renderInlineScoreboardDecks();
      if (ui.open) renderStage();
      return;
    }

    const directScoreBtn = e.target.closest('[data-direct-score]');
    if (directScoreBtn) {
      const [sideStr, finishType] = String(directScoreBtn.dataset.directScore || '').split(':');
      const sideNum = Number(sideStr) === 2 ? 2 : 1;
      const realBtn = document.querySelector(`#view-battle .btn-finish[data-player="${sideNum}"][data-type="${finishType}"]`);
      if (realBtn) realBtn.click();
      const labelMap = { spin: '持久+1', over: '擊飛+2', burst: '爆裂+2', extreme: '極限+3' };
      const prefix = sideNum === 1 ? 'P1' : 'P2';
      ui.roundLog.push({ r: ui.roundLog.length + 1, side: sideNum, label: `${prefix} ${labelMap[finishType] || finishType}` });
      setTimeout(() => { renderInlineScoreboardDecks(); if (ui.open) renderStage(); }, 50);
      return;
    }

    if (e.target.closest('[data-direct-undo]')) {
      document.getElementById('btn-undo-finish')?.click();
      if (ui.roundLog.length) ui.roundLog.pop();
      setTimeout(() => { renderInlineScoreboardDecks(); if (ui.open) renderStage(); }, 50);
      return;
    }

    if (e.target.closest('[data-direct-reset]')) {
      document.getElementById('btn-reset-match')?.click();
      ui.roundLog = [];
      setTimeout(() => { renderInlineScoreboardDecks(); if (ui.open) renderStage(); }, 50);
      return;
    }

    const rosterPlayBtn = e.target.closest('[data-roster-play]');
    if (rosterPlayBtn) {
      const targetName = rosterPlayBtn.dataset.rosterPlay;
      const n1 = document.getElementById('name-p1');
      if (n1 && targetName) {
        n1.value = targetName.slice(0, 16);
        n1.dispatchEvent(new Event('input', { bubbles: true }));
      }
      ui.paradeQueue = [];
      ui.paradeIndex = -1;
      ui.mode = 'entrance';
      ui.activePlayer = 1;
      ui.step = 0;
      renderStage();
      return;
    }

    if (e.target.closest('[data-start-parade]')) {
      const all = collectAllStagePlayers();
      if (!all.length) return;
      ui.paradeQueue = all.map((x) => x.name);
      ui.paradeIndex = 0;
      const n1 = document.getElementById('name-p1');
      if (n1) {
        n1.value = ui.paradeQueue[0].slice(0, 16);
        n1.dispatchEvent(new Event('input', { bubbles: true }));
      }
      ui.mode = 'entrance';
      ui.activePlayer = 1;
      ui.step = 0;
      renderStage();
      return;
    }

    if (e.target.closest('#inline-climax-mount')) {
      const renameEl = e.target.closest('[data-inline-rename]');
      if (renameEl) {
        e.stopPropagation();
        const side = Number(renameEl.dataset.inlineRename) === 2 ? 2 : 1;
        const input = document.getElementById(side === 1 ? 'name-p1' : 'name-p2');
        const cur = (input?.value || `Blader ${side}`).trim();
        const next = window.prompt(`修改 Player ${side} 選手名稱：`, cur);
        if (next !== null && next.trim() && input) {
          input.value = next.trim().slice(0, 16);
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
          renderInlineScoreboardDecks();
          renderLiveActiveBeyHuds();
        }
        return;
      }
      const pick = e.target.closest('[data-pick-active-side]');
      if (pick) {
        ensureCatalog().then(() => openSingleBladeZoomEditor(pick.dataset.pickActiveSide, pick.dataset.pickActiveIdx));
        return;
      }
      const launchEnt = e.target.closest('[data-launch-entrance]');
      if (launchEnt) {
        openStageOverlay('entrance').then(() => {
          ui.activePlayer = Number(launchEnt.dataset.launchEntrance) === 2 ? 2 : 1;
          ui.step = 0;
          renderStage();
        });
        return;
      }
      if (e.target.closest('[data-start-battle-rec]')) {
        launchBattleAndRecord();
        return;
      }
      if (e.target.closest('[data-open-editor]')) {
        ensureDom();
        ensureCatalog().then(() => openDeckEditor());
        return;
      }
    }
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

  document.addEventListener('input', (e) => {
    if (e.target && e.target.id === 'roster-stage-search') {
      ui.rosterSearch = e.target.value || '';
      const grid = ui.overlay?.querySelector('.roster-stage-grid');
      if (grid) {
        const all = collectAllStagePlayers();
        const q = normKey(ui.rosterSearch);
        const list = q ? all.filter((p) => normKey(p.name).includes(q)) : all;
        grid.innerHTML = list.map((p, idx) => {
          const av = p.avatar ? `<img src="${escapeHtml(p.avatar)}" alt="${escapeHtml(p.name)}">` : escapeHtml(p.name.slice(0, 1).toUpperCase());
          const num = String(idx + 1).padStart(2, '0');
          return `
            <button type="button" class="roster-player-card" data-roster-play="${escapeHtml(p.name)}">
              <span class="roster-player-num">${num}</span>
              <div class="roster-player-av">${av}</div>
              <div class="roster-player-meta">
                <div class="roster-player-name">${escapeHtml(p.name)}</div>
                <div class="roster-player-tags">${p.hasDeck ? '🌀 3on3 配置' : '⚔ 參賽選手'}</div>
              </div>
            </button>`;
        }).join('') || '<div style="color:#94a3b8;padding:24px">找不到相符的選手</div>';
      }
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      const moreMenu = document.getElementById('header-more-menu');
      if (moreMenu && moreMenu.open) {
        moreMenu.open = false;
        return;
      }
    }
    if ((e.key === 'h' || e.key === 'H') && !ui.open && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '')) {
      const collapsed = document.body.classList.toggle('header-collapsed');
      const expBtn = document.getElementById('btn-expand-header');
      if (expBtn) expBtn.hidden = !collapsed && !document.body.classList.contains('tv-display-mode');
      return;
    }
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
    applyStageTheme(localStorage.getItem(THEME_STORAGE_KEY) || 'flame');
    renderInlineScoreboardDecks();
    renderLiveActiveBeyHuds();

    // #3 All-Player Roster Stage Wall
    document.getElementById('btn-open-roster-stage')?.addEventListener('click', () => {
      openStageOverlay('roster');
    });

    // #2 Header Collapse, TV Pure Display Mode & Theme Switcher
    const expBtn = document.getElementById('btn-expand-header');
    document.getElementById('btn-collapse-header')?.addEventListener('click', () => {
      document.body.classList.add('header-collapsed');
      if (expBtn) expBtn.hidden = false;
    });
    expBtn?.addEventListener('click', () => {
      document.body.classList.remove('header-collapsed', 'tv-display-mode');
      expBtn.hidden = true;
    });
    document.getElementById('stage-theme-select')?.addEventListener('change', (ev) => {
      applyStageTheme(ev.target.value);
    });
    document.getElementById('btn-tv-display-mode')?.addEventListener('click', () => {
      const on = document.body.classList.toggle('tv-display-mode');
      if (expBtn) expBtn.hidden = !on && !document.body.classList.contains('header-collapsed');
    });

    // #6 Custom Organizer Logo Upload & Clear
    const orgLogoInput = document.getElementById('org-logo-file-input');
    document.getElementById('btn-upload-org-logo')?.addEventListener('click', () => orgLogoInput?.click());
    orgLogoInput?.addEventListener('change', async () => {
      const file = orgLogoInput.files?.[0];
      if (!file) return;
      try {
        const dataUrl = await resizeImageToDataUrl(file, 160);
        try { localStorage.setItem(ORG_LOGO_STORAGE_KEY, dataUrl); } catch (_) {}
        renderInlineScoreboardDecks();
        if (ui.open) renderStage();
      } catch (err) {
        alert(err?.message || '主辦標誌讀取失敗');
      }
      orgLogoInput.value = '';
    });
    document.getElementById('btn-clear-org-logo')?.addEventListener('click', () => {
      try { localStorage.removeItem(ORG_LOGO_STORAGE_KEY); } catch (_) {}
      renderInlineScoreboardDecks();
      if (ui.open) renderStage();
    });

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
    // Live-sync center 0:0 score and programmatic match name loads (skip when hidden or in launch-live)
    let lastSig = '';
    setInterval(() => {
      if (document.hidden) return;
      const inLive = document.body.classList.contains('launch-live');
      const s1 = document.getElementById('score-p1')?.textContent || '0';
      const s2 = document.getElementById('score-p2')?.textContent || '0';
      const n1 = document.getElementById('name-p1')?.value || '';
      const n2 = document.getElementById('name-p2')?.value || '';
      if (!inLive) {
        const cs1 = document.getElementById('climax-score-p1');
        const cs2 = document.getElementById('climax-score-p2');
        if (cs1 && cs1.textContent !== s1) cs1.textContent = s1;
        if (cs2 && cs2.textContent !== s2) cs2.textContent = s2;
      }
      const sig = `${inLive ? '1' : '0'}|${n1}|${n2}|${s1}|${s2}`;
      if (sig !== lastSig) {
        lastSig = sig;
        if (!inLive) renderInlineScoreboardDecks();
        renderLiveActiveBeyHuds();
      }
    }, 1000);
  });

  window.openBeybladeStageEntrance = openStageOverlay;
  window.closeBeybladeStageEntrance = closeStageOverlay;
  window.refreshLiveActiveBeyHuds = renderLiveActiveBeyHuds;
})();
