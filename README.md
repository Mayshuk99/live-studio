# Live Studio

Your own live production and streaming program for Windows.

- **Cameras:** captures directly from Blackmagic capture cards (DeckLink, Intensity, UltraStudio).
- **Shots:** create shots with pan and zoom framing, picture-in-picture, and smooth on-air moves.
- **Graphics and picture:** labels (lower thirds, titles, corner tags), plus exposure and color correction per camera.
- **Speaker captions:** one-click name captions for whoever is speaking.
- **Before service and ending:** a before-service video that plays once or loops, then fades into the camera, plus a closing video.
- **Shortcuts:** set your own key for every action.
- **Audio:** a mixer for your SSL audio interface, camera audio and video files, with VST3 plug-ins (e.g. Waves) on the master, on every input and on every recording track.
- **Output:** streams to YouTube (and Facebook or any RTMP / SRT server at the same time) and records to MP4, with up to 5 extra sound tracks (OBS-style: the pulpit alone, the room…); ISO recording puts every camera in its own ProRes / MJPEG / H.264 file.
- **Network sources:** NDI, SRT and RTSP pictures as cameras (native engine).
- **Files:** almost any video, picture or sound file (MOV/ProRes, AVI, WMV, MPEG, MXF, HEIC, TIFF, PSD, RAW, AIFF, WMA …) — what the player cannot play is converted once, by itself.
- **Slides:** PDF, PowerPoint (with PowerPoint or LibreOffice on the computer) and text (TXT, RTF, Word, ODT) as slides, stepped with the buttons or a presentation clicker (Page Up / Page Down).
- **Updates:** installs from a normal `Setup.exe`; tells you about new versions and installs them when you choose.
- **SoftProjector Pro:** tells SoftProjector Pro on the same network (or computer) how the service is going — the opening video's time left and the moment the cameras go on air (UDP port 47390) — so its stage display shows LIVE IN … / LIVE ON AIR by itself; it tells Live Studio when it shows words (UDP 47391): a reminder pops up when they are not on the stream, and **AUTO WORDS** takes the shot with its input by itself for songs and for Bible verses its listener heard the pastor say or read, and goes back to the camera when the words are gone. When SoftProjector plays a video, a pop-up here counts down its time left (with a button to take its input), and when it ends while on the stream Live Studio fades back to the camera.
- **Words from SoftProjector Pro over the network (1.77):** with SoftProjector Pro 3.4.2 or newer and its Settings → Live Studio → “Send the words over the network” on, the words lie over your cameras without a video cable. While words are up but not on the stream they wait in Preview, over the live shot, and Preview flashes: TAKE or SHOW WORDS NOW puts them on. A shot picked by hand stays in Preview. The words never cover a name or title at the bottom, the ticker, a picture there or a slide (e.g. the donation slide): they wait and go on by themselves when it is gone; SHOW WORDS NOW takes a name off first. (Or a third screen beside Preview and Live, or a small window: Settings → SoftProjector Pro.) Under the screens are two toggles. **AUTO**: a Bible verse the pastor said or is reading goes on by itself, and comes off when it is cleared or after a minute (Settings → SoftProjector Pro). **SHOW WORDS NOW**: what SoftProjector shows goes on or comes off; songs pop up and wait for it, and it turns itself off with the next song. Without the network words AUTO WORDS switches to the video input as before.
- **Messages between the computers (1.84):** 💬 at the top sends a short text to SoftProjector (3.6.5) or Service Player; it pops up there and stays until it is answered, and the same comes back here. No sound. `church-chat.js` and `renderer/chat-box.js` are the same files in all three programs (UDP 47396). The time left of SoftProjector's video is shown with AUTO WORDS off too.
- **A line shows how long the words still stay, with KEEP (1.82):** SoftProjector Pro 3.5.1 keeps a Bible verse on the stream some seconds after Esc (and any words after Shift+F4); a line on SHOW WORDS NOW runs down meanwhile, and a pop-up at the bottom right has KEEP THE WORDS ON.
- **The pictures do not jump when the limiter works (1.81):** in the row with SHOW WORDS NOW the LIMIT and DYN buttons keep their size and show only the number (−0.4) while they work; before, the longer text made the row two lines high and moved Preview and Live for a moment.
- **No empty bar from the translation page (1.80):** while the page has no words (a pause, before the first words, connecting) or only says “Song”, it fades out by itself and comes back with the next words.
- **A video behind the holding slide (1.83):** Design the holding slide → Background → a video plays round and round behind the texts and the clock (its sound off unless wanted). A file that was moved or renamed says so, with “Find the file…”.
- **SoftProjector's words in a shot of their own (1.79):** the words that come over the network are on one shot — the camera with the words on it, made by itself at the end of the row; the dashboard stays as it was. AUTO WORDS (Bible verses), the pop-up and “back to the camera” work with it. A song and the translation page are never on together: the translation goes off while the song's words are on the stream and comes back after it. Any shot can have them (shot editor). The way of 1.77 (over any camera, SHOW WORDS NOW) is a choice in Settings → SoftProjector Pro.
- **Smooth change from verse to verse (1.85):** SoftProjector's words page changes at once and Live Studio takes only the finished picture; the native engine goes from one to the next in every frame of the stream — Glide up (default) or Dissolve, Settings → SoftProjector Pro → From verse to verse — and the shade behind them stays. (Before, each step of the page's own fade was a full picture on its way from the page to the graphics card, and they did not come evenly.)
- **Words always in Preview while they wait (1.85.1):** whenever SHOW WORDS NOW flashes, Preview shows the words — over the camera picked there (TAKE then takes that shot with the words), or higher up when a name, title or slide is waiting for TAKE.
- **The presentation in a box (1.85):** Settings → SoftProjector Pro → “🖥 Presentation in a box” makes a camera shot with SoftProjector's slides (the second capture card) in a box and puts it in Preview. ✥ Box under Preview: drag it, pull any corner, or the size and place buttons; “Any shape” lets go of 16:9. A live shot's box moves on air. AUTO WORDS treats it as a camera shot.
- **Words beside the pastor while the translation is on (1.78):** Live Studio tells SoftProjector Pro 3.4.7 or newer when its own translation page is on the stream; the words that come over the network then go on one side above the translation, else they are at the bottom.
- **Remote control from SoftProjector Pro (1.67):** with Settings → SoftProjector Pro → “Let SoftProjector Pro on the projector computer see and control Live Studio” on, SoftProjector Pro 3.0.97+ (its 🎥 tab) shows the Program picture and presses Live Studio's buttons — shots, TAKE / CUT, GO LIVE, REC, FADE TO BLACK, AUTO WORDS, START / END SERVICE, names and titles (the same actions as the keyboard shortcuts and Stream Deck). TCP 47392 on the local network, only for a computer paired once with the 6-digit code shown there (each then has its own 256-bit key; requests are signed, good once for 30 s; 10 wrong codes in a minute shut an address out for a minute; web pages are refused). Every press shows here (📡) and goes into the log. `remote-server.js`, tested by `node scripts/remote-selftest.js`.

---

## 1. Get the installer (one time, about 15 minutes)

The installer is built for free on GitHub's Windows computers. You need a free GitHub account.

1. Sign in at github.com, click **New repository**, name it `live-studio`, and choose **Public**.
   Public lets installed copies download updates without a password. Your stream key is never in the code.
2. Put this project into the repository. The easiest ways:
   - Ask Claude to push it for you after you connect GitHub.
   - Or use **GitHub Desktop**: *File → Add local repository*, choose this folder, then *Publish*.
     Make sure the hidden `.github` folder is included, because it holds the build recipe.
3. On GitHub, open the **Actions** tab and enable workflows if asked.
4. Click **Build Windows installer**, then **Run workflow**, type `1.0.0`, and click **Run**.
5. After about 10 minutes, open **Releases** on the right side of the repository page and download `Live-Studio-Setup-1.0.0.exe`.

### Alternative: build it on the streaming PC itself
Double-click **`build-installer.bat`**. It asks you to install Node.js once if it isn't there yet. After about 5 minutes, `dist\Live-Studio-Setup-x.y.z.exe` appears.
Installers built this way work fine. Automatic updates still come from the GitHub releases described above.

## 2. Prepare the streaming computer

1. Install **Blackmagic Desktop Video** (free, from blackmagicdesign.com → Support).
   In *Blackmagic Desktop Video Setup*, set each input to your camera's format (for example 1080p30) or turn on automatic format detection.
2. Install the **SSL USB audio driver** for Windows from SSL's website (Support → SSL 2 / SSL 2+ / SSL 12).
3. Run `Live-Studio-Setup.exe`. The installer isn't code-signed yet, so Windows may show "Windows protected your PC". Click **More info → Run anyway**.

## 3. First start

- Live Studio finds your Blackmagic inputs and creates a camera for each, with a *wide* and a *close* shot.
- If an SSL interface is connected, it adds **Mic 1** and **Mic 2**.
- Open **⚙ Settings → YouTube** and paste your stream key. In YouTube Studio it's under *Create → Go live → Stream*.
- Pick an encoder in Settings. Use *NVIDIA*, *Intel* or *AMD* if your PC has one, since it leaves the processor free.

## Service flow

- **Holding screen:** a clock (or a countdown to a start time or to your YouTube event) shows from the moment Live Studio opens, so you can go live early.
- **START SERVICE** (`Ctrl+S`): goes live if you aren't yet, starts recording, plays your opening video, then fades to your camera.
- **END SERVICE** (`Ctrl+E`): plays your closing video, goes back to the holding screen (or black), stops recording, and ends the stream after a delay you choose. You can cancel that with *Keep streaming*.
- **⚙ Edit** in the Service panel chooses the videos, fade lengths, camera and each of these steps.
- **Service log (1.72.2):** one log of the service from the three computers — Live Studio's program picture, stream, recording, graphics, captions, AUTO WORDS and timecode marks; SoftProjector's screens (each slide, verse, stage-only verse, video, translation, black); Church Cameras' ATEM (every program change, the video input too), camera moves and NOW of the plan. Each computer keeps the whole day in `service-log/YYYY-MM-DD.jsonl` (the others' events come over UDP 47395; a missed one is asked for again) and 📜 Log in the Service plan panel opens it as a page with a timeline. For a future automatic mode: what the people did, and when.
- **Service plan (1.72):** one plan for the three computers — SoftProjector Pro 3.0.99+ (projector), Live Studio and Church Cameras 1.10+. The program saved in 📄 Program… (typed, or from a photo / PDF / Word file) is shared as the plan; a plan read in on another computer becomes the program here (its parts are the names offered for the Space marks). The Service panel shows NOW / NEXT with ✓ Next part; 📋 Plan at the top opens the whole plan with ticks in a window of its own. Naming a mark with a part makes that part NOW (the one before is ticked off); a song or verse SoftProjector shows does the same there. NOW and every tick show on all three (the last change wins, part by part). UDP 47394 on the local network; `service-plan.js` (the same file in the three programs). 1.72.1: old Word files (.doc) are read too, and a Word table row is one line. `.github/workflows/ocr-pack.yml` publishes the photo reader (tesseract.js, Russian + English) as the prerelease `ocr-pack-v1` for SoftProjector Pro 3.1.1+, which downloads it once.

## YouTube connection

Click **Connect…** in the Service panel. The window walks through a one-time Google setup (about 10 minutes: a free Google Cloud project with the YouTube Data API and a *Desktop app* sign-in key). After that, Live Studio:
- lists your upcoming scheduled events and fills in the stream key when you pick one,
- shows whether YouTube is receiving your stream (good / OK / poor) and the viewer count,
- starts the event on YouTube after START SERVICE and ends it after END SERVICE.

## Pictures: logo and seasonal decorations

In **Titles & Graphics**, click **+ Picture**, then **Import picture…** (a PNG with a transparent background works best). Choose a corner, centre or full screen (for a frame or border), plus size, distance from the edge, opacity and fade. Click the 🖼 tile to show or hide it. It stays on through shot changes and is still on the next time you open Live Studio. You can also tick it per shot in Shot Framing, or give it a key.

## Web page overlays (live translation)

In **Titles & Graphics**, click **+ Web page** and paste the link of your live translation page. Live Studio loads the page in the background and puts it over the video, like a browser source.
- Choose where it sits: bottom third, top, full screen, a side, or custom.
- **See-through page background** makes the page's own background invisible. **Remove a colour** keys out a solid background, such as black or green.
- Set the text size, opacity, fade speed and updates per second. Under *Advanced* you can add custom CSS to restyle the page.
- **On air:** click the 🌐 tile (or give it a key in Keyboard shortcuts). It then stays on screen through every shot change until you turn it off.
- **Per shot:** in Shot Framing, tick the page under *Web pages on this shot* so it appears automatically whenever that shot is live.
- The page's own sound is muted.

## Audio

- The master section shows peak and RMS levels with peak hold and clip lights, plus a **phase (mono check)** meter and stereo picture, and loudness in LUFS (YouTube aims for about −14).
- **MONO** lets you listen in mono on your headphones only.
- **⏱ Sync test** measures how far the capture card's sound and picture are apart: clap in front of the camera, and it sets the audio delay to fix it.
- **Plug-ins (FX):** VST3 plug-ins on the master (DYN → PLUG-INS) and, in 🎚 Mixer, on each input and each recording track (the **FX** button on its row). Each place has its own chain, top to bottom. With plug-ins the sound runs about 50 ms behind (plus the plug-ins' own delay); all inputs wait alike and the master and the tracks wait alike, so everything stays lined up, and the picture is delayed to match.

### Recording tracks (like OBS)

Track 1 is the program: what the stream and the recording's first sound track carry. In **🎚 Mixer → Recording tracks**, tick tracks 2–6 to put more sound tracks into the same MP4 file, and name them (for example *Pulpit* and *Room*). On each input row, the numbered buttons send that input to those tracks (after its fader, as well as to the program). Each track has its own fader, mute and plug-ins (FX), which change only that track, never the stream. The tracks follow fade to black. They are recorded with the native engine; editors such as DaVinci Resolve or Premiere show each as its own audio track (most players play only the first).

## 4. Running a show

| Do this | How |
|---|---|
| Put a shot in Preview (next) | Click it, or press `1`–`9` |
| Send Preview to air | **TAKE** (fade) or `Space`; **CUT** or `Enter` |
| Send a shot straight to air | Double-click it, or `Shift`+`1`–`9` |
| Move or zoom the frame | **Shot Framing** panel: drag the picture, scroll to zoom, or click a point to centre it. Changes to the live shot move smoothly on air. |
| Two screens | **▶ Run Show** has what you use during the service (video, audio, shots, speaker names, labels, videos). **🛠 Setup** has cameras, shot framing and color. |
| Design how labels look | **🎨 Design look…** on any label or in Speaker Names: font, size, colors, box, corners, position on screen, animation and fade speed, with a live preview. |
| Show or hide a label | **SHOW** button, or `F1`–`F8` |
| Caption the person speaking | **People** panel: double-click a name to show it, double-click again to hide it. Clicking another name swaps the caption. Keys `Alt`+`1`–`9`. Add people with the Name / Title row. |
| Before-service video | **Before Service** panel: **Import video…**, then choose *Play once* or *Loop until I start the service*. Pick which camera it fades into and how long the fade is. Press **▶ PLAY** (`I`). When looping, press **START SERVICE** (`S`) to fade into the camera. |
| Play the ending | **▶ PLAY ENDING**. It can fade to black and end the stream automatically. |
| Fade to black | **FADE TO BLACK** or `B` |
| Go live | **GO LIVE**. To end, click **END STREAM** twice. |
| Record | **● REC**. Files go to *Videos\Live Studio* as MP4. |
| Fix camera color | **Color & Exposure** panel. Zebra stripes on Preview show areas that are too bright. |
| Fix lip sync | Audio mixer → ⚙ on the mic → *Audio delay* (try 80–200 ms) |
| Set your own keys | Settings → **Edit keyboard shortcuts…** (or **⌨ Shortcuts…** under the switch buttons). Click *Change* and press any key or combination. Works with USB keypads and Stream Deck. |
| Video won't play (for example ProRes .mov) | Click **Convert to MP4** next to the file. |
| Arrange the screen | **▦ Layout**: drag panels, resize them, hide them, change text size and color. Presets are included. |
| Save a setup for another event | Settings → *Save show as…* / *Open show…* |

## 5. How updates work

1. A change is pushed to the `main` branch of the GitHub repository.
2. A new release is built when `package.json` gets a higher `"version"` (or by hand: **Actions → Build Windows installer → Run workflow**). GitHub Actions builds `Live-Studio-Setup-x.y.z.exe` and publishes it as a GitHub Release.
3. Installed copies look for new releases. What happens next is chosen in **Settings → About → Updates**:
   - **Tell me about a new version — I decide when to install it** (default): a bar says *Update x.y.z is available* with **Download & install** / **Later**. Nothing installs by itself.
   - **Never look by itself:** only when you press *Check for updates*.
   - **Automatic:** downloads in the background and installs when the app closes.
   The app never updates while streaming or recording.

---

## For developers

### Layout

```
main.js            desktop app (Electron main): window, settings, files, YouTube sign-in, updates,
                   the native engine and the VST host processes
preload.js         safe bridge between the interface and main.js (window.S)
streamer.js        FFmpeg command lines: YouTube stream (RTMPS/FLV), MP4 recording, capture cards (dshow),
                   own encoder settings for stream / recording (Wirecast-style presets)
native-engine.js   starts and talks to the native engine (engine/ → ls-engine.exe)
vst-host.js        starts and talks to the VST3 plug-in host (vsthost/ → ls-vst.exe)
renderer/
  index.html       interface shell
  styles.css       look and layout
  app.js           almost all of the interface: shots, switching, labels, service flow, settings,
                   outputs, audio panel, DYN (compressor / limiter / plug-ins / AUTO level), logs
  engine.js        classic engine: WebGL2 compositor (framing, color, chroma key, PiP, transitions, labels)
  audio.js         audio mixer (Web Audio): inputs, compressor, limiter, AUTO level, meters, LUFS
  vst-insert.js    the audio path to / from the VST host
  i18n.js          interface translation (swaps English texts on screen); i18n-ru.js = Russian texts
  bridge.js        browser stand-in for window.S, so the interface runs in plain Chrome for testing
  *-worklet.js, pcm-tap.js, ebml-scan.js   audio worklets (limiter, sync test, sound tap) and the
                   WebM/Matroska scanner for the shared encoder
engine/            native engine in Go (OBS-style): reads capture cards through FFmpeg, composites in YUV,
                   feeds the stream / recording encoders; `go test ./...` runs its tests. preview.go makes the
                   cameras' pictures for the window's monitors (area-averaged, YUV 4:2:0; size set in Settings →
                   Video output → Cameras on the screen); renderer/engine.js turns them into colour (u_yuv).
                   Sound has its own line to it (a local connection, opened by native-engine.js; main.go serveSound),
                   and every other command is carried out in order on a thread of its own, so a big picture being
                   sent or prepared never holds the sound up; audio.go keeps 0.4 s
                   of sound in reserve (the encoders delay the picture to match: SOUND_RESERVE_EXTRA_MS).
                   Pictures for it (slides, graphics) are made off the window's thread (natPix in renderer/app.js),
                   ahead of time; captions are drawn as just the band they cover (natBand).
                   encoder.go / nvenc_windows.go: the NVIDIA encoder called straight from the engine (OBS-style;
                   Settings → Video output → NVIDIA encoder inside the engine, off by default). No cgo: the driver's
                   structures are byte buffers laid out by nvenc_layout.go, generated from NVIDIA's header by
                   tools/nvlayout. The engine tests the encoder in a process of its own first (ls-engine --nvenc-test:
                   encodes, has FFmpeg decode it, compares the pictures) and falls back to FFmpeg's encoder whenever
                   anything is not right; FFmpeg then only copies the finished H.264 — handed over FLV-wrapped, each picture
                   with its time (flv.go) — next to the sound (engineCoded in
                   native-engine.js, engineEncoder in streamer.js)
vsthost/           VST3 host in C++ (CMake; the Steinberg VST3 SDK is downloaded by the build, not stored here)
media-import.js    bringing files in: which formats play as they are, FFmpeg conversion of the rest, PDF / PowerPoint
                   pages (Poppler's pdftoppm, downloaded by the build into resources/poppler; PowerPoint / LibreOffice),
                   text slides from TXT / RTF / DOCX / ODT
ndihost/           NDI helper in C++ (ls-ndi: lists and receives NDI sources for the native engine); only the NDI
                   SDK's MIT-licensed headers are here — the NDI Runtime comes with the free NDI Tools
i18n/              translation tools: extract.js, check.js, build.js, extra.tsv (English<TAB>Russian)
scripts/           self-tests run by the build: ffmpeg-selftest.js, engine-selftest.js, vst-selftest.js
.github/workflows/build.yml   the Windows build: FFmpeg download + test, Go engine build + test,
                   VST host build + test, electron-builder installer, GitHub Release
```

### Build and run

The real build is `.github/workflows/build.yml` (runs on `windows-latest`); follow its steps to build by hand.

- **Run from source on Windows** (Node.js 22): `npm install`, put `ffmpeg.exe` in `resources/ffmpeg/` (or on PATH), then `npm start`.
- **Native engine:** Go 1.22+ (the build uses 1.24), `go -C engine build -o ../resources/engine/ls-engine.exe .`
- **VST host:** Visual Studio 2022 + CMake; clone `steinbergmedia/vst3sdk` (tag `v3.8.1_build_84`) into `vsthost/vst3sdk` with the submodules `base pluginterfaces public.sdk cmake`, then `cmake -S vsthost -B vsthost/build -A x64` and `cmake --build vsthost/build --config Release --target ls-vst`; copy `ls-vst.exe` to `resources/vst/`.
- **NDI helper:** `cmake -S ndihost -B ndihost/build -A x64` and `cmake --build ndihost/build --config Release`; copy `ls-ndi.exe` to `resources/ndi/` (`ls-ndi --selftest` checks it).
- **Installer:** `npm run dist` (electron-builder, output in `dist/`).
- **Interface without Windows:** serve `renderer/` with any static server (e.g. `python -m http.server`) and open `index.html` in Chrome; `bridge.js` stands in for the desktop app (fake cameras with `--use-fake-device-for-media-stream`).

### Translations

The code is written in English. After adding interface text: add `English<TAB>Russian` lines to `i18n/extra.tsv`
(use `{0}`, `{1}` for parts that change), then `node i18n/build.js renderer/i18n-ru.js`. See `i18n/README.md`.

### Releasing

Raise `"version"` in `package.json` and push to `main`; the workflow builds and publishes `vX.Y.Z`.
