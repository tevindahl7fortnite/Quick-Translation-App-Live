// Real-world English <-> Spanish counter sociolinguistics, pragmatics, Spanglish loanwords,
// hesitation-filler cleanup, and false-friend guards for fluid human interactions.

function normalizeKey(text) {
  return (text ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\p{M}'’]/gu, '')
    .replace(/[¿?!.,¡…"()—–-]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

/**
 * Strips spoken hesitation fillers ("Um, where is...", "Este, ¿dónde está...?")
 * while strictly preserving grammatical words like Spanish demonstrative "este libro".
 */
export function cleanSpokenDisfluencies(rawText, language) {
  let out = (rawText ?? '').replace(/\s+/gu, ' ').trim();
  if (!out) return '';

  if (language === 'es') {
    // Strip pure hesitation sounds at start ("Eh, ", "Mmm, ", "Este, ", "Este... ")
    // Note: "Este" is ONLY stripped when followed by explicit pause punctuation (, / ... / —)
    // or another filler ("este pues", "este bueno"), NEVER before a noun ("Este libro", "Este cuesta")!
    let prev;
    do {
      prev = out;
      out = out
        .replace(/^(?:e+h+|a+h+|m+h*m+|u+h+|u+m+)(?:[,.\s…—–-]+)+/iu, '')
        .replace(/^este(?:\s*(?:,|…|\.{2,}|—|–)\s*|\s+(?=(?:pues|bueno|eh|ah|mmm|disculp|perd[oó]n|¿|d[oó]nde|cu[aá]nto|c[oó]mo|qu[eé]|puedo|quiero|necesito|me\s+(?:puede|da|regala))\b))/iu, '')
        .replace(/^pues\s*,\s*(?=(?:¿|quiero|necesito|busco|puedo|me\b|d[oó]nde|cu[aá]nto))/iu, '')
        .trim();
    } while (out !== prev && out.length > 0);

    // Mid-sentence ", eh, " / ", mmm, " / ", este, "
    out = out
      .replace(/,\s*(?:e+h+|m+h*m+|u+h+|este)\s*,\s*/giu, ', ')
      .replace(/\s+\.\.\.\s+/gu, ', ');
  } else {
    // English leading fillers ("Um, ", "Uh, ", "Er, ", "Hmm, ", "Like, " before question/clause)
    let prev;
    do {
      prev = out;
      out = out
        .replace(/^(?:u+m+|u+h+|e+r+m*|h+m+)(?:[,.\s…—–-]+)+/iu, '')
        .replace(/^(?:like|so)\s*,\s*(?=(?:where|how|what|when|can|could|do|does|is|are|i\s+(?:need|want|have|would))\b)/iu, '')
        .trim();
    } while (out !== prev && out.length > 0);

    out = out
      .replace(/,\s*(?:u+m+|u+h+|e+r+m*|you know)\s*,\s*/giu, ', ')
      .replace(/\b(?:u+m+|u+h+)\s+(?=\p{L})/giu, '');
  }

  if (!out) return '';
  return out.replace(/^([¿¡]?)(\p{L})/u, (_, p, ch) => p + ch.toUpperCase());
}

/**
 * Rewrites US Spanglish code-switching, Mexican polite indirect requests ("¿Me regala...?"),
 * and idiomatic English counter expressions into unambiguous source forms prior to NMT.
 */
export function preprocessForNmt(preparedText, source) {
  let out = preparedText;
  if (!out) return out;

  if (source === 'es') {
    // 1. Mexican / LatAm polite purchase/service request: "¿Me regala(s) un café / una bolsa / su firma?"
    //    (Literally "gift me", pragmatically "could you give/get me" — preserve literal "regalo" noun!)
    out = out
      .replace(/\bme\s+regalas\s+/giu, m => (m[0] === 'M' ? 'Me puedes dar ' : 'me puedes dar '))
      .replace(/\bme\s+regala\s+/giu, m => (m[0] === 'M' ? 'Me puede dar ' : 'me puede dar '));

    // 2. Elastic Mexican "ahorita" in counter/service promises ("Ahorita vengo", "Ahorita lo reviso")
    out = out
      .replace(/\bahorita\s+mismo\b/giu, m => (m[0] === 'A' ? 'Ahora mismo' : 'ahora mismo'))
      .replace(/\bahorita\b/giu, m => (m[0] === 'A' ? 'En un momento' : 'en un momento'));

    // 3. US Spanglish loanwords ubiquitous at retail, auto, clinic, and billing counters
    out = out
      .replace(/\bparquear(?:me|se|lo)?\b/giu, m => (m[0] === 'P' ? 'Estacionar' : 'estacionar'))
      .replace(/\bparqueo\b/giu, m => (m[0] === 'P' ? 'Estacionamiento' : 'estacionamiento'))
      .replace(/\bparqueadero\b/giu, m => (m[0] === 'P' ? 'Estacionamiento' : 'estacionamiento'))
      .replace(/\bchecar\b/giu, m => (m[0] === 'C' ? 'Revisar' : 'revisar'))
      .replace(/\bch[eé]ca(?:lo|la|me)\b/giu, m => (m[0] === 'C' ? 'Revísalo' : 'revísalo'))
      .replace(/\bchequear\b/giu, m => (m[0] === 'C' ? 'Revisar' : 'revisar'))
      .replace(/\b(?:mis|los|sus|unos)\s+biles\b/giu, m => {
        const prefix = m.split(/\s+/u)[0];
        const fem = prefix.replace(/os$/iu, 'as');
        return `${fem} facturas`;
      })
      .replace(/\bel\s+bil\b/giu, m => (m[0] === 'E' ? 'La factura' : 'la factura'))
      .replace(/\b(?:mi|la|una|su|tu)\s+troca\b/giu, m => {
        const det = m.split(/\s+/u)[0];
        return `${det} camioneta`;
      })
      .replace(/\blas\s+trocas\b/giu, m => (m[0] === 'L' ? 'Las camionetas' : 'las camionetas'))
      .replace(/\b(?:en|con|puro)\s+cash\b/giu, 'en efectivo')
      .replace(/\b(?:no\s+(?:tengo|traigo)|tienes|tiene|hay)\s+feria\b/giu, m =>
        m.replace(/feria$/iu, 'cambio suelto'))
      .replace(/\bcambiar\s+de\s+size\b/giu, 'cambiar de talla')
      .replace(/\bhacer\s+un\s+return\b/giu, 'hacer una devolución')
      .replace(/\bhacer\s+(?:un\s+)?refund\b/giu, 'pedir un reembolso');
  } else if (source === 'en') {
    // Idiomatic English counter expressions that literal NMT mangles
    out = out
      .replace(/\b(?:tap)\s+(?:your|the)\s+card\b/giu, m =>
        (m[0] === 'T' ? 'Hold your card near the reader' : 'hold your card near the reader'))
      .replace(/\bfor\s+here\s+or\s+to\s+go\b/giu, m =>
        (m[0] === 'F' ? 'To eat here or to take out' : 'to eat here or to take out'))
      .replace(/\b(?:bear\s+with\s+me|hang\s+on|hold\s+on)\s+(?:for\s+)?(?:a|one)\s+(?:second|sec|moment|minute)\b/giu, m =>
        (/^[BHH]/u.test(m[0]) && m[0] === m[0].toUpperCase() ? 'Please wait a moment' : 'please wait a moment'))
      .replace(/\b(?:you're|you\s+are)\s+all\s+set\b/giu, m =>
        (m[0] === 'Y' ? 'Everything is ready' : 'everything is ready'))
      .replace(/\bwe(?:'re|\s+are)\s+(?:all\s+)?out\s+of\b/giu, m =>
        (m[0] === 'W' ? 'We have no more' : 'we have no more'));
  }

  return out;
}

/**
 * Fixes false friends and literal NMT artifacts after Marian translation.
 */
export function postprocessPragmatics(translated, sourceText, source, target) {
  let out = translated;
  if (!out) return '';

  if (source === 'es' && target === 'en') {
    // False friend: "intoxicado" = food poisoning / toxic reaction (NOT drunk "intoxicated"!)
    if (/\bintoxicad[oa]s?\b/iu.test(sourceText) && !/\b(?:alcohol|cerveza|vino|tequila|licor|borrach)\b/iu.test(sourceText)) {
      out = out.replace(/\bintoxicated\b/giu, 'sick from food poisoning');
    }
    // False friend: "receta" at a pharmacy/clinic = prescription (NOT cooking recipe!)
    if (/\breceta(?:s)?\b/iu.test(sourceText) && /\b(?:farmacia|medicina|medicamento|pastilla|doctor|m[eé]dic|antibiót|dolor)\b/iu.test(sourceText)) {
      out = out
        .replace(/\brecipes\b/giu, m => (m[0] === 'R' ? 'Prescriptions' : 'prescriptions'))
        .replace(/\brecipe\b/giu, m => (m[0] === 'R' ? 'Prescription' : 'prescription'));
    }
    // Food takeout: "para llevar" -> "to go" (not "to carry")
    if (/\bpara\s+llevar\b/iu.test(sourceText)) {
      out = out.replace(/\b(?:for\s+)?to\s+carry(?:\s+away)?\b/giu, 'to go');
    }
  } else if (source === 'en' && target === 'es') {
    // Contactless card tap: never "tocar la tarjeta" (poke with finger) -> "acercar la tarjeta"
    if (/\btap\b/iu.test(sourceText) && /\bcard\b/iu.test(sourceText)) {
      out = out
        .replace(/\btoque\s+(?:su|la)\s+tarjeta\b/giu, 'acerque su tarjeta')
        .replace(/\btoca\s+(?:tu|la)\s+tarjeta\b/giu, 'acerca tu tarjeta');
    }
    // False friend: "I'm embarrassed" -> never "embarazada" (pregnant)!
    if (/\bembarrass(?:ed|ing)\b/iu.test(sourceText)) {
      out = out.replace(/\bembarazad([oa]s?)\b/giu, 'avergonzad$1');
    }
    // "for here or to go" -> never "para ir"
    if (/\bto\s+go\b/iu.test(sourceText)) {
      out = out.replace(/\bpara\s+ir\b/giu, 'para llevar');
    }
  }

  return out;
}

function coreCounterOverride(phrase, source, target) {
  if (source === 'es' && target === 'en') {
    // Affirmations, greetings & closers
    if (phrase === 'si' || phrase === 'claro' || phrase === 'claro que si' || phrase === 'por supuesto' || phrase === 'como no') return 'Yes, of course.';
    if (phrase === 'si' ) return 'Yes.';
    if (phrase === 'no') return 'No.';
    if (phrase === 'hola') return 'Hello.';
    if (phrase === 'buenos dias' || phrase === 'buen dia') return 'Good morning.';
    if (phrase === 'buenas tardes') return 'Good afternoon.';
    if (phrase === 'buenas noches') return 'Good evening.';
    if (phrase === 'adios' || phrase === 'hasta luego' || phrase === 'nos vemos') return 'Goodbye.';
    if (phrase === 'que le vaya bien' || phrase === 'que tenga buen dia' || phrase === 'que tenga un buen dia' || phrase === 'igualmente') {
      return phrase === 'igualmente' ? 'Likewise, thank you.' : 'Have a nice day.';
    }

    // Mexican & LatAm cultural discourse markers & polite responses
    if (phrase === 'mande' || phrase === 'digame' || phrase === 'dime') return 'Pardon?';
    if (phrase === 'andale' || phrase === 'andale pues' || phrase === 'eso es') return 'Got it, exactly.';
    if (phrase === 'sale' || phrase === 'sale pues' || phrase === 'sale y vale' || phrase === 'esta bien' || phrase === 'de acuerdo' || phrase === 'perfecto') {
      return 'Sounds good.';
    }
    if (phrase === 'orale' || phrase === 'orale pues') return 'Alright, got it.';
    if (phrase === 'no pasa nada' || phrase === 'no se preocupe' || phrase === 'no te preocupes' || phrase === 'no hay problema') {
      return 'No worries at all.';
    }
    if (phrase === 'con permiso' || phrase === 'permiso') return 'Excuse me.';
    if (phrase === 'para servirle' || phrase === 'estamos para servirle' || phrase === 'a la orden' || phrase === 'con mucho gusto' || phrase === 'con gusto') {
      return 'Happy to help.';
    }
    if (phrase === 'ya quedo' || phrase === 'todo listo' || phrase === 'listo') return 'All set.';
    if (phrase === 'ahorita vengo' || phrase === 'ahorita regreso' || phrase === 'ya vuelvo') return "I'll be right back.";

    // Core politeness & comprehension
    if (phrase === 'gracias') return 'Thank you.';
    if (phrase === 'muchas gracias' || phrase === 'mil gracias' || phrase === 'muchisimas gracias') return 'Thank you very much.';
    if (phrase === 'por favor') return 'Please.';
    if (phrase === 'disculpe' || phrase === 'disculpa' || phrase === 'perdon' || phrase === 'perdone') return 'Excuse me.';
    if (phrase === 'un momento' || phrase === 'un momento por favor' || phrase === 'un segundo por favor' || phrase === 'espere un momento') {
      return 'One moment, please.';
    }
    if (phrase === 'aqui tiene' || phrase === 'aqui tienes' || phrase === 'aqui esta') return 'Here you go.';
    if (phrase === 'entiendes') return 'Do you understand?';
    if (phrase === 'me entiendes') return 'Do you understand me?';
    if (phrase === 'no entiendo') return "I don't understand.";
    if (phrase === 'puede hablar mas despacio' || phrase === 'mas despacio por favor') return 'Could you speak more slowly, please?';
    if (phrase === 'de nada') return "You're welcome.";
    if (phrase === 'no hablo ingles' || phrase === 'hablo poco ingles') {
      return phrase === 'hablo poco ingles' ? 'I speak a little English.' : "I don't speak English.";
    }
    if (phrase === 'habla espanol' || phrase === 'hablas espanol' || phrase === 'alguien habla espanol') {
      return phrase === 'alguien habla espanol' ? 'Does anyone speak Spanish?' : 'Do you speak Spanish?';
    }

    // Retail, POS, dining, pharmacy & directions
    if (phrase === 'en que le puedo ayudar' || phrase === 'en que te puedo ayudar' || phrase === 'como le puedo ayudar') {
      return 'How can I help you?';
    }
    if (phrase === 'necesito ayuda' || phrase === 'necesito ayuda por favor') return 'I need help, please.';
    if (phrase === 'me puede ayudar' || phrase === 'me puedes ayudar' || phrase === 'me puede ayudar por favor') {
      return 'Can you help me?';
    }
    if (phrase === 'solo estoy mirando' || phrase === 'solo estoy viendo' || phrase === 'solo viendo gracias') {
      return "I'm just looking, thank you.";
    }
    if (/^donde (?:esta|queda) el bano$/u.test(phrase)) return 'Where is the bathroom?';
    if (/^donde (?:estan|quedan) los banos$/u.test(phrase)) return 'Where are the bathrooms?';
    if (/^donde (?:esta|queda) el probador$/u.test(phrase)) return 'Where is the fitting room?';
    if (/^donde (?:estan|quedan) los probadores$/u.test(phrase)) return 'Where are the fitting rooms?';
    if (phrase === 'donde puedo parquear' || phrase === 'donde puedo estacionar') return 'Where can I park?';
    if (phrase === 'a que hora cierran') return 'What time do you close?';
    if (phrase === 'a que hora abren') return 'What time do you open?';
    if (phrase === 'cuanto cuesta' || phrase === 'cuanto es' || phrase === 'cuanto sale' || phrase === 'cuanto seria' || phrase === 'cuanto le debo') {
      return 'How much is it?';
    }
    if (/^(?:(?:disculp[ae]|perdon|hola) )?cuanto cuesta esto$/u.test(phrase)) {
      return /^(?:disculp|perdon)/u.test(phrase) ? 'Excuse me, how much does this cost?' : 'How much does this cost?';
    }
    if (phrase === 'puedo pagar con tarjeta' || phrase === 'puedo pagar en efectivo') {
      return phrase.endsWith('efectivo') ? 'Can I pay in cash?' : 'Can I pay by card?';
    }
    if (phrase === 'puedo pagar en cash') return 'Can I pay in cash?';
    if (phrase === 'aceptan tarjeta' || phrase === 'acepta tarjeta') return 'Do you take card?';
    if (phrase === 'aceptan efectivo' || phrase === 'acepta efectivo' || phrase === 'aceptan cash') return 'Do you take cash?';
    if (phrase === 'aceptan apple pay') return 'Do you take Apple Pay?';
    if (phrase === 'con tarjeta por favor' || phrase === 'con tarjeta') return 'By card, please.';
    if (phrase === 'en efectivo por favor' || phrase === 'en efectivo') return 'In cash, please.';
    if (phrase === 'debito o credito') return 'Debit or credit?';
    if (phrase === 'debito' || phrase === 'con debito') return 'Debit.';
    if (phrase === 'credito' || phrase === 'con credito') return 'Credit.';
    if (phrase === 'tiene cambio' || phrase === 'tienes cambio' || phrase === 'tienes feria' || phrase === 'tiene feria') {
      return 'Do you have change?';
    }
    if (phrase === 'tiene el recibo' || phrase === 'tienes el recibo' || phrase === 'tiene su ticket') return 'Do you have the receipt?';
    if (phrase === 'me da mi recibo por favor' || phrase === 'me da el ticket por favor') return 'Could I have my receipt, please?';
    if (phrase === 'me da una bolsa por favor' || phrase === 'me regala una bolsa por favor' || phrase === 'una bolsa por favor') {
      return 'Could I get a bag, please?';
    }
    if (phrase === 'para llevar' || phrase === 'para llevar por favor') return 'To go, please.';
    if (phrase === 'para comer aqui' || phrase === 'para aqui' || phrase === 'aqui por favor') return 'For here, please.';
    if (phrase === 'para aqui o para llevar' || phrase === 'para comer aqui o para llevar' || phrase === 'aqui o para llevar') {
      return 'For here or to go?';
    }
    if (phrase === 'sin picante por favor' || phrase === 'que no pique por favor') return 'Not spicy, please.';
    if (phrase === 'tengo una cita' || phrase === 'tengo cita') return 'I have an appointment.';
    if (phrase === 'vengo a recoger un pedido' || phrase === 'vengo por una orden' || phrase === 'vengo a recoger una orden') {
      return "I'm here to pick up an order.";
    }
    if (phrase === 'estoy intoxicado' || phrase === 'estoy intoxicada') return 'I have food poisoning.';
    if (phrase === 'la cuenta por favor' || phrase === 'me trae la cuenta por favor' || phrase === 'me da la cuenta por favor') {
      return 'Could I have the check, please?';
    }
  } else if (source === 'en' && target === 'es') {
    if (phrase === 'yes' || phrase === 'yeah' || phrase === 'yep') return 'Sí.';
    if (phrase === 'yes of course' || phrase === 'of course' || phrase === 'sure' || phrase === 'sure thing') return 'Sí, claro.';
    if (phrase === 'no' || phrase === 'nope') return 'No.';
    if (phrase === 'hello' || phrase === 'hi' || phrase === 'hey there') return 'Hola.';
    if (phrase === 'good morning') return 'Buenos días.';
    if (phrase === 'good afternoon') return 'Buenas tardes.';
    if (phrase === 'good evening' || phrase === 'good night') return 'Buenas noches.';
    if (phrase === 'goodbye' || phrase === 'bye') return 'Adiós.';
    if (phrase === 'have a nice day' || phrase === 'have a good day' || phrase === 'have a great day') return 'Que tenga un buen día.';
    if (phrase === 'you too' || phrase === 'likewise') return 'Igualmente.';

    // Idiomatic counter reassurances & status cues
    if (phrase === 'youre all set' || phrase === "you're all set" || phrase === 'you are all set' || phrase === 'all set') {
      return 'Todo listo.';
    }
    if (phrase === 'no worries' || phrase === 'no problem' || phrase === 'no problem at all' || phrase === 'no big deal') {
      return 'No pasa nada, con gusto.';
    }
    if (phrase === 'got it' || phrase === 'gotcha' || phrase === 'sounds good' || phrase === 'alright' || phrase === 'all right') {
      return 'Perfecto, entendido.';
    }
    if (phrase === 'ill be right back' || phrase === "i'll be right back" || phrase === 'be right back') {
      return 'Enseguida regreso.';
    }
    if (phrase === 'follow me' || phrase === 'right this way' || phrase === 'this way please') {
      return 'Por aquí, acompáñeme por favor.';
    }

    // Core politeness & comprehension
    if (phrase === 'please') return 'Por favor.';
    if (phrase === 'excuse me' || phrase === 'pardon me') return 'Disculpe.';
    if (phrase === 'pardon') return '¿Disculpe?';
    if (phrase === 'sorry' || phrase === 'im sorry' || phrase === "i'm sorry") return 'Perdón.';
    if (phrase === 'one moment' || phrase === 'one moment please' || phrase === 'just a moment' || phrase === 'just a second' || phrase === 'give me one second' || phrase === 'hang on a second' || phrase === 'hold on a second') {
      return 'Un momento, por favor.';
    }
    if (phrase === 'here you go' || phrase === 'here you are' || phrase === 'there you go') return 'Aquí tiene.';
    if (phrase === 'thank you' || phrase === 'thanks') return 'Gracias.';
    if (phrase === 'thank you very much' || phrase === 'thanks a lot' || phrase === 'thank you so much') return 'Muchas gracias.';
    if (phrase === "you're welcome" || phrase === 'you are welcome' || phrase === 'my pleasure' || phrase === 'happy to help') {
      return 'De nada, con gusto.';
    }
    if (phrase === 'how can i help you' || phrase === 'how may i help you' || phrase === 'what can i get for you') {
      return '¿En qué le puedo ayudar?';
    }
    if (phrase === 'i need help' || phrase === 'i need help please') return 'Necesito ayuda, por favor.';
    if (phrase === 'can you help me' || phrase === 'can you help me please') return '¿Me puede ayudar, por favor?';
    if (phrase === 'do you understand') return '¿Entiendes?';
    if (phrase === 'do you understand me') return '¿Me entiendes?';
    if (phrase === 'could you repeat that' || phrase === 'can you repeat that please' || phrase === 'say that again please') {
      return '¿Podría repetirlo, por favor?';
    }
    if (phrase === 'do you speak spanish') return '¿Habla español?';
    if (phrase === 'do you speak english') return '¿Habla inglés?';
    if (phrase === "i don't speak spanish" || phrase === 'i do not speak spanish') return 'No hablo español.';

    // Retail, POS, dining, ID & checkouts
    if (phrase === 'anything else' || phrase === 'anything else today' || phrase === 'can i get you anything else') {
      return '¿Algo más en lo que le pueda ayudar?';
    }
    if (phrase === 'for here or to go' || phrase === 'is this for here or to go') return '¿Para comer aquí o para llevar?';
    if (phrase === 'for here' || phrase === 'for here please') return 'Para comer aquí, por favor.';
    if (phrase === 'to go' || phrase === 'to go please') return 'Para llevar, por favor.';
    if (phrase === 'cash or card' || phrase === 'will that be cash or card') return '¿Efectivo o tarjeta?';
    if (phrase === 'debit or credit') return '¿Débito o crédito?';
    if (phrase === 'tap your card' || phrase === 'you can tap your card' || phrase === 'tap or insert your card' || phrase === 'tap insert or swipe your card') {
      return 'Puede acercar o insertar su tarjeta.';
    }
    if (phrase === 'enter your pin' || phrase === 'please enter your pin' || phrase === 'put in your pin') {
      return 'Ingrese su número PIN, por favor.';
    }
    if (phrase === 'sign here please' || phrase === 'please sign here') return 'Firme aquí, por favor.';
    if (phrase === 'can i see your id' || phrase === 'may i see your id' || phrase === 'do you have your id') {
      return '¿Me permite ver su identificación?';
    }
    if (phrase === 'whats your phone number' || phrase === "what's your phone number" || phrase === 'what is your phone number') {
      return '¿Cuál es su número de teléfono?';
    }
    if (phrase === 'whats the name on the order' || phrase === "what's the name on the order" || phrase === 'what name is it under') {
      return '¿A nombre de quién está el pedido?';
    }
    if (phrase === 'where is the bathroom' || phrase === 'where is the restroom') return '¿Dónde está el baño?';
    if (phrase === 'where is the fitting room') return '¿Dónde está el probador?';
    if (phrase === 'where are the fitting rooms') return '¿Dónde están los probadores?';
    if (phrase === 'how much is it' || phrase === 'how much is this' || phrase === 'how much does this cost') return '¿Cuánto cuesta esto?';
    if (phrase === 'can i pay by card' || phrase === 'can i pay with card' || phrase === 'can i pay with a card') return '¿Puedo pagar con tarjeta?';
    if (phrase === 'do you take card' || phrase === 'do you accept cards' || phrase === 'do you take credit cards') return '¿Aceptan tarjeta?';
    if (phrase === 'do you take cash' || phrase === 'do you accept cash') return '¿Aceptan efectivo?';
    if (phrase === 'do you take apple pay') return '¿Aceptan Apple Pay?';
    if (phrase === 'do you have the receipt' || phrase === 'do you have your receipt') return '¿Tiene el recibo?';
    if (phrase === 'would you like your receipt' || phrase === 'do you want your receipt' || phrase === 'would you like a receipt') {
      return '¿Quiere su recibo?';
    }
    if (phrase === 'would you like a bag' || phrase === 'do you need a bag') return '¿Necesita una bolsa?';
    if (phrase === 'were out of stock' || phrase === "we're out of stock" || phrase === 'sold out') return 'Ya se nos agotó.';
    if (/^(?:can|could|may) (?:i|we) (?:get|have) the check(?: please)?$/u.test(phrase) || phrase === 'the check please' || phrase === 'check please') {
      return '¿Me trae la cuenta, por favor?';
    }
    if (phrase === 'intended') return 'intencionado';
  }
  return undefined;
}

const COMPOUND_LEAD_ES = /^(hola|buenos dias|buen dia|buenas tardes|buenas noches|disculpe|disculpa|perdon|oye|oiga)\s+(.+)$/u;
const COMPOUND_LEAD_EN = /^(hello|hi|hey|good morning|good afternoon|good evening|excuse me|sorry|pardon me)\s+(.+)$/u;

export function counterPhrasebookOverride(text, source, target) {
  const phrase = normalizeKey(text);
  // Preserve exact legacy single-word expectations first ("si" -> "Yes.", "you're welcome" -> "De nada.")
  if (source === 'es' && target === 'en' && phrase === 'si') return 'Yes.';
  if (source === 'en' && target === 'es' && (phrase === "you're welcome" || phrase === 'you are welcome')) return 'De nada.';

  const direct = coreCounterOverride(phrase, source, target);
  if (direct) return direct;

  const leadMatch = phrase.match(source === 'es' ? COMPOUND_LEAD_ES : COMPOUND_LEAD_EN);
  if (leadMatch) {
    const leadRaw = leadMatch[1] === 'si' ? 'Yes.' : coreCounterOverride(leadMatch[1], source, target);
    const tailTrans = coreCounterOverride(leadMatch[2], source, target);
    if (leadRaw && tailTrans) {
      const cleanLead = leadRaw.replace(/[.!?]+$/u, '');
      if (target === 'es' && tailTrans.startsWith('¿')) {
        const lowerTail = '¿' + tailTrans[1].toLowerCase() + tailTrans.slice(2);
        return `${cleanLead}, ${lowerTail}`;
      }
      const lowerTail = /^(?:I\b|I'm\b|I'd\b|I'll\b|Apple\b|English\b|Spanish\b)/u.test(tailTrans)
        ? tailTrans
        : tailTrans[0].toLowerCase() + tailTrans.slice(1);
      return `${cleanLead}, ${lowerTail}`;
    }
  }
  return undefined;
}
