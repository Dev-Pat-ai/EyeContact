# Eye Contact Studio

Record with your webcam and microphone or open a local video. Apply a gentle eye-contact adjustment, switch between the original and corrected versions at the same playback position, then download either file. The studio runs in the browser without an account, API key, backend, or cloud GPU.

## Run locally

Use Node.js 22.12+ (Node.js 20.19+ also runs the app and builds it).

```sh
npm ci
npm run dev
```

Open the localhost URL printed by Vite. Choose **Record Video** to open the camera preview, then start and stop the recording. **Retake** opens the camera again while keeping the last clip available until a new recording is saved. You can also choose **Upload Video** or drop a file into the preview. **Download original** saves the unmodified input.

Choose **Apply Eye Contact** to render a new version at the selected strength. Rendering processes decoded frames in a worker, so it can run faster or slower than playback. The progress bar follows the actual conversion. **Cancel processing** stops the current render. **Download** saves the same file you previewed.

## Production build

```sh
npm run build
npm run preview
```

Deploy the complete `dist/` directory on a static HTTPS host. Use HTTPS or localhost so the browser can access WebCodecs and camera permissions. Serve JavaScript with a JavaScript content type and the model and WASM as static files. The built app can be served under a subdirectory.

### Downloads and privacy

`npm ci` fetches the locked packages from npm. On the first dev or production build, `npm run setup` downloads Google's pinned [Face Landmarker float16/1 task bundle](https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task), verifies its SHA-256 checksum, and copies the package's WASM runtime to `public/vision/`. Run `npm run setup` directly to prepare these assets in advance. The task bundle is 3.76 MB and the WASM runtime is about 14.75 MB. Both are cached locally for development and served from the same origin as the app in production.

During use, the app requests the model and libraries from its own origin and handles clips in browser memory. Camera permission is requested when the user opens **Record Video**. A Content Security Policy restricts worker connections to the app origin and blocks MediaPipe's upstream metrics endpoint. The app has no media upload endpoint. Save any files you want to keep before closing the page.

## How correction works

[MediaPipe Face Landmarker](https://developers.google.com/edge/mediapipe/solutions/vision/face_landmarker) supplies landmarks, iris positions, blink scores, and a head transform. The app estimates a small common gaze offset from the two eyes, allowing for head direction and the face's position relative to the center of the frame. It then inverse-warps the original pixels within each eyelid contour. The displacement tapers at the lids and corners, preserves the individual eye shapes, and is capped even on **Stronger**. A timestamp-aware filter smooths jitter and resets on cuts, abrupt changes, and unreliable tracking. The app leaves closed eyes and other low-confidence frames alone and reports when an entire clip has no eligible frames.

[Mediabunny](https://mediabunny.dev/guide/converting-media-files) decodes, re-encodes, and muxes using the source timestamps. The app retains original audio tracks, copying audio packets when compatible and transcoding otherwise. It checks that the selected output can retain every audio track before rendering. It tries H.264/AAC MP4 first, then WebM with VP9 or VP8 and Opus when needed. The export keeps the display aspect ratio and source video timing. Audio transcoding can pad the container tail by roughly one audio packet.

## Browser support and quality

- **Tested on Windows with Chrome 159.** Current desktop Chrome and Edge are the intended browsers. Correction requires WebCodecs video decoding and encoding, OffscreenCanvas, WebAssembly SIMD, and WebGL 2 for the tracking runtime. Safari, Firefox, and other platforms can have different codec support and were not verified.
- H.264 MP4 and VP8/VP9 WebM are the recommended input formats. MOV or MKV files can also open when the browser and local decoder support their codecs. Audio tracks must be copyable or decodable and re-encodable for correction.
- Gaze correction is **experimental**. It favors a single near-frontal subject, good light, and small gaze deviations. The lens position is estimated without calibration. Very small faces, dark or partly hidden eyes, reflections, extreme gaze, and large head turns can limit the result. Visually subtle warping can still soften detail near the iris or leave some unwanted gaze in place.
- The corrected file is buffered in memory. Very long and high-resolution clips can exceed browser or device limits. The canvas exports in SDR. The corrected file contains the primary video track and all original audio tracks. Alternate video angles, subtitles, and other auxiliary tracks remain available in the original file.

## Validation

Run `npm test` with Node.js 22.12+ for the synthetic pixel tests. They check that both irises move toward the target, pixels outside the aperture stay intact, and blinks and strong head turns bypass the warp.

On the Windows Chrome production build:

- Imported MP4 and WebM, rejected a damaged file, canceled and reran rendering, sought in both previews while paused and while playing, and downloaded original and corrected files. The browser test observed zero requests leaving the app origin after the connection policy was enabled.
- A no-face clip produced a clear message and left export disabled. An odd-sized 1279 × 719 clip exercised the WebM fallback with VP9 and Opus at the original dimensions. A source with rotation metadata rendered upright at 720 × 960 and played through at normal speed.
- Recorded through Chrome's simulated camera and microphone, downloaded the raw audio/video recording, sought in it, rendered it, checked the corrected file for an audio track, and exercised retake and camera permission and missing-device errors. Physical webcam and microphone hardware were not tested.
- Played the original and corrected outputs and examined matched open-eye, blink, and head-turn frames on two licensed clips. At Gentle strength the blink clip adjusted 71 of 175 frames and the head-shake clip adjusted 55 of 186 frames. The matched frames show small iris changes with intact blinks and head movement. This limited sample does not establish quality on a wider range of subjects, glasses, or lighting.
- A 5.833-second MP4 fixture retained all 175 video frames and the same video duration. Independent inspection of the exported audio and video found the two audio tones and matching visual flashes at 1.2 and 4.5 seconds. The licensed WebM inputs produced MP4s with roughly 13–18 ms of extra container tail from AAC padding and no added video frames.

Test clips were used locally. [20140529 – Blinking](https://commons.wikimedia.org/wiki/File:20140529_-_Blinking.webm) is by Clément Bucco-Lechat under CC BY-SA 3.0. [Head Shake](https://commons.wikimedia.org/wiki/File:Head_Shake.webm) is by NMu11er under CC BY-SA 4.0.

See [third-party notices](public/THIRD_PARTY_NOTICES.md) for model and dependency licenses.
