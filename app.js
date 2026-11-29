import { runEngine, cancelCaption, resetEngine } from './engine.js';
import { setupOffline, hasNaturalVoice } from './offline.js';
import { prepareTranslator, preloadTranslator, translateLive, translateTurn } from './translate-turn.js';
import { createSpeechDetector, frameSeconds } from './speech-detector.js';
import { applyFollowUpCorrection, applySelfCorrection } from './self-repair.js';

const toggle = document.querySelector('#toggle');
const mic = document.querySelector('#mic');
const status = document.querySelector('#status');
const instruction = document.querySelector('#instruction');
const languageSelect = document.querySelector('#spoken-language');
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
let current;
let captionJob;

function display(phase, title, help) {
  mic.dataset.phase = phase;
  if (status.textContent !== title) status.textContent = title;
  if (instruction.textContent !== help) instruction.textContent = help;
}

function pulseRevised(element) {
  element.classList.remove('revised');
  void element.offsetWidth;
  element.classList.add('revised');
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

function close(session, title = 'Ready to listen', help = 'Tap Start listening. Speak one at a time, then pause for the translation.') {
  if (current !== session) return;
  current = undefined;
  clearTimeout(session.timer);
  clearTimeout(session.liveTranslateTimer);
  session.abort.abort();
  session.finishReview?.();
  cancelCaption();
  if (session.processing) resetEngine(new Error('Conversation stopped'));
  session.stream?.getTracks().forEach(track => track.stop());
  session.input?.disconnect();
  session.capture?.disconnect();
  session.detector?.dispose();
  session.context?.close().catch(() => {});
  session.finishSpeech?.(false);
  window.speechSynthesis?.cancel();
  toggle.dataset.active = 'false';
  toggle.textContent = 'Start listening';
  resetLiveCard();
  display('idle', title, help);
}

function listen(session) {
  if (current !== session) return;
  clearTimeout(session.liveTranslateTimer);
  resetLiveCard();
  session.frames = [];
  session.lead = [];
  session.nextCaption = 0.75;
  session.previewLanguage = undefined;
  session.lastPreview = undefined;
  session.lastVoicedFrame = 0;
  session.lastLiveSource = '';
  session.liveTranslateSeq = (session.liveTranslateSeq ?? 0) + 1;
  session.liveTranslating = false;
  session.detector.reset();
  session.quietTime = 0;
  session.voiceTime = 0;
  session.stream.getAudioTracks().forEach(track => { track.enabled = true; });
  session.listening = true;
  const language = names[languageSelect.value];
  display('listening', language ? 'Listening for ' + language + '…' : 'Listening…',
    'Speak close to the phone. Pause when you’re done.');
}

function captureFrame(session, frame) {
  if (current !== session || !session.listening) return;
  const { voiced, rms } = session.detector.inspect(frame);
  if (!session.frames.length) {
    session.lead.push({ frame, voiced, rms });
    if (session.lead.length > 16) session.lead.shift();
    if (!voiced) return;
    const speechFrames = session.lead.slice(-12).filter(block => block.voiced);
    if (speechFrames.length < 6) return;
    // A steady tone can resemble a vowel to the voice detector. Wait for a syllable-like change.
    const levels = speechFrames.map(block => block.rms);
    if (Math.max(...levels) < Math.min(...levels) * 1.35) return;
    session.frames = session.lead.map(block => block.frame);
    session.sourceLanguage = languageSelect.value === 'auto' ? undefined : languageSelect.value;
    session.voiceTime = speechFrames.length * frameSeconds;
    session.lastVoicedFrame = session.frames.length;
    caption.dataset.streaming = 'true';
    captionSourceLabel.textContent = session.sourceLanguage ? names[session.sourceLanguage] + ' · Live' : 'Listening · Live';
    captionBadge.hidden = true;
    captionText.removeAttribute('lang');
    captionText.textContent = 'Listening…';
    liveTranslationBlock.hidden = true;
    caption.hidden = false;
    display('recording', 'Listening to you…', 'Translation writes live as you speak.');
    return;
  }
  session.frames.push(frame);
  session.quietTime = voiced ? 0 : session.quietTime + frameSeconds;
  if (voiced) {
    session.voiceTime += frameSeconds;
    session.lastVoicedFrame = session.frames.length;
  }
  const endSilence = session.voiceTime < 1.1 ? 0.48 : 0.56;
  if (session.quietTime < endSilence && session.frames.length * frameSeconds < 25) {
    if (session.warmReady && !captionJob && session.voiceTime >= session.nextCaption
      && session.frames.length * frameSeconds <= 22 && session.quietTime < 0.35) {
      previewCaption(session);
    }
    return;
  }
  if (session.voiceTime < 0.16) {
    listen(session);
    return;
  }
  session.listening = false;
  caption.dataset.streaming = 'false';
  session.stream.getAudioTracks().forEach(track => { track.enabled = false; });
  const trim = Math.max(0, Math.floor((session.quietTime - 0.22) / frameSeconds));
  const finalFrames = trim ? session.frames.slice(0, -trim) : session.frames;
  const lastVoicedFrame = session.lastVoicedFrame;
  const cachedPreview = session.lastPreview;
  session.frames = [];
  session.lead = [];
  processTurn(session, finalFrames, { cachedPreview, lastVoicedFrame });
}

function resolveWithRepairs(session, rawText, language) {
  const repaired = applySelfCorrection(rawText, language);
  const canFollowUp = Boolean(
    session.lastTurn
    && session.lastTurn.language === language
    && Date.now() - session.lastTurn.at <= FOLLOWUP_WINDOW_MS,
  );
  if (canFollowUp) {
    const followUp = applyFollowUpCorrection(session.lastTurn.text, repaired.text, language);
    if (followUp) {
      return { text: followUp.text, corrected: true, isFollowUp: true };
    }
  }
  return { text: repaired.text, corrected: repaired.corrected, isFollowUp: false };
}

function scheduleLiveTranslation(session, text, language) {
  const target = language === 'en' ? 'es' : 'en';
  const seq = ++session.liveTranslateSeq;
  clearTimeout(session.liveTranslateTimer);

  const run = async () => {
    if (current !== session || seq !== session.liveTranslateSeq) return;
    session.liveTranslating = true;
    try {
      const translated = await translateLive(text, language, target, session.abort.signal);
      if (current !== session || seq !== session.liveTranslateSeq || !translated) return;
      captionTargetLabel.textContent = names[target] + ' · Live';
      captionTranslation.lang = target;
      const changedEarlier = captionTranslation.textContent
        && !translated.toLowerCase().startsWith(captionTranslation.textContent.toLowerCase().slice(0, 12));
      captionTranslation.textContent = translated;
      liveTranslationBlock.hidden = false;
      if (changedEarlier) pulseRevised(liveTranslationBlock);
    } finally {
      if (seq === session.liveTranslateSeq) session.liveTranslating = false;
    }
  };

  if (!session.liveTranslating) {
    void run();
  } else {
    session.liveTranslateTimer = setTimeout(() => { void run(); }, 110);
  }
}

function showCaption(session, rawText, language) {
  const { text, corrected } = resolveWithRepairs(session, rawText, language);
  if (!text) return;
  const prev = session.lastLiveSource ?? '';
  const revisedEarlier = Boolean(
    prev && prev.length >= 6
    && !text.toLowerCase().startsWith(prev.toLowerCase().slice(0, Math.min(12, prev.length - 2))),
  );
  session.lastLiveSource = text;
  captionSourceLabel.textContent = names[language] + ' · Live';
  captionBadge.hidden = !corrected;
  captionText.lang = language;
  captionText.textContent = text;
  caption.hidden = false;
  if (corrected || revisedEarlier) pulseRevised(captionText);
  scheduleLiveTranslation(session, text, language);
}

function previewCaption(session) {
  const recording = session.frames;
  const frameCount = recording.length;
  const samples = combineFrames(recording);
  const hintLanguage = session.sourceLanguage ?? session.previewLanguage;
  captionJob = runEngine(
    'preview',
    { samples, sourceLanguage: hintLanguage },
    [samples.buffer],
    partial => {
      if (partial?.text && current === session && session.listening && session.frames === recording) {
        showCaption(session, partial.text, partial.language);
      }
    },
  )
    .then(result => {
      if (result?.text && current === session && session.listening && session.frames === recording) {
        if (!session.sourceLanguage && result.margin >= 2.2) {
          session.previewLanguage = result.language;
        }
        session.lastPreview = { ...result, frameCount, sampleCount: samples.length };
        showCaption(session, result.text, result.language);
      }
    })
    .catch(error => console.debug('Live caption update failed', error))
    .finally(() => {
      captionJob = undefined;
      if (current === session && session.listening) {
        session.nextCaption = session.voiceTime + 0.40;
      }
    });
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

function combineFrames(frames) {
  const samples = new Float32Array(frames.length * 320);
  frames.forEach((frame, i) => samples.set(frame, i * 320));
  return samples;
}

function speakWithSystemVoice(session, text, voice) {
  return new Promise(resolve => {
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = voice.lang;
    utterance.voice = voice;
    utterance.rate = 0.95;
    let watchdog;
    function finish(played) {
      clearTimeout(watchdog);
      utterance.onstart = utterance.onend = utterance.onerror = null;
      session.finishSpeech = undefined;
      if (!played) speechSynthesis.cancel();
      resolve(played);
    }
    watchdog = setTimeout(() => finish(false), 1800);
    session.finishSpeech = finish;
    utterance.onstart = () => {
      clearTimeout(watchdog);
      watchdog = setTimeout(() => finish(false), Math.max(5500, text.length * 145));
    };
    utterance.onend = () => finish(true);
    utterance.onerror = () => finish(false);
    try {
      speechSynthesis.speak(utterance);
    } catch {
      finish(false);
    }
  });
}

async function speak(session, text, language) {
  const nativeVoices = (window.speechSynthesis?.getVoices() ?? [])
    .filter(voice => voice.localService && voice.lang.toLowerCase().split(/[-_]/)[0] === language);
  const quality = voice => (/\b(?:enhanced|premium|natural)\b/i.test(voice.name) ? 8 : 0)
    + (voice.lang === locales[language] ? 4 : 0) + Number(Boolean(voice.default));
  const systemVoice = nativeVoices.sort((a, b) => quality(b) - quality(a))[0];

  if (hasNaturalVoice(language)) {
    try {
      const natural = await runEngine('naturalVoice', { text, language });
      if (natural && current === session && await playSamples(session, natural.samples, natural.sampleRate)) {
        return true;
      }
    } catch (error) {
      console.warn('Natural voice playback failed', error);
    }
  }
  if (current !== session) return false;
  if (systemVoice && await speakWithSystemVoice(session, text, systemVoice)) return true;
  if (current !== session) return false;

  try {
    const samples = await runEngine('voice', { text, language });
    return current === session && await playSamples(session, samples, 22050);
  } catch (error) {
    console.warn('Voice playback failed', error);
    return false;
  }
}

function playSamples(session, samples, sampleRate) {
  if (!samples?.length) return false;
  const buffer = session.context.createBuffer(1, samples.length, sampleRate);
  buffer.copyToChannel(samples, 0);
  const audio = session.context.createBufferSource();
  audio.buffer = buffer;
  audio.connect(session.context.destination);
  return new Promise(resolve => {
    const watchdog = setTimeout(() => finish(false), (buffer.duration + 2) * 1000);
    function finish(played) {
      clearTimeout(watchdog);
      audio.onended = null;
      audio.disconnect();
      session.finishSpeech = undefined;
      resolve(played);
    }
    session.finishSpeech = finish;
    audio.onended = () => finish(true);
    try {
      audio.start();
    } catch {
      finish(false);
    }
  });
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

async function processTurn(session, frames, { cachedPreview, lastVoicedFrame } = {}) {
  session.processing = true;
  clearTimeout(session.liveTranslateTimer);
  display('working', 'Finishing translation…', 'Pause while the app finishes this turn.');
  try {
    if (!session.warmReady) {
      display('working', 'Loading the speech model…', 'Your words are recorded. The first load can take a moment.');
      await session.warm;
      if (current !== session) return;
    }

    // Reuse the latest high-confidence live preview immediately when it already covered all voiced audio
    // (always run full-padding final verification if digits/prices are present).
    const canPromotePreview = Boolean(
      cachedPreview?.text
      && cachedPreview.confident
      && cachedPreview.confidence >= 0.85
      && !/\d/.test(cachedPreview.text)
      && cachedPreview.sampleCount >= 20000
      && cachedPreview.frameCount >= lastVoicedFrame,
    );

    let result;
    if (canPromotePreview) {
      cancelCaption();
      result = cachedPreview;
    } else {
      cancelCaption();
      const samples = combineFrames(frames);
      result = await runEngine('recognize', { samples, sourceLanguage: session.sourceLanguage }, [samples.buffer], partial => {
        if (current === session) showCaption(session, partial.text, partial.language);
      });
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
    session.liveTranslateSeq++;
    clearTimeout(session.liveTranslateTimer);
    captionSourceLabel.textContent = names[language] + ' · Spoken';
    captionBadge.hidden = !corrected;
    captionText.lang = language;
    captionText.textContent = text;
    caption.hidden = false;

    const target = language === 'en' ? 'es' : 'en';
    display('working', 'Translating to ' + names[target] + '…', 'The translation will appear below.');
    const translated = await translateTurn(text, language, target, session.abort.signal);
    if (current !== session) return;
    if (!translated) {
      display('working', 'Try that again', 'Speak close to the phone and pause when you finish.');
      session.timer = setTimeout(() => listen(session), 1000);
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

    display('speaking', 'Speaking ' + names[target] + '…', 'Wait for the translation to finish.');
    const played = await speak(session, translated, target);
    if (current !== session) return;
    display('working', played ? 'Ready for the next turn' : 'Voice playback unavailable',
      played ? 'Wait for Listening… before the next person speaks.' : 'Read the translation below. Listening resumes shortly.');
    session.timer = setTimeout(() => listen(session), 700);
  } catch (error) {
    if (current !== session) return;
    console.error(error);
    resetEngine(error);
    close(session, 'Translation interrupted', navigator.onLine
      ? 'Tap Start listening to try again.'
      : 'If the offline download is incomplete, reconnect and finish it.');
  } finally {
    session.processing = false;
  }
}

async function start() {
  if (!navigator.mediaDevices?.getUserMedia || !window.AudioContext) {
    display('idle', 'Microphone unavailable', 'Open the HTTPS link directly in Safari.');
    return;
  }
  const session = { listening: false, abort: new AbortController() };
  current = session;
  toggle.dataset.active = 'true';
  toggle.textContent = 'Stop listening';
  display('working', 'Getting ready…', 'Allow microphone access when Safari asks.');
  let preparingModel = false;
  try {
    session.context = new AudioContext();
    const detector = createSpeechDetector(16000).then(value => {
      if (current === session) session.detector = value;
      else value.dispose();
    });
    detector.catch(() => {});
    const resumed = session.context.resume();
    resumed.catch(() => {});
    session.warm = runEngine('warm').then(() => { session.warmReady = true; });
    session.warm.catch(() => {});
    if (window.speechSynthesis) {
      const unlock = new SpeechSynthesisUtterance('Ready');
      unlock.volume = 0;
      speechSynthesis.speak(unlock);
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: false },
      video: false,
    });
    if (current !== session) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    session.stream = stream;
    stream.getAudioTracks().forEach(track => {
      track.enabled = false;
      track.addEventListener('ended', () => close(session, 'Microphone disconnected', 'Tap Start listening to reconnect.'));
    });
    await Promise.all([detector, resumed, session.context.audioWorklet.addModule('./capture.js')]);
    if (current !== session) return;
    session.input = session.context.createMediaStreamSource(stream);
    session.capture = new AudioWorkletNode(session.context, 'microphone-capture', { outputChannelCount: [1] });
    session.capture.port.onmessage = event => captureFrame(session, event.data);
    session.input.connect(session.capture);
    // Keep the worklet in the rendering graph. It does not write audio to its output.
    session.capture.connect(session.context.destination);
    preparingModel = true;
    listen(session);
    prepareTranslator().catch(error => console.debug('Translator will load on demand', error));
    await session.warm;
    if (current !== session) return;
    preloadTranslator(session.abort.signal).catch(error => console.debug('Translator preload skipped', error));
    if (hasNaturalVoice('en') || hasNaturalVoice('es')) {
      runEngine('warmVoice').catch(() => {});
    }
  } catch (error) {
    if (current !== session) return;
    console.error(error);
    if (preparingModel) {
      resetEngine(error);
      close(session, 'Speech model failed to load', navigator.onLine
        ? 'Tap Start listening to try again.'
        : 'Connect to Wi-Fi and download offline files below.');
    } else if (error.name === 'NotAllowedError') {
      close(session, 'Microphone access is off', 'Allow microphone access for this site in Safari and try again.');
    } else {
      close(session, 'Couldn’t start the microphone', 'Open the app directly in Safari and tap Start listening again.');
    }
  }
}

setupOffline();

languageSelect.addEventListener('change', () => {
  if (current?.listening && !current.frames.length) listen(current);
});

toggle.addEventListener('click', () => current ? close(current) : start());
document.addEventListener('visibilitychange', () => {
  if (document.hidden && current) close(current);
});
window.addEventListener('pagehide', () => { if (current) close(current); });
