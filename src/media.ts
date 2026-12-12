export type Clip = { file: File; url: string; duration: number; width: number; height: number; recorded: boolean }

export function clock(seconds: number) {
  const whole = Math.max(0, Math.floor(seconds || 0))
  const minutes = Math.floor(whole / 60)
  const suffix = String(whole % 60).padStart(2, '0')
  if (minutes < 60) return `${String(minutes).padStart(2, '0')}:${suffix}`
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}:${suffix}`
}

export async function inspectClip(file: File, recorded: boolean, signal: AbortSignal): Promise<Clip> {
  const unsupported = 'This browser could not open this video. Try an MP4 with H.264 video or a WebM with VP8 or VP9 video.'
  const { openInput } = await import('./input')
  signal.throwIfAborted()
  const input = openInput(file)
  const abortInput = () => input.dispose()
  signal.addEventListener('abort', abortInput, { once: true })
  const url = URL.createObjectURL(file)
  const video = document.createElement('video')
  video.preload = 'metadata'
  try {
    if (!(await input.getPrimaryVideoTrack().catch(() => null))) throw new Error(unsupported)
    signal.throwIfAborted()
    const metadata = await new Promise<{ duration: number; width: number; height: number }>((resolve, reject) => {
      const timeout = window.setTimeout(() => finish(() => reject(new Error(unsupported))), 15_000)
      const abort = () => finish(() => reject(signal.reason))
      function finish(callback: () => void) {
        window.clearTimeout(timeout)
        signal.removeEventListener('abort', abort)
        video.onloadedmetadata = video.onerror = null
        callback()
      }
      video.onloadedmetadata = () => finish(() => resolve({
        duration: video.duration, width: video.videoWidth, height: video.videoHeight,
      }))
      video.onerror = () => finish(() => reject(new Error(unsupported)))
      signal.addEventListener('abort', abort, { once: true })
      if (signal.aborted) abort()
      else video.src = url
    })
    if (!metadata.width || !metadata.height) throw new Error(unsupported)
    if (!Number.isFinite(metadata.duration)) {
      metadata.duration = await input.getDurationFromMetadata() ?? await input.computeDuration()
    }
    signal.throwIfAborted()
    if (!(metadata.duration > 0 && Number.isFinite(metadata.duration))) throw new Error(unsupported)
    return { file, url, recorded, ...metadata }
  } catch (error) {
    URL.revokeObjectURL(url)
    throw error
  } finally {
    signal.removeEventListener('abort', abortInput)
    input.dispose()
    video.removeAttribute('src')
    video.load()
  }
}
