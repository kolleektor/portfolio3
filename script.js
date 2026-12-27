(() => {
  'use strict';

  /* ========================================================================
     Константы и утилиты
     ======================================================================== */

  const DIFFICULTIES = {
    large: { label: 'Крупные', plural: 'Крупные мишени', short: 'Крупные', size: 84 },
    medium: { label: 'Средние', plural: 'Средние мишени', short: 'Средние', size: 60 },
    small: { label: 'Мелкие', plural: 'Мелкие мишени', short: 'Мелкие', size: 40 },
  };

  const DURATIONS = [15, 30, 60];
  const DEFAULT_SETTINGS = { difficulty: 'medium', duration: 30, sound: true };
  const STORAGE_KEYS = {
    settings: 'aimTrainer.settings.v1',
    records: 'aimTrainer.records.v1',
  };

  const EDGE_PADDING = 14;
  const HIT_TOLERANCE = 1.5;
  const SECONDS_FORMS = ['секунда', 'секунды', 'секунд'];
  const HITS_FORMS = ['попадание', 'попадания', 'попаданий'];

  function $(id) {
    return document.getElementById(id);
  }

  function pluralize(count, forms) {
    const mod10 = Math.abs(count) % 10;
    const mod100 = Math.abs(count) % 100;
    if (mod10 === 1 && mod100 !== 11) return forms[0];
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return forms[1];
    return forms[2];
  }

  function clamp(value, min, max) {
    return Math.min(Math.max(value, min), max);
  }

  function prefersReducedMotion() {
    return Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  /* ========================================================================
     DOM
     ======================================================================== */

  const el = {
    soundToggle: $('soundToggle'),
    soundLabel: $('soundLabel'),

    statTime: $('statTime'),
    statHits: $('statHits'),
    statAccuracy: $('statAccuracy'),
    statAccuracyUnit: $('statAccuracyUnit'),
    statReaction: $('statReaction'),
    statReactionUnit: $('statReactionUnit'),
    timeBar: $('timeBar'),

    modeSize: $('modeSize'),
    modeTime: $('modeTime'),
    stageStatus: $('stageStatus'),
    stageStatusText: $('stageStatusText'),

    arena: $('arena'),
    targetLayer: $('targetLayer'),
    fxLayer: $('fxLayer'),

    startScreen: $('startScreen'),
    resultScreen: $('resultScreen'),

    difficultyButtons: Array.from(document.querySelectorAll('[data-difficulty]')),
    durationButtons: Array.from(document.querySelectorAll('[data-duration]')),
    difficultySummary: $('difficultySummary'),
    durationSummary: $('durationSummary'),

    startBtn: $('startBtn'),

    recordPreview: document.querySelector('.record-preview'),
    recordPreviewMode: $('recordPreviewMode'),
    recordPreviewScore: $('recordPreviewScore'),
    recordPreviewUnit: $('recordPreviewUnit'),

    resultTitle: $('resultTitle'),
    newRecordBadge: $('newRecordBadge'),
    resultHits: $('resultHits'),
    resultHitsLabel: $('resultHitsLabel'),
    accuracyRing: $('accuracyRing'),
    resultAccuracy: $('resultAccuracy'),
    resultMisses: $('resultMisses'),
    resultReaction: $('resultReaction'),
    resultClicks: $('resultClicks'),
    bestCard: $('bestCard'),
    resultBestLabel: $('resultBestLabel'),
    resultBestMode: $('resultBestMode'),
    resultBestHits: $('resultBestHits'),
    resultBestHitsLabel: $('resultBestHitsLabel'),
    resultBestDetail: $('resultBestDetail'),
    replayBtn: $('replayBtn'),
    settingsBtn: $('settingsBtn'),
  };

  const statTimeCard = el.statTime.closest('.stat');
  const statValueNodes = {
    hits: el.statHits,
    accuracy: el.statAccuracy,
    reaction: el.statReaction,
  };

  /* ========================================================================
     Безопасное хранилище (localStorage может быть недоступен)
     ======================================================================== */

  function readStorage(key) {
    try {
      const raw = window.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (error) {
      return null;
    }
  }

  function writeStorage(key, value) {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (error) {
      return false;
    }
  }

  function loadSettings() {
    const settings = { ...DEFAULT_SETTINGS };
    const saved = readStorage(STORAGE_KEYS.settings);
    if (!saved || typeof saved !== 'object') return settings;

    if (typeof saved.difficulty === 'string' && Object.prototype.hasOwnProperty.call(DIFFICULTIES, saved.difficulty)) {
      settings.difficulty = saved.difficulty;
    }
    if (DURATIONS.includes(Number(saved.duration))) {
      settings.duration = Number(saved.duration);
    }
    if (typeof saved.sound === 'boolean') {
      settings.sound = saved.sound;
    }
    return settings;
  }

  function loadRecords() {
    const raw = readStorage(STORAGE_KEYS.records);
    const clean = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return clean;

    Object.keys(raw).forEach((key) => {
      const item = raw[key];
      if (!item || typeof item !== 'object') return;

      const hits = Number(item.hits);
      const accuracy = Number(item.accuracy);
      const avgReaction = item.avgReaction === null ? null : Number(item.avgReaction);

      if (!Number.isFinite(hits) || hits < 0) return;
      if (!Number.isFinite(accuracy)) return;
      if (avgReaction !== null && (!Number.isFinite(avgReaction) || avgReaction < 0)) return;

      clean[key] = {
        hits: Math.floor(hits),
        accuracy: clamp(Math.round(accuracy), 0, 100),
        avgReaction: avgReaction === null ? null : Math.round(avgReaction),
        date: Number.isFinite(Number(item.date)) ? Number(item.date) : Date.now(),
      };
    });

    return clean;
  }

  /* ========================================================================
     Состояние
     ======================================================================== */

  const state = {
    phase: 'idle', // idle | playing | finished
    settings: loadSettings(),
    records: loadRecords(),

    hits: 0,
    misses: 0,
    clicks: 0,
    totalReaction: 0,

    currentTarget: null,
    lastPointer: null,

    roundDurationMs: 0,
    roundStartedAt: 0,
    roundEndsAt: 0,
    rafId: 0,
    lastTimeTenths: null,
  };

  /* ========================================================================
     Звук на Web Audio API — без внешних файлов
     ======================================================================== */

  const sound = (() => {
    const MASTER_LEVEL = 0.55;
    let ctx = null;
    let master = null;
    let noiseBuffer = null;
    let enabled = state.settings.sound;

    function getContext() {
      if (!enabled) return null;
      const AudioCtor = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtor) return null;

      if (!ctx) {
        try {
          ctx = new AudioCtor();
          master = ctx.createGain();
          master.gain.value = MASTER_LEVEL;
          master.connect(ctx.destination);
        } catch (error) {
          ctx = null;
          master = null;
          return null;
        }
      }

      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
      return ctx;
    }

    function tone(frequency, options = {}) {
      const c = getContext();
      if (!c) return;

      const {
        endFrequency = null,
        duration = 0.1,
        type = 'sine',
        gain = 0.15,
        delay = 0,
        attack = 0.004,
      } = options;

      const start = c.currentTime + delay + 0.001;
      const osc = c.createOscillator();
      const env = c.createGain();

      osc.type = type;
      osc.frequency.setValueAtTime(Math.max(20, frequency), start);
      if (endFrequency) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFrequency), start + duration);
      }

      env.gain.setValueAtTime(0.0001, start);
      env.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), start + attack);
      env.gain.exponentialRampToValueAtTime(0.0001, start + duration);

      osc.connect(env);
      env.connect(master);
      osc.start(start);
      osc.stop(start + duration + 0.04);
      osc.onended = () => {
        try {
          osc.disconnect();
          env.disconnect();
        } catch (error) {
          /* уже отключено */
        }
      };
    }

    function noise(options = {}) {
      const c = getContext();
      if (!c) return;

      const {
        duration = 0.05,
        gain = 0.06,
        frequency = 2800,
        q = 0.9,
        delay = 0,
        type = 'bandpass',
      } = options;

      if (!noiseBuffer) {
        const length = Math.floor(c.sampleRate * 0.5);
        noiseBuffer = c.createBuffer(1, length, c.sampleRate);
        const data = noiseBuffer.getChannelData(0);
        for (let i = 0; i < length; i += 1) {
          data[i] = Math.random() * 2 - 1;
        }
      }

      const start = c.currentTime + delay + 0.001;
      const source = c.createBufferSource();
      const filter = c.createBiquadFilter();
      const env = c.createGain();

      source.buffer = noiseBuffer;
      filter.type = type;
      filter.frequency.setValueAtTime(frequency, start);
      filter.Q.value = q;

      env.gain.setValueAtTime(0.0001, start);
      env.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), start + 0.004);
      env.gain.exponentialRampToValueAtTime(0.0001, start + duration);

      source.connect(filter);
      filter.connect(env);
      env.connect(master);
      source.start(start);
      source.stop(start + duration + 0.03);
      source.onended = () => {
        try {
          source.disconnect();
          filter.disconnect();
          env.disconnect();
        } catch (error) {
          /* уже отключено */
        }
      };
    }

    return {
      setEnabled(value) {
        enabled = Boolean(value);
        if (master) master.gain.value = enabled ? MASTER_LEVEL : 0;
      },

      start() {
        tone(520, { duration: 0.09, gain: 0.1, type: 'sine' });
        tone(780, { duration: 0.15, gain: 0.11, type: 'sine', delay: 0.085 });
      },

      hit() {
        tone(760, { endFrequency: 1240, duration: 0.085, gain: 0.2, type: 'sine' });
        tone(1520, { endFrequency: 1880, duration: 0.055, gain: 0.06, type: 'triangle', delay: 0.006 });
        noise({ duration: 0.032, gain: 0.045, frequency: 3600, q: 0.7 });
      },

      miss() {
        tone(150, { endFrequency: 82, duration: 0.13, gain: 0.12, type: 'triangle' });
        noise({ duration: 0.045, gain: 0.035, frequency: 260, q: 0.8, type: 'lowpass' });
      },

      finish() {
        const notes = [523.25, 659.25, 783.99, 1046.5];
        notes.forEach((frequency, index) => {
          tone(frequency, {
            duration: index === notes.length - 1 ? 0.28 : 0.16,
            gain: index === notes.length - 1 ? 0.1 : 0.09,
            type: 'triangle',
            delay: index * 0.085,
          });
        });
      },

      toggleOn() {
        tone(700, { endFrequency: 1020, duration: 0.09, gain: 0.09, type: 'sine' });
      },
    };
  })();

  /* ========================================================================
     Интерфейс и настройки
     ======================================================================== */

  function recordKey(difficulty = state.settings.difficulty, duration = state.settings.duration) {
    return `${difficulty}-${duration}`;
  }

  function modeShortLabel(difficulty, duration) {
    return `${DIFFICULTIES[difficulty].short} · ${duration} сек`;
  }

  function durationLabel(duration) {
    return `${duration} ${pluralize(duration, SECONDS_FORMS)}`;
  }

  function persistSettings() {
    writeStorage(STORAGE_KEYS.settings, {
      difficulty: state.settings.difficulty,
      duration: state.settings.duration,
      sound: state.settings.sound,
    });
  }

  function applySoundUI() {
    el.soundToggle.setAttribute('aria-pressed', String(state.settings.sound));
    el.soundToggle.setAttribute('aria-label', 'Звук');
    el.soundToggle.title = state.settings.sound ? 'Звук включён' : 'Звук выключен';
  }

  function setStatus(phase, text) {
    el.stageStatus.dataset.state = phase;
    el.stageStatusText.textContent = text;
  }

  function updateModeLabels() {
    const difficulty = DIFFICULTIES[state.settings.difficulty];
    el.modeSize.textContent = difficulty.plural;
    el.modeTime.textContent = durationLabel(state.settings.duration);
  }

  function updateRecordPreview() {
    const record = state.records[recordKey()];
    el.recordPreviewMode.textContent = modeShortLabel(state.settings.difficulty, state.settings.duration);

    if (record) {
      el.recordPreviewScore.textContent = String(record.hits);
      el.recordPreviewUnit.textContent = pluralize(record.hits, HITS_FORMS);
      el.recordPreviewUnit.hidden = false;
      el.recordPreview.classList.remove('is-empty');
    } else {
      el.recordPreviewScore.textContent = '—';
      el.recordPreviewUnit.hidden = true;
      el.recordPreview.classList.add('is-empty');
    }
  }

  function updateSettingsUI() {
    const difficulty = DIFFICULTIES[state.settings.difficulty];

    el.difficultyButtons.forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.difficulty === state.settings.difficulty));
    });

    el.durationButtons.forEach((button) => {
      button.setAttribute('aria-pressed', String(Number(button.dataset.duration) === state.settings.duration));
    });

    el.difficultySummary.textContent = difficulty.label;
    el.durationSummary.textContent = durationLabel(state.settings.duration);

    updateModeLabels();
    updateRecordPreview();
  }

  function updateIdleStats() {
    el.statTime.textContent = `${state.settings.duration}.0`;
    el.timeBar.style.width = '100%';
    statTimeCard.classList.remove('is-low');

    el.statHits.textContent = '00';
    el.statAccuracy.textContent = '—';
    el.statAccuracyUnit.hidden = true;
    el.statAccuracy.classList.add('is-empty');
    el.statReaction.textContent = '—';
    el.statReactionUnit.hidden = true;
    el.statReaction.classList.add('is-empty');
  }

  function updateTimerUI(remainingMs) {
    const safeRemaining = Math.max(0, remainingMs);
    const tenths = Math.max(0, Math.ceil(safeRemaining / 100));
    const display = (tenths / 10).toFixed(1);

    if (tenths !== state.lastTimeTenths) {
      state.lastTimeTenths = tenths;
      el.statTime.textContent = display;
    }

    if (state.roundDurationMs > 0) {
      const ratio = clamp(safeRemaining / state.roundDurationMs, 0, 1);
      el.timeBar.style.width = `${(ratio * 100).toFixed(2)}%`;
    }

    statTimeCard.classList.toggle('is-low', state.phase === 'playing' && safeRemaining > 0 && safeRemaining <= 5000);
  }

  function bumpStat(node) {
    if (!node) return;
    node.classList.remove('is-bumped');
    // Принудительный reflow перезапускает CSS-анимацию.
    void node.offsetWidth;
    node.classList.add('is-bumped');
  }

  function updateLiveStats(bumpKeys = []) {
    el.statHits.textContent = String(state.hits).padStart(2, '0');

    const hasClicks = state.clicks > 0;
    const accuracy = hasClicks ? Math.round((state.hits / state.clicks) * 100) : null;
    el.statAccuracy.textContent = accuracy === null ? '—' : String(accuracy);
    el.statAccuracyUnit.hidden = accuracy === null;
    el.statAccuracy.classList.toggle('is-empty', accuracy === null);

    const hasHits = state.hits > 0;
    const averageReaction = hasHits ? Math.round(state.totalReaction / state.hits) : null;
    el.statReaction.textContent = averageReaction === null ? '—' : String(averageReaction);
    el.statReactionUnit.hidden = averageReaction === null;
    el.statReaction.classList.toggle('is-empty', averageReaction === null);

    bumpKeys.forEach((key) => bumpStat(statValueNodes[key]));
  }

  /* ========================================================================
     Рекорды
     ======================================================================== */

  function isBetterResult(candidate, current) {
    if (!current) return true;
    if (candidate.hits !== current.hits) return candidate.hits > current.hits;
    if (candidate.accuracy !== current.accuracy) return candidate.accuracy > current.accuracy;

    const candidateReaction = candidate.avgReaction === null ? Infinity : candidate.avgReaction;
    const currentReaction = current.avgReaction === null ? Infinity : current.avgReaction;
    if (candidateReaction !== currentReaction) return candidateReaction < currentReaction;
    return false;
  }

  function saveResultToRecords(result) {
    const key = recordKey();
    const previous = state.records[key] || null;
    const better = isBetterResult(result, previous);

    let best = previous;
    if (better) {
      best = {
        hits: result.hits,
        accuracy: result.accuracy,
        avgReaction: result.avgReaction,
        date: Date.now(),
      };
      state.records[key] = best;
      writeStorage(STORAGE_KEYS.records, state.records);
    }

    // На самой первой попытке не хвалим за «рекорд» с нулём попаданий.
    const isNewRecord = better && (previous ? true : result.hits > 0);
    return { best, isNewRecord };
  }

  /* ========================================================================
     Мишени и визуальные эффекты
     ======================================================================== */

  function addFx(node, lifetime) {
    el.fxLayer.appendChild(node);
    window.setTimeout(() => node.remove(), lifetime);
  }

  function clearFx() {
    el.fxLayer.replaceChildren();
  }

  function spawnHitFx(x, y, diameter) {
    const ring = document.createElement('span');
    ring.className = 'fx fx--ring';
    ring.style.setProperty('--x', `${x}px`);
    ring.style.setProperty('--y', `${y}px`);
    ring.style.setProperty('--size', `${diameter + 16}px`);
    addFx(ring, 520);

    const radius = diameter / 2;
    const sparkCount = 9;
    const palette = ['#c8ff3d', '#e2ff8c', '#c8ff3d', '#5fe9dd'];

    for (let i = 0; i < sparkCount; i += 1) {
      const spark = document.createElement('span');
      const angle = (Math.PI * 2 * i) / sparkCount + (Math.random() - 0.5) * 0.55;
      const distance = radius * 0.65 + 18 + Math.random() * 22;
      const size = 2.5 + Math.random() * 3.5;

      spark.className = 'fx fx--spark';
      spark.style.setProperty('--x', `${x}px`);
      spark.style.setProperty('--y', `${y}px`);
      spark.style.setProperty('--s', `${size.toFixed(1)}px`);
      spark.style.setProperty('--dx', `${(Math.cos(angle) * distance).toFixed(1)}px`);
      spark.style.setProperty('--dy', `${(Math.sin(angle) * distance).toFixed(1)}px`);
      spark.style.setProperty('--c', i === 3 || i === 7 ? palette[3] : palette[i % 3]);
      addFx(spark, 580);
    }

    const pop = document.createElement('span');
    pop.className = 'fx fx--pop';
    pop.textContent = '+1';
    pop.style.setProperty('--x', `${x}px`);
    pop.style.setProperty('--y', `${y - 4}px`);
    addFx(pop, 700);
  }

  function spawnMissFx(x, y) {
    const ring = document.createElement('span');
    ring.className = 'fx fx--ring fx--miss';
    ring.style.setProperty('--x', `${x}px`);
    ring.style.setProperty('--y', `${y}px`);
    ring.style.setProperty('--size', '46px');
    addFx(ring, 540);

    const mark = document.createElement('span');
    mark.className = 'fx fx--miss-mark';
    mark.style.setProperty('--x', `${x}px`);
    mark.style.setProperty('--y', `${y}px`);
    addFx(mark, 540);
  }

  function positionTarget(target) {
    target.el.style.left = `${target.x - target.radius}px`;
    target.el.style.top = `${target.y - target.radius}px`;
  }

  function pickTargetCenter(radius, previous, avoid) {
    const width = el.arena.clientWidth;
    const height = el.arena.clientHeight;
    const minX = radius + EDGE_PADDING;
    const maxX = width - radius - EDGE_PADDING;
    const minY = radius + EDGE_PADDING;
    const maxY = height - radius - EDGE_PADDING;
    const spanX = Math.max(0, maxX - minX);
    const spanY = Math.max(0, maxY - minY);

    const randomPoint = () => ({
      x: spanX > 0 ? minX + Math.random() * spanX : width / 2,
      y: spanY > 0 ? minY + Math.random() * spanY : height / 2,
    });

    if (spanX === 0 || spanY === 0) return randomPoint();

    const pointerMargins = [30, 18, 8];
    const moveDistances = [radius * 2 + 16, radius * 2 + 4, radius * 1.25];
    let fallback = randomPoint();

    for (let pass = 0; pass < 3; pass += 1) {
      for (let attempt = 0; attempt < 28; attempt += 1) {
        const point = randomPoint();
        fallback = point;

        if (avoid) {
          const pointerDistance = Math.hypot(point.x - avoid.x, point.y - avoid.y);
          if (pointerDistance < radius + pointerMargins[pass]) continue;
        }

        if (previous) {
          const previousDistance = Math.hypot(point.x - previous.x, point.y - previous.y);
          if (previousDistance < moveDistances[pass]) continue;
        }

        return point;
      }
    }

    return fallback;
  }

  function spawnTarget(avoid = null, previous = null) {
    const difficulty = DIFFICULTIES[state.settings.difficulty];
    const size = difficulty.size;
    const radius = size / 2;

    if (el.arena.clientWidth <= 0 || el.arena.clientHeight <= 0) return;

    const center = pickTargetCenter(radius, previous, avoid);
    const targetEl = document.createElement('div');
    targetEl.className = 'target';
    targetEl.style.setProperty('--target-size', `${size}px`);

    const halo = document.createElement('span');
    halo.className = 'target__halo';
    targetEl.appendChild(halo);

    const target = {
      x: center.x,
      y: center.y,
      radius,
      size,
      spawnAt: 0,
      el: targetEl,
    };

    positionTarget(target);
    el.targetLayer.replaceChildren(targetEl);
    target.spawnAt = performance.now();
    state.currentTarget = target;
  }

  function repositionCurrentTarget() {
    const target = state.currentTarget;
    if (!target) return;

    const width = el.arena.clientWidth;
    const height = el.arena.clientHeight;
    if (width <= 0 || height <= 0) return;

    const minX = target.radius + EDGE_PADDING;
    const maxX = width - target.radius - EDGE_PADDING;
    const minY = target.radius + EDGE_PADDING;
    const maxY = height - target.radius - EDGE_PADDING;

    target.x = maxX >= minX ? clamp(target.x, minX, maxX) : width / 2;
    target.y = maxY >= minY ? clamp(target.y, minY, maxY) : height / 2;
    positionTarget(target);
  }

  /* ========================================================================
     Логика раунда
     ======================================================================== */

  function keepInView(element) {
    const rect = element.getBoundingClientRect();
    const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
    if (rect.height <= 0) return;

    if (rect.top < 0 || rect.bottom > viewportHeight) {
      element.scrollIntoView({
        block: rect.height >= viewportHeight ? 'start' : 'center',
        inline: 'nearest',
        behavior: 'auto',
      });
    }
  }

  function resetRoundState() {
    cancelAnimationFrame(state.rafId);
    state.rafId = 0;
    state.hits = 0;
    state.misses = 0;
    state.clicks = 0;
    state.totalReaction = 0;
    state.currentTarget = null;
    state.lastPointer = null;
    state.lastTimeTenths = null;
  }

  function startRound() {
    if (state.phase === 'playing') return;

    resetRoundState();
    clearFx();
    el.targetLayer.replaceChildren();

    state.roundDurationMs = state.settings.duration * 1000;
    const now = performance.now();
    state.roundStartedAt = now;
    state.roundEndsAt = now + state.roundDurationMs;

    el.startScreen.hidden = true;
    el.resultScreen.hidden = true;
    el.arena.dataset.state = 'playing';
    state.phase = 'playing';

    updateModeLabels();
    setStatus('playing', 'Раунд идёт');
    updateTimerUI(state.roundDurationMs);
    updateLiveStats();

    keepInView(el.arena);
    spawnTarget();
    el.arena.focus({ preventScroll: true });

    // Вызов синхронный внутри клика — это разблокирует звук в браузере.
    sound.start();

    state.rafId = requestAnimationFrame(tick);
  }

  function tick() {
    if (state.phase !== 'playing') return;

    const now = performance.now();
    const remaining = state.roundEndsAt - now;

    if (remaining <= 0) {
      finishRound();
      return;
    }

    updateTimerUI(remaining);
    state.rafId = requestAnimationFrame(tick);
  }

  function finishRound() {
    if (state.phase !== 'playing') return;

    state.phase = 'finished';
    cancelAnimationFrame(state.rafId);
    state.rafId = 0;

    if (state.currentTarget) {
      state.currentTarget.el.remove();
      state.currentTarget = null;
    }
    el.targetLayer.replaceChildren();
    clearFx();

    state.lastTimeTenths = 0;
    el.statTime.textContent = '0.0';
    el.timeBar.style.width = '0%';
    statTimeCard.classList.remove('is-low');

    const accuracy = state.clicks > 0 ? Math.round((state.hits / state.clicks) * 100) : 0;
    const avgReaction = state.hits > 0 ? Math.round(state.totalReaction / state.hits) : null;
    const result = {
      hits: state.hits,
      misses: state.misses,
      clicks: state.clicks,
      accuracy,
      avgReaction,
    };

    el.arena.dataset.state = 'finished';
    setStatus('finished', 'Раунд завершён');

    const recordInfo = saveResultToRecords(result);
    showResult(result, recordInfo);
    sound.finish();
  }

  function pickResultTitle(result, isNewRecord) {
    if (result.hits === 0) return 'Разминка окончена';
    if (isNewRecord) return 'Точнее и быстрее!';
    if (result.accuracy >= 90) return 'Снайперская точность';
    if (result.accuracy >= 70) return 'Отличный темп!';
    if (result.accuracy >= 50) return 'Хороший ритм!';
    return 'Есть куда расти';
  }

  function showResult(result, recordInfo) {
    const { best, isNewRecord } = recordInfo;
    const difficulty = state.settings.difficulty;
    const duration = state.settings.duration;
    const reactionText = result.avgReaction === null ? '—' : `${result.avgReaction} мс`;

    el.resultTitle.textContent = pickResultTitle(result, isNewRecord);
    el.newRecordBadge.hidden = !isNewRecord;

    el.resultHits.textContent = String(result.hits);
    el.resultHitsLabel.textContent = pluralize(result.hits, HITS_FORMS);

    el.resultAccuracy.textContent = `${result.accuracy}%`;
    el.accuracyRing.style.setProperty('--accuracy', String(result.accuracy));

    el.resultMisses.textContent = String(result.misses);
    el.resultReaction.textContent = reactionText;
    el.resultClicks.textContent = String(result.clicks);

    el.bestCard.classList.toggle('is-new', isNewRecord);
    el.resultBestLabel.textContent = 'Личный рекорд';
    el.resultBestMode.textContent = modeShortLabel(difficulty, duration);
    el.resultBestHits.textContent = String(best.hits);
    el.resultBestHitsLabel.textContent = pluralize(best.hits, HITS_FORMS);

    const bestReaction = best.avgReaction === null ? '— мс' : `${best.avgReaction} мс`;
    el.resultBestDetail.textContent = `Точность ${best.accuracy}% · ${bestReaction}`;

    el.startScreen.hidden = true;
    el.resultScreen.hidden = false;
    el.resultScreen.scrollTop = 0;

    keepInView(el.resultScreen);

    requestAnimationFrame(() => {
      if (state.phase === 'finished') {
        el.replayBtn.focus({ preventScroll: true });
      }
    });
  }

  function showSetup() {
    if (state.phase === 'playing') return;

    resetRoundState();
    clearFx();
    el.targetLayer.replaceChildren();
    el.startScreen.hidden = false;
    el.resultScreen.hidden = true;
    el.resultScreen.scrollTop = 0;
    el.arena.dataset.state = 'idle';
    state.phase = 'idle';

    setStatus('idle', 'Ожидание старта');
    updateSettingsUI();
    updateIdleStats();
    keepInView(el.arena);

    requestAnimationFrame(() => {
      if (state.phase === 'idle') {
        el.startBtn.focus({ preventScroll: true });
      }
    });
  }

  /* ========================================================================
     Обработка кликов и тапов
     ======================================================================== */

  function handleHit(x, y, now, target) {
    const reaction = Math.max(0, now - target.spawnAt);
    state.hits += 1;
    state.totalReaction += reaction;
    state.currentTarget = null;

    target.el.remove();
    spawnHitFx(x, y, target.size);
    spawnTarget({ x, y }, target);
    sound.hit();
    updateLiveStats(['hits', 'accuracy', 'reaction']);
  }

  function handleMiss(x, y) {
    state.misses += 1;
    spawnMissFx(x, y);
    sound.miss();
    updateLiveStats(['accuracy']);
  }

  function onArenaPointerDown(event) {
    if (state.phase !== 'playing') return;

    // Только основная кнопка мыши / основной палец.
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (event.isPrimary === false) return;

    const rect = el.arena.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;

    if (x < 0 || y < 0 || x > rect.width || y > rect.height) return;

    if (event.cancelable) event.preventDefault();

    const now = performance.now();
    if (now >= state.roundEndsAt) {
      finishRound();
      return;
    }

    state.clicks += 1;
    state.lastPointer = { x, y, time: now };

    const target = state.currentTarget;
    const isHit = Boolean(target) && Math.hypot(x - target.x, y - target.y) <= target.radius + HIT_TOLERANCE;

    if (isHit) {
      handleHit(x, y, now, target);
    } else {
      handleMiss(x, y);
    }
  }

  /* ========================================================================
     Настройки и звук
     ======================================================================== */

  function onDifficultySelect(button) {
    if (state.phase === 'playing') return;
    const value = button.dataset.difficulty;
    if (!Object.prototype.hasOwnProperty.call(DIFFICULTIES, value)) return;
    if (state.settings.difficulty === value) return;

    state.settings.difficulty = value;
    persistSettings();
    updateSettingsUI();
  }

  function onDurationSelect(button) {
    if (state.phase === 'playing') return;
    const value = Number(button.dataset.duration);
    if (!DURATIONS.includes(value)) return;
    if (state.settings.duration === value) return;

    state.settings.duration = value;
    persistSettings();
    updateSettingsUI();

    if (state.phase === 'idle') {
      updateIdleStats();
    }
  }

  function onSoundToggle() {
    state.settings.sound = !state.settings.sound;
    sound.setEnabled(state.settings.sound);
    applySoundUI();
    persistSettings();

    if (state.settings.sound) {
      sound.toggleOn();
    }
  }

  function handleViewportChange() {
    if (state.phase === 'playing') {
      repositionCurrentTarget();
    }
  }

  function handleVisibilityChange() {
    if (!document.hidden && state.phase === 'playing' && performance.now() >= state.roundEndsAt) {
      finishRound();
    }
  }

  function bindEvents() {
    el.startBtn.addEventListener('click', startRound);
    el.replayBtn.addEventListener('click', startRound);
    el.settingsBtn.addEventListener('click', showSetup);
    el.soundToggle.addEventListener('click', onSoundToggle);

    el.difficultyButtons.forEach((button) => {
      button.addEventListener('click', () => onDifficultySelect(button));
    });

    el.durationButtons.forEach((button) => {
      button.addEventListener('click', () => onDurationSelect(button));
    });

    el.arena.addEventListener('pointerdown', onArenaPointerDown);
    el.arena.addEventListener('contextmenu', (event) => {
      if (state.phase === 'playing') event.preventDefault();
    });
    el.arena.addEventListener('dragstart', (event) => event.preventDefault());

    window.addEventListener('resize', handleViewportChange);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    if ('ResizeObserver' in window) {
      const observer = new ResizeObserver(handleViewportChange);
      observer.observe(el.arena);
    }
  }

  /* ========================================================================
     Запуск
     ======================================================================== */

  function init() {
    state.phase = 'idle';
    sound.setEnabled(state.settings.sound);
    applySoundUI();
    updateSettingsUI();
    updateIdleStats();

    el.arena.dataset.state = 'idle';
    el.startScreen.hidden = false;
    el.resultScreen.hidden = true;
    setStatus('idle', 'Ожидание старта');

    bindEvents();
  }

  init();
})();
