# ZacZac

**Many videos, one film.** Pick clips and photos from your phone; ZacZac puts them in order, removes only the useless parts and joins them into one video, with their own sound. Free, open source, with no logo at the end.

App: **https://zaczac.pages.dev** (Italian and English). It opens in the browser and can be installed from its menu ("Add to Home screen").

1. **Choose** videos and photos from the gallery.
2. **Tap "Join the videos".** Nothing else has to be set.
3. **Save or share** the video file.

## Two ways of working

### Join the videos (the default)

- **Story order.** Files follow the recording date written inside them, then the date in the file name, then the date of the file (ignored when it is just the moment of the choice), then the natural order of the names. Drag a file, or use its arrows, to change the order.
- **Each file is one block.** Pieces of different files are never mixed. A file is one continuous passage, or a few in their own order if something in the middle was removed.
- **Only the useless goes:** dark, covered or shaken beginnings and ends, long dark or unusable stretches, long stretches where nothing moves and nothing is heard, and duplicate takes, of which the better one stays. The film lasts as long as the material needs.
- **No cut in the middle of a word.** Cuts fall in pauses between voices and, as far as possible, where the picture rests. Speech is kept even over bad pictures.
- **The original sound leads.** Files are brought to the same loudness (ITU-R BS.1770, about -17 LUFS) and cross for an instant at each join, without clicks. Music is off; if you add it, it stays low and steps back under voices.
- **Clean joins.** A straight cut, or a half-second dissolve where the date jumps by more than 20 minutes. Shape and frame rate follow most of the material; files of another shape are shown whole on a blurred background. Exposure and colour cast are evened out slightly.
- **You see what was done.** Every file has a bar with what was kept and removed, why, and a button to put each part, or the whole file, back. "Keep everything" joins the files in full.
- **An optional length** (30 s to 5 min) is met by leaving out the weakest stretches, a little from every file; no file disappears and no sentence is cut, even if the film ends up longer than asked.
- **No needless loss.** When files come from the same camera and are kept in full, the "Original" quality copies the pictures as they are and only makes the sound again.

### Beat montage

Short moments, mixed and cut to the music. ZacZac measures sharpness, exposure, movement and speech, leaves out what is blurry, dark or duplicated, finds the beat and puts every cut on it. Five styles (Party, Travel, Memories, Cinema, Story), three lengths (15, 30, 60 s), three formats, six original tracks or a song of yours, transitions and colour looks. Afterwards you can move, replace, remove, shorten or lengthen any moment, or ask for **another version**.

## Privacy

Everything happens on the device. Photos and videos are never uploaded: there is no server code at all, only static files. There are no accounts, cookies, ads or analytics, and the page's Content Security Policy stops it from contacting any other site. The browser's local storage keeps only the language and the last style, length and format.

## Browser support

| Browser | Reading clips | Saving |
|---|---|---|
| Chrome, Edge, Samsung Internet and others based on recent Chromium | WebCodecs | MP4 (H.264 + AAC) |
| Safari 16.4 or later (iPhone, iPad, Mac) | WebCodecs or `<video>` | MP4 (H.264 + AAC) |
| Firefox for desktop | WebCodecs or `<video>` | MP4, or WebM where there is no H.264 encoder |
| Browsers without WebCodecs, such as Firefox for Android | `<video>` | recorded in real time with MediaRecorder |

The table follows the features each browser declares. The automatic tests run in Chromium, also with those features switched off to imitate the other rows; a beat montage was also made and saved in Firefox for desktop. **Safari and real phones have not been tested yet**, so reports are welcome.

Known limits:

- HEVC videos and HEIC photos open only where the browser supports them. The app says which files it could not open.
- What is useless and what is best is decided with image and sound measurements, not with a model that understands the scene: it can tell a sharp shot from a shaky one, not a birthday cake from a table.
- Voices are recognised by their rhythm. A whisper in a noisy place can be missed, and somebody singing can be taken for background sound. Two takes with the same picture but different words are both kept, and the app points them out.
- Files longer than 40 seconds are looked at closely at both ends and about once a second in the middle; their sound is followed in full.
- Order depends on the dates that phones write. Chats often delete them: then the names decide, and you can move the files.
- On songs with a very loose or strongly swung rhythm the detected beat can be off. If there is no clear beat, cuts fall at regular intervals.
- The work lives in the open page: closing it loses everything. Save the video first.
- Saving uses the phone's encoder; films of several minutes at 1080p take a while, more so on older phones. The time left is shown while saving, and you can cancel. Files are read and written in pieces, not loaded whole; without audio codecs in the browser, sound is decoded a minute at a time.
- HDR clips are converted to normal colours by the browser; the result depends on it.
- If the phone refuses 1080p, ZacZac tries again at 720p.

## Run, build, test, deploy

No framework and no bundler: `public/` is the app, in plain JavaScript modules.

```sh
npm install          # only for the vendored files and the tests
npm start            # http://localhost:8080
npm run vendor       # copy third-party files from node_modules to public/
npm run build        # regenerate public/sw.js: run it after every change in public/

npm test             # unit tests: merge, beat detection, planning, picture metrics, sound mix
npm run fixtures     # make the synthetic test media (needs ffmpeg and espeak-ng)
npm run test:e2e     # real imports, montages and exports in a headless browser, checked with ffprobe
npm run test:e2e -- merge choices copy               # only some scenarios
BASE=https://zaczac.pages.dev/ npm run test:e2e -- merge   # against a deployed copy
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
| `merge.js` | the merge: order, useless parts, safe cuts, takes, wanted length. Pure and deterministic |
| `plan.js` | the beat montage: selection, order, lengths, transitions. Pure and deterministic |
| `music.js` | the six tracks, synthesised note by note |
| `render.js` | draws each frame, for both preview and export |
| `player.js`, `export.js`, `parts.js` | preview; encoding, copying, muxing and the recording fallback; the file being written |
| `project.js`, `app.js`, `i18n.js` | state, interface, texts |

Decoded frames are never accumulated: at most a few per open clip, and only the clips on screen are open. A new version of the app is downloaded in full in the background and used from the next opening; a page with work in progress keeps its own version and offers to reload.

## Licence

[MIT](LICENSE). Third-party components, self-hosted and listed in [`public/licences.txt`](public/licences.txt):

- [Mediabunny](https://github.com/Vanilagy/mediabunny), MPL 2.0
- [@mediabunny/aac-encoder](https://github.com/Vanilagy/mediabunny/tree/main/packages/aac-encoder), MPL 2.0, containing FFmpeg's AAC encoder, LGPL 2.1 or later (loaded only when the browser has no AAC encoder)
- [Bricolage Grotesque](https://github.com/ateliertriay/bricolage), SIL OFL 1.1
