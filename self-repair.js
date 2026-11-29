// Detects and resolves spoken self-corrections (repairs) in English and Spanish,
// both mid-utterance and as an immediate follow-up turn, while preserving contrastive negations
// such as "I paid fifteen dollars, not fifty."

import { collapseRepeatedPhrases } from './echo-guard.js';

const WORD_NUMBERS_EN = new Set([
  'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen',
  'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety', 'hundred', 'thousand',
]);
const WORD_NUMBERS_ES = new Set([
  'cero', 'un', 'uno', 'una', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve', 'diez',
  'once', 'doce', 'trece', 'catorce', 'quince', 'dieciseis', 'diecisiete', 'dieciocho', 'diecinueve',
  'veinte', 'veintiuno', 'veintidos', 'veintitres', 'veinticuatro', 'veinticinco', 'veintiseis', 'veintisiete', 'veintiocho', 'veintinueve',
  'treinta', 'cuarenta', 'cincuenta', 'sesenta', 'setenta', 'ochenta', 'noventa',
  'cien', 'ciento', 'doscientos', 'trescientos', 'cuatrocientos', 'quinientos', 'seiscientos', 'setecientos', 'ochocientos', 'novecientos', 'mil',
]);
const SIZES_EN = new Set(['xs', 'small', 'medium', 'large', 'xl', 'xxl', 'smaller', 'larger', 'bigger']);
const SIZES_ES = new Set(['chica', 'chico', 'pequena', 'pequeno', 'mediana', 'mediano', 'grande', 'extra']);
const COLORS_EN = new Set(['red', 'blue', 'black', 'white', 'green', 'yellow', 'pink', 'purple', 'orange', 'brown', 'gray', 'grey', 'beige']);
const COLORS_ES = new Set(['rojo', 'roja', 'azul', 'negro', 'negra', 'blanco', 'blanca', 'verde', 'amarillo', 'amarilla', 'rosa', 'morado', 'morada', 'gris', 'cafe', 'marron', 'beige']);
const ACTIONS_EN = new Set(['return', 'exchange', 'refund', 'buy', 'keep', 'try', 'pay', 'cancel']);
const ACTIONS_ES = new Set(['devolver', 'cambiar', 'cambiarlo', 'cambiarla', 'devolverlo', 'devolverla', 'comprar', 'llevar', 'probar', 'pagar', 'cancelar']);
const PAYMENT_EN = new Set(['cash', 'card', 'credit', 'debit']);
const PAYMENT_ES = new Set(['efectivo', 'tarjeta', 'credito', 'debito']);
const DAYS_EN = new Set(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'today', 'tomorrow']);
const DAYS_ES = new Set(['lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado', 'domingo', 'hoy', 'manana']);
const MODS_EN = new Set(['hot', 'iced', 'cold', 'warm', 'spicy', 'mild', 'with', 'without']);
const MODS_ES = new Set(['caliente', 'frio', 'fria', 'helado', 'picante', 'con', 'sin']);
const UNITS_EN = new Set([
  'dollar', 'dollars', 'peso', 'pesos', 'euro', 'euros', 'cent', 'cents',
  'bag', 'bags', 'size', 'shirt', 'shirts', 'jacket', 'dress', 'shoe', 'shoes',
  'pair', 'pairs', 'item', 'items', 'ticket', 'tickets', 'minute', 'minutes',
  'person', 'people', 'table', 'tables', 'bottle', 'bottles', 'percent',
  'coffee', 'tea', 'drink', 'drinks', 'water', 'soda', 'order', 'appointment', 'room',
]);
const UNITS_ES = new Set([
  'dolar', 'dolares', 'peso', 'pesos', 'euro', 'euros', 'centavo', 'centavos',
  'bolsa', 'bolsas', 'talla', 'camisa', 'camisas', 'chamarra', 'vestido', 'zapato', 'zapatos',
  'par', 'pares', 'articulo', 'articulos', 'boleto', 'boletos', 'minuto', 'minutos',
  'persona', 'personas', 'mesa', 'mesas', 'botella', 'botellas', 'porciento',
  'cafe', 'te', 'bebida', 'bebidas', 'agua', 'refresco', 'orden', 'pedido', 'cita', 'habitacion',
]);

const BARE_OPENER = /^(?:hola|buenos\s+d[ií]as|buenas\s+tardes|buenas\s+noches|disculp[ae]|perd[oó]n|espera|bueno|oye|oiga|este|pues|hi|hello|hey|sorry|wait|excuse\s+me|pardon|pardon\s+me|well|oh|ah|yes|yeah|no|s[ií]|okay|ok)$/iu;
const LITERAL_WAIT_TAIL = /^(?:a\s+(?:minute|second|moment|bit|sec)|for\s+(?:me|us|it|them)|here\b|un\s+(?:momento|segundo|minuto|ratito|poco)|tantito\b|aqu[ií]\b)/iu;
const ES_NEGATED_VERB = /^(?:tengo|tiene|tienen|quiero|quiere|puedo|puede|pueden|s[eé]\b|sabe|hablo|habla|entiendo|hay\b|es\b|son\b|est[aá]\b|est[aá]n\b|acepta|aceptan|funciona|sirve|importa|creo|necesito)/iu;
const CLAUSE_START_EN = /^(?:i|i'm|i'll|i'd|i've|we|we're|you|you're|can|could|would|do|does|did|where|where's|what|what's|how|please|give|let's|it's|that's|this|there's|my|your)\b/iu;
const CLAUSE_START_ES = /^(?:¿|quiero|puedo|puede|necesito|busco|dame|deme|me|donde|dónde|cuanto|cuánto|como|cómo|tiene|tienen|hay|es|son|esta|está|pague|pagué|disculpe|por\s+favor|solo)\b/iu;

const RESTART_EN = /(?:^|[\s,;.—–-]+)(?:never\s*mind|scratch\s+that|forget\s+that|forget\s+it|start\s+over)(?:[\s,;.—–-]+|$)/giu;
const RESTART_ES = /(?:^|[\s,;.—–-]+)(?:olv[ií]dalo|olvid[ae]\s+eso|borra\s+eso|empiezo\s+de\s+nuevo)(?:[\s,;.—–-]+|$)/giu;

const REPAIR_EN = new RegExp(
  '(?:(?:[\\s,;.—–-]+)(?:'
  + '(?:(?:wait|weight|no)[,\\s]+)?(?:sorry[,\\s]+)?(?:no[,\\s]+)?i\\s+mean(?:t)?'
  + '|(?:wait|weight)[,\\s]+no(?:[,\\s]+actually)?'
  + '|no[,\\s]+(?:wait|weight)(?:[,\\s]+actually)?'
  + '|sorry[,\\s]+no'
  + '|no[,\\s]+sorry'
  + '|make\\s+that'
  + '|or\\s+rather'
  + '|correction\\s*:'
  + ')'
  + '|,\\s+actually(?:,|\\s+(?=(?:a|an|the|to|for|with|without|\\d|\\$)\\b))'
  + '|,\\s+no\\s*,(?=\\s*(?:a|an|the|my|your|to|for|with|without|\\d|\\$|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|small|medium|large|extra|smaller|larger|bigger|exchange|return|refund|credit|debit|cash|card|hot|iced|cold|monday|tuesday|wednesday|thursday|friday|saturday|sunday|today|tomorrow|blue|red|black|white|green|yellow|pink|gray|grey|brown|i|we|where|can|could|do)\\b)'
  + '|,\\s+no(?=\\s+(?:a|an|the|small|medium|large|extra|smaller|larger|bigger|blue|red|black|white|green|yellow|pink|gray|grey|brown)\\b)'
  + '|,\\s+sorry\\s*,(?=\\s*(?:a|an|the|my|your|to|for|with|without|\\d|\\$|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|small|medium|large|extra|smaller|larger|bigger|exchange|return|refund|credit|debit|cash|card|hot|iced|cold|monday|tuesday|wednesday|thursday|friday|saturday|sunday|today|tomorrow|blue|red|black|white|green|yellow|pink|gray|grey|brown)\\b)'
  + '|[\\s,]+sorry(?=[,\\s]+(?:a\\s+|an\\s+|the\\s+)?(?:\\d|\\$|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|small|medium|large|smaller|larger|bigger)\\b)'
  + ')(?:[\\s,;.:—–-]+|$)',
  'giu',
);

const ES_NUMBER_LOOKAHEAD = 'uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce|trece|catorce|quince|diecis[eé]is|diecisiete|dieciocho|diecinueve|veinte|veinti(?:uno|d[oó]s|tr[eé]s|cuatro|cinco|s[eé]is|siete|ocho|nueve)|treinta|cuarenta|cincuenta|sesenta|setenta|ochenta|noventa|cien(?:to)?|(?:dos|tres|cuatro|quin|seis|sete|ocho|nove)cientos|mil';

const REPAIR_ES = new RegExp(
  '(?:(?:[\\s,;.—–-]+)(?:'
  + '(?:(?:espera|no)[,\\s]+)?(?:perd[oó]n[,\\s]+)?(?:no[,\\s]+)?(?:quise\\s+decir|quiero\\s+decir)'
  + '|(?:perd[oó]n|espera)[,\\s]+(?:no[,\\s]+)?(?:digo|mejor)'
  + '|espera[,\\s]+no\\b'
  + '|no[,\\s]+espera\\b'
  + '|perd[oó]n[,\\s]+no\\b'
  + '|no[,\\s]+perd[oó]n\\b'
  + '|no[,\\s]+mejor\\b'
  + '|mejor\\s+dicho'
  + '|o\\s+mejor\\b'
  + '|o\\s+sea\\b'
  + ')'
  + '|,\\s+digo\\b'
  + '|\\s+digo(?=\\s+(?:un|una|el|la|los|las|\\d|\\$|' + ES_NUMBER_LOOKAHEAD + '|chica|chico|pequeñ[oa]|mediana|mediano|grande)\\b)'
  + '|,\\s+perd[oó]n\\s*,(?=\\s*(?:un|una|el|la|los|las|mi|tu|su|con|sin|para|\\d|\\$|' + ES_NUMBER_LOOKAHEAD + '|chica|chico|pequeñ[oa]|mediana|mediano|grande|cambiar|devolver|probador|recibo|efectivo|tarjeta|cr[eé]dito|d[eé]bito|lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo|hoy|mañana|caliente|fr[ií][oa]|azul|rojo|roja|negro|negra|blanco|blanca|verde)\\b)'
  + ')(?:[\\s,;.:—–-]+|$)',
  'giu',
);

const FOLLOWUP_EN = /^(?:(?:wait|no)[,\s]+)?(?:(?:sorry)[,\s]+)?(?:no[,\s]+)?(?:i\s+mean(?:t)?|actually|make\s+that|or\s+rather|correction\s*:)\b[\s,;.:—–-]*(.+)$/iu;
const FOLLOWUP_EN_ALT = /^(?:wait[,\s]+no|no[,\s]+wait|sorry[,\s]+no|no[,\s]+sorry|never\s*mind|scratch\s+that|forget\s+that|sorry\s*,)[,.:;\s—–-]+(.+)$/iu;

const FOLLOWUP_ES = /^(?:(?:espera|no)[,\s]+)?(?:(?:perd[oó]n)[,\s]+)?(?:no[,\s]+)?(?:quise\s+decir|quiero\s+decir|digo|mejor\s+dicho|o\s+mejor|o\s+sea)\b[\s,;.:—–-]*(.+)$/iu;
const FOLLOWUP_ES_ALT = /^(?:espera[,\s]+no|no[,\s]+espera|perd[oó]n[,\s]+no|no[,\s]+perd[oó]n|no[,\s]+mejor|olv[ií]dalo|perd[oó]n\s*,)[,.:;\s—–-]+(.+)$/iu;

function normWord(word) {
  return word.toLowerCase().normalize('NFD').replace(/[\p{M}¿¡.,!?;:"'()—–-]/gu, '');
}

function isNumberToken(raw, language) {
  if (/^\$?\d+(?:[.,]\d+)?%?$/u.test(raw.replace(/[.,!?]$/u, ''))) return true;
  const w = normWord(raw);
  return (language === 'es' ? WORD_NUMBERS_ES : WORD_NUMBERS_EN).has(w);
}

function tokenCategory(raw, language) {
  if (isNumberToken(raw, language)) return 'number';
  const w = normWord(raw);
  if ((language === 'es' ? SIZES_ES : SIZES_EN).has(w)) return 'size';
  if ((language === 'es' ? COLORS_ES : COLORS_EN).has(w)) return 'color';
  if ((language === 'es' ? ACTIONS_ES : ACTIONS_EN).has(w)) return 'action';
  if ((language === 'es' ? PAYMENT_ES : PAYMENT_EN).has(w)) return 'payment';
  if ((language === 'es' ? DAYS_ES : DAYS_EN).has(w)) return 'day';
  if ((language === 'es' ? MODS_ES : MODS_EN).has(w)) return 'mod';
  return null;
}

function isUnitToken(raw, language) {
  return (language === 'es' ? UNITS_ES : UNITS_EN).has(normWord(raw));
}

function stripTrailingPunct(text) {
  return text.replace(/[\s,;.:?!—–-]+$/u, '').trim();
}

function formatSentence(text, leftOriginal, rightOriginal, language, isFullReplacement = false) {
  let out = text.replace(/\s+/gu, ' ').replace(/\s+([.,!?])/gu, '$1').trim();
  if (!out) return '';
  const leftQ = leftOriginal.trim().endsWith('?');
  const rightQ = rightOriginal.trim().endsWith('?');
  const rightEx = rightOriginal.trim().endsWith('!');
  const isQuestion = rightQ || (!isFullReplacement && leftQ);
  const isExclaim = !isQuestion && rightEx;
  if (isQuestion) {
    out = out.replace(/[.!?,;:]+$/u, '') + '?';
  } else if (isExclaim) {
    out = out.replace(/[.!?,;:]+$/u, '') + '!';
  } else if (!/[.!?]$/.test(out)) {
    const end = rightOriginal.trim().match(/[.!?]$/)?.[0] ?? leftOriginal.trim().match(/[.!?]$/)?.[0] ?? '';
    if (end) out += end;
  }
  if (language === 'es' && out.endsWith('?') && !out.includes('¿')) {
    out = '¿' + out;
  }
  // Capitalize first letter (after optional ¿ or ¡).
  out = out.replace(/^([¿¡]?)(\p{L})/u, (_, p, ch) => p + ch.toUpperCase());
  return out;
}

function spliceRepair(leftRaw, rightRaw, language) {
  const leftClean = stripTrailingPunct(leftRaw);
  const fullRightClean = rightRaw.replace(/^[\s,;.:—–-]+/u, '').trim();
  if (!fullRightClean) return leftRaw.trim();
  if (!leftClean) return formatSentence(fullRightClean, '', fullRightClean, language, true);

  // Separate any subsequent sentences in rightRaw so unit preservation only applies to the repaired sentence.
  const rightSplit = fullRightClean.match(/^([^.!?]+[.!?])(\s+[\s\S]+)$/u);
  const rightClean = rightSplit ? rightSplit[1].trim() : fullRightClean;
  const trailingSentences = rightSplit ? ' ' + rightSplit[2].trim() : '';

  // If left has multiple sentences, only repair the final sentence unless full restart.
  const sentenceSplit = leftRaw.trim().match(/^([\s\S]*?[.!?]\s+)([^.!?]+[.!?]?)$/u);
  const priorSentences = sentenceSplit ? sentenceSplit[1] : '';
  const activeLeftRaw = sentenceSplit ? sentenceSplit[2].trim() : leftRaw.trim();
  const activeLeft = stripTrailingPunct(activeLeftRaw);

  const clauseStart = language === 'es' ? CLAUSE_START_ES : CLAUSE_START_EN;
  const leftWords = activeLeft.split(/\s+/u);
  const rightWords = rightClean.split(/\s+/u);

  // 1. If the correction is itself a complete clause, replace the active clause directly.
  if (rightWords.length >= 2 && clauseStart.test(rightClean)) {
    return priorSentences + formatSentence(rightClean, activeLeftRaw, rightClean, language, true) + trailingSentences;
  }

  // 2. Leading anchor-word alignment (e.g. "I want a medium" + "a large" -> "I want a large",
  //    preserving trailing noun unit in "I would like a medium shirt" + "a large" -> "I would like a large shirt").
  const firstRightNorm = normWord(rightWords[0]);
  if (firstRightNorm) {
    const searchStart = Math.max(0, leftWords.length - 6);
    for (let i = leftWords.length - 1; i >= searchStart; i--) {
      if (normWord(leftWords[i]) === firstRightNorm) {
        const afterSpan = leftWords.slice(i + rightWords.length);
        const preserveUnit = afterSpan.length === 1
          && isUnitToken(afterSpan[0], language)
          && !isUnitToken(rightWords[rightWords.length - 1], language);
        const cleanRight = preserveUnit
          ? rightWords.map((w, idx) => idx === rightWords.length - 1 ? stripTrailingPunct(w) : w)
          : rightWords;
        const merged = [...leftWords.slice(0, i), ...cleanRight, ...(preserveUnit ? afterSpan : [])].join(' ');
        return priorSentences + formatSentence(merged, activeLeftRaw, rightClean, language) + trailingSentences;
      }
    }
  }

  // 3. Trailing shared-noun alignment (e.g. "It's fifteen dollars" + "fifty dollars" -> "It's fifty dollars").
  const lastLeftNorm = normWord(leftWords[leftWords.length - 1]);
  const lastRightNorm = normWord(rightWords[rightWords.length - 1]);
  if (rightWords.length >= 2 && lastLeftNorm && lastLeftNorm === lastRightNorm) {
    const cut = Math.max(0, leftWords.length - rightWords.length);
    const merged = [...leftWords.slice(0, cut), ...rightWords].join(' ');
    return priorSentences + formatSentence(merged, activeLeftRaw, rightClean, language) + trailingSentences;
  }

  // 4. Semantic category slot replacement (numbers, sizes, colors, retail actions).
  const rightCat = tokenCategory(rightWords[0], language);
  if (rightCat) {
    const searchStart = Math.max(0, leftWords.length - 6);
    for (let i = leftWords.length - 1; i >= searchStart; i--) {
      if (tokenCategory(leftWords[i], language) === rightCat) {
        // Preserve trailing unit in left if right is a bare number (e.g. "fifteen dollars" + "fifty." -> "fifty dollars.").
        const leftHasTrailingUnit = i + 1 < leftWords.length && isUnitToken(leftWords[i + 1], language);
        const rightHasUnit = rightWords.length > 1 && isUnitToken(rightWords[rightWords.length - 1], language);
        const suffix = (leftHasTrailingUnit && !rightHasUnit) ? leftWords.slice(i + 1) : [];
        const cleanRightWords = suffix.length
          ? rightWords.map((w, idx) => idx === rightWords.length - 1 ? stripTrailingPunct(w) : w)
          : rightWords;
        const merged = [...leftWords.slice(0, i), ...cleanRightWords, ...suffix].join(' ');
        return priorSentences + formatSentence(merged, activeLeftRaw, rightClean, language) + trailingSentences;
      }
    }
  }

  // 5. Fallback: replace matching tail length while preserving leading subject/verb when possible.
  const replaceCount = Math.min(rightWords.length, Math.max(1, leftWords.length - 1));
  const keepCount = Math.max(0, leftWords.length - replaceCount);
  const merged = [...leftWords.slice(0, keepCount), ...rightWords].join(' ');
  return priorSentences + formatSentence(merged, activeLeftRaw, rightClean, language) + trailingSentences;
}

/**
 * Resolves explicit mid-utterance self-corrections in English or Spanish.
 * Returns { text, corrected, raw }.
 */
export function applySelfCorrection(text, language = 'en') {
  const raw = text?.trim() ?? '';
  if (!raw) return { text: '', corrected: false, raw: '' };

  let current = raw;
  let corrected = false;

  // Step 1: Full-utterance restart markers (take the last restart that has replacement text after it).
  const restartRe = language === 'es' ? RESTART_ES : RESTART_EN;
  restartRe.lastIndex = 0;
  let match;
  let lastRestartEnd = -1;
  while ((match = restartRe.exec(current)) !== null) {
    const after = current.slice(match.index + match[0].length).trim();
    const before = current.slice(0, match.index).trim();
    if (before && after) lastRestartEnd = match.index + match[0].length;
  }
  if (lastRestartEnd > 0) {
    const after = current.slice(lastRestartEnd).trim();
    current = formatSentence(after, '', after, language);
    corrected = true;
  }

  // Step 2: Mid-sentence repair markers (resolve up to 3 chained repairs left-to-right).
  const repairRe = language === 'es' ? REPAIR_ES : REPAIR_EN;
  for (let pass = 0; pass < 3; pass++) {
    repairRe.lastIndex = 0;
    let applied = false;
    let hit;
    while ((hit = repairRe.exec(current)) !== null) {
      const left = current.slice(0, hit.index);
      const right = current.slice(hit.index + hit[0].length).trim();
      const leftStripped = stripTrailingPunct(left);
      if (!leftStripped || !right) continue;
      // Do not treat greetings/interjections ("No, wait a minute", "Disculpe, perdón, no tengo...") as a reparandum
      if (BARE_OPENER.test(leftStripped)) continue;
      if (/\b(?:wait|espera)\b/iu.test(hit[0]) && LITERAL_WAIT_TAIL.test(right)) continue;
      // Preserve Spanish "no + verb" negation ("Quiero pagar, perdón, no tengo efectivo") when no comma separates "no" and verb
      if (
        language === 'es'
        && /\bno\s+$/iu.test(hit[0])
        && ES_NEGATED_VERB.test(right)
      ) {
        continue;
      }
      if (
        language === 'es'
        && /^\s+digo\b/iu.test(hit[0])
        && /\b(?:yo|te|le|les|me|nos|como|que|si|cuando|siempre)$/iu.test(left.trim())
      ) {
        continue;
      }
      if (
        language === 'en'
        && /^[\s,]+sorry\b/iu.test(hit[0])
        && /\b(?:i'm|im|am|so|very|really|feel|are|we're)$/iu.test(left.trim())
      ) {
        continue;
      }
      current = spliceRepair(left, right, language);
      corrected = true;
      applied = true;
      break;
    }
    if (!applied) break;
  }

  if (corrected) {
    current = collapseRepeatedPhrases(current);
  }
  return { text: current, corrected, raw };
}

/**
 * Detects when a new utterance immediately after a previous turn in the same language
 * is a verbal correction to that previous turn (e.g. "Sorry, I mean a large.").
 * Returns { text, corrected: true } or null if it is a normal independent turn.
 */
export function applyFollowUpCorrection(previousText, currentText, language = 'en') {
  const prev = previousText?.trim() ?? '';
  const curr = currentText?.trim() ?? '';
  if (!prev || !curr) return null;

  const primaryRe = language === 'es' ? FOLLOWUP_ES : FOLLOWUP_EN;
  const altRe = language === 'es' ? FOLLOWUP_ES_ALT : FOLLOWUP_EN_ALT;
  const primaryHit = curr.match(primaryRe);
  const altHit = primaryHit ? null : curr.match(altRe);
  const hit = primaryHit ?? altHit;
  if (!hit) return null;

  const replacement = hit[1]?.trim();
  if (!replacement || !/[\p{L}\p{N}]/u.test(replacement)) return null;

  // Bare polite "Sorry, ..." / "Perdón, ..." (without "no", "wait", "I mean", "digo") is frequently
  // a polite new question ("Sorry, where is the restroom?" / "Perdón, ¿dónde está el baño?").
  // Only treat bare "Sorry, <slot>" as a repair when replacement is a short non-clausal slot fragment
  // and the previous turn wasn't a standalone greeting/thanks.
  if (altHit && /^(?:sorry|perd[oó]n)\s*,/iu.test(curr)) {
    const clauseStart = language === 'es' ? CLAUSE_START_ES : CLAUSE_START_EN;
    const prevBareGreeting = /^(?:gracias|muchas gracias|de nada|thank you|thanks|you're welcome|hola|hello|hi|yes|sí|no|ok|okay)[.!?]*$/iu.test(prev);
    const repWords = replacement.split(/\s+/u);
    if (prevBareGreeting || replacement.endsWith('?') || clauseStart.test(replacement) || repWords.length > 3) {
      return null;
    }
  }

  // Full restart follow-up ("Never mind, I want a refund." / "Olvídalo, me llevo la azul.")
  if (/^(?:never\s*mind|scratch\s+that|forget\s+that|olv[ií]dalo)\b/iu.test(curr)) {
    return { text: formatSentence(replacement, '', replacement, language), corrected: true };
  }

  // Otherwise splice the correction onto the previous turn, then also resolve any chained repairs inside it.
  const spliced = spliceRepair(prev, replacement, language);
  const chained = applySelfCorrection(spliced, language);
  return { text: chained.text, corrected: true };
}
