import { RenderError, renderVideo } from './render'
import type { Strength } from './gaze'

type ErrorDetails = {
  name: string
  message: string
  stack?: string
  stage?: string
  candidate?: RenderError['candidate']
  time?: number
  cause?: ErrorDetails
  errors?: ErrorDetails[]
}

function describeError(error: unknown, ancestors = new Set<unknown>()): ErrorDetails {
  if (!(error instanceof Error || error instanceof DOMException)) {
    return { name: 'Thrown value', message: String(error) }
  }
  const { name, message, stack } = error
  if (ancestors.has(error)) return { name, message, stack }
  ancestors.add(error)
  const details: ErrorDetails = { name, message, stack }
  if (error instanceof RenderError) {
    const { stage, candidate, time } = error
    Object.assign(details, { stage, candidate, time })
  }
  if ('cause' in error) details.cause = describeError(error.cause, ancestors)
  if (error instanceof AggregateError) details.errors = error.errors.map((cause) => describeError(cause, ancestors))
  ancestors.delete(error)
  return details
}

self.onmessage = async ({ data }: MessageEvent<{ file: Blob; strength: Strength; assets: string }>) => {
  try {
    const result = await renderVideo(data.file, data.strength, data.assets, (update) => self.postMessage(update))
    self.postMessage({ phase: 'done', result })
  } catch (error) {
    const details = describeError(error)
    console.error('Video processing failed.', error, details)
    self.postMessage({ phase: 'error', message: details.message, details })
  }
}
