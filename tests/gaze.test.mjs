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

function fixture({ blink = false, yaw = 0, irisX = 41, irisY = 50, contrast = 130, dark = 40, glare = false } = {}) {
  const landmarks = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5, z: 0 }))
  const pixels = new Uint8ClampedArray(W * H * 4)
  const aperture = blink ? 3 : 13
  for (const [eye, origin] of origins.entries()) {
    const add = (id, x, y) => { landmarks[id] = { x: x / W, y: y / H, z: 0 } }
    const curve = (u) => Math.sin(Math.PI * u) * aperture
    upper[eye].forEach((id, i) => add(id, origin + width * i / 8, 50 - curve(i / 8)))
    lower[eye].forEach((id, i) => add(id, origin + width * i / 8, 50 + curve(i / 8)))
    const cx = origin + irisX
    const iris = eye ? 473 : 468
    add(iris, cx, irisY)
    for (const [i, [x, y]] of [[10, 0], [0, 10], [-10, 0], [0, -10]].entries()) {
      add(iris + i + 1, cx + x, irisY + y)
    }
    for (let y = 35; y <= 65; y++) {
      for (let x = origin; x <= origin + width; x++) {
        const lid = curve((x - origin) / width)
        const radius = Math.hypot(x - cx, y - irisY)
        const irisShade = radius < 4 && contrast >= 12 ? dark * 0.55 : dark
        const value = Math.abs(y - 50) < lid ? (radius < 10 ? (glare && radius < 6 ? 230 : irisShade) : dark + contrast) : 128
        pixels.set([value, value, value, 255], (y * W + x) * 4)
      }
    }
  }
  const result = {
    faceLandmarks: [landmarks],
    faceBlendshapes: [{ categories: [{ categoryName: 'eyeBlinkLeft', score: blink ? 0.9 : 0 }] }],
    facialTransformationMatrixes: [{ data: [
      Math.cos(yaw), 0, Math.sin(yaw), 0, 0, 1, 0, 0, -Math.sin(yaw), 0, Math.cos(yaw), -30, 0, 0, 0, 1,
    ] }],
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
  let sumX = 0, sumY = 0, count = 0
  for (let y = 37; y <= 63; y++) {
    for (let x = origin + 18; x <= origin + 58; x++) {
      if (pixels[(y * W + x) * 4] < 32) { sumX += x; sumY += y; count++ }
    }
  }
  return { x: sumX / count, y: sumY / count }
}

function settled(options = {}, strength = 'gentle', direction) {
  const correction = new GazeCorrection()
  for (let frame = 0; frame < 8; frame++) {
    const { context, pixels, result } = fixture(options)
    const before = pixels.slice()
    const decision = correction.apply(context, result, frame / 30, strength, direction)
    if (frame === 7) return { correction, pixels, before, decision }
  }
}

test('both irises move toward the lens, including mirrored gaze, with the exterior untouched', () => {
  for (const [irisX, direction] of [[41, -1], [29, 1]]) {
    const { before, pixels, decision } = settled({ irisX })
    assert.equal(decision.reason, null)
    assert(decision.afterPx < decision.beforePx)
    for (const x of origins) {
      const shift = (irisCenter(pixels, x).x - irisCenter(before, x).x) * direction
      assert(shift > 2.5 && shift < 6, `Expected a visible bounded shift, received ${shift}`)
    }
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      if (origins.some((origin) => x > origin && x < origin + width) && y > 37 && y < 63) continue
      const i = (y * W + x) * 4
      assert.equal(pixels[i], before[i])
    }
  }
})

test('downward gaze moves up and Stronger applies more movement on a still face', () => {
  const { pixels, before, decision } = settled({ irisX: 35, irisY: 56 })
  assert.equal(decision.reason, null)
  assert(decision.appliedPx.y < -2)
  assert(irisCenter(before, origins[0]).y - irisCenter(pixels, origins[0]).y > 1.6)
  const a = settled({ irisX: 46 }).decision
  const b = settled({ irisX: 46 }, 'stronger').decision
  assert(b.appliedPx.x < a.appliedPx.x - 1.8)
  assert(b.afterPx < a.afterPx)
})

test('a slight head turn shifts the target in the opposite direction, including the packed column-major transform', () => {
  for (const yaw of [-0.15, 0.15]) {
    const { correction } = settled()
    const { context, result } = fixture({ yaw, irisX: 35 })
    const matrix = result.facialTransformationMatrixes[0].data
    result.facialTransformationMatrixes[0].data = matrix.map((_, i) => matrix[(i % 4) * 4 + Math.floor(i / 4)])
    const frame = correction.apply(context, result, 1, 'gentle')
    assert.equal(Math.sign(frame.proposedPx.x), -Math.sign(yaw))
  }
})

test('blinks, strong turns, poor eye contrast, and glare leave source pixels untouched', () => {
  for (const [options, reason] of [
    [{ blink: true }, 'blink'], [{ yaw: 0.56 }, 'head-turn'],
    [{ dark: 16, contrast: 5 }, 'eye-detail'], [{ glare: true }, 'eye-detail'],
  ]) {
    const { correction } = settled({}, 'stronger')
    const { context, pixels, result } = fixture(options)
    const before = pixels.slice()
    assert.equal(correction.apply(context, result, 8 / 30, 'stronger').reason, reason, JSON.stringify(options))
    assert.deepEqual(pixels, before)
  }
  assert.equal(settled({ dark: 18, contrast: 38 }).decision.reason, null)
})

test('camera-relative gaze redirects both irises and preserves blinks and deliberate glances', () => {
  const direction = { x: 0.16, y: 0.13, z: 0.9785 }
  const { pixels, before, decision } = settled({ irisX: 35 }, 'gentle', direction)
  assert.equal(decision.reason, null)
  for (const origin of origins) {
    const initial = irisCenter(before, origin)
    const corrected = irisCenter(pixels, origin)
    assert(initial.x - corrected.x > 1.5)
    assert(initial.y - corrected.y > 1.2)
  }
  for (const [options, gaze, reason] of [
    [{ blink: true }, direction, 'blink'],
    [{}, { x: -0.17, y: -0.28, z: 0.9448 }, 'large-gaze'],
    [{}, { x: 0.02, y: -0.02, z: 0.9996 }, 'near-lens'],
  ]) {
    const frame = settled(options, 'gentle', gaze)
    assert.equal(frame.decision.reason, reason)
    assert.deepEqual(frame.pixels, frame.before)
  }
})
