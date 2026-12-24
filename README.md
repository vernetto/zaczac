# ZacZac

**Your videos, edited by themselves.** Pick clips and photos from your phone; ZacZac finds the best moments, cuts them to the beat of the music and gives you a finished video. Free, open source, with no logo at the end.

App: **https://zaczac.pages.dev** (Italian and English). It opens in the browser and can be installed from its menu ("Add to Home screen").

## What it does

1. **Choose** videos and photos from the gallery.
2. **Tap "Make my montage".** Style, length and format already have sensible values; change them if you like.
3. **Save or share** the video file.

In between, ZacZac:

- samples every clip and measures sharpness, exposure, contrast, colour, movement, scene changes, loudness and speech;
- leaves out what is blurry, dark, burnt out or duplicated, and says so;
- finds the beat of the music and puts every cut on it, faster where the music is livelier;
- orders the moments by shooting date (or mixes them, in the Party style), gives photos a slow zoom, and adds transitions and a colour look;
- crops clips of another shape around the subject, or shows them on a blurred background when cropping would lose too much;
- lowers the music where somebody speaks.

There are five styles (Party, Travel, Memories, Cinema, Story), three lengths (15, 30, 60 s) and three formats (9:16, 1:1, 16:9). The music can be one of six original tracks, a song of yours, or none, with a slider to balance it against the original sound.

Afterwards you can move, replace, remove, shorten or lengthen any moment (cuts stay on the beat), undo, or ask for **another version**. There is no timeline to learn.

## Privacy

Everything happens on the device. Photos and videos are never uploaded: there is no server code at all, only static files. There are no accounts, cookies, ads or analytics, and the page's Content Security Policy stops it from contacting any other site. The browser's local storage keeps only the language and the last style, length and format.

## Browser support

| Browser | Reading clips | Saving |
|---|---|---|
| Chrome, Edge, Samsung Internet and others based on recent Chromium | WebCodecs | MP4 (H.264 + AAC) |
| Safari 16.4 or later (iPhone, iPad, Mac) | WebCodecs or `<video>` | MP4 (H.264 + AAC) |
| Firefox for desktop | WebCodecs or `<video>` | MP4, or WebM where there is no H.264 encoder |
| Browsers without WebCodecs, such as Firefox for Android | `<video>` | recorded in real time with MediaRecorder |

The table follows the features each browser declares. The automatic tests run in Chromium, also with those features switched off to imitate the other rows, and a full montage was made and saved in Firefox for desktop. **Safari and real phones have not been tested yet**, so reports are welcome.

Known limits:

- HEVC videos and HEIC photos open only where the browser supports them. The app says which files it could not open.
- "Best moments" are found with image and sound measurements, not with a model that understands the scene: it can tell a sharp shot from a shaky one, not a birthday cake from a table.
- On songs with a very loose or strongly swung rhythm the detected beat can be off. If there is no clear beat, cuts fall at regular intervals.
- The montage lives in memory: closing the page loses it. Save the video first.
- Saving uses the phone's encoder; long films at 1080p take a while on older phones. If the phone refuses 1080p, ZacZac tries again at 720p.

## Run, build, test, deploy

No framework and no bundler: `public/` is the app, in plain JavaScript modules.

```sh
npm install          # only for the vendored files and the tests
npm start            # http://localhost:8080
npm run vendor       # copy third-party files from node_modules to public/
npm run build        # regenerate public/sw.js: run it after every change in public/

npm test             # unit tests: beat detection, planning, picture metrics, sound mix
npm run fixtures     # make the synthetic test media (needs ffmpeg)
npm run test:e2e     # real imports, montages and exports in a headless browser, checked with ffprobe
npm run test:e2e -- full webm                        # only some scenarios
BASE=https://zaczac.pages.dev/ npm run test:e2e -- full   # against a deployed copy
```

The end-to-end tests look for a Chromium installed by Playwright (`npx playwright-core install chromium-headless-shell`) or use the one in `CHROME=/path/to/chrome`. Run fewer at a time with `JOBS=1` on slow computers.

It is a folder of static files, so any HTTPS host works. On Cloudflare Pages:

```sh
npm run build && npx wrangler pages deploy public --project-name zaczac --branch main
```

`public/_headers` holds the security headers; other hosts need the equivalent.

## How the code is organised

| File in `public/js/` | Role |
|---|---|
| `media.js` | opens files and reads frames and sound (WebCodecs through Mediabunny, or `<video>`) |
| `metrics.js`, `sound.js`, `analyze.js` | measure frames and sound; the final audio mix |
| `beat.js` | onsets, tempo, beat tracking, best part of the song |
| `plan.js` | the automatic editor: selection, order, lengths, transitions. Pure and deterministic |
| `music.js` | the six tracks, synthesised note by note |
| `render.js` | draws each frame, for both preview and export |
| `player.js`, `export.js` | preview; encoding, muxing and the recording fallback |
| `project.js`, `app.js`, `i18n.js` | state, interface, texts |

Decoded frames are never accumulated: at most a few per open clip, and only the clips on screen are open. A new version of the app is downloaded in the background and applied only when you accept it.

## Licence

[MIT](LICENSE). Third-party components, self-hosted and listed in [`public/licences.txt`](public/licences.txt):

- [Mediabunny](https://github.com/Vanilagy/mediabunny), MPL 2.0
- [@mediabunny/aac-encoder](https://github.com/Vanilagy/mediabunny/tree/main/packages/aac-encoder), MPL 2.0, containing FFmpeg's AAC encoder, LGPL 2.1 or later (loaded only when the browser has no AAC encoder)
- [Bricolage Grotesque](https://github.com/ateliertriay/bricolage), SIL OFL 1.1
