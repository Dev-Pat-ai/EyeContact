# Third-party notices

| Component | License and source |
| --- | --- |
| MediaPipe Tasks Vision, 1.4.0 | Apache 2.0. [Source](https://github.com/google-ai-edge/mediapipe) · [License text](third-party/tasks-vision-LICENSE.txt) · [Upstream notices](third-party/tasks-vision-NOTICE.txt) |
| Google Face Landmarker float16/1 model bundle | Apache 2.0 for the three model components. [Pinned weights](https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task) · [BlazeFace detector model card](https://storage.googleapis.com/mediapipe-assets/MediaPipe%20BlazeFace%20Model%20Card%20%28Short%20Range%29.pdf) · [FaceMesh V2 model card](https://storage.googleapis.com/mediapipe-assets/Model%20Card%20MediaPipe%20Face%20Mesh%20V2.pdf) · [Blendshape V2 model card](https://storage.googleapis.com/mediapipe-assets/Model%20Card%20Blendshape%20V2.pdf) |
| Mediabunny, 1.66.7 | MPL 2.0. [Corresponding TypeScript source](https://registry.npmjs.org/mediabunny/-/mediabunny-1.66.7.tgz) · [Upstream repository](https://github.com/Vanilagy/mediabunny) · [License text](third-party/mediabunny-LICENSE.txt) |
| React and React DOM, 19.3.1, and Scheduler | MIT. [React source](https://github.com/facebook/react) · [React license](third-party/react-LICENSE.txt) · [React DOM license](third-party/react-dom-LICENSE.txt) · [Scheduler license](third-party/scheduler-LICENSE.txt) |
| Vite and the React plugin | MIT. [Vite source](https://github.com/vitejs/vite) · [Vite license](third-party/vite-LICENSE.txt) · [React plugin](https://github.com/vitejs/vite-plugin-react) |
| Intel `gaze-estimation-adas-0002` | Apache 2.0. [Model and source weights](https://github.com/openvinotoolkit/open_model_zoo/tree/master/models/intel/gaze-estimation-adas-0002), [license](gaze/LICENSE.open-model-zoo.txt) |
| ONNX Runtime Web, 1.31.1 | MIT. [Source](https://github.com/microsoft/onnxruntime/tree/v1.31.1), [license](gaze/LICENSE.onnxruntime.txt), [upstream notices](gaze/ThirdPartyNotices.onnxruntime.txt) |
| TypeScript | Apache 2.0. [Source and license](https://github.com/microsoft/TypeScript/blob/main/LICENSE.txt) |

`npm run setup` copies the dependency licenses that ship with installed packages. The Intel model's FP16 OpenVINO IR from Open Model Zoo 2023.0 was converted to ONNX opset 17 with `openvino2onnx` 1.1.0 and ONNX 1.18.0. The gaze warp is implemented in the app.
