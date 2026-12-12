import { renderVideo } from './render'
import type { Strength } from './gaze'

self.onmessage = async ({ data }: MessageEvent<{ file: Blob; strength: Strength; assets: string }>) => {
  try {
    const result = await renderVideo(data.file, data.strength, data.assets, (update) => self.postMessage(update))
    self.postMessage({ phase: 'done', result })
  } catch (error) {
    console.error(error)
    self.postMessage({ phase: 'error', message: error instanceof Error ? error.message : 'Video processing failed.' })
  }
}
