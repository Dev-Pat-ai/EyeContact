import { useEffect, useRef, useState } from 'react'

const recordingFormats = [
  'video/webm;codecs=vp8,opus',
  'video/webm',
  'video/mp4',
]

export type CameraStatus = 'closed' | 'requesting' | 'ready' | 'starting' | 'recording' | 'stopping'

function permissionError(error: unknown) {
  const name = error instanceof Error ? error.name : ''
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'Camera or microphone access was denied. Allow both in your browser settings and try again.'
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'A camera and microphone are required for recording. Check that both devices are connected.'
  if (name === 'NotReadableError' || name === 'AbortError') return 'The camera or microphone could not start. Close other apps using them and try again.'
  return 'The browser could not open the camera and microphone.'
}

function release(stream: MediaStream | null) {
  for (const track of stream?.getTracks() ?? []) {
    track.onended = null
    track.onmute = track.onunmute = null
    track.stop()
  }
}

export function useRecording(onFile: (file: File) => void, onError: (message: string) => void) {
  const [status, setStatus] = useState<CameraStatus>('closed')
  const [stream, setStream] = useState<MediaStream | null>(null)
  const [elapsed, setElapsed] = useState(0)
  const [mic, setMic] = useState(false)
  const pending = useRef(0)
  const current = useRef<MediaStream | null>(null)
  const recorder = useRef<MediaRecorder | null>(null)
  const started = useRef(0)

  function dispose() {
    pending.current++
    const active = recorder.current
    recorder.current = null
    if (active) {
      active.onstart = active.onstop = active.onerror = active.ondataavailable = null
      if (active.state !== 'inactive') active.stop()
    }
    release(current.current)
    current.current = null
  }

  useEffect(() => dispose, [])
  useEffect(() => {
    if (status !== 'recording') return
    const timer = window.setInterval(() => setElapsed((performance.now() - started.current) / 1000), 150)
    return () => window.clearInterval(timer)
  }, [status])

  function close() {
    dispose()
    setStream(null)
    setMic(false)
    setStatus('closed')
  }

  async function open() {
    if (status !== 'closed') return
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      onError('Recording requires a browser with camera recording support and an HTTPS or localhost address.')
      return
    }
    const request = ++pending.current
    setStatus('requesting')
    try {
      const media = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' },
        audio: true,
      })
      if (request !== pending.current) {
        release(media)
        return
      }
      current.current = media
      const updateMic = () => setMic(media.getAudioTracks().some((track) => track.enabled && !track.muted && track.readyState === 'live'))
      for (const track of media.getTracks()) {
        if (track.kind === 'audio') track.onmute = track.onunmute = updateMic
        track.onended = () => {
          close()
          onError('The camera or microphone disconnected. Reconnect it and try recording again.')
        }
      }
      updateMic()
      setStream(media)
      setStatus('ready')
    } catch (error) {
      if (request !== pending.current) return
      close()
      onError(permissionError(error))
    }
  }

  function start() {
    if (status !== 'ready' || !current.current || recorder.current) return
    try {
      const mimeType = recordingFormats.find((type) => MediaRecorder.isTypeSupported(type))
      const active = new MediaRecorder(current.current, { mimeType, videoBitsPerSecond: 6_000_000 })
      const chunks: Blob[] = []
      active.onstart = () => {
        if (recorder.current !== active) return
        started.current = performance.now()
        setElapsed(0)
        setStatus('recording')
      }
      active.ondataavailable = (event) => {
        if (event.data.size) chunks.push(event.data)
      }
      active.onerror = () => {
        close()
        onError('The browser could not complete the recording. Try recording again.')
      }
      active.onstop = () => {
        const type = active.mimeType || chunks[0]?.type || 'video/webm'
        const extension = type.startsWith('video/mp4') ? 'mp4' : 'webm'
        const date = new Date().toISOString().replace(/[:.]/g, '-')
        const file = new File(chunks, `recording-${date}.${extension}`, { type })
        close()
        if (file.size) onFile(file)
        else onError('The recording was empty. Start a new recording and let it run for a few seconds.')
      }
      recorder.current = active
      setStatus('starting')
      active.start(500)
    } catch {
      close()
      onError('The browser could not start video recording. Try again or upload a video.')
    }
  }

  function stop() {
    const active = recorder.current
    if (active?.state !== 'recording') return
    setStatus('stopping')
    active.stop()
  }

  return { status, stream, elapsed, mic, open, close, start, stop }
}
