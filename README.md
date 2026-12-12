# Tingin · Eye Contact Studio

Record with your webcam and microphone or open a local video. Apply a gentle eye-contact adjustment, switch between the original and corrected versions at the same playback position, then download either file. The studio runs in the browser without an account, API key, backend, or cloud GPU.

## Run locally

Use Node.js 22.12+ (Node.js 20.19+ also runs the app and builds it).

```sh
npm ci
npm run dev
```

Open the localhost URL printed by Vite. Choose **Record Video** to open the camera preview, then start and stop the recording. **Retake** opens the camera again while keeping the last clip available until a new recording is saved. You can also choose **Upload Video** or drop a file into the preview. **Download original** saves the unmodified input.

Choose **Apply Eye Contact** to render at the selected strength. **Original** and **Corrected** share the playback position. In **Compare**, one set of controls plays, pauses, and seeks both videos side by side. Audio plays from the corrected preview. **Inspect an adjusted frame** opens Compare at a timestamp with measurable estimated iris movement.

The progress bar follows the actual conversion in the worker. **Cancel processing** stops the current render. **Download** saves the same file you previewed. After a strength change, the previous-strength preview stays labeled and its download stays disabled until a new render succeeds. Open **Processing details** for the frame counts, skip reasons, and a downloadable log.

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

[MediaPipe Face Landmarker](https://developers.google.com/edge/mediapipe/solutions/vision/face_landmarker) supplies face geometry, iris positions, and scores for blinks and up/down eye movement. [The correction engine](src/gaze.ts) estimates a lens direction from the head's forward axis, the face position, and the angle of the eye corners. Vertical correction combines the iris position within the opening with the up/down scores so eyelid shape alone does not drive pitch. The inverse warp anchors the movement at the iris, follows the original lid curves, and tapers at the lids and corners. **Stronger** raises the bounded gain and movement limits. A time-aware filter follows gaze changes and resets on cuts or unreliable tracking.

The original engine multiplied several confidence terms and then attenuated displacement again away from the center of the warp. Both strengths shared the same motion caps. [The original source](https://github.com/Dev-Pat-ai/EyeContact/blob/8481f4333acc87f2b2e30e8b58b8ca73394e12b1/src/gaze.ts) returned success when any pixel changed, even if the iris movement was negligible. [The updated renderer](src/render.ts) requires a sustained run of frames with meaningful movement toward its estimated target before it offers a corrected download. The diagnostic log separates face detection, eligible frames, actual pixel modification, and skips. Proposed and applied shifts are horizontal and vertical iris-anchor displacement in image pixels along the eye axes. Residuals estimate distance from the lens target. These values are a geometric proxy for gaze direction.

[Mediabunny](https://mediabunny.dev/guide/converting-media-files) decodes, re-encodes, and muxes using the source timestamps. The app retains original audio tracks, copying audio packets when compatible and transcoding otherwise. It checks that the selected output can retain every audio track before rendering. It tries H.264/AAC MP4 first, then WebM with VP9 or VP8 and Opus when needed. The export keeps the display aspect ratio and source video timing. Audio transcoding can pad the container tail by roughly one audio packet.

## Browser support and quality

- **Tested on Windows with Chrome 159.** Current desktop Chrome and Edge are the intended browsers. Correction requires WebCodecs video decoding and encoding, OffscreenCanvas, WebAssembly SIMD, and WebGL 2 for the tracking runtime. Safari, Firefox, and other platforms can have different codec support and were not verified.
- H.264 MP4 and VP8/VP9 WebM are the recommended input formats. MOV or MKV files can also open when the browser and local decoder support their codecs. Audio tracks must be copyable or decodable and re-encodable for correction.
- Gaze correction is **experimental**. It favors a single near-frontal subject, good light, and small gaze deviations. The lens position is estimated without calibration. Very small faces, dark or partly hidden eyes, reflections, extreme gaze, and large head turns can limit the result. Visually subtle warping can still soften detail near the iris or leave some unwanted gaze in place.
- The corrected file is buffered in memory. Very long and high-resolution clips can exceed browser or device limits. The canvas exports in SDR. The corrected file contains the primary video track and all original audio tracks. Alternate video angles, subtitles, and other auxiliary tracks remain available in the original file.

## Validation

**Automated checks.** Run `npm test` with Node.js 22.12 or newer. The pixel tests check left and right gaze, upward movement from a downward offset, strength differences, the sign of head-pose compensation, and protection around the eyelids. They also cover blinks, stronger head turns, glare, and two levels of low contrast. The Windows Chrome production build was exercised with uploads, cancellation and retry, simulated camera and microphone recording, retake, a denied permission, a damaged file, and a clip with no face. Matched-frame seeking, stale-download protection, and reprocessing at a different strength passed. The corrected download exactly matched the preview bytes, and the original download matched its input. The browser test observed zero outbound requests from the app during the workflow.

**Visual check and decoded export.** The [side-by-side evidence](docs/gaze-comparison.png) shows matched frames from the licensed source and downloads from both the previous Site and the updated build. At 0.333 and 8.400 seconds, local image matching around each iris measured about 6.75–7.00 px of horizontal movement, in opposite directions toward the lens estimate. The same patches in the previous export moved 0.25 and 1.75 px, respectively. A nearby unwarped face patch had the same small matching error in both exports. This measures movement in the decoded pixels. The two examples still show residual sideways gaze.

The 3.200-second MP4 sync fixture retained 96 video frames and both audible tone and visual flash onsets at 0.600 and 2.400 seconds at both strengths. An odd-sized VP9 clip exercised the WebM fallback, and both preview versions played through at normal speed. A darkened four-second excerpt still rendered locally, with 32 frames skipped for low eye contrast. The direct-to-camera control clip was declined because it showed no sustained useful correction. Downward direction was checked with known synthetic offsets. Heavy real-world downward gaze and eye occlusion remain difficult with a bounded warp. Physical recording hardware and browsers other than desktop Chrome were not verified.

The comparison image uses excerpts from [20140529 – Va et vient](https://commons.wikimedia.org/wiki/File:20140529_-_Va_et_vient.webm) by Clément Bucco-Lechat, licensed under [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/). The adapted frames and image are distributed under the same license. Matched frames from [Head Shake](https://commons.wikimedia.org/wiki/File:Head_Shake.webm) by NMu11er (CC BY-SA 4.0) were checked around blinks and turns. The direct-to-camera control was [Woman Looking at Camera and Blinking](https://www.pexels.com/video/woman-looking-at-camera-and-blinking-5336774/) by Andy Barbour, under the [Pexels License](https://www.pexels.com/license/). Test videos were kept outside the repository.

See [third-party notices](public/THIRD_PARTY_NOTICES.md) for model and dependency licenses.
