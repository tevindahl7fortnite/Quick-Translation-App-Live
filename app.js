import { appVersion } from './assets.js';
import { runEngine, cancelCaption, resetEngine } from './engine.js';
import { isSpeakerEchoBleed } from './echo-guard.js';
import { prepareTextForSpeech } from './natural-voice.js';
import {
  setupOffline,
  ensureActiveVoiceDownloaded,
  ensureVoiceLanguageDownloaded,
  getSelectedVoice,
  hasNaturalVoice,
  isOfflineReady,
  isVoiceProfileCached,
  onOfflineStateChange,
  setSelectedVoice,
} from './offline.js';
import { prepareTranslator, preloadTranslator, splitSentences, translateLive, translateTurn } from './translate-turn.js';
import { createSpeechDetector, frameSeconds } from './speech-detector.js';
import { applyFollowUpCorrection, applySelfCorrection } from './self-repair.js';

const toggle = document.querySelector('#toggle');
const mic = document.querySelector('#mic');
const bootSplash = document.querySelector('#boot-splash');
const brandLogo = document.querySelector('#brand-logo');
const settingsOpenBtn = document.querySelector('#settings-open');
const settingsCloseBtn = document.querySelector('#settings-close');
const settingsBackdrop = document.querySelector('#settings-backdrop');
const status = document.querySelector('#status');
const instruction = document.querySelector('#instruction');
const modePill = document.querySelector('#mode-pill');
const langFlow = document.querySelector('#lang-flow');
const langSegments = document.querySelector('#lang-segments');
const languageSelect = document.querySelector('#spoken-language');
const clearTurnsBtn = document.querySelector('#clear-turns');
const counterToggle = document.querySelector('#counter-toggle');
const splitSettingToggle = document.querySelector('#split-setting-toggle');
const splitStage = document.querySelector('#split-stage');
const splitTop = document.querySelector('#split-top');
const splitTopStatus = document.querySelector('#split-top-status');
const splitTopPrimary = document.querySelector('#split-top-primary');
const splitTopSecondary = document.querySelector('#split-top-secondary');
const splitTopReplay = document.querySelector('#split-top-replay');
const splitTopReplayLabel = document.querySelector('#split-top-replay-label');
const splitBottom = document.querySelector('#split-bottom');
const splitBottomStatus = document.querySelector('#split-bottom-status');
const splitBottomPrimary = document.querySelector('#split-bottom-primary');
const splitBottomSecondary = document.querySelector('#split-bottom-secondary');
const splitBottomReplay = document.querySelector('#split-bottom-replay');
const splitBottomReplayLabel = document.querySelector('#split-bottom-replay-label');
const splitCenterBtn = document.querySelector('#split-center-btn');
const splitCenterLabel = document.querySelector('#split-center-label');
const splitSkipBtn = document.querySelector('#split-skip');
const splitExitBtn = document.querySelector('#split-exit');
const customerCard = document.querySelector('#customer-card');
const customerStatus = document.querySelector('#customer-status');
const customerText = document.querySelector('#customer-text');
const drawerSummary = document.querySelector('#drawer-summary');
const chimeToggle = document.querySelector('#chime-toggle');
const settingsDrawer = document.querySelector('#settings-drawer');
const voiceGrid = document.querySelector('#voice-grid');
const voiceSampleBtn = document.querySelector('#voice-sample');
const voiceSampleLabel = document.querySelector('#voice-sample-label');
const appVersionBadge = document.querySelector('#app-version');
if (appVersionBadge) appVersionBadge.textContent = appVersion;
const review = document.querySelector('#turn-review');
const reviewChoices = document.querySelector('#review-choices');
const retryTurn = document.querySelector('#retry-turn');
const caption = document.querySelector('#live-caption');
const captionSourceLabel = document.querySelector('#caption-source-label');
const captionBadge = document.querySelector('#caption-badge');
const captionText = document.querySelector('#caption-text');
const liveTranslationBlock = document.querySelector('#live-translation-block');
const captionTargetLabel = document.querySelector('#caption-target-label');
const captionTranslation = document.querySelector('#caption-translation');
const transcript = document.querySelector('#transcript');
const turns = document.querySelector('#turns');
const turnTemplate = document.querySelector('#turn-template');
const names = { en: 'English', es: 'Español' };
const locales = { en: 'en-US', es: 'es-MX' };
const FOLLOWUP_WINDOW_MS = 12000;
const REPLY_CONTINUITY_MS = 25000;
const ARENA_SAMPLES = 26 * 16000; // Reusable 26-second 16 kHz contiguous audio arena
const NUMERIC_SENSITIVE = /\d|\b(?:thir|four|fif|six|seven|eigh|nine)teen\b|\b(?:twen|thir|for|fif|six|seven|eigh|nine)ty\b|\b(?:quince|cincuenta|sesenta|setenta)\b/iu;
const NOVELTY_VOICE = /\b(?:albert|bad news|bahh|bells|boing|bubbles|cellos|deranged|good news|hysterical|jester|organ|superstar|trinoids|whisper|wobble|zarvox|eddy|flo|grandma|grandpa|reed|rocko|sandy|shelley)\b/i;
const PREFERRED_VOICE = /\b(?:samantha|ava|allison|nicky|alex|siri|paulina|ang[eé]lica|paloma|ximena|sabina|dalia|juan|carlos|jorge|diego|alonso|marisol|m[oó]nica)\b/i;
const MALE_VOICE_NAME = /\b(?:juan|carlos|jorge|diego|alonso|andres|andr[eé]s|raul|ra[uú]l|alex|daniel|aaron|nathan|tom|fred|ryan|leo|mateo)\b/i;
const FEMALE_VOICE_NAME = /\b(?:paulina|ang[eé]lica|paloma|ximena|sabina|dalia|marisol|m[oó]nica|soledad|lucia|luc[ií]a|samantha|ava|allison|nicky|victoria|karen)\b/i;

let current;
let startingSession = false;
let awaitingMicPermission = false;
let userInteracted = false;
let captionJob;
let sharedWarmPromise;
let backgroundPreloadStarted = false;
let activeReplay;
let idleReplayContext;
let wakeLockSentinel;
const sharedAudioArena = new Float32Array(ARENA_SAMPLES);
let splitModeEnabled = false;
let chimeEnabled = true;
let latestTopEs = ''; // Latest English -> Español translation (shown on Top 180° pane)
let latestBottomEn = ''; // Latest Español -> English translation (shown on Bottom 0° pane)
const bestSystemVoices = new Map();

try {
  splitModeEnabled = localStorage.getItem('easy-translater-split') === 'true';
  const storedChime = localStorage.getItem('easy-translater-chime');
  if (storedChime !== null) chimeEnabled = storedChime !== 'false';
} catch {}

function setSplitMode(enabled) {
  splitModeEnabled = Boolean(enabled);
  try { localStorage.setItem('easy-translater-split', String(splitModeEnabled)); } catch {}
  document.body.dataset.split = String(splitModeEnabled);
  if (splitStage) splitStage.hidden = !splitModeEnabled;
  if (counterToggle) counterToggle.setAttribute('aria-pressed', String(splitModeEnabled));
  if (splitSettingToggle) {
    splitSettingToggle.setAttribute('aria-pressed', String(splitModeEnabled));
    splitSettingToggle.textContent = splitModeEnabled ? 'Split: On' : 'Open split';
  }
}

function setSplitTopPane({ state, statusText, primary, placeholder = false, secondary = '' }) {
  if (!splitTop) return;
  if (state) splitTop.dataset.state = state;
  if (statusText !== undefined && splitTopStatus) splitTopStatus.textContent = statusText;
  if (primary !== undefined && splitTopPrimary) {
    splitTopPrimary.textContent = primary;
    splitTopPrimary.dataset.placeholder = String(Boolean(placeholder));
  }
  if (splitTopSecondary) {
    splitTopSecondary.textContent = secondary;
    splitTopSecondary.hidden = !secondary;
  }
  if (splitTopReplay) splitTopReplay.hidden = !latestTopEs;
}

function setSplitBottomPane({ state, statusText, primary, placeholder = false, secondary = '' }) {
  if (!splitBottom) return;
  if (state) splitBottom.dataset.state = state;
  if (statusText !== undefined && splitBottomStatus) splitBottomStatus.textContent = statusText;
  if (primary !== undefined && splitBottomPrimary) {
    splitBottomPrimary.textContent = primary;
    splitBottomPrimary.dataset.placeholder = String(Boolean(placeholder));
  }
  if (splitBottomSecondary) {
    splitBottomSecondary.textContent = secondary;
    splitBottomSecondary.hidden = !secondary;
  }
  if (splitBottomReplay) splitBottomReplay.hidden = !latestBottomEn;
}

function syncChimeUi() {
  if (!chimeToggle) return;
  chimeToggle.setAttribute('aria-pressed', String(chimeEnabled));
  chimeToggle.textContent = chimeEnabled ? 'Chime: On' : 'Chime: Off';
}

function boingMascot() {
  if (!brandLogo) return;
  brandLogo.classList.remove('boing');
  void brandLogo.offsetWidth;
  brandLogo.classList.add('boing');
}

function setSettingsOpen(open) {
  const show = Boolean(open);
  if (settingsDrawer) settingsDrawer.hidden = !show;
  if (settingsBackdrop) settingsBackdrop.hidden = !show;
}

function finishBootSplash() {
  if (!bootSplash || bootSplash.hidden || bootSplash.dataset.closing === 'true') {
    document.body.removeAttribute('data-booting');
    return;
  }
  bootSplash.dataset.closing = 'true';
  document.body.removeAttribute('data-booting');
  setTimeout(() => { bootSplash.hidden = true; }, 430);
}

function updateCustomerCard(state, label, text, lang = 'es') {
  if (!customerCard) return;
  customerCard.dataset.state = state;
  if (customerStatus && customerStatus.textContent !== label) customerStatus.textContent = label;
  if (customerText) {
    customerText.lang = lang;
    if (customerText.textContent !== text) customerText.textContent = text;
  }
}

async function acquireWakeLock() {
  if (!navigator.wakeLock?.request || wakeLockSentinel) return;
  try {
    wakeLockSentinel = await navigator.wakeLock.request('screen');
    wakeLockSentinel.addEventListener('release', () => { wakeLockSentinel = undefined; });
  } catch {}
}

function releaseWakeLock() {
  if (!wakeLockSentinel) return;
  const lock = wakeLockSentinel;
  wakeLockSentinel = undefined;
  lock.release?.().catch(() => {});
}

function playTurnCue(context, kind) {
  if (!chimeEnabled || !context || context.state !== 'running') return;
  try {
    const now = context.currentTime;
    const gain = context.createGain();
    gain.connect(context.destination);
    if (kind === 'ready') {
      const osc = context.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(523.25, now);
      osc.frequency.setValueAtTime(659.25, now + 0.032);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.045, now + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.068);
      osc.connect(gain);
      osc.start(now);
      osc.stop(now + 0.072);
    } else if (kind === 'captured') {
      const osc = context.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(440, now);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.024, now + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.030);
      osc.connect(gain);
      osc.start(now);
      osc.stop(now + 0.034);
    }
  } catch {}
}

function refreshSystemVoiceCache() {
  bestSystemVoices.clear();
  const list = window.speechSynthesis?.getVoices?.() ?? [];
  if (!list.length) return;
  const activePersona = getSelectedVoice();
  const wantsMale = activePersona === 'mateo' || activePersona === 'leo';

  for (const lang of ['en', 'es']) {
    const localCandidates = list.filter(v =>
      v.localService && v.lang.toLowerCase().split(/[-_]/)[0] === lang,
    );
    const allCandidates = localCandidates.length
      ? localCandidates
      : list.filter(v => v.lang.toLowerCase().split(/[-_]/)[0] === lang);

    const localeScore = tag => {
      const norm = tag.toLowerCase().replace('_', '-');
      if (lang === 'es') {
        if (norm === 'es-mx') return 8;
        if (norm === 'es-us' || norm === 'es-419') return 7;
        if (norm.startsWith('es-ar') || norm.startsWith('es-co') || norm.startsWith('es-cl')) return 4;
        return 1;
      }
      return norm === 'en-us' ? 6 : 2;
    };

    const score = v => (/\b(?:siri|natural|premium|enhanced)\b/i.test(v.name) ? 18 : 0)
      + (PREFERRED_VOICE.test(v.name) ? 6 : 0)
      + localeScore(v.lang)
      + (wantsMale && MALE_VOICE_NAME.test(v.name) ? 5 : 0)
      + (!wantsMale && FEMALE_VOICE_NAME.test(v.name) ? 5 : 0)
      + (v.localService ? 5 : 0)
      + Number(Boolean(v.default))
      - (NOVELTY_VOICE.test(v.name) ? 35 : 0);

    allCandidates.sort((a, b) => score(b) - score(a));
    if (allCandidates[0] && score(allCandidates[0]) > -10) {
      bestSystemVoices.set(lang, allCandidates[0]);
    }
  }
}

function resetAllEngines(error) {
  sharedWarmPromise = undefined;
  resetEngine(error);
}

function ensureWarmSpeech() {
  if (!sharedWarmPromise) {
    sharedWarmPromise = runEngine('warm').catch(error => {
      sharedWarmPromise = undefined;
      throw error;
    });
  }
  return sharedWarmPromise;
}

function warmInstalledVoices() {
  const voiceId = getSelectedVoice();
  if (voiceId === 'system' || awaitingMicPermission) return;
  // Warm at most 1 priority neural voice (Spanish first) so iOS WASM heap stays lean
  const priorityLang = hasNaturalVoice('es', voiceId)
    ? 'es'
    : (hasNaturalVoice('en', voiceId) ? 'en' : undefined);
  if (priorityLang) {
    runEngine('warmVoice', { language: [priorityLang], voiceId }).catch(() => {});
  }
}

function warmModelsWhenCached() {
  if (backgroundPreloadStarted || !isOfflineReady()) return;
  backgroundPreloadStarted = true;
  // Stagger heavy WASM model loads strictly sequentially so transient peak RAM never trips iOS Jetsam
  setTimeout(async () => {
    try {
      if (awaitingMicPermission) return;
      await ensureWarmSpeech();
      if (awaitingMicPermission) return;
      await preloadTranslator();
      if (awaitingMicPermission) return;
      warmInstalledVoices();
    } catch {}
  }, 350);
}

function setDirection(sourceLanguage) {
  if (!langFlow) return;
  const dir = sourceLanguage === 'en' ? 'en-es' : (sourceLanguage === 'es' ? 'es-en' : 'bi');
  if (langFlow.dataset.direction !== dir) langFlow.dataset.direction = dir;
}

function expectedReplyLanguage(session) {
  if (session.sourceLanguage || !session.lastTurn) return undefined;
  if (Date.now() - session.lastTurn.at > REPLY_CONTINUITY_MS) return undefined;
  return session.lastTurn.language === 'en' ? 'es' : 'en';
}

function resetAudioVisual() {
  for (const el of [mic, splitCenterBtn]) {
    if (!el) continue;
    el.style.setProperty('--voice-level', '0');
    el.style.setProperty('--b0', '0.26');
    el.style.setProperty('--b1', '0.34');
    el.style.setProperty('--b2', '0.42');
    el.style.setProperty('--b3', '0.34');
    el.style.setProperty('--b4', '0.26');
  }
}

function pushAudioLevel(session, rawLevel = 0) {
  const prev = session.smoothLevel ?? 0;
  const smooth = rawLevel > prev
    ? prev * 0.45 + rawLevel * 0.55
    : prev * 0.80 + rawLevel * 0.20;
  session.smoothLevel = smooth < 0.004 ? 0 : smooth;
  const ring = session.barHistory ?? (session.barHistory = [0, 0, 0, 0, 0]);
  ring.shift();
  ring.push(session.smoothLevel);
  if (session.rafId) return;
  session.rafId = requestAnimationFrame(() => {
    session.rafId = 0;
    if (current !== session) return;
    const lv = (session.smoothLevel ?? 0).toFixed(3);
    const h = session.barHistory;
    const b0 = (0.22 + h[0] * 0.58).toFixed(3);
    const b1 = (0.26 + h[2] * 0.72).toFixed(3);
    const b2 = (0.30 + h[4] * 0.78).toFixed(3);
    const b3 = (0.26 + h[3] * 0.70).toFixed(3);
    const b4 = (0.22 + h[1] * 0.56).toFixed(3);
    for (const el of [mic, splitCenterBtn]) {
      if (!el) continue;
      el.style.setProperty('--voice-level', lv);
      el.style.setProperty('--b0', b0);
      el.style.setProperty('--b1', b1);
      el.style.setProperty('--b2', b2);
      el.style.setProperty('--b3', b3);
      el.style.setProperty('--b4', b4);
    }
  });
}

function display(phase, title, help) {
  mic.dataset.phase = phase;
  if (splitCenterBtn) {
    splitCenterBtn.dataset.phase = phase;
    splitCenterBtn.dataset.active = String(phase !== 'idle');
    if (splitCenterLabel) {
      splitCenterLabel.textContent = phase === 'idle' ? 'Translate'
        : phase === 'listening' ? 'Listening · Stop'
        : phase === 'recording' ? 'Listening…'
        : phase === 'working' ? 'Translating…'
        : 'Speaking · Stop';
    }
  }
  if (splitSkipBtn) {
    splitSkipBtn.hidden = phase !== 'speaking';
  }
  if (phase !== 'recording' && phase !== 'listening') resetAudioVisual();
  if (status.textContent !== title) status.textContent = title;
  if (instruction.textContent !== help) instruction.textContent = help;
}

function pulseRevised(element) {
  element.classList.remove('revised');
  void element.offsetWidth;
  element.classList.add('revised');
}

function normCompare(text) {
  return (text ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\p{M}¿¡.,!?;:…"'()—–-]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
}

function renderCaptionWords(container, text, stableRef) {
  if (!stableRef) {
    container.textContent = text;
    return;
  }
  const words = text.trim().split(/\s+/u);
  const stableWords = stableRef.trim().split(/\s+/u);
  let common = 0;
  const limit = Math.min(words.length, stableWords.length);
  while (common < limit && normCompare(words[common]) === normCompare(stableWords[common])) {
    common++;
  }
  if (common === 0 || common === words.length) {
    container.textContent = text;
    return;
  }
  const confirmedSpan = document.createElement('span');
  confirmedSpan.className = 'confirmed';
  confirmedSpan.textContent = words.slice(0, common).join(' ') + ' ';
  const tailSpan = document.createElement('span');
  tailSpan.className = 'streaming-tail';
  tailSpan.textContent = words.slice(common).join(' ');
  container.replaceChildren(confirmedSpan, tailSpan);
}

function resetLiveCard() {
  caption.hidden = true;
  caption.dataset.streaming = 'false';
  captionSourceLabel.textContent = 'Words heard';
  captionBadge.hidden = true;
  captionText.removeAttribute('lang');
  captionText.textContent = '';
  liveTranslationBlock.hidden = true;
  captionTargetLabel.textContent = 'Live translation';
  captionTranslation.removeAttribute('lang');
  captionTranslation.textContent = '';
}

function stopActiveReplay() {
  if (!activeReplay) return;
  const prev = activeReplay;
  activeReplay = undefined;
  prev.cancel?.();
}

function close(session, title = 'Tap to translate', help = 'Speak English or Español — switches automatically.') {
  if (current !== session) return;
  current = undefined;
  releaseWakeLock();
  stopActiveReplay();
  clearTimeout(session.timer);
  if (session.rafId) cancelAnimationFrame(session.rafId);
  session.queuedLiveTranslate = undefined;
  session.abort.abort();
  session.finishReview?.();
  cancelCaption();
  captionJob = undefined;
  if (session.processing) resetAllEngines(new Error('Conversation stopped'));
  session.stream?.getTracks().forEach(track => track.stop());
  session.input?.disconnect();
  session.capture?.disconnect();
  session.detector?.dispose();
  session.context?.close().catch(() => {});
  session.finishSpeech?.(false);
  window.speechSynthesis?.cancel();
  toggle.dataset.active = 'false';
  toggle.textContent = 'Start translating';
  setDirection(languageSelect.value === 'auto' ? undefined : languageSelect.value);
  resetLiveCard();
  updateCustomerCard('idle', 'Español ↔ English', 'Listo', 'es');
  setSplitTopPane({
    state: 'idle',
    statusText: 'Listo',
    primary: latestTopEs || 'Traducción en español aquí',
    placeholder: !latestTopEs,
    secondary: '',
  });
  setSplitBottomPane({
    state: 'idle',
    statusText: 'Ready',
    primary: latestBottomEn || 'English translation here',
    placeholder: !latestBottomEn,
    secondary: '',
  });
  display('idle', title, help);
}

function listen(session, { playReadyChime = false } = {}) {
  if (current !== session || activeReplay) return;
  clearTimeout(session.timer);
  session.timer = undefined;
  session.queuedLiveTranslate = undefined;
  if (session.context && session.context.state !== 'running') {
    session.context.resume().catch(() => {});
  }
  resetLiveCard();
  if (playReadyChime) {
    playTurnCue(session.context, 'ready');
    session.cooldownUntil = Math.max(session.cooldownUntil ?? 0, Date.now() + 95);
  }
  session.recordingId = (session.recordingId ?? 0) + 1;
  session.frameCount = 0;
  session.lead = [];
  session.speechOnsetAt = 0;
  session.nextCaption = 0.32;
  session.previewLanguage = undefined;
  session.lastPreview = undefined;
  session.lastVoicedFrame = 0;
  session.lastLiveSource = '';
  session.lastLiveLang = undefined;
  session.stableLiveSource = '';
  session.lastLiveTranslation = '';
  session.smoothLevel = 0;
  session.liveTranslateSeq = (session.liveTranslateSeq ?? 0) + 1;
  session.liveTranslating = false;
  session.detector.reset();
  session.quietTime = 0;
  session.voiceTime = 0;
  session.stream.getAudioTracks().forEach(track => {
    if (!track.enabled) track.enabled = true;
  });
  session.listening = true;
  const fixedLang = languageSelect.value === 'auto' ? undefined : languageSelect.value;
  setDirection(fixedLang);

  if (fixedLang === 'es') {
    display('listening', 'Habla ahora · Español', 'Listening for Español · Live translation streams automatically.');
    updateCustomerCard('your-turn', 'Tu turno · Español', 'Habla ahora', 'es');
    setSplitTopPane({
      state: 'your-turn',
      statusText: 'Habla ahora · Español',
      primary: latestTopEs || 'Habla en español ahora',
      placeholder: !latestTopEs,
      secondary: '',
    });
    setSplitBottomPane({
      state: 'ready',
      statusText: 'Waiting for Español…',
      primary: latestBottomEn || 'English translation appears here',
      placeholder: !latestBottomEn,
      secondary: '',
    });
  } else if (fixedLang === 'en') {
    display('listening', 'Speak now · English', 'Listening for English · Live translation streams automatically.');
    updateCustomerCard('waiting', 'English → Español', session.lastTurn?.translated || 'Escuchando en inglés…', 'es');
    setSplitTopPane({
      state: 'ready',
      statusText: 'Esperando inglés…',
      primary: latestTopEs || 'Traducción en español aparecerá aquí',
      placeholder: !latestTopEs,
      secondary: '',
    });
    setSplitBottomPane({
      state: 'your-turn',
      statusText: 'Speak now · English',
      primary: latestBottomEn || 'Speak in English now',
      placeholder: !latestBottomEn,
      secondary: '',
    });
  } else if (session.lastTurn && Date.now() - session.lastTurn.at <= REPLY_CONTINUITY_MS) {
    if (session.lastTurn.language === 'en') {
      // Employee just spoke English -> Spanish played -> cue Customer on Top (180°) while keeping their Spanish message visible!
      display('listening', 'Habla ahora · Speak now', 'Customer can reply in Español (or keep speaking English).');
      updateCustomerCard(
        'your-turn',
        'Tu turno · Habla ahora',
        session.lastTurn.translated || 'Puedes hablar en español',
        'es',
      );
      setSplitTopPane({
        state: 'your-turn',
        statusText: 'Tu turno · Habla ahora',
        primary: latestTopEs || 'Puedes hablar en español',
        placeholder: false,
        secondary: '',
      });
      setSplitBottomPane({
        state: 'ready',
        statusText: 'Listening for reply…',
        primary: latestBottomEn || 'English translation appears here',
        placeholder: !latestBottomEn,
        secondary: `You said: ${session.lastTurn.text}`,
      });
    } else {
      // Customer just spoke Spanish -> English played -> cue Employee on Bottom (0°) while keeping English translation visible!
      display('listening', 'Speak now · Habla ahora', 'Your turn to reply in English (or customer can continue).');
      updateCustomerCard(
        'ready',
        'Escuchando · Listening',
        'Un momento · Replying in English…',
        'es',
      );
      setSplitTopPane({
        state: 'ready',
        statusText: 'Escuchando respuesta…',
        primary: latestTopEs || 'Un momento…',
        placeholder: !latestTopEs,
        secondary: `Dijiste: ${session.lastTurn.text}`,
      });
      setSplitBottomPane({
        state: 'your-turn',
        statusText: 'Your turn · Speak now',
        primary: latestBottomEn || 'You can reply in English',
        placeholder: false,
        secondary: '',
      });
    }
  } else {
    display('listening', 'Speak now · Habla ahora', 'Either person can talk — English & Español switch automatically.');
    updateCustomerCard('ready', 'Español · English', 'Habla ahora · Speak now', 'es');
    setSplitTopPane({
      state: 'ready',
      statusText: 'Habla en español',
      primary: latestTopEs || 'Habla ahora en español',
      placeholder: !latestTopEs,
      secondary: '',
    });
    setSplitBottomPane({
      state: 'ready',
      statusText: 'Speak in English',
      primary: latestBottomEn || 'Speak now in English',
      placeholder: !latestBottomEn,
      secondary: '',
    });
  }
}

function appendArenaFrame(session, frame) {
  const offset = session.frameCount * 320;
  if (offset + 320 > session.audioArena.length) return false;
  session.audioArena.set(frame, offset);
  session.frameCount++;
  return true;
}

function sliceArenaSamples(session, frameLimit = session.frameCount) {
  const count = Math.min(frameLimit, session.frameCount);
  return session.audioArena.slice(0, count * 320);
}

function captureFrame(session, frame) {
  if (current !== session || !session.listening) return;
  if (session.cooldownUntil && Date.now() < session.cooldownUntil) return;
  const { voiced, rms, level = 0 } = session.detector.inspect(frame);
  pushAudioLevel(session, voiced ? Math.max(0.18, level) : level * 0.45);

  if (!session.frameCount) {
    session.lead.push({ frame, voiced, rms });
    if (session.lead.length > 28) session.lead.shift();
    if (!voiced) return;
    const recentWindow = session.lead.slice(-14);
    const speechFrames = session.lead.slice(-12).filter(block => block.voiced);
    if (speechFrames.length < 5) return;
    // Reject steady fan/hum drones and brief room clicks by checking loudness modulation across onset.
    const levels = recentWindow.map(block => block.rms);
    if (Math.max(...levels) < Math.max(0.0001, Math.min(...levels)) * 1.30) return;

    session.frameCount = 0;
    for (const block of session.lead) appendArenaFrame(session, block.frame);
    session.lead = [];
    session.speechOnsetAt = Date.now() - speechFrames.length * 20;
    session.sourceLanguage = languageSelect.value === 'auto' ? undefined : languageSelect.value;
    session.voiceTime = speechFrames.length * frameSeconds;
    session.lastVoicedFrame = session.frameCount;
    caption.dataset.streaming = 'true';
    captionSourceLabel.textContent = session.sourceLanguage ? names[session.sourceLanguage] + ' · Live' : 'Listening · Live';
    captionBadge.hidden = true;
    captionText.removeAttribute('lang');
    captionText.textContent = 'Listening…';
    liveTranslationBlock.hidden = true;
    caption.hidden = false;
    display('recording', 'Listening · Escuchando…', 'Pause briefly when finished to speak the translation.');
    updateCustomerCard('ready', 'Escuchando · Listening', '…', 'es');
    return;
  }

  appendArenaFrame(session, frame);
  session.quietTime = voiced ? 0 : session.quietTime + frameSeconds;
  if (voiced) {
    session.voiceTime += frameSeconds;
    session.lastVoicedFrame = session.frameCount;
  }

  const endSilence = session.voiceTime < 0.85 ? 0.46 : 0.54;
  const totalSec = session.frameCount * frameSeconds;
  if (session.quietTime < endSilence && totalSec < 25) {
    if (session.warmReady && !captionJob && totalSec <= 23.5) {
      if (session.quietTime < 0.22 && session.voiceTime >= session.nextCaption) {
        previewCaption(session, { isFinalCandidate: false });
      } else if (
        session.quietTime >= 0.22
        && session.voiceTime >= 0.18
        && (!session.lastPreview
          || session.lastPreview.coveredVoicedFrame < session.lastVoicedFrame
          || !session.lastPreview.isFinalCandidate)
      ) {
        // Speculatively run full-precision recognition during the end-of-speech pause.
        previewCaption(session, { isFinalCandidate: true });
      }
    }
    return;
  }

  if (session.voiceTime < 0.18) {
    listen(session);
    return;
  }

  session.listening = false;
  caption.dataset.streaming = 'false';
  playTurnCue(session.context, 'captured');
  // Keep MediaStreamTrack enabled so iOS Safari's hardware Acoustic Echo Canceller stays converged across playback.
  const keepFrames = Math.min(session.frameCount, session.lastVoicedFrame + 18);
  const finalSamples = sliceArenaSamples(session, keepFrames);
  const lastVoicedFrame = session.lastVoicedFrame;
  const cachedPreview = session.lastPreview;
  const speechOnsetAt = session.speechOnsetAt;
  const activeJob = (captionJob?.session === session && captionJob.recordingId === session.recordingId)
    ? captionJob
    : undefined;
  session.frameCount = 0;
  session.lead = [];
  processTurn(session, finalSamples, { cachedPreview, lastVoicedFrame, activeJob, speechOnsetAt });
}

function resolveWithRepairs(session, rawText, language) {
  const canFollowUp = Boolean(
    session.lastTurn
    && session.lastTurn.language === language
    && Date.now() - session.lastTurn.at <= FOLLOWUP_WINDOW_MS,
  );
  if (canFollowUp) {
    const followUp = applyFollowUpCorrection(session.lastTurn.text, rawText, language);
    if (followUp) {
      return { text: followUp.text, corrected: true, isFollowUp: true };
    }
  }
  const repaired = applySelfCorrection(rawText, language);
  return { text: repaired.text, corrected: repaired.corrected, isFollowUp: false };
}

function scheduleLiveTranslation(session, text, language, { isPartial = false } = {}) {
  const target = language === 'en' ? 'es' : 'en';
  const seq = ++session.liveTranslateSeq;
  const request = { text, language, target, seq, isPartial };

  const execute = async req => {
    if (current !== session || req.seq !== session.liveTranslateSeq) return;
    session.liveTranslating = true;
    try {
      const translated = await translateLive(req.text, req.language, req.target, session.abort.signal);
      if (current !== session || req.seq !== session.liveTranslateSeq || !translated) return;

      const prevTrans = session.lastLiveTranslation ?? '';
      const normPrev = normCompare(prevTrans);
      const normNext = normCompare(translated);
      if (req.isPartial && normPrev && normNext.length < normPrev.length && normPrev.startsWith(normNext)) {
        return;
      }

      const changedEarlier = Boolean(
        prevTrans && normPrev.length >= 6
        && !normNext.startsWith(normPrev.slice(0, Math.min(12, normPrev.length - 2))),
      );
      session.lastLiveTranslation = translated;
      captionTargetLabel.textContent = names[req.target] + ' · Live';
      captionTranslation.lang = req.target;
      captionTranslation.textContent = translated;
      liveTranslationBlock.hidden = false;
      if (req.target === 'es') {
        // English -> Español ALWAYS streams onto the Top (180° customer) half
        updateCustomerCard('speaking', 'Traducción en vivo · Español', translated, 'es');
        setSplitTopPane({
          state: 'live',
          statusText: 'Traduciendo · Español',
          primary: translated,
          placeholder: false,
        });
      } else {
        // Español -> English ALWAYS streams onto the Bottom (0° employee) half
        setSplitBottomPane({
          state: 'live',
          statusText: 'Translating · English',
          primary: translated,
          placeholder: false,
        });
      }
      if (changedEarlier) pulseRevised(liveTranslationBlock);
    } finally {
      session.liveTranslating = false;
      const next = session.queuedLiveTranslate;
      if (next && current === session && next.seq === session.liveTranslateSeq) {
        session.queuedLiveTranslate = undefined;
        void execute(next);
      }
    }
  };

  if (!session.liveTranslating) {
    session.queuedLiveTranslate = undefined;
    void execute(request);
  } else {
    session.queuedLiveTranslate = request;
  }
}

function showCaption(session, rawText, language, { isPartial = false } = {}) {
  const { text, corrected } = resolveWithRepairs(session, rawText, language);
  if (!text) return;
  if (isSpeakerEchoBleed({
    text,
    language,
    onsetAt: session.speechOnsetAt || Date.now(),
    lastSpoken: session.lastSpoken,
  })) {
    return;
  }

  const prev = session.lastLiveSource ?? '';
  const normPrev = normCompare(prev);
  const normNext = normCompare(text);

  if (
    isPartial
    && !corrected
    && prev
    && session.lastLiveLang === language
    && normNext.length < normPrev.length
    && normPrev.startsWith(normNext)
  ) {
    return;
  }

  const revisedEarlier = Boolean(
    prev && normPrev.length >= 6
    && !normNext.startsWith(normPrev.slice(0, Math.min(12, normPrev.length - 2))),
  );
  session.lastLiveSource = text;
  session.lastLiveLang = language;
  if (!isPartial) {
    session.stableLiveSource = text;
  }

  captionSourceLabel.textContent = names[language] + ' · Live';
  captionBadge.hidden = !corrected;
  captionText.lang = language;
  renderCaptionWords(captionText, text, session.stableLiveSource);
  caption.hidden = false;
  setDirection(language);
  if (language === 'es') {
    updateCustomerCard('ready', 'Escuchando · Español', text, 'es');
    setSplitTopPane({
      state: 'ready',
      statusText: 'Escuchando · Español',
      secondary: `Escuchando: ${text}`,
    });
  } else {
    setSplitBottomPane({
      state: 'ready',
      statusText: 'Hearing · English',
      secondary: `Hearing: ${text}`,
    });
  }
  if (corrected || revisedEarlier) pulseRevised(captionText);
  scheduleLiveTranslation(session, text, language, { isPartial });
}

function previewCaption(session, { isFinalCandidate = false } = {}) {
  const recordingId = session.recordingId;
  const coveredVoicedFrame = session.lastVoicedFrame;
  const startedVoiceTime = session.voiceTime;
  const sliceEnd = isFinalCandidate
    ? Math.min(session.frameCount, coveredVoicedFrame + 18)
    : session.frameCount;
  const samples = sliceArenaSamples(session, sliceEnd);
  // Never lock live auto-detect previews to an early language guess — Whisper Base
  // has a strong English prior on short clips, so re-evaluating on longer audio lets
  // Spanish speech win cleanly as more syllables arrive.
  const hintLanguage = session.sourceLanguage;
  const expectedLanguage = hintLanguage ? undefined : expectedReplyLanguage(session);
  const usableDraft = session.lastPreview && !session.lastPreview.repeated && session.lastPreview.confidence >= 0.62;
  const draftTokens = usableDraft ? session.lastPreview.tokens : undefined;
  const draftLanguage = usableDraft ? session.lastPreview.language : undefined;

  const job = {
    session,
    recordingId,
    frameCount: sliceEnd,
    sampleCount: samples.length,
    coveredVoicedFrame,
    isFinalCandidate,
    promise: null,
  };

  job.promise = runEngine(
    'preview',
    {
      samples,
      sourceLanguage: hintLanguage,
      expectedLanguage,
      draftTokens,
      draftLanguage,
      isFinalCandidate,
    },
    [samples.buffer],
    partial => {
      if (partial?.text && current === session && session.listening && session.recordingId === recordingId) {
        showCaption(session, partial.text, partial.language, { isPartial: true });
      }
    },
  )
    .then(result => {
      if (result?.text && current === session) {
        const enriched = {
          ...result,
          frameCount: sliceEnd,
          sampleCount: samples.length,
          coveredVoicedFrame,
          isFinalCandidate,
        };
        if (session.listening && session.recordingId === recordingId) {
          session.lastPreview = enriched;
          showCaption(session, result.text, result.language, { isPartial: false });
        }
        return enriched;
      }
      return undefined;
    })
    .catch(error => {
      console.debug('Live caption update failed', error);
      return undefined;
    })
    .finally(() => {
      if (captionJob === job) captionJob = undefined;
      if (current === session && session.listening && session.recordingId === recordingId) {
        const clipSec = sliceEnd * frameSeconds;
        const step = clipSec < 4.5 ? 0.20 : clipSec < 9.5 ? 0.30 : 0.44;
        session.nextCaption = Math.max(session.voiceTime + 0.06, startedVoiceTime + step);
      }
    });

  captionJob = job;
}

function wireReplayButton(item, getText, getTarget) {
  const btn = item.querySelector('[data-replay]');
  const labelSpan = item.querySelector('[data-replay-text]');
  if (!btn) return;
  btn.onclick = () => {
    const text = getText();
    const target = getTarget();
    if (!text || !target) return;
    if (activeReplay?.btn === btn) {
      stopActiveReplay();
      return;
    }
    void replayTurnAudio(btn, labelSpan, text, target);
  };
}

function addToTranscript(text, language, translated, target, corrected = false) {
  const fragment = turnTemplate.content.cloneNode(true);
  const item = fragment.querySelector('.turn');
  item.querySelector('[data-source-label]').textContent = names[language] + ' · Spoken';
  item.querySelector('[data-target-label]').textContent = names[target] + ' · Translation';
  const badge = item.querySelector('[data-turn-badge]');
  badge.hidden = !corrected;
  const sourceText = item.querySelector('[data-source-text]');
  sourceText.lang = language;
  sourceText.textContent = text;
  const targetText = item.querySelector('[data-target-text]');
  targetText.lang = target;
  targetText.textContent = translated;
  wireReplayButton(item, () => targetText.textContent, () => targetText.lang);
  turns.prepend(item);
  transcript.hidden = false;
  resetLiveCard();
  return item;
}

function updateTranscriptTurn(item, text, language, translated, target) {
  item.querySelector('[data-source-label]').textContent = names[language] + ' · Spoken';
  item.querySelector('[data-target-label]').textContent = names[target] + ' · Translation';
  item.querySelector('[data-turn-badge]').hidden = false;
  const sourceText = item.querySelector('[data-source-text]');
  sourceText.lang = language;
  sourceText.textContent = text;
  const targetText = item.querySelector('[data-target-text]');
  targetText.lang = target;
  targetText.textContent = translated;
  pulseRevised(item);
  resetLiveCard();
}

function speakWithSystemVoice(owner, text, voice, fallbackLocale, language) {
  if (!window.speechSynthesis) return Promise.resolve({ played: false, started: false });
  return new Promise(resolve => {
    if (speechSynthesis.speaking || speechSynthesis.pending) {
      speechSynthesis.cancel();
    }
    const spokenText = prepareTextForSpeech(text, language);
    const utterance = new SpeechSynthesisUtterance(spokenText);
    utterance.lang = voice?.lang ?? fallbackLocale;
    if (voice) utterance.voice = voice;
    utterance.rate = language === 'es' ? 0.96 : 0.98;
    let started = false;
    let settled = false;
    let watchdog;
    function finish(played) {
      if (settled) return;
      settled = true;
      clearTimeout(watchdog);
      utterance.onstart = utterance.onboundary = utterance.onend = utterance.onerror = null;
      owner.finishSpeech = undefined;
      if (!played) speechSynthesis.cancel();
      resolve({ played, started });
    }
    const markStarted = () => {
      if (started) return;
      started = true;
      clearTimeout(watchdog);
      watchdog = setTimeout(() => finish(true), Math.max(6000, text.length * 150));
    };
    watchdog = setTimeout(() => finish(started), 3000);
    owner.finishSpeech = finish;
    utterance.onstart = markStarted;
    utterance.onboundary = markStarted;
    utterance.onend = () => finish(true);
    utterance.onerror = () => finish(started);
    try {
      speechSynthesis.speak(utterance);
    } catch {
      finish(false);
    }
  });
}

async function speakNaturalPipelined(owner, isAlive, text, language, voiceId) {
  const rawClauses = text.length > 52 ? splitSentences(text, language) : [text];
  const clauses = rawClauses.filter(c => /[\p{L}\p{N}]/u.test(c));
  if (!clauses.length) return false;
  if (clauses.length === 1) {
    const natural = await runEngine('naturalVoice', { text: clauses[0], language, voiceId });
    return Boolean(natural && isAlive() && !owner.speechSkipped && await playSamples(owner, natural.samples, natural.sampleRate));
  }
  let anyPlayed = false;
  let nextPromise = runEngine('naturalVoice', { text: clauses[0], language, voiceId });
  for (let i = 0; i < clauses.length; i++) {
    const chunk = await nextPromise;
    if (!isAlive() || owner.speechSkipped) return anyPlayed;
    nextPromise = i + 1 < clauses.length
      ? runEngine('naturalVoice', { text: clauses[i + 1], language, voiceId })
      : null;
    nextPromise?.catch(() => {});
    if (!chunk?.samples?.length) continue;
    const ok = await playSamples(owner, chunk.samples, chunk.sampleRate);
    if (ok) anyPlayed = true;
    if (!ok || !isAlive() || owner.speechSkipped) return anyPlayed;
  }
  return anyPlayed;
}

async function speak(owner, text, language, isAlive = () => current === owner) {
  owner.speechSkipped = false;
  const voiceId = getSelectedVoice();
  if (voiceId !== 'system' && hasNaturalVoice(language, voiceId)) {
    try {
      if (await speakNaturalPipelined(owner, isAlive, text, language, voiceId) || owner.speechSkipped) {
        return { played: true, mode: 'natural' };
      }
    } catch (error) {
      console.warn('Natural voice playback failed', error);
      if (owner.speechSkipped) return { played: true, mode: 'natural' };
    }
  }
  if (!isAlive() || owner.speechSkipped) return { played: false, mode: 'none' };

  if (!bestSystemVoices.size) refreshSystemVoiceCache();
  const systemVoice = bestSystemVoices.get(language);
  if (window.speechSynthesis) {
    const sysResult = await speakWithSystemVoice(owner, text, systemVoice, locales[language], language);
    // Never fall through to eSpeak if SpeechSynthesis already started uttering audio!
    if (sysResult.played || sysResult.started) {
      return { played: true, mode: 'system' };
    }
  }
  if (!isAlive()) return { played: false, mode: 'none' };

  try {
    const samples = await runEngine('voice', { text, language });
    const ok = isAlive() && await playSamples(owner, samples, 22050);
    return { played: Boolean(ok), mode: 'offline' };
  } catch (error) {
    console.warn('Voice playback failed', error);
    return { played: false, mode: 'none' };
  }
}

async function playSamples(owner, samples, sampleRate) {
  if (!samples?.length) return false;
  if (owner.context.state !== 'running') {
    await owner.context.resume().catch(() => {});
  }
  const buffer = owner.context.createBuffer(1, samples.length, sampleRate);
  buffer.copyToChannel(samples, 0);
  const audio = owner.context.createBufferSource();
  audio.buffer = buffer;
  audio.connect(owner.context.destination);
  return new Promise(resolve => {
    const watchdog = setTimeout(() => finish(false), (buffer.duration + 2) * 1000);
    function finish(played) {
      clearTimeout(watchdog);
      audio.onended = null;
      try { audio.stop(); } catch {}
      audio.disconnect();
      owner.finishSpeech = undefined;
      resolve(played);
    }
    owner.finishSpeech = finish;
    audio.onended = () => finish(true);
    try {
      audio.start();
    } catch {
      finish(false);
    }
  });
}

async function replayTurnAudio(btn, labelSpan, text, target, idleLabel = 'Replay') {
  stopActiveReplay();
  if (current && (current.processing || current.frameCount > 0)) return;

  const pausedSession = (current && !current.processing) ? current : undefined;
  if (pausedSession) {
    clearTimeout(pausedSession.timer);
    pausedSession.timer = undefined;
    pausedSession.listening = false;
    display('speaking', 'Replaying ' + names[target] + '…', 'Tap ' + idleLabel + ' again or the orb to stop.');
  }

  let context = pausedSession?.context;
  if (!context) {
    idleReplayContext ??= new AudioContext();
    context = idleReplayContext;
    await context.resume().catch(() => {});
  }

  let cancelled = false;
  const owner = { context, finishSpeech: undefined, speechSkipped: false };
  const state = {
    btn,
    cancel() {
      cancelled = true;
      owner.speechSkipped = true;
      owner.finishSpeech?.(false);
      window.speechSynthesis?.cancel();
    },
  };
  activeReplay = state;
  btn.dataset.playing = 'true';
  if (labelSpan) labelSpan.textContent = 'Stop';

  let replayOutcome = { played: false, mode: 'none' };
  try {
    replayOutcome = await speak(owner, text, target, () => !cancelled && activeReplay === state);
  } finally {
    btn.dataset.playing = 'false';
    if (labelSpan) labelSpan.textContent = idleLabel;
    if (activeReplay === state) activeReplay = undefined;
    if (pausedSession && current === pausedSession) {
      const endedAt = Date.now();
      pausedSession.lastSpoken = { text, language: target, endedAt };
      const cooldown = replayOutcome.mode === 'system' ? 640 : 420;
      pausedSession.cooldownUntil = endedAt + cooldown;
      clearTimeout(pausedSession.timer);
      pausedSession.timer = setTimeout(() => listen(pausedSession, { playReadyChime: true }), cooldown);
    }
  }
}

function confirmTurn(session, choices) {
  resetLiveCard();
  display('idle', 'What did you say?', 'Tap the words you said to translate them.');
  reviewChoices.replaceChildren();
  return new Promise(resolve => {
    session.finishReview = choice => {
      review.hidden = true;
      retryTurn.onclick = null;
      reviewChoices.replaceChildren();
      session.finishReview = undefined;
      resolve(choice);
    };
    for (const choice of choices) {
      const button = document.createElement('button');
      button.type = 'button';
      const label = document.createElement('span');
      label.textContent = names[choice.language];
      const words = document.createElement('strong');
      words.lang = choice.language;
      words.textContent = choice.text;
      button.append(label, words);
      button.onclick = () => session.finishReview(choice);
      reviewChoices.append(button);
    }
    retryTurn.onclick = () => session.finishReview();
    review.hidden = false;
  });
}

async function processTurn(session, finalSamples, { cachedPreview, lastVoicedFrame, activeJob, speechOnsetAt } = {}) {
  session.processing = true;
  session.queuedLiveTranslate = undefined;
  let workingSpinnerTimer;
  if (!session.warmReady) {
    display('working', 'Loading the speech model…', 'Your words are recorded. The first load can take a moment.');
  } else {
    // Defer the yellow working spinner by 65 ms so instant promoted turns glide directly from recording -> speaking.
    workingSpinnerTimer = setTimeout(() => {
      if (current === session && session.processing && mic.dataset.phase !== 'speaking') {
        display('working', 'Finishing translation…', 'Pause while the app finishes this turn.');
      }
    }, 65);
  }
  try {
    if (!session.warmReady) {
      await session.warm;
      if (current !== session) return;
    }

    let bestPreview = cachedPreview;
    if (activeJob && activeJob.coveredVoicedFrame >= lastVoicedFrame) {
      const inFlight = await activeJob.promise;
      if (current !== session) return;
      if (inFlight?.text) bestPreview = inFlight;
    } else {
      cancelCaption();
    }

    const coversAllSpeech = Boolean(
      bestPreview?.text && bestPreview.coveredVoicedFrame >= lastVoicedFrame,
    );
    const hasNumbers = Boolean(bestPreview?.text && NUMERIC_SENSITIVE.test(bestPreview.text));
    const canPromotePreview = Boolean(
      coversAllSpeech
      && bestPreview.confident
      && bestPreview.isFinalCandidate
      && bestPreview.sampleCount >= 19200
      && (Boolean(session.sourceLanguage) || bestPreview.margin >= 2.6)
      && (bestPreview.confidence >= 0.86 || (!hasNumbers && bestPreview.confidence >= 0.76)),
    );

    let result;
    if (canPromotePreview) {
      result = bestPreview;
    } else {
      cancelCaption();
      const lockedSource = session.sourceLanguage;
      const validDraft = bestPreview && !bestPreview.repeated && bestPreview.confidence >= 0.62;
      result = await runEngine(
        'recognize',
        {
          samples: finalSamples,
          sourceLanguage: lockedSource,
          expectedLanguage: lockedSource ? undefined : expectedReplyLanguage(session),
          draftTokens: validDraft ? bestPreview.tokens : undefined,
          draftLanguage: validDraft ? bestPreview.language : undefined,
        },
        [finalSamples.buffer],
        partial => {
          if (current === session) showCaption(session, partial.text, partial.language, { isPartial: true });
        },
      );
    }
    if (current !== session) return;

    const confirmed = result?.choices ? await confirmTurn(session, result.choices) : result;
    if (current !== session) return;
    if (!confirmed?.text) {
      listen(session);
      return;
    }

    const { language } = confirmed;
    const { text, corrected, isFollowUp } = resolveWithRepairs(session, confirmed.text, language);
    if (!text) {
      listen(session);
      return;
    }

    // Suppress speaker acoustic bleed if the device just picked up its own prior spoken translation.
    if (!isFollowUp && isSpeakerEchoBleed({
      text,
      language,
      onsetAt: speechOnsetAt || Date.now(),
      lastSpoken: session.lastSpoken,
    })) {
      listen(session);
      return;
    }

    session.liveTranslateSeq++;
    session.queuedLiveTranslate = undefined;
    setDirection(language);
    captionSourceLabel.textContent = names[language] + ' · Spoken';
    captionBadge.hidden = !corrected;
    captionText.lang = language;
    captionText.textContent = text;
    caption.hidden = false;

    const target = language === 'en' ? 'es' : 'en';
    const translated = await translateTurn(text, language, target, session.abort.signal);
    clearTimeout(workingSpinnerTimer);
    if (current !== session) return;
    if (!translated) {
      display('working', 'Try that again', 'Speak close to the phone and pause when you finish.');
      setSplitTopPane({ state: 'ready', statusText: 'Intenta de nuevo' });
      setSplitBottomPane({ state: 'ready', statusText: 'Try again' });
      session.timer = setTimeout(() => listen(session), 800);
      return;
    }

    let turnElement;
    if (isFollowUp && session.lastTurn?.element?.isConnected) {
      updateTranscriptTurn(session.lastTurn.element, text, language, translated, target);
      turnElement = session.lastTurn.element;
    } else {
      turnElement = addToTranscript(text, language, translated, target, corrected);
    }
    session.lastTurn = { text, language, translated, target, at: Date.now(), element: turnElement };
    boingMascot();
    if (target === 'es') {
      // English -> Español goes on the Top (180° customer) half
      latestTopEs = translated;
      setSplitTopPane({
        state: 'speaking',
        statusText: 'Español · Hablando…',
        primary: translated,
        placeholder: false,
        secondary: '',
      });
      setSplitBottomPane({
        state: 'ready',
        statusText: 'Translated to Español',
        secondary: `You said: ${text}`,
      });
    } else {
      // Español -> English goes on the Bottom (0° employee) half
      latestBottomEn = translated;
      setSplitBottomPane({
        state: 'speaking',
        statusText: 'English · Speaking…',
        primary: translated,
        placeholder: false,
        secondary: '',
      });
      setSplitTopPane({
        state: 'ready',
        statusText: 'Traducido al inglés',
        secondary: `Dijiste: ${text}`,
      });
    }

    display('speaking', 'Speaking ' + names[target] + '…', 'Tap the orb to skip · Next person can speak right after.');
    updateCustomerCard(
      'speaking',
      target === 'es' ? 'Español · Escucha' : 'Translating to English',
      target === 'es' ? translated : text,
      'es',
    );
    session.lastSpoken = { text: translated, language: target, endedAt: Date.now() + 60000 };
    const speechOutcome = await speak(session, translated, target);
    if (current !== session) return;
    const endedAt = Date.now();
    session.lastSpoken = { text: translated, language: target, endedAt };
    const cooldown = !speechOutcome.played ? 280 : (speechOutcome.mode === 'system' ? 640 : 420);
    session.cooldownUntil = endedAt + cooldown;
    display('working', speechOutcome.played ? 'Switching turns…' : 'Voice playback unavailable',
      speechOutcome.played ? 'Get ready to speak…' : 'Read the translation below. Listening resumes shortly.');
    session.timer = setTimeout(() => listen(session, { playReadyChime: true }), cooldown);
  } catch (error) {
    if (current !== session) return;
    console.error(error);
    resetAllEngines(error);
    close(session, 'Translation interrupted', navigator.onLine
      ? 'Tap Start translation to continue.'
      : 'If the offline download is incomplete, reconnect and finish it.');
  } finally {
    clearTimeout(workingSpinnerTimer);
    session.processing = false;
  }
}

async function start() {
  if (current || startingSession) return;
  userInteracted = true;
  startingSession = true;
  stopActiveReplay();
  if (idleReplayContext) {
    idleReplayContext.close().catch(() => {});
    idleReplayContext = undefined;
  }
  if (!navigator.mediaDevices?.getUserMedia || !window.AudioContext) {
    startingSession = false;
    display('idle', 'Microphone unavailable', 'Open the HTTPS link directly in Safari.');
    return;
  }
  const session = {
    listening: false,
    abort: new AbortController(),
    audioArena: sharedAudioArena,
    frameCount: 0,
    recordingId: 0,
  };
  current = session;
  void acquireWakeLock();
  setSettingsOpen(false);
  toggle.dataset.active = 'true';
  toggle.textContent = 'Stop translating';
  display('working', 'Getting ready…', 'Allow microphone access if Safari asks.');
  updateCustomerCard('working', 'Preparando · Getting ready', 'Un momento…', 'es');
  let preparingModel = false;
  try {
    // 1. Unlock AudioContext inside the user gesture, then request microphone permission FIRST
    //    before compiling heavy WASM models or touching SpeechSynthesis (avoids iOS AVAudioSession & Jetsam crashes).
    session.context = new AudioContext({ latencyHint: 'interactive' });
    awaitingMicPermission = true;
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: false },
        video: false,
      });
    } catch ( constraintErr ) {
      if (constraintErr?.name === 'OverconstrainedError' || constraintErr?.name === 'TypeError') {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      } else {
        throw constraintErr;
      }
    } finally {
      awaitingMicPermission = false;
    }

    if (current !== session) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    session.stream = stream;
    stream.getAudioTracks().forEach(track => {
      track.enabled = false;
      track.addEventListener('ended', () => close(session, 'Microphone disconnected', 'Tap Start translating to reconnect.'));
    });

    // 2. Attach lightweight WebRTC VAD + AudioWorklet capture so listening starts immediately
    const detector = createSpeechDetector(16000).then(value => {
      if (current === session) session.detector = value;
      else value.dispose();
    });
    const resumed = session.context.resume().catch(() => {});
    await Promise.all([detector, resumed, session.context.audioWorklet.addModule('./capture.js')]);
    if (current !== session) return;

    session.input = session.context.createMediaStreamSource(stream);
    session.capture = new AudioWorkletNode(session.context, 'microphone-capture', { outputChannelCount: [1] });
    session.capture.port.onmessage = event => captureFrame(session, event.data);
    session.input.connect(session.capture);
    // Keep the worklet in the rendering graph. It does not write audio to its output.
    session.capture.connect(session.context.destination);

    // Unlock iOS SpeechSynthesis quietly AFTER PlayAndRecord audio session is established
    if (window.speechSynthesis) {
      try {
        const unlock = new SpeechSynthesisUtterance('');
        unlock.volume = 0;
        speechSynthesis.speak(unlock);
      } catch {}
    }

    // 3. Stage heavy WASM engines strictly one-by-one (Whisper -> Bergamot -> Voice) to keep peak RAM flat
    preparingModel = true;
    session.warm = ensureWarmSpeech().then(() => { session.warmReady = true; });
    session.warm.catch(() => {});
    startingSession = false;

    listen(session, { playReadyChime: true });
    await session.warm;
    if (current !== session) return;
    if (isOfflineReady()) {
      await preloadTranslator(session.abort.signal).catch(error => console.debug('Translator preload skipped', error));
    } else {
      await prepareTranslator().catch(error => console.debug('Translator will load on demand', error));
    }
    if (current !== session) return;
    warmInstalledVoices();
  } catch (error) {
    awaitingMicPermission = false;
    startingSession = false;
    if (current !== session) return;
    console.error(error);
    if (preparingModel) {
      resetAllEngines(error);
      close(session, 'Speech model failed to load', navigator.onLine
        ? 'Tap Start translating to try again.'
        : 'Connect to Wi-Fi and download offline files below.');
    } else if (error.name === 'NotAllowedError') {
      close(session, 'Microphone access is off', 'Allow microphone access for this site in Safari and try again.');
    } else {
      close(session, 'Couldn’t start the microphone', 'Open the app directly in Safari and tap Start translating again.');
    }
  } finally {
    startingSession = false;
  }
}

for (const evt of ['pointerdown', 'touchstart', 'keydown']) {
  window.addEventListener(evt, () => { userInteracted = true; }, { once: true, passive: true });
}

setupOffline({
  canAutoReload: () => !userInteracted && !current && !startingSession && !awaitingMicPermission && !activeReplay,
});
setSplitMode(splitModeEnabled);
syncChimeUi();
refreshSystemVoiceCache();
window.speechSynthesis?.addEventListener?.('voiceschanged', refreshSystemVoiceCache);

function autoWarmSpanishNeuralVoice() {
  if (awaitingMicPermission || startingSession || (current && !current.warmReady)) {
    setTimeout(autoWarmSpanishNeuralVoice, 2500);
    return;
  }
  const voiceId = getSelectedVoice();
  if (voiceId === 'system' || !navigator.onLine || navigator.connection?.saveData) return;
  if (hasNaturalVoice('es', voiceId)) {
    if (!current) warmInstalledVoices();
    return;
  }
  ensureVoiceLanguageDownloaded('es', voiceId).then(ok => {
    if (ok && !awaitingMicPermission && !startingSession) warmInstalledVoices();
  }).catch(() => {});
}

// Choreograph Start / Boot Splash Screen (auto-lifts in 1.15s, or tap anywhere to enter immediately)
if (bootSplash) {
  const bootTimer = setTimeout(finishBootSplash, 1180);
  bootSplash.addEventListener('pointerdown', () => {
    clearTimeout(bootTimer);
    finishBootSplash();
  }, { once: true });
} else {
  document.body.removeAttribute('data-booting');
}
setTimeout(autoWarmSpanishNeuralVoice, 3200);

const VOICE_LABELS = { maya: 'Maya HD', mateo: 'Mateo HD', clara: 'Clara HD', leo: 'Leo HD', system: 'Siri' };
function syncDrawerSummary(selectedVoice = getSelectedVoice(), offlineReady = isOfflineReady()) {
  if (!drawerSummary) return;
  const langMode = languageSelect.value === 'es' ? 'Español' : (languageSelect.value === 'en' ? 'English' : 'Auto');
  const voiceLabel = VOICE_LABELS[selectedVoice] ?? 'Maya HD';
  drawerSummary.textContent = `${langMode} · ${voiceLabel}${offlineReady ? ' · Offline' : ''}`;
}

function syncVoiceStudioUi(selectedVoice, cachedVoices = []) {
  if (!voiceGrid) return;
  const cachedSet = new Set(cachedVoices);
  for (const chip of voiceGrid.querySelectorAll('.voice-chip')) {
    const id = chip.dataset.voiceId;
    chip.setAttribute('aria-pressed', String(id === selectedVoice));
    chip.dataset.cached = String(id === 'system' || cachedSet.has(id));
  }
}

onOfflineStateChange(({ offlineReady, online, selectedVoice, cachedVoices }) => {
  refreshSystemVoiceCache();
  syncVoiceStudioUi(selectedVoice, cachedVoices);
  syncDrawerSummary(selectedVoice, offlineReady);
  if (settingsOpenBtn) settingsOpenBtn.dataset.ready = String(offlineReady);
  if (modePill) {
    modePill.dataset.ready = String(offlineReady);
    if (offlineReady && !online) {
      modePill.textContent = 'Offline active';
    } else if (offlineReady) {
      modePill.textContent = 'Offline ready';
    } else if (online) {
      modePill.textContent = 'Online · On-device';
    } else {
      modePill.textContent = 'Offline · Setup needed';
    }
  }
  if (offlineReady) warmModelsWhenCached();
});

voiceGrid?.addEventListener('click', event => {
  const chip = event.target.closest('.voice-chip');
  const id = chip?.dataset.voiceId;
  if (!id) return;
  stopActiveReplay();
  setSelectedVoice(id);
  refreshSystemVoiceCache();
  autoWarmSpanishNeuralVoice();
});

voiceSampleBtn?.addEventListener('click', async () => {
  if (activeReplay?.btn === voiceSampleBtn) {
    stopActiveReplay();
    return;
  }
  stopActiveReplay();
  if (current && (current.processing || current.frameCount > 0)) return;

  const sampleLang = languageSelect.value === 'es' ? 'en' : 'es';
  const voiceId = getSelectedVoice();
  if (voiceId !== 'system' && !hasNaturalVoice(sampleLang, voiceId)) {
    if (!navigator.onLine) return;
    if (voiceSampleLabel) voiceSampleLabel.textContent = 'Loading…';
    voiceSampleBtn.disabled = true;
    const downloaded = await ensureVoiceLanguageDownloaded(sampleLang, voiceId);
    voiceSampleBtn.disabled = false;
    if (voiceSampleLabel) voiceSampleLabel.textContent = 'Sample';
    if (!downloaded && !window.speechSynthesis) return;
  }

  // Audition a natural greeting in the selected persona
  const sampleText = sampleLang === 'es'
    ? '¡Hola! ¿En qué le puedo ayudar hoy?'
    : 'Hi there, how can I help you today?';
  await replayTurnAudio(voiceSampleBtn, voiceSampleLabel, sampleText, sampleLang, 'Sample');
});

const SEG_ORDER = ['auto', 'es', 'en'];
function applySpokenLanguageMode(mode) {
  const idx = Math.max(0, SEG_ORDER.indexOf(mode));
  const val = SEG_ORDER[idx];
  languageSelect.value = val;
  if (langSegments) {
    langSegments.style.setProperty('--seg-index', String(idx));
    for (const btn of langSegments.querySelectorAll('.seg-btn')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.langVal === val));
    }
  }
  const fixed = val === 'auto' ? undefined : val;
  setDirection(fixed);
  syncDrawerSummary();
  if (current) {
    current.sourceLanguage = fixed;
    if (current.listening && !current.frameCount) listen(current);
  }
}

brandLogo?.addEventListener('click', boingMascot);
settingsOpenBtn?.addEventListener('click', () => setSettingsOpen(true));
settingsCloseBtn?.addEventListener('click', () => setSettingsOpen(false));
settingsBackdrop?.addEventListener('click', () => setSettingsOpen(false));
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') setSettingsOpen(false);
});

counterToggle?.addEventListener('click', () => {
  setSplitMode(!splitModeEnabled);
});

splitSettingToggle?.addEventListener('click', () => {
  const next = !splitModeEnabled;
  setSplitMode(next);
  if (next) setSettingsOpen(false);
});

splitExitBtn?.addEventListener('click', () => {
  setSplitMode(false);
});

splitCenterBtn?.addEventListener('click', () => {
  if (activeReplay) {
    stopActiveReplay();
    return;
  }
  if (current) close(current);
  else void start();
});

splitSkipBtn?.addEventListener('click', () => {
  if (activeReplay) {
    stopActiveReplay();
    return;
  }
  if (current?.finishSpeech) {
    current.speechSkipped = true;
    window.speechSynthesis?.cancel();
    current.finishSpeech(true);
  }
});

splitTopReplay?.addEventListener('click', () => {
  if (!latestTopEs) return;
  if (activeReplay?.btn === splitTopReplay) {
    stopActiveReplay();
    return;
  }
  void replayTurnAudio(splitTopReplay, splitTopReplayLabel, latestTopEs, 'es', 'Repetir');
});

splitBottomReplay?.addEventListener('click', () => {
  if (!latestBottomEn) return;
  if (activeReplay?.btn === splitBottomReplay) {
    stopActiveReplay();
    return;
  }
  void replayTurnAudio(splitBottomReplay, splitBottomReplayLabel, latestBottomEn, 'en', 'Replay');
});

chimeToggle?.addEventListener('click', () => {
  chimeEnabled = !chimeEnabled;
  try { localStorage.setItem('easy-translater-chime', String(chimeEnabled)); } catch {}
  syncChimeUi();
});

langSegments?.addEventListener('click', event => {
  const btn = event.target.closest('.seg-btn');
  if (btn?.dataset.langVal) applySpokenLanguageMode(btn.dataset.langVal);
});

languageSelect.addEventListener('change', () => {
  applySpokenLanguageMode(languageSelect.value);
});

clearTurnsBtn?.addEventListener('click', () => {
  stopActiveReplay();
  turns.replaceChildren();
  transcript.hidden = true;
  latestTopEs = '';
  latestBottomEn = '';
  if (current) current.lastTurn = undefined;
  setSplitTopPane({
    state: current?.listening ? 'ready' : 'idle',
    statusText: current?.listening ? 'Habla en español' : 'Listo',
    primary: 'Traducción en español aquí',
    placeholder: true,
    secondary: '',
  });
  setSplitBottomPane({
    state: current?.listening ? 'ready' : 'idle',
    statusText: current?.listening ? 'Speak in English' : 'Ready',
    primary: 'English translation here',
    placeholder: true,
    secondary: '',
  });
});

mic.addEventListener('keydown', event => {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    mic.click();
  }
});

mic.addEventListener('click', () => {
  if (activeReplay) {
    stopActiveReplay();
    return;
  }
  if (!current) {
    void start();
    return;
  }
  if (current?.finishSpeech) {
    current.speechSkipped = true;
    window.speechSynthesis?.cancel();
    current.finishSpeech(true);
  }
});

toggle.addEventListener('click', () => current ? close(current) : start());
document.addEventListener('visibilitychange', () => {
  // Ignore brief iOS system permission dialog focus blips while awaiting microphone approval
  if (document.hidden && !awaitingMicPermission) {
    stopActiveReplay();
    if (current) close(current);
  }
});
window.addEventListener('pagehide', () => {
  stopActiveReplay();
  if (current) close(current);
});
