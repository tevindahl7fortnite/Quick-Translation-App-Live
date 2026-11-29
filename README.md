# Easy Translater

An English–Spanish voice interpreter for iPhone Safari. Open it over HTTPS, tap **Start listening**, and allow microphone access. Speak close to the phone, one person at a time. As you speak, the app writes out both what it hears and its live translation in real time, and automatically fixes itself if you correct what you are saying (mid-sentence or right after pausing). After you finish, it commits the turn, reads the translation aloud, and starts listening again. If you are saying one word, you can select **Español** or **English** under **Spoken language**. In Auto detect, the app may ask you to confirm an uncertain short reply before playing its translation. Tap **Stop listening** to end the session.

## Offline use and natural voices

On Wi-Fi, open the app from the place where you plan to use it, including from its Home Screen icon if installed. Tap **Download for offline use** and wait for **Ready to use offline on this device**. A fresh download is about 200 MB. If you have an older pack, the app can still use its translations offline while you install the updated translator.

Tap **Download natural voices** to add on-device English and Mexican Spanish neural voices. This optional pack adds about 125 MB when the offline pack is installed. The app uses the best installed system voice it can find until the natural voices are ready. If a system voice is unavailable, an eSpeak NG fallback can still read the translation aloud. Wait for both downloads to finish before switching to Airplane Mode. Clearing Safari website data or removing the installed app can require downloading the files again.

## Processing

Audio and text are processed on the device. The transcript stays on the page until you reload or close it. The app uses Whisper Base with variable audio windows, [Bergamot](https://github.com/browsermt/bergamot-translator) for translation, [Piper](https://huggingface.co/rhasspy/piper-voices) for optional natural voices, and [WebRTC VAD](https://github.com/echogarden-project/fvad-wasm) to gate background sounds. Voice detection considers audible speech. Nearby conversations can still be picked up, and a word shared by both languages may need a longer phrase for confident detection.

## Hosting

Serve this directory with an HTTPS static host. For local desktop development, run `python3 -m http.server 8000` and open `http://localhost:8000`. Bump the shell cache version in `sw.js` when deploying changes to cached files. Installed clients adopt updates after all old app tabs close.

For implementation notes, deployment steps, and regression checks, see [HANDOFF.md](HANDOFF.md).
