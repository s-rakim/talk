# Fala

Voice notes from friends who speak another language, translated both ways. *Fala* is Portuguese for "talk".

- **Add a note** in any language. The translation appears as it's written, then gets read out.
- **Record a reply** in your own language and get an MP3 in theirs, ready to send on WhatsApp.
- **Go live** to have a conversation interpreted in both directions, from the microphone or a browser tab.

It covers 78 languages. Pick yours and your friend's from the bar at the top.

## Running it

There is nothing to build. Serve the folder and open it:

```bash
npm start
```

Any static host works, GitHub Pages included. Microphones need HTTPS, except on localhost.

The app asks for a [Gemini API key](https://aistudio.google.com/apikey) the first time. The key stays in the browser and goes only to Google. Free keys have daily limits, so Fala moves to another model when one runs out. On the free plan Google may use what you send to improve its products.

## Getting notes out of WhatsApp

- **Android:** install Fala from the browser menu. After that, it shows up when you share a voice note.
- **iPhone:** forward the note, tap the share icon, save it to Files, then add it in Fala. iPhones don't let web apps join the share sheet.
- **Computer:** download the note from WhatsApp Web and drop it on the page. Or go live and pick the WhatsApp tab.

## Tests

```bash
npm test
```

```bash
npm install --no-save playwright && npm run test:browser
```

GitHub Actions runs these in Safari's engine, Chrome and Firefox. Add a `GEMINI_API_KEY` repository secret and it also checks the real service.

## Credits

Type is [Gabarito](https://github.com/naipefoundry/gabarito) by Naipe Foundry, from Brazil (OFL). MP3s are made with [lamejs](https://github.com/breezystack/lamejs) (LGPL).
