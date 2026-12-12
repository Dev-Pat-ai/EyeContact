import assert from 'node:assert/strict'
import test from 'node:test'
import { GazeCorrection } from '../src/gaze.ts'

const W = 240, H = 110
const width = 70
const origins = [25, 145]
const upper = [[33, 246, 161, 160, 159, 158, 157, 173, 133], [362, 398, 384, 385, 386, 387, 388, 466, 263]]
const lower = [[33, 7, 163, 144, 145, 153, 154, 155, 133], [362, 382, 381, 380, 374, 373, 390, 249, 263]]

globalThis.ImageData = class {
  constructor(data, width, height) { Object.assign(this, { data, width, height }) }
}

function fixture({ blink = false, turn = false } = {}) {
  const landmarks = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5, z: 0 }))
  const pixels = new Uint8ClampedArray(W * H * 4)
  const aperture = blink ? 3 : 13
  for (const [eye, origin] of origins.entries()) {
    const add = (id, x, y) => { landmarks[id] = { x: x / W, y: y / H, z: 0 } }
    const curve = (u) => Math.sin(Math.PI * u) * aperture
    upper[eye].forEach((id, i) => add(id, origin + width * i / 8, 50 - curve(i / 8)))
    lower[eye].forEach((id, i) => add(id, origin + width * i / 8, 50 + curve(i / 8)))
    const cx = origin + 41
    const iris = eye ? 473 : 468
    add(iris, cx, 50)
    for (const [i, [x, y]] of [[10, 0], [0, 10], [-10, 0], [0, -10]].entries()) {
      add(iris + i + 1, cx + x, 50 + y)
    }
    for (let y = 35; y <= 65; y++) {
      for (let x = origin; x <= origin + width; x++) {
        const lid = curve((x - origin) / width)
        const value = Math.abs(y - 50) < lid ? (Math.hypot(x - cx, y - 50) < 10 ? 40 : 170) : 128
        pixels.set([value, value, value, 255], (y * W + x) * 4)
      }
    }
  }
  const result = {
    faceLandmarks: [landmarks],
    faceBlendshapes: [{ categories: [{ categoryName: 'eyeBlinkLeft', score: blink ? 0.9 : 0 }] }],
    facialTransformationMatrixes: [{ data: [1, 0, turn ? 0.56 : 0, 0, 0, 1, 0, 0, 0, 0, 1, -30, 0, 0, 0, 1] }],
  }
  const context = {
    canvas: { width: W, height: H },
    getImageData(left, top, w, h) {
      const data = new Uint8ClampedArray(w * h * 4)
      for (let i = 0; i < h; i++) {
        const start = ((top + i) * W + left) * 4
        data.set(pixels.subarray(start, start + w * 4), i * w * 4)
      }
      return new ImageData(data, w, h)
    },
    putImageData({ data, width, height }, left, top) {
      for (let i = 0; i < height; i++) {
        pixels.set(data.subarray(i * width * 4, (i + 1) * width * 4), ((top + i) * W + left) * 4)
      }
    },
  }
  return { pixels, context, result }
}

function irisCenter(pixels, origin) {
  let sum = 0, count = 0
  for (let y = 39; y <= 61; y++) {
    for (let x = origin + 18; x <= origin + 58; x++) {
      if (pixels[(y * W + x) * 4] < 80) { sum += x; count++ }
    }
  }
  return sum / count
}

test('gaze warp moves both irises toward the lens and keeps the exterior untouched', () => {
  const correction = new GazeCorrection()
  for (let frame = 0; frame < 8; frame++) {
    const { context, pixels, result } = fixture()
    const before = pixels.slice()
    const changed = correction.apply(context, result, frame / 30, 'gentle')
    if (frame < 7) continue
    assert.equal(changed, true)
    for (const x of origins) {
      const shift = irisCenter(before, x) - irisCenter(pixels, x)
      assert(shift > 1 && shift < 5, `Expected a subtle shift, received ${shift}`)
    }
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (origins.some((origin) => x > origin && x < origin + width) && y > 37 && y < 63) continue
        const i = (y * W + x) * 4
        assert.equal(pixels[i], before[i])
      }
    }
  }
})

test('blinks and stronger head turns keep original pixels even after correction settles', () => {
  const correction = new GazeCorrection()
  for (let frame = 0; frame < 8; frame++) {
    const { context, result } = fixture()
    correction.apply(context, result, frame / 30, 'stronger')
  }
  for (const options of [{ blink: true }, { turn: true }]) {
    const { context, pixels, result } = fixture(options)
    const before = pixels.slice()
    assert.equal(correction.apply(context, result, 8 / 30, 'stronger'), false)
    assert.deepEqual(pixels, before)
  }
})
