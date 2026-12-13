import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision'
import {
  BufferTarget, Conversion, Mp4OutputFormat,
  Output, QUALITY_HIGH, VideoSample, WebMOutputFormat,
} from 'mediabunny'
import { GazeCorrection, type FrameDecision, type SkipReason, type Strength } from './gaze'
import { GazeModel } from './gaze-model'
import { openInput } from './input'

export type RenderUpdate =
  | { phase: 'model' }
  | { phase: 'render'; progress: number }

export type Diagnostics = {
  frames: Array<FrameDecision & { time: number }>
  detected: number
  eligible: number
  modified: number
  skipped: Partial<Record<SkipReason, number>>
}

export type RenderResult = ({ blob: Blob; format: 'mp4' | 'webm'; exampleTime: number } | { blob: null; format: null }) & {
  diagnostics: Diagnostics
}

const candidates = [
  { format: 'mp4', video: 'avc', audio: 'aac' },
  { format: 'webm', video: 'vp9', audio: 'opus' },
  { format: 'webm', video: 'vp8', audio: 'opus' },
] as const
type CodecCandidate = (typeof candidates)[number]

export class RenderError extends Error {
  constructor(
    readonly stage: string,
    cause: unknown,
    readonly candidate?: CodecCandidate,
    readonly time?: number,
    hint = '',
  ) {
    const codec = candidate ? ` (${candidate.format.toUpperCase()} ${candidate.video}/${candidate.audio})` : ''
    const frame = time === undefined ? '' : ` at ${time.toFixed(3)}s`
    const detail = cause instanceof Error || cause instanceof DOMException ? `${cause.name}: ${cause.message}` : String(cause)
    super(`${stage}${codec}${frame}: ${detail}${hint ? ` ${hint}` : ''}`, { cause })
    this.name = 'RenderError'
  }
}

const blankDiagnostics = (): Diagnostics => ({ frames: [], detected: 0, eligible: 0, modified: 0, skipped: {} })
const usefulRun = 0.15

function canvas(width: number, height: number, readOften = false) {
  const ctx = new OffscreenCanvas(width, height).getContext('2d', {
    alpha: false,
    willReadFrequently: readOften,
  })
  if (!ctx) throw new Error('This browser could not start the video canvas.')
  return ctx
}

function sceneChanged(previous: Uint8ClampedArray | undefined, current: Uint8ClampedArray) {
  if (!previous) return false
  let difference = 0
  for (let i = 0; i < current.length; i += 4) {
    difference += Math.abs(current[i] - previous[i])
      + Math.abs(current[i + 1] - previous[i + 1]) + Math.abs(current[i + 2] - previous[i + 2])
  }
  return difference / (current.length * 0.75) > 42
}

export async function renderVideo(
  file: Blob,
  strength: Strength,
  assets: string,
  report: (update: RenderUpdate) => void,
): Promise<RenderResult> {
  let input: ReturnType<typeof openInput> | undefined
  let tracker: FaceLandmarker | undefined
  let gazeModel: GazeModel | undefined
  let frame: OffscreenCanvasRenderingContext2D | undefined
  let tracking: OffscreenCanvasRenderingContext2D | undefined
  let thumbnail: OffscreenCanvasRenderingContext2D | undefined
  const correction = new GazeCorrection()
  let diagnostics = blankDiagnostics()
  let usefulSeconds = 0, currentRun = 0, exampleTime = 0, exampleMovement = 0
  let previous: Uint8ClampedArray | undefined

  const processFrame = async (sample: VideoSample, candidate: CodecCandidate) => {
    if (!frame || frame.canvas.width !== sample.displayWidth || frame.canvas.height !== sample.displayHeight) {
      frame = canvas(sample.displayWidth, sample.displayHeight)
      const ratio = Math.min(1, 960 / Math.max(sample.displayWidth, sample.displayHeight))
      tracking = canvas(Math.round(sample.displayWidth * ratio), Math.round(sample.displayHeight * ratio))
      thumbnail = canvas(16, 12, true)
      correction.reset()
    }
    sample.draw(frame, 0, 0)
    const view = tracking!
    const small = thumbnail!
    view.drawImage(frame.canvas, 0, 0, view.canvas.width, view.canvas.height)
    small.drawImage(view.canvas, 0, 0, 16, 12)
    const signature = small.getImageData(0, 0, 16, 12).data
    if (sceneChanged(previous, signature)) {
      correction.reset()
      currentRun = 0
    }
    previous = signature
    let result: ReturnType<FaceLandmarker['detect']>
    try {
      result = tracker!.detect(view.canvas)
    } catch (cause) {
      // MediaPipe uploads the input through WebGL even with CPU inference.
      const probe = new OffscreenCanvas(1, 1)
      const hint = probe.getContext('webgl2') || probe.getContext('webgl')
        ? ''
        : 'The browser could not create a WebGL context in the video worker.'
      throw new RenderError('Detect face', cause, candidate, sample.timestamp, hint)
    }
    let direction
    try {
      direction = await gazeModel!.estimate(frame.canvas, result)
    } catch (cause) {
      throw new RenderError('Estimate gaze', cause, candidate, sample.timestamp)
    }
    const decision = correction.apply(frame, result, sample.timestamp, strength, direction)
    diagnostics.frames.push({ time: sample.timestamp, ...decision })
    if (decision.detected) diagnostics.detected++
    if (decision.eligible) diagnostics.eligible++
    if (decision.reason) {
      diagnostics.skipped[decision.reason] = (diagnostics.skipped[decision.reason] ?? 0) + 1
      currentRun = 0
    } else {
      diagnostics.modified++
      currentRun += Math.min(sample.duration || 1 / 30, 0.08)
      usefulSeconds = Math.max(usefulSeconds, currentRun)
      const movement = (decision.beforePx ?? 0) - (decision.afterPx ?? 0)
      if (currentRun >= usefulRun && movement > exampleMovement) {
        exampleMovement = movement
        exampleTime = sample.timestamp
      }
    }
    return frame.canvas
  }

  try {
    input = openInput(file)
    const video = await input.getPrimaryVideoTrack()
    if (!video) throw new Error('The input has no video track.')
    if (!(await video.canDecode())) {
      throw new Error(`The browser cannot decode the input video codec (${await video.getCodec() ?? 'unknown'}).`)
    }
    const oddSize = (await video.getCodedWidth()) % 2 !== 0 || (await video.getCodedHeight()) % 2 !== 0
    const audio = await input.getAudioTracks()
    const failures: RenderError[] = []
    for (const candidate of candidates) {
      let output: Output | undefined
      let conversion: Conversion | undefined
      let stage = 'Configure conversion'
      try {
        const target = new BufferTarget()
        const format = candidate.format === 'mp4' ? new Mp4OutputFormat() : new WebMOutputFormat()
        output = new Output({ format, target })
        conversion = await Conversion.init({
          input,
          output,
          video: (track) => track.id === video.id ? {
            codec: candidate.video,
            quality: QUALITY_HIGH,
            keyFrameInterval: 2,
            allowTransformationMetadata: false,
            // Some hardware decoders reject odd-sized VPx clips even when the codec is supported.
            hardwareAcceleration: oddSize ? 'prefer-software' : 'no-preference',
            process: async (sample) => {
              try {
                return await processFrame(sample, candidate)
              } catch (cause) {
                if (cause instanceof RenderError) throw cause
                throw new RenderError('Process frame', cause, candidate, sample.timestamp)
              }
            },
          } : { discard: true },
          audio: { codec: candidate.audio },
          tags: {},
          showWarnings: false,
        })
        const ids = new Set(conversion.utilizedTracks.map((track) => track.id))
        const missing = [video, ...audio].filter((track) => !ids.has(track.id))
        if (!conversion.isValid || missing.length) {
          const reasons = conversion.discardedTracks
            .filter(({ track }) => missing.some(({ id }) => id === track.id))
            .map(({ track, reason }) => `track ${track.id}: ${reason}`)
          throw new Error(`Conversion cannot retain the required video and audio tracks${reasons.length ? ` (${reasons.join(', ')})` : ''}.`)
        }
        if (!tracker) {
          stage = 'Load face model'
          report({ phase: 'model' })
          const files = await FilesetResolver.forVisionTasks(assets, true)
          tracker = await FaceLandmarker.createFromOptions(files, {
            baseOptions: { modelAssetPath: `${assets}/face_landmarker.task`, delegate: 'CPU' },
            runningMode: 'IMAGE',
            numFaces: 2,
            minFaceDetectionConfidence: 0.55,
            minFacePresenceConfidence: 0.55,
            outputFaceBlendshapes: true,
            outputFacialTransformationMatrixes: true,
          })
        }
        if (!gazeModel) {
          stage = 'Load gaze model'
          gazeModel = await GazeModel.load(assets)
        }
        stage = 'Convert media'
        diagnostics = blankDiagnostics()
        usefulSeconds = currentRun = exampleTime = exampleMovement = 0
        previous = undefined
        correction.reset()
        report({ phase: 'render', progress: 0 })
        let lastPercent = 0
        conversion.onProgress = (progress) => {
          const percent = Math.floor(progress * 100)
          if (percent > lastPercent) {
            lastPercent = percent
            report({ phase: 'render', progress })
          }
        }
        await conversion.execute()
        stage = 'Prepare export'
        if (!target.buffer || !diagnostics.frames.length) throw new Error('No video frames could be rendered.')
        if (diagnostics.modified < 4 || usefulSeconds < usefulRun) {
          return { blob: null, format: null, diagnostics }
        }
        return {
          blob: new Blob([target.buffer], { type: `video/${candidate.format}` }),
          format: candidate.format,
          exampleTime,
          diagnostics,
        }
      } catch (cause) {
        try {
          await conversion?.cancel()
          if (output && output.state !== 'finalized') await output.cancel()
        } catch (error) {
          console.warn('Could not cancel the output.', candidate, error)
        }
        const error = cause instanceof RenderError ? cause : new RenderError(stage, cause, candidate)
        if (stage === 'Load face model' || stage === 'Load gaze model' ||
          error.stage === 'Detect face' || error.stage === 'Estimate gaze') throw error
        failures.push(error)
      }
    }
    throw new AggregateError(failures, failures.map(({ message }) => message).join('\n'))
  } catch (cause) {
    if (cause instanceof RenderError || cause instanceof AggregateError) throw cause
    throw new RenderError('Inspect input', cause)
  } finally {
    try {
      await gazeModel?.close()
    } catch (error) {
      console.warn('Could not close the gaze model.', error)
    }
    try {
      tracker?.close()
    } catch (error) {
      console.warn('Could not close the face model.', error)
    }
    try {
      input?.dispose()
    } catch (error) {
      console.warn('Could not dispose of the input.', error)
    }
  }
}
