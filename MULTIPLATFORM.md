# Track to Something: web, desktop and mobile

The Python app (`src/`, `main.py`) stays as the reference implementation. Beside it, an npm
workspaces monorepo runs the same analysis in TypeScript on every platform, with no backend:

| Folder | What | Stack |
| --- | --- | --- |
| `packages/core` | Analysis (FFT, 3 BPM detectors + consensus, key, 3-tier engine, 25 signals, 11 events), animation model, presets, output encoders (DDP, MIDI CC, ffmpeg args), SharedArrayBuffer ring | pure TS, vitest |
| `packages/visuals` | WebGL2 (GLSL ES 3.00) visual engine: backgrounds (image, video, plasma, gradient, tunnel, nebula), 23 effect parameters, feedback | TS, used by all three apps |
| `apps/web` | Studio: inputs, background, animation model editor, outputs | Vite, React 19, Mantine 8, AudioWorklet + Workers |
| `apps/desktop` | The web build in Electron + native outputs (SRT, RTMP, DDP lights) | Electron 45, esbuild, ffmpeg sidecar |
| `apps/mobile` | Expo dev build: mic or file in, photo or generated background, model editor | Expo SDK 58, RN 0.88, Redux Toolkit, react-native-audio-api, expo-gl |

The look and the launch / credits screens come from `@popuri/kit` (`../popuri-kit`, linked with `file:`).

## Scripts (from the repo root)

```sh
npm install                # packages + web + desktop (workspaces)
npm test                   # core tests
npm run dev:web            # http://localhost:47371
npm run build:web          # apps/web/dist
npm run desktop            # build web, start Electron on it
npm run dist:desktop       # installers (electron-builder)
npm --prefix apps/mobile install
npm run mobile             # Metro for the dev build (npx expo run:android / run:ios to build it)
npm run mobile:export      # JS bundles for both platforms
```

`apps/mobile` is not a workspace on purpose: React Native pins its own React version, which must
not be hoisted next to the web app's. Metro reads `packages/*` and `../popuri-kit` through
`watchFolders` and resolves every module from `apps/mobile/node_modules` only.

## Hosting the web build

Audio runs in an AudioWorklet that hands samples to a Worker through a SharedArrayBuffer, which
browsers only allow on a cross-origin isolated page. Serve `apps/web/dist` with:

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

The Vite dev and preview servers and the Electron `app://` protocol already send them.

## Architecture in one line per platform

- Web: AudioWorklet (mic, file, tab audio) -> SharedArrayBuffer ring -> analysis Worker (fast and
  medium tiers every 256 samples) -> nested BPM Worker every 3 s -> SignalBlock (seqlock) -> render
  loop (ModelRunner -> WebGL2) -> MediaRecorder / WebMIDI.
- Desktop: the same page from disk, plus WebCodecs H.264 (GPU) from the WebGL canvas, piped to
  ffmpeg which only remuxes to SRT (MPEG-TS) or RTMP; RGBA + NVENC/AMF/QSV/x264 as a fallback.
  System audio through the Windows loopback. DDP over UDP to WLED-style lights.
- Mobile: react-native-audio-api recorder or decoded file -> the same AnalysisEngine on the JS
  thread (BPM detectors spread over frames) -> expo-gl running the same WebGL2 engine.

## Stream format (desktop)

SRT: MPEG-TS, H.264 High, CBR 8 Mb/s, 1080p60 (720p and 540p selectable), GOP 1 s, no B-frames,
latency 50 to 120 ms (default 80). RTMP: H.264 (6 Mb/s at 1080p, 4.5 Mb/s at 720p) + AAC 160 kb/s, GOP 2 s. OBS reads
`srt://127.0.0.1:9000?mode=listener` directly as a Media Source.

## Measured (Windows laptop, AMD Radeon iGPU)

- Core: 23 tests pass. Engine incl. BPM and key on 44.1 kHz: ~7 % of one core in Node.
- Web (Chrome): 60 fps, 0.3 to 0.6 ms of main-thread work per frame, analysis ~8 to 11 % of a core.
- Desktop (Electron): splash to main window < 2 s, 60 fps, analysis 2 to 3 % CPU; SRT 720p60
  stream received by a local ffmpeg listener (H.264 1280x720, 60 fps, ~8 Mb/s).
- Mobile: tsc and `expo export` pass for Android and iOS; not yet measured on a device.

## Not done yet

- Spout2 / Syphon output: needs a native addon (electron-spout / node-syphon); the UI says so and
  points to SRT on 127.0.0.1 meanwhile.
- RTMP with audio is wired (s16le on ffmpeg's pipe 3) but untested against a live server.
- Mobile: recording the output, video backgrounds, MIDI out; analysis runs on the JS thread
  (to move to a worklet runtime if it costs frames on older phones).
- Bundling ffmpeg in the desktop installers (`apps/desktop/resources/`); today it uses the one on PATH.
