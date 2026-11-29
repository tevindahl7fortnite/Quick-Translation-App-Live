import { recognize, translate, warmRecognition, warmPhonemizer, offlineVoice, naturalVoice } from './models.js';

let queue = Promise.resolve();
let newestCaption = 0;

self.addEventListener('message', ({ data }) => {
  if (data.type === 'cancelCaption') {
    newestCaption = 0;
    return;
  }
  if (data.type === 'preview') newestCaption = data.id;
  queue = queue.then(async () => {
    const { id, type } = data;
    try {
      let result;
      switch (type) {
        case 'warm':
          await warmRecognition();
          break;
        case 'warmVoice':
          await warmPhonemizer(data.language, data.voiceId);
          break;
        case 'preview':
          if (id === newestCaption) {
            result = await recognize(data.samples, {
              isStale: () => id !== newestCaption,
              sourceLanguage: data.sourceLanguage,
              expectedLanguage: data.expectedLanguage,
              draftTokens: data.draftTokens,
              draftLanguage: data.draftLanguage,
              isFinalCandidate: data.isFinalCandidate,
              onText: partial => {
                if (id === newestCaption) self.postMessage({ id, partial });
              },
            });
            if (id !== newestCaption) result = undefined;
          }
          break;
        case 'recognize':
          result = await recognize(data.samples, {
            sourceLanguage: data.sourceLanguage,
            expectedLanguage: data.expectedLanguage,
            draftTokens: data.draftTokens,
            draftLanguage: data.draftLanguage,
            onText: partial => self.postMessage({ id, partial }),
          });
          break;
        case 'translate':
          result = await translate(data.text, data.source, data.target);
          break;
        case 'naturalVoice':
          result = await naturalVoice(data.text, data.language, data.voiceId);
          break;
        case 'voice':
          result = await offlineVoice(data.text, data.language);
          break;
        default:
          throw new Error('Unknown speech engine request');
      }
      const samples = result?.samples ?? result;
      self.postMessage({ id, result }, samples instanceof Float32Array ? [samples.buffer] : []);
    } catch (error) {
      self.postMessage({ id, error: error.message ?? String(error) });
    }
  });
});
