import { BlobSource, Input, MATROSKA, MP4, QTFF, WEBM } from 'mediabunny'

export function openInput(file: Blob) {
  // Limit input to self-contained video files, without playlist or network sources.
  return new Input({ source: new BlobSource(file), formats: [MP4, WEBM, QTFF, MATROSKA] })
}
