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

/**
 * Collapses accidental Whisper 2x/3x+ verbatim sentence, clause, and tail-stutter loops
 * while preserving natural 2x single-word human emphasis ("Sí, sí.", "No, no.", "Wait, wait.").
 */
export function collapseRepeatedPhrases(rawText) {
  let text = (rawText ?? '').replace(/\s+/gu, ' ').trim();
  if (!text) return '';

  // 1. Deduplicate consecutive identical sentences AND trailing clause echoes
  //    (e.g. "Buenos días. Buenos días." -> "Buenos días."
  //     and "Disculpe, ¿me puede ayudar? ¿Me puede ayudar?" -> "Disculpe, ¿me puede ayudar?")
  const sentenceParts = text.match(/[^.!?]+[.!?]+|[^.!?]+$/gu);
  if (sentenceParts && sentenceParts.length >= 2) {
    const deduped = [];
    for (const rawPart of sentenceParts) {
      const part = rawPart.trim();
      if (!part) continue;
      const normCurr = normalizeComparable(part);
      const prev = deduped.length ? normalizeComparable(deduped[deduped.length - 1]) : '';
      const wordCount = normCurr ? normCurr.split(' ').length : 0;
      if (normCurr && prev) {
        if (normCurr === prev) {
          const prevPrev = deduped.length >= 2 ? normalizeComparable(deduped[deduped.length - 2]) : '';
          if (wordCount >= 2 || normCurr === prevPrev) continue;
        } else if (wordCount >= 2 && prev.endsWith(' ' + normCurr)) {
          continue;
        }
      }
      deduped.push(part);
    }
    text = deduped.join(' ').trim();
  }

  // 2. Collapse unpunctuated or comma-joined repeated phrases & tail loops
  let tokens = text.split(/\s+/u).filter(Boolean);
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
