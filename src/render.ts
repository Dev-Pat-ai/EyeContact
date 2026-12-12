import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision'
import {
  BufferTarget, Conversion, Mp4OutputFormat,
  Output, QUALITY_HIGH, VideoSample, WebMOutputFormat,
} from 'mediabunny'
import { GazeCorrection, type FrameDecision, type SkipReason, type Strength } from './gaze'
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
  const input = openInput(file)
  let tracker: FaceLandmarker | undefined
  let frame: OffscreenCanvasRenderingContext2D | undefined
  let tracking: OffscreenCanvasRenderingContext2D | undefined
  let thumbnail: OffscreenCanvasRenderingContext2D | undefined
  const correction = new GazeCorrection()
  let diagnostics = blankDiagnostics()
  let usefulSeconds = 0, currentRun = 0, exampleTime = 0, exampleMovement = 0
  let previous: Uint8ClampedArray | undefined

  const processFrame = (sample: VideoSample) => {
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
    const result = tracker!.detect(view.canvas)
    const decision = correction.apply(frame, result, sample.timestamp, strength)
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
    const video = await input.getPrimaryVideoTrack()
    if (!video || !(await video.canDecode())) {
      throw new Error('The video codec cannot be decoded for correction in this browser. Try an H.264 MP4 or a VP8/VP9 WebM.')
    }
    const oddSize = (await video.getCodedWidth()) % 2 !== 0 || (await video.getCodedHeight()) % 2 !== 0
    const audio = await input.getAudioTracks()
    const candidates = [
      { format: 'mp4', muxer: new Mp4OutputFormat(), video: 'avc', audio: 'aac' },
      { format: 'webm', muxer: new WebMOutputFormat(), video: 'vp9', audio: 'opus' },
      { format: 'webm', muxer: new WebMOutputFormat(), video: 'vp8', audio: 'opus' },
    ] as const
    let lastError: unknown
    for (const candidate of candidates) {
      const target = new BufferTarget()
      const output = new Output({ format: candidate.muxer, target })
      let conversion: Conversion
      try {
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
            process: processFrame,
          } : { discard: true },
          audio: { codec: candidate.audio },
          tags: {},
          showWarnings: false,
        })
      } catch (error) {
        lastError = error
        await output.cancel()
        continue
      }
      const ids = new Set(conversion.utilizedTracks.map((track) => track.id))
      if (!conversion.isValid || !ids.has(video.id) || audio.some((track) => !ids.has(track.id))) {
        await conversion.cancel()
        continue
      }
      try {
        if (!tracker) {
          report({ phase: 'model' })
          try {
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
          } catch (error) {
            throw new Error('Could not load the local face model. Run npm run setup or check that the vision assets are deployed.', { cause: error })
          }
        }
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
      } catch (error) {
        await conversion.cancel()
        if (!tracker) throw error
        lastError = error
        continue
      }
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
    }
    const message = lastError
      ? 'The browser could not decode or encode this clip for correction. Try an H.264 MP4 or a VP8/VP9 WebM.'
      : 'This browser could not encode a corrected MP4 or WebM with the original audio tracks. Try a recent Chrome or Edge.'
    throw new Error(message, { cause: lastError })
  } finally {
    tracker?.close()
    input.dispose()
  }
}
