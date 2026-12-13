import type { FaceLandmarkerResult, NormalizedLandmark } from '@mediapipe/tasks-vision'

export type Strength = 'gentle' | 'stronger'
type Point = { x: number; y: number }
// Unit direction in screen coordinates, relative to the ray toward the lens.
export type GazeDirection = Point & { z: number }
export type SkipReason =
  | 'no-face' | 'multiple-faces' | 'tracking' | 'blink' | 'head-turn'
  | 'large-gaze' | 'near-lens' | 'eye-detail' | 'too-small' | 'unstable'
export type FrameDecision = {
  detected: boolean
  eligible: boolean
  reason: SkipReason | null
  proposedPx: Point | null
  appliedPx: Point | null
  beforePx: number | null
  afterPx: number | null
  gazeDegrees?: Point
}
type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D
type Eye = {
  corner: Point
  axis: Point
  width: number
  top: Point[]
  bottom: Point[]
  iris: Point
  radius: number
  gap: number
  midline: number
}

const contours = [
  {
    top: [33, 246, 161, 160, 159, 158, 157, 173, 133],
    bottom: [33, 7, 163, 144, 145, 153, 154, 155, 133],
    iris: 468,
    blink: 'eyeBlinkRight',
  },
  {
    top: [362, 398, 384, 385, 386, 387, 388, 466, 263],
    bottom: [362, 382, 381, 380, 374, 373, 390, 249, 263],
    iris: 473,
    blink: 'eyeBlinkLeft',
  },
]

const clamp = (x: number, min = 0, max = 1) => Math.min(max, Math.max(min, x))
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)
const ramp = (x: number, start: number, end: number) => {
  const t = clamp((x - start) / (end - start))
  return t * t * (3 - 2 * t)
}

function lidAt(lid: Point[], x: number) {
  for (let i = 1; i < lid.length; i++) {
    const a = lid[i - 1], b = lid[i]
    if (x <= b.x && b.x > a.x) return a.y + (b.y - a.y) * clamp((x - a.x) / (b.x - a.x))
  }
  return lid[lid.length - 1].y
}

function measureEye(points: Point[], contour: (typeof contours)[number]): Eye | null {
  const corner = points[contour.top[0]]
  const end = points[contour.top[contour.top.length - 1]]
  const width = distance(corner, end)
  if (width < 22 || end.x <= corner.x) return null
  const axis = { x: (end.x - corner.x) / width, y: (end.y - corner.y) / width }
  const project = (point: Point) => ({
    x: ((point.x - corner.x) * axis.x + (point.y - corner.y) * axis.y) / width,
    y: ((point.y - corner.y) * axis.x - (point.x - corner.x) * axis.y) / width,
  })
  const top = contour.top.map((index) => project(points[index])).sort((a, b) => a.x - b.x)
  const bottom = contour.bottom.map((index) => project(points[index])).sort((a, b) => a.x - b.x)
  const iris = project(points[contour.iris])
  const radius = points.slice(contour.iris + 1, contour.iris + 5)
    .reduce((sum, point) => sum + distance(point, points[contour.iris]), 0) / (4 * width)
  const upper = lidAt(top, iris.x), lower = lidAt(bottom, iris.x)
  if (iris.x < 0.21 || iris.x > 0.79 || radius < 0.075 || radius > 0.28 || !Number.isFinite(lower - upper)) return null
  return { corner, axis, width, top, bottom, iris, radius, gap: lower - upper, midline: (upper + lower) / 2 }
}

function eyePixel(eye: Eye, x: number, y: number): Point {
  return {
    x: eye.corner.x + (x * eye.axis.x - y * eye.axis.y) * eye.width,
    y: eye.corner.y + (x * eye.axis.y + y * eye.axis.x) * eye.width,
  }
}

function eyePatch(ctx: Context, eye: Eye) {
  const outline = [...eye.top, ...eye.bottom].map((point) => eyePixel(eye, point.x, point.y))
  const left = Math.max(0, Math.floor(Math.min(...outline.map((p) => p.x))) - 2)
  const top = Math.max(0, Math.floor(Math.min(...outline.map((p) => p.y))) - 2)
  const right = Math.min(ctx.canvas.width, Math.ceil(Math.max(...outline.map((p) => p.x))) + 2)
  const bottom = Math.min(ctx.canvas.height, Math.ceil(Math.max(...outline.map((p) => p.y))) + 2)
  if (right <= left || bottom <= top) return null
  return { left, top, image: ctx.getImageData(left, top, right - left, bottom - top) }
}

type Patch = NonNullable<ReturnType<typeof eyePatch>>

function irisConfidence(eye: Eye, { left, top, image }: Patch) {
  const pupil: number[] = [], surrounding: number[] = []
  let glare = 0
  for (let y = 0; y < image.height; y += 2) {
    for (let x = 0; x < image.width; x += 2) {
      const rx = left + x + 0.5 - eye.corner.x, ry = top + y + 0.5 - eye.corner.y
      const u = (rx * eye.axis.x + ry * eye.axis.y) / eye.width
      const v = (ry * eye.axis.x - rx * eye.axis.y) / eye.width
      const d = Math.hypot(u - eye.iris.x, v - eye.iris.y) / eye.radius
      if (d > 1.65 || v < lidAt(eye.top, u) + 0.012 || v > lidAt(eye.bottom, u) - 0.012) continue
      const i = (y * image.width + x) * 4
      const r = image.data[i], g = image.data[i + 1], b = image.data[i + 2]
      const luma = 0.21 * r + 0.72 * g + 0.07 * b
      if (d < 0.55) {
        pupil.push(luma)
        if (Math.min(r, g, b) > 208 && Math.max(r, g, b) - Math.min(r, g, b) < 34) glare++
      } else if (d > 1.04) {
        surrounding.push(luma)
      }
    }
  }
  if (pupil.length < 4 || surrounding.length < 4) return 0
  const percentile = (values: number[], q: number) => values.sort((a, b) => a - b)[Math.floor((values.length - 1) * q)]
  const dark = percentile(pupil, 0.35), light = percentile(surrounding, 0.63)
  return Math.min(ramp(light - dark, 7, 24), 1 - ramp(glare / pupil.length, 0.13, 0.35))
}

function aperture(eye: Eye, u: number) {
  const top = lidAt(eye.top, u)
  return { top, gap: lidAt(eye.bottom, u) - top }
}

function irisDestination(eye: Eye, shift: Point) {
  const start = aperture(eye, eye.iris.x)
  const t = (eye.iris.y - start.top) / start.gap
  const safeLeft = Math.min(0.24, eye.iris.x), safeRight = Math.max(0.76, eye.iris.x)
  const u = clamp(eye.iris.x + shift.x, safeLeft, safeRight)
  const next = aperture(eye, u)
  const goal = (eye.iris.y + shift.y - next.top) / next.gap
  // Leave room to resample on both sides of the pupil without crossing a lid.
  const dy = clamp(goal - t, -(t - 0.08) * 0.50, (0.92 - t) * 0.50)
  const v = t + dy
  const actual = { x: u - eye.iris.x, y: next.top + next.gap * v - eye.iris.y }
  return { u, v, dx: actual.x, dy, actual }
}

function bell(value: number, low: number, anchor: number, high: number, core: number) {
  return ramp(value, low, anchor - core) * (1 - ramp(value, anchor + core, high))
}

function remapAperture(value: number, original: number, target: number) {
  const low = 0.04, high = 0.96
  const core = Math.min(0.13, (Math.min(original, target, 1 - original, 1 - target) - low) * 0.55)
  if (value <= low || value >= high) return value
  if (value < target - core) return low + (value - low) * (original - core - low) / (target - core - low)
  if (value > target + core) return high - (high - value) * (high - original - core) / (high - target - core)
  return value + original - target
}

function warpEye(eye: Eye, { left, top, image }: Patch, dest: ReturnType<typeof irisDestination>) {
  const output = new ImageData(new Uint8ClampedArray(image.data), image.width, image.height)
  const margin = Math.max(0.011, 0.9 / eye.width)
  const xCore = Math.min(eye.radius * 0.52, Math.max(0.025, Math.min(dest.u - 0.06, 0.94 - dest.u) - 1.6 * Math.abs(dest.dx)))
  let changed = false
  for (let y = 1; y < image.height - 1; y++) {
    for (let x = 1; x < image.width - 1; x++) {
      const rx = left + x + 0.5 - eye.corner.x, ry = top + y + 0.5 - eye.corner.y
      const u = (rx * eye.axis.x + ry * eye.axis.y) / eye.width
      const v = (ry * eye.axis.x - rx * eye.axis.y) / eye.width
      if (u <= 0.06 || u >= 0.94) continue
      const here = aperture(eye, u)
      const clearance = Math.min(v - here.top, here.top + here.gap - v)
      if (clearance <= margin) continue
      const t = (v - here.top) / here.gap
      const support = bell(u, 0.06, dest.u, 0.94, xCore)
      const side = ramp(t, 0.035, Math.min(0.19, dest.v)) * (1 - ramp(t, Math.max(0.81, dest.v), 0.965))
      const su = u - dest.dx * support * side
      const fromLid = aperture(eye, su)
      // Translate the pupil core as a unit and redistribute the warp toward the lids.
      const st = t + (remapAperture(t, dest.v - dest.dy, dest.v) - t) * support
      const sv = fromLid.top + fromLid.gap * st

      // Keep the visible pupil and its highlights together. Use the aperture
      // warp for the surrounding iris and sclera, where the mapping meets the lids.
      const pupil = 1 - ramp(Math.hypot(u - dest.u, v - eye.iris.y - dest.actual.y) / eye.radius, 0.58, 0.88)
      const sourceU = su + (u - dest.dx - su) * pupil
      const sourceV = sv + (v - dest.actual.y - sv) * pupil
      const sourceLid = aperture(eye, sourceU)

      // Follow the original lid curves as pixels move across the eye, and feather the last pixel at the lid.
      const source = eyePixel(eye, sourceU, sourceV)
      const sx = source.x - left - 0.5, sy = source.y - top - 0.5
      const ix = Math.floor(sx), iy = Math.floor(sy)
      if (ix < 0 || iy < 0 || ix + 1 >= image.width || iy + 1 >= image.height) continue
      const tx = sx - ix, ty = sy - iy
      const from = (iy * image.width + ix) * 4, to = (y * image.width + x) * 4
      const nextRow = from + image.width * 4
      const opacity = ramp(Math.min(clearance, sourceV - sourceLid.top, sourceLid.top + sourceLid.gap - sourceV), margin, 2.15 * margin)
      for (let c = 0; c < 3; c++) {
        const a = image.data[from + c] * (1 - tx) + image.data[from + c + 4] * tx
        const b = image.data[nextRow + c] * (1 - tx) + image.data[nextRow + c + 4] * tx
        const sampled = a * (1 - ty) + b * ty
        output.data[to + c] = image.data[to + c] + opacity * (sampled - image.data[to + c])
        changed ||= output.data[to + c] !== image.data[to + c]
      }
    }
  }
  return changed ? output : null
}

export function headDirection(matrix: number[] | undefined) {
  if (!matrix || matrix.length !== 16) return null
  // MediaPipe's packed matrix omits the layout flag. The homogeneous last row has no translation.
  const rowMajor = Math.hypot(matrix[12], matrix[13], matrix[14]) < 1e-5
  if (!rowMajor && Math.hypot(matrix[3], matrix[7], matrix[11]) > 1e-5) return null
  const x = matrix[rowMajor ? 2 : 8], y = matrix[rowMajor ? 6 : 9], z = matrix[10]
  const length = Math.hypot(x, y, z)
  return length > 0 && z > 0 ? { x: x / length, y: y / length, z: z / length } : null
}

const strengthLimits = {
  gentle: { gain: 0.76, x: 0.093, y: 0.063 },
  stronger: { gain: 0.97, x: 0.128, y: 0.089 },
}

function follow(previous: number, desired: number, amount: number) {
  if (previous * desired <= 0) return desired * amount
  // A saccade must not leave the previous frame's larger correction applied to the new fixation.
  return Math.sign(desired) * Math.min(Math.abs(desired), Math.abs(previous + (desired - previous) * amount))
}

export class GazeCorrection {
  private last: { time: number; nose: Point; width: number; gaze: Point } | null = null
  private shift: Point = { x: 0, y: 0 }
  private visibility = 0

  reset() {
    this.last = null
    this.shift = { x: 0, y: 0 }
    this.visibility = 0
  }

  apply(ctx: Context, result: FaceLandmarkerResult, time: number, strength: Strength, direction?: GazeDirection | null): FrameDecision {
    const face = result.faceLandmarks[0]
    const pose = headDirection(result.facialTransformationMatrixes[0]?.data)
    const decision: FrameDecision = {
      detected: !!face, eligible: false, reason: null, proposedPx: null, appliedPx: null, beforePx: null, afterPx: null,
    }
    const skip = (reason: SkipReason, reset = true) => {
      if (reset) this.reset()
      return { ...decision, reason }
    }
    if (!face) return skip('no-face')
    if (result.faceLandmarks.length > 1) return skip('multiple-faces')
    if (!pose || face.length < 478 || direction === null) return skip('tracking')
    const { width, height } = ctx.canvas
    const points = face.map(({ x, y }: NormalizedLandmark) => ({ x: x * width, y: y * height }))
    const a = measureEye(points, contours[0]), b = measureEye(points, contours[1])
    const expression = result.faceBlendshapes[0]?.categories ?? []
    const score = (name: string) => expression.find((item) => item.categoryName === name)?.score ?? 0
    const blink = Math.max(score(contours[0].blink), score(contours[1].blink))
    if (blink > 0.49) return skip('blink')
    if (Math.abs(pose.x) >= 0.44 || Math.abs(pose.y) >= 0.40) return skip('head-turn')
    if (!a || !b || Math.min(a.width, b.width) / Math.max(a.width, b.width) < 0.63) return skip('tracking')
    if (Math.min(a.gap, b.gap) < 0.142) return skip('blink')
    const stableIris = (eye: Eye) => Math.abs(eye.iris.y - eye.midline) < 0.31 * eye.gap
    if (!stableIris(a) || !stableIris(b) || Math.abs(a.iris.x - b.iris.x) > 0.21) return skip('tracking')
    const poseGate = Math.min(1 - ramp(Math.abs(pose.x), 0.24, 0.44), 1 - ramp(Math.abs(pose.y), 0.23, 0.40))
    // The canthal line alone biases pitch when one lid is shaped differently from the other.
    // Use the aperture plus the independent up/down expression cue for confident vertical deviations.
    const lidPitch = ((a.iris.y - a.midline) + (b.iris.y - b.midline)) / 2 + 0.025
    const down = (score('eyeLookDownLeft') + score('eyeLookDownRight')) / 2
    const up = (score('eyeLookUpLeft') + score('eyeLookUpRight')) / 2
    const pitch = down - up
    const cue = Math.sign(pitch) * Math.max(0, Math.abs(pitch) - 0.15) * 0.23
    const cueWeight = 0.75 * ramp(Math.abs(pitch), 0.14, 0.36)
    const gaze = { x: (a.iris.x + b.iris.x) / 2, y: lidPitch * (1 - cueWeight) + cue * cueWeight }
    const axis = { x: (a.axis.x + b.axis.x) / 2, y: (a.axis.y + b.axis.y) / 2 }
    const center = { x: (points[33].x + points[263].x) / 2, y: (points[33].y + points[263].y) / 2 }
    const ray = { x: -(center.x - width / 2) / height, y: -(center.y - height / 2) / height }
    const xError = ray.x - pose.x, yError = ray.y + pose.y
    const target = {
      x: 0.5 + 0.36 * (xError * axis.x + yError * axis.y),
      y: 0.14 * (yError * axis.x - xError * axis.y),
    }
    let ex = target.x - gaze.x, ey = target.y - gaze.y
    let turn = 0
    if (direction) {
      const radius = a.radius + b.radius
      // The projected globe is roughly twice the iris radius. Convert the
      // camera-relative gaze vector to a displacement along the eye axes.
      ex = -radius * (direction.x * axis.x + direction.y * axis.y)
      ey = -radius * (direction.y * axis.x - direction.x * axis.y)
      turn = Math.atan2(Math.hypot(direction.x, direction.y), direction.z)
      const toDegrees = 180 / Math.PI
      decision.gazeDegrees = {
        x: Math.atan2(direction.x, direction.z) * toDegrees,
        y: Math.atan2(direction.y, direction.z) * toDegrees,
      }
    }
    const nose = points[1], eyeWidth = (a.width + b.width) / 2
    decision.beforePx = Math.hypot(ex, ey) * eyeWidth
    decision.afterPx = decision.beforePx
    if (turn >= 0.28 || Math.abs(ex) >= 0.23 || Math.abs(ey) >= 0.17) return skip('large-gaze')
    const limit = strengthLimits[strength]
    const angularGate = ramp(turn, 0.06, 0.101)
    const desired = {
      x: clamp(ex * limit.gain * (direction ? angularGate : ramp(Math.abs(ex), 0.017, 0.046)), -limit.x, limit.x),
      y: clamp(ey * limit.gain * (direction ? angularGate : ramp(Math.abs(ey), 0.013, 0.037)), -limit.y, limit.y),
    }
    decision.proposedPx = { x: desired.x * eyeWidth, y: desired.y * eyeWidth }
    if (Math.hypot(desired.x, desired.y) * eyeWidth < 0.8) return skip('near-lens')
    if (this.last && (time - this.last.time > 0.14 || distance(nose, this.last.nose) > eyeWidth * 0.50 ||
      Math.abs(eyeWidth - this.last.width) > eyeWidth * 0.24)) this.reset()
    const previous = this.last
    this.last = { time, nose, width: eyeWidth, gaze }
    const pa = eyePatch(ctx, a), pb = eyePatch(ctx, b)
    if (!pa || !pb) return skip('tracking')
    const detail = Math.min(irisConfidence(a, pa), irisConfidence(b, pb))
    if (detail < 0.20) return skip('eye-detail')
    const confidence = Math.min(detail, poseGate, 1 - ramp(blink, 0.24, 0.49),
      ramp(Math.min(a.gap, b.gap), 0.142, 0.204),
      1 - ramp(turn, 0.21, 0.28), 1 - ramp(Math.abs(ex), 0.155, 0.23), 1 - ramp(Math.abs(ey), 0.105, 0.17))
    if (confidence < 0.16) return skip('unstable')
    decision.eligible = true
    const dt = clamp(time - (previous?.time ?? time - 1 / 30), 1 / 240, 0.09)
    const motion = previous ? distance(previous.gaze, gaze) : 0
    const blend = 1 - Math.exp(-dt / (motion > 0.042 ? 0.017 : 0.032))
    this.visibility = Math.min(confidence, this.visibility + dt / 0.080)
    this.shift.x = follow(this.shift.x, desired.x, blend)
    this.shift.y = follow(this.shift.y, desired.y, blend)
    const shift = { x: this.shift.x * this.visibility, y: this.shift.y * this.visibility }
    const da = irisDestination(a, shift), db = irisDestination(b, shift)
    const actual = { x: (da.actual.x + db.actual.x) / 2, y: (da.actual.y + db.actual.y) / 2 }
    const residual = Math.hypot(ex - actual.x, ey - actual.y) * eyeWidth
    if (decision.beforePx - residual < Math.max(0.7, decision.beforePx * 0.14)) return skip('too-small', false)
    const editedA = warpEye(a, pa, da)
    const editedB = warpEye(b, pb, db)
    if (!editedA || !editedB) return skip('too-small', false)
    ctx.putImageData(editedA, pa.left, pa.top)
    ctx.putImageData(editedB, pb.left, pb.top)
    decision.appliedPx = { x: actual.x * eyeWidth, y: actual.y * eyeWidth }
    decision.afterPx = residual
    return decision
  }
}
