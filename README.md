# Fala

Voice notes from friends who speak another language, translated both ways. *Fala* is Portuguese for "talk".

- **Float the pill** over WhatsApp, press Start and play a voice note. The translation flows out of the pill as it's spoken, or gets read to you.
- **Reply** in your own language. Fala translates while you talk and gives you a voice note in theirs, in your own voice.
- **Add a recording** if you already have one, and get the text, the original transcript and the slang explained.

It covers 78 languages. Pick yours and your friend's from the bar at the top.

## Apps

The [Releases page](https://github.com/s-rakim/talk/releases) has an APK for Android and an installer for Windows. The pill comes with both.

The pill can listen to sound from other apps, the microphone, or both. It only connects to Gemini while something is playing. Some Android apps don't let their sound be captured, and phone calls never do. When that happens the pill switches to the microphone, so keep the volume up.

In Listen mode Fala takes over the speaker. On Android the original is muted, Fala still hears it, and your volume comes back when you press Stop. Bluetooth headphones share one volume for everything, so with those you'll hear both. On Windows other apps are turned down rather than muted.

## Running it

There is nothing to build. Serve the folder and open it:

```bash
npm start
```

Any static host works, GitHub Pages included. Microphones need HTTPS, except on localhost.

The app asks for a [Gemini API key](https://aistudio.google.com/apikey) the first time. The key stays in the browser and goes only to Google. Free keys have daily limits, so Fala moves to another model when one runs out. On the free plan Google may use what you send to improve its products.

## In a browser

Web pages can't float over other apps or hear them, so the website works a little differently.

- **Computer:** tap Go live and pick the WhatsApp Web tab to translate notes as they play.
- **Android:** install the page from the browser menu, then hold a voice note, tap Share and pick Fala.
- **iPhone:** forward the note, tap the share icon, save it to Files, then add it in Fala.

## Tests

```bash
npm test
```

```bash
npm install --no-save playwright && npm run test:browser
```

GitHub Actions runs these in Safari's engine, Chrome and Firefox, tries the APK on an emulator and drives the Windows app. Changing `VERSION` publishes both apps to Releases. With a `GEMINI_API_KEY` repository secret it also checks the real service, voices included.

## Releasing

Change `VERSION` and push. The APK has to be signed with Fala's own key, which lives in the `ANDROID_SIGNING_KEY` repository secret, or nothing is published. Keep a copy of that key somewhere safe. If it's lost, people have to uninstall the app before they can update.

## Credits

Type is [Gabarito](https://github.com/naipefoundry/gabarito) by Naipe Foundry, from Brazil (OFL). MP3s are made with [lamejs](https://github.com/breezystack/lamejs) (LGPL).
