import type { FaceLandmarkerResult, NormalizedLandmark } from '@mediapipe/tasks-vision'

export type Strength = 'gentle' | 'stronger'
type Point = { x: number; y: number }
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
  if (iris.x < 0.29 || iris.x > 0.71 || radius < 0.085 || radius > 0.27 ||
    iris.y < upper + 0.015 || iris.y > lower - 0.015 || lower - upper < 0.17) return null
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
  const center = eyePixel(eye, eye.iris.x, eye.iris.y)
  const radius = eye.radius * eye.width * 0.5
  let samples = 0, glare = 0, dark = 0
  for (let y = Math.ceil(center.y - radius); y <= center.y + radius; y++) {
    for (let x = Math.ceil(center.x - radius); x <= center.x + radius; x++) {
      if (x < left || y < top || x >= left + image.width || y >= top + image.height ||
        (x - center.x) ** 2 + (y - center.y) ** 2 > radius ** 2) continue
      const i = ((y - top) * image.width + x - left) * 4
      const lo = Math.min(image.data[i], image.data[i + 1], image.data[i + 2])
      const hi = Math.max(image.data[i], image.data[i + 1], image.data[i + 2])
      samples++
      if (lo > 215 && hi - lo < 32) glare++
      if (hi < 120) dark++
    }
  }
  if (samples < 5) return 0
  return (1 - ramp(glare / samples, 0.09, 0.24)) * ramp(dark / samples, 0.08, 0.35)
}

function warpEye(ctx: Context, eye: Eye, { left, top, image }: Patch, shift: Point) {
  const output = new ImageData(new Uint8ClampedArray(image.data), image.width, image.height)
  const dx = shift.x * eye.width, dy = shift.y * eye.width
  const dest = { x: eye.iris.x + shift.x, y: eye.iris.y + shift.y }
  const margin = Math.max(0.012, 0.9 / eye.width)
  let changed = false
  for (let y = 1; y < image.height - 1; y++) {
    for (let x = 1; x < image.width - 1; x++) {
      const rx = left + x - eye.corner.x, ry = top + y - eye.corner.y
      const u = (rx * eye.axis.x + ry * eye.axis.y) / eye.width
      const v = (ry * eye.axis.x - rx * eye.axis.y) / eye.width
      if (u <= 0.08 || u >= 0.92) continue
      const edge = Math.min(v - lidAt(eye.top, u), lidAt(eye.bottom, u) - v)
      const feather = ramp(edge, margin, Math.max(0.037, eye.gap * 0.24))
      const horizontal = ramp(u, 0.08, 0.24) * (1 - ramp(u, 0.76, 0.92))
      const local = 1 - ramp(Math.hypot(u - dest.x, (v - dest.y) * 1.15), eye.radius * 0.8, 0.49)
      const weight = feather * horizontal * local
      if (weight < 0.002) continue
      const su = u - shift.x * weight, sv = v - shift.y * weight
      if (sv < lidAt(eye.top, su) + margin || sv > lidAt(eye.bottom, su) - margin) continue

      // Inverse sampling keeps one copy of the iris and leaves the original lid edges in place.
      const sx = x - (dx * eye.axis.x - dy * eye.axis.y) * weight
      const sy = y - (dx * eye.axis.y + dy * eye.axis.x) * weight
      const ix = Math.floor(sx), iy = Math.floor(sy)
      if (ix < 0 || iy < 0 || ix + 1 >= image.width || iy + 1 >= image.height) continue
      const tx = sx - ix, ty = sy - iy
      const from = (iy * image.width + ix) * 4, to = (y * image.width + x) * 4
      const nextRow = from + image.width * 4
      for (let c = 0; c < 3; c++) {
        const a = image.data[from + c] * (1 - tx) + image.data[from + c + 4] * tx
        const b = image.data[nextRow + c] * (1 - tx) + image.data[nextRow + c + 4] * tx
        output.data[to + c] = a * (1 - ty) + b * ty
        changed ||= output.data[to + c] !== image.data[to + c]
      }
    }
  }
  if (changed) ctx.putImageData(output, left, top)
  return changed
}

function headDirection(matrix: number[] | undefined) {
  if (!matrix || matrix.length !== 16) return null
  // MediaPipe's JS result exposes packed values without the protobuf layout flag.
  const rowMajor = Math.abs(matrix[11]) > Math.abs(matrix[14])
  const x = matrix[rowMajor ? 2 : 8], y = matrix[rowMajor ? 6 : 9], z = matrix[10]
  const length = Math.hypot(x, y, z)
  return length > 0 ? { x: x / length, y: y / length } : null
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

  apply(ctx: Context, result: FaceLandmarkerResult, time: number, strength: Strength) {
    const face = result.faceLandmarks[0]
    const pose = headDirection(result.facialTransformationMatrixes[0]?.data)
    if (result.faceLandmarks.length !== 1 || !pose || !face || face.length < 478) {
      this.reset()
      return false
    }
    const { width, height } = ctx.canvas
    const points = face.map(({ x, y }: NormalizedLandmark) => ({ x: x * width, y: y * height }))
    const a = measureEye(points, contours[0]), b = measureEye(points, contours[1])
    const blink = Math.max(0, ...(result.faceBlendshapes[0]?.categories ?? [])
      .filter((category) => contours.some((eye) => eye.blink === category.categoryName))
      .map((category) => category.score))
    if (!a || !b || blink > 0.55 || Math.min(a.width, b.width) / Math.max(a.width, b.width) < 0.67) {
      this.reset()
      return false
    }
    const poseGate = (1 - ramp(Math.abs(pose.x), 0.18, 0.37)) * (1 - ramp(Math.abs(pose.y), 0.20, 0.37))
    const gaze = { x: (a.iris.x + b.iris.x) / 2, y: ((a.iris.y - a.midline) + (b.iris.y - b.midline)) / 2 }
    // Eye-local lens target accounts for the head forward axis and the lens being near frame center.
    const target = {
      x: 0.5 - pose.x * 0.24 - (face[1].x - 0.5) * 0.08,
      y: -0.023 + pose.y * 0.20 - (face[1].y - 0.5) * 0.06,
    }
    const ex = target.x - gaze.x, ey = target.y - gaze.y
    const geometry = poseGate * (1 - ramp(blink, 0.18, 0.55)) * ramp(Math.min(a.gap, b.gap), 0.17, 0.25)
      * (1 - ramp(Math.abs(ex), 0.105, 0.18)) * (1 - ramp(Math.abs(ey), 0.075, 0.12))
      * (1 - ramp(Math.abs(a.iris.x - b.iris.x), 0.14, 0.23))
    if (geometry < 0.025) {
      this.reset()
      return false
    }

    const nose = points[1], eyeWidth = (a.width + b.width) / 2
    if (this.last && (time - this.last.time > 0.14 || distance(nose, this.last.nose) > eyeWidth * 0.50 ||
      Math.abs(eyeWidth - this.last.width) > eyeWidth * 0.24 || distance(gaze, this.last.gaze) > 0.075)) this.reset()
    const previous = this.last
    this.last = { time, nose, width: eyeWidth, gaze }
    const pa = eyePatch(ctx, a), pb = eyePatch(ctx, b)
    if (!pa || !pb) return false
    const confidence = geometry * Math.min(irisConfidence(a, pa), irisConfidence(b, pb))
    if (confidence < 0.025) {
      this.reset()
      return false
    }
    const dt = clamp(time - (previous?.time ?? time - 1 / 30), 1 / 240, 0.09)
    const blend = 1 - Math.exp(-dt / 0.042)
    this.visibility = Math.min(confidence, this.visibility + dt / 0.12)
    const gain = strength === 'gentle' ? 0.65 : 0.86
    const x = clamp(ex * gain * ramp(Math.abs(ex), 0.013, 0.030), -0.065, 0.065)
    const y = clamp(ey * gain * ramp(Math.abs(ey), 0.009, 0.021), -0.028, 0.028)
    this.shift.x = x * this.shift.x < 0 ? x * blend : this.shift.x + (x - this.shift.x) * blend
    this.shift.y = y * this.shift.y < 0 ? y * blend : this.shift.y + (y - this.shift.y) * blend
    const shift = { x: this.shift.x * this.visibility, y: this.shift.y * this.visibility }
    if (Math.hypot(shift.x, shift.y) * Math.min(a.width, b.width) < 0.28) return false
    const changedA = warpEye(ctx, a, pa, shift)
    const changedB = warpEye(ctx, b, pb, shift)
    return changedA || changedB
  }
}
