// Post-playback speaker echo suppression and Whisper phrase-repetition collapsing.

function normToken(word) {
  return (word ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\p{M}¿¡.,!?;:…"'()—–-]/gu, '')
    .trim();
}

export function normalizeComparable(text) {
  return (text ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\p{M}¿¡.,!?;:…"'()—–-]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

/**
 * Detects when audio captured right after TTS playback is acoustic bleed / speaker tail
 * from the device's own loudspeaker (e.g. iOS SpeechSynthesis.onend firing 350-650ms early).
 */
export function isSpeakerEchoBleed({ text, language, onsetAt, lastSpoken }) {
  if (!lastSpoken?.text || !text) return false;
  const now = onsetAt ?? Date.now();
  const sinceSpoken = now - (lastSpoken.endedAt ?? 0);
  if (sinceSpoken < -2000 || sinceSpoken > 3000) return false;

  const heardNorm = normalizeComparable(text);
  const spokenNorm = normalizeComparable(lastSpoken.text);
  if (!heardNorm || !spokenNorm) return false;

  const heardWords = heardNorm.split(' ').filter(Boolean);
  const spokenWords = spokenNorm.split(' ').filter(Boolean);

  // 1-word short utterances ("Sí", "No", "Yes", "Okay"): only block during immediate hardware drain (<= 480 ms)
  if (heardWords.length === 1 && spokenWords.length === 1 && spokenNorm.length <= 5) {
    return sinceSpoken <= 480 && heardNorm === spokenNorm;
  }

  // Exact full-utterance echo within 2.6 s of playback ending
  if (heardNorm === spokenNorm && sinceSpoken <= 2600) {
    return true;
  }

  // Trailing speaker tail bleed (e.g. speaker said "¿En qué te puedo ayudar?" and mic caught "te puedo ayudar")
  if (sinceSpoken <= 1650 && heardNorm.length >= 5 && spokenNorm.length >= 6) {
    if (spokenNorm.endsWith(heardNorm) || (heardWords.length >= 2 && spokenNorm.includes(heardNorm))) {
      return true;
    }
  }

  // High word-set overlap in the same language shortly after playback
  if (language === lastSpoken.language && sinceSpoken <= 2200 && heardWords.length >= 2) {
    const spokenBag = new Set(spokenWords);
    let matches = 0;
    for (const w of heardWords) {
      if (spokenBag.has(w)) matches++;
    }
    if (matches >= 2 && matches / heardWords.length >= 0.66) {
      return true;
    }
  }

  return false;
}

const NATURAL_DOUBLE_EMPHASIS = /^(?:si|no|yes|yeah|wait|espera|espere|ok|okay|claro|bueno|ya|bye|adios|chao|please|sorry|perdon)$/u;

/**
 * Collapses accidental Whisper 2x/3x+ verbatim sentence, clause, and tail-stutter loops
 * (including in-flight partial wraparound repeats during live streaming)
 * while preserving natural 2x single-word human emphasis ("Sí, sí.", "No, no.", "Wait, wait.").
 */
export function collapseRepeatedPhrases(rawText) {
  let text = (rawText ?? '').replace(/\s+/gu, ' ').trim();
  if (!text) return '';

  // 1. Deduplicate consecutive identical sentences, trailing clause echoes, AND in-flight wraparound prefixes
  //    (e.g. "Hola. Hola." -> "Hola.", "Buenos días. Buenos días." -> "Buenos días.",
  //     "Where is the bathroom? Where is" -> "Where is the bathroom?")
  const sentenceParts = text.match(/[^.!?]+[.!?]+|[^.!?]+$/gu);
  if (sentenceParts && sentenceParts.length >= 2) {
    const deduped = [];
    for (let idx = 0; idx < sentenceParts.length; idx++) {
      const part = sentenceParts[idx].trim();
      if (!part) continue;
      const normCurr = normalizeComparable(part);
      const prevRaw = deduped.length ? deduped[deduped.length - 1] : '';
      const prev = prevRaw ? normalizeComparable(prevRaw) : '';
      const wordCount = normCurr ? normCurr.split(' ').length : 0;
      if (normCurr && prev) {
        if (normCurr === prev) {
          // Separate sentence-punctuated duplicates ("Hola. Hola.", "Thank you. Thank you.") are always Whisper loops.
          continue;
        }
        if (wordCount >= 2 && prev.endsWith(' ' + normCurr)) {
          continue;
        }
        // In-flight live streaming wraparound: trailing unpunctuated fragment repeating the start of the completed sentence
        const isLastUnpunctuated = idx === sentenceParts.length - 1 && !/[.!?]$/u.test(part) && /[.!?]$/u.test(prevRaw);
        if (isLastUnpunctuated) {
          const prevWords = prev.split(' ');
          if (
            (wordCount >= 2 && prev.startsWith(normCurr + ' '))
            || (wordCount === 1 && prevWords.length >= 2 && normCurr.length >= 3 && prevWords[0] === normCurr)
          ) {
            continue;
          }
        }
      }
      deduped.push(part);
    }
    text = deduped.join(' ').trim();
  }

  // 2. Collapse unpunctuated or comma-joined repeated phrases & tail loops
  let tokens = text.split(/\s+/u).filter(Boolean);
  if (tokens.length === 2) {
    const w0 = normToken(tokens[0]);
    const w1 = normToken(tokens[1]);
    if (w0 && w0 === w1 && !NATURAL_DOUBLE_EMPHASIS.test(w0)) {
      const endPunct = tokens[1].match(/[.!?]+$/u)?.[0] ?? '';
      let single = tokens[0].replace(/[,;:—–-]+$/u, '');
      if (endPunct && !/[.!?]$/u.test(single)) single += endPunct;
      return single;
    }
    return text;
  }
  if (tokens.length < 3) return text;

  let changed = true;
  while (changed && tokens.length >= 3) {
    changed = false;
    const norm = tokens.map(normToken);
    const len = tokens.length;

    // 2a. Check 3x+ tail repeat of span 1..10 ("Hola, hola, hola." -> "Hola.", "a medium, a medium, a medium." -> "a medium.")
    for (let span = Math.min(10, Math.floor(len / 3)); span >= 1; span--) {
      const s1 = len - span;
      const s2 = len - 2 * span;
      const s3 = len - 3 * span;
      let match3 = true;
      for (let j = 0; j < span; j++) {
        if (!norm[s1 + j] || norm[s1 + j] !== norm[s2 + j] || norm[s1 + j] !== norm[s3 + j]) {
          match3 = false;
          break;
        }
      }
      if (match3) {
        const endPunct = tokens[len - 1].match(/[.!?]+$/u)?.[0] ?? '';
        // Find the start of the earliest consecutive copy of this repeated span, and keep ONE copy (firstCopyStart + span)
        let firstCopyStart = s3;
        while (firstCopyStart - span >= 0) {
          let more = true;
          for (let j = 0; j < span; j++) {
            if (norm[firstCopyStart - span + j] !== norm[s1 + j]) { more = false; break; }
          }
          if (more) firstCopyStart -= span;
          else break;
        }
        const keepLen = firstCopyStart + span;
        tokens = tokens.slice(0, keepLen);
        tokens[tokens.length - 1] = tokens[tokens.length - 1].replace(/[,;:—–-]+$/u, '');
        if (endPunct && !/[.!?]$/u.test(tokens[tokens.length - 1])) {
          tokens[tokens.length - 1] += endPunct;
        }
        changed = true;
        break;
      }
    }
    if (changed) continue;

    // 2b. Check exact full-utterance 2x repeat of 2..14 words ("Muchas gracias, muchas gracias." -> "Muchas gracias.")
    if (len >= 4 && len % 2 === 0 && len <= 28) {
      const half = len / 2;
      let match2 = true;
      for (let j = 0; j < half; j++) {
        if (!norm[j] || norm[j] !== norm[half + j]) {
          match2 = false;
          break;
        }
      }
      if (match2) {
        const endPunct = tokens[len - 1].match(/[.!?]+$/u)?.[0] ?? '';
        tokens = tokens.slice(0, half);
        tokens[tokens.length - 1] = tokens[tokens.length - 1].replace(/[,;:—–-]+$/u, '');
        if (endPunct && !/[.!?]$/u.test(tokens[tokens.length - 1])) {
          tokens[tokens.length - 1] += endPunct;
        }
        changed = true;
      }
    }
  }

  let out = tokens.join(' ').trim();
  if (out.startsWith('¿') && !out.includes('?')) out += '?';
  if (out.startsWith('¡') && !out.includes('!')) out += '!';
  return out;
}
