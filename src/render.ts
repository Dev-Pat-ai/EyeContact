import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision'
import {
  BufferTarget, Conversion, Mp4OutputFormat,
  Output, QUALITY_HIGH, VideoSample, WebMOutputFormat,
} from 'mediabunny'
import { GazeCorrection, type Strength } from './gaze'
import { openInput } from './input'

export type RenderUpdate =
  | { phase: 'model' }
  | { phase: 'render'; progress: number }

export type RenderResult = {
  blob: Blob
  format: 'mp4' | 'webm'
  frames: number
  corrected: number
}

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
  let frames = 0, corrected = 0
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
    if (sceneChanged(previous, signature)) correction.reset()
    previous = signature
    const result = tracker!.detect(view.canvas)
    if (correction.apply(frame, result, sample.timestamp, strength)) corrected++
    frames++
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
        frames = corrected = 0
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
      if (!target.buffer || !frames) throw new Error('No video frames could be rendered.')
      if (!corrected) {
        throw new Error('No frames qualified for correction. Try a well-lit clip of one person looking slightly away from the lens.')
      }
      return {
        blob: new Blob([target.buffer], { type: `video/${candidate.format}` }),
        format: candidate.format,
        frames,
        corrected,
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
