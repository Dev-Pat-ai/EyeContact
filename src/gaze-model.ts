import type { FaceLandmarkerResult, NormalizedLandmark } from '@mediapipe/tasks-vision'
import type { InferenceSession, Tensor } from 'onnxruntime-web/wasm'
import { headDirection, type GazeDirection } from './gaze'

const eyeSize = 60
const planeSize = eyeSize * eyeSize
const degrees = 180 / Math.PI

export class GazeModel {
  private readonly crop = new OffscreenCanvas(eyeSize, eyeSize).getContext('2d', { willReadFrequently: true })!
  private readonly left = new Float32Array(3 * planeSize)
  private readonly right = new Float32Array(3 * planeSize)

  private constructor(private readonly session: InferenceSession, private readonly TensorClass: typeof Tensor) {}

  static async load(assets: string) {
    const runtime = `${assets}/ort.wasm.min.mjs`
    const { env, InferenceSession, Tensor } = await import(/* @vite-ignore */ runtime) as typeof import('onnxruntime-web/wasm')
    env.wasm.numThreads = 1
    env.wasm.wasmPaths = {
      mjs: `${assets}/ort-wasm-simd-threaded.mjs`,
      wasm: `${assets}/ort-wasm-simd-threaded.wasm`,
    }
    const model = new URL('../gaze/gaze-estimation-adas-0002.onnx', `${assets}/`)
    const session = await InferenceSession.create(model.href, { executionProviders: ['wasm'] })
    return new GazeModel(session, Tensor)
  }

  private readEye(source: OffscreenCanvas, a: NormalizedLandmark, b: NormalizedLandmark, buffer: Float32Array) {
    const dx = (b.x - a.x) * source.width, dy = (b.y - a.y) * source.height
    const side = Math.hypot(dx, dy) * 1.6
    const x = (a.x + b.x) * source.width / 2 - side / 2
    const y = (a.y + b.y) * source.height / 2 - side / 2
    if (side < 10 || x < 0 || y < 0 || x + side > source.width || y + side > source.height) return null
    this.crop.drawImage(source, x, y, side, side, 0, 0, eyeSize, eyeSize)
    const { data } = this.crop.getImageData(0, 0, eyeSize, eyeSize)
    for (let i = 0; i < planeSize; i++) {
      buffer[i] = data[4 * i + 2]
      buffer[i + planeSize] = data[4 * i + 1]
      buffer[i + 2 * planeSize] = data[4 * i]
    }
    return new this.TensorClass('float32', buffer, [1, 3, eyeSize, eyeSize])
  }

  async estimate(source: OffscreenCanvas, result: FaceLandmarkerResult): Promise<GazeDirection | null> {
    const [face] = result.faceLandmarks
    const pose = headDirection(result.facialTransformationMatrixes[0]?.data)
    if (!pose || result.faceLandmarks.length !== 1 || face.length < 478) return null
    const left = this.readEye(source, face[362], face[263], this.left)
    const right = this.readEye(source, face[33], face[133], this.right)
    if (!left || !right) return null
    const roll = Math.atan2((face[263].y - face[33].y) * source.height, (face[263].x - face[33].x) * source.width)
    const poseAngles = Float32Array.of(Math.atan2(pose.x, pose.z) * degrees, -Math.asin(pose.y) * degrees, roll * degrees)
    const outputs = await this.session.run({
      left_eye_image: left,
      right_eye_image: right,
      head_pose_angles: new this.TensorClass('float32', poseAngles, [1, 3]),
    })
    const [x, y, z] = outputs[this.session.outputNames[0]].data as Float32Array
    const length = Math.hypot(x, y, z)
    // The model uses y-up and reports a negative z for gaze toward the camera.
    return Number.isFinite(length) && length > 0 && z < 0 ? { x: x / length, y: -y / length, z: -z / length } : null
  }

  close() {
    return this.session.release()
  }
}
