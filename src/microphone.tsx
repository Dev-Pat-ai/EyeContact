import { useEffect, useRef } from 'react'

const segments = 10

export function MicrophoneMeter({ stream, active }: { stream: MediaStream; active: boolean }) {
  const meter = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    const display = meter.current
    if (!display || !active || typeof AudioContext === 'undefined') return
    let audio: AudioContext | undefined
    let frame = 0
    let stopped = false
    try {
      audio = new AudioContext()
      const source = audio.createMediaStreamSource(stream)
      const analyser = audio.createAnalyser()
      analyser.fftSize = 512
      const samples = new Float32Array(analyser.fftSize)
      let previous = 0
      source.connect(analyser)

      const sample = () => {
        analyser.getFloatTimeDomainData(samples)
        let sum = 0
        for (const value of samples) sum += value * value
        const decibels = 10 * Math.log10(sum / samples.length)
        const level = Math.min(segments, Math.max(0, Math.ceil((decibels + 54) * segments / 40)))
        if (level !== previous) {
          Array.from(display.children).forEach((bar, index) => bar.classList.toggle('is-lit', index < level))
          previous = level
        }
        frame = requestAnimationFrame(sample)
      }
      void audio.resume().then(() => {
        if (!stopped) frame = requestAnimationFrame(sample)
      }).catch(() => {})
    } catch {
      // Recording and the track status still work if a meter cannot be initialized.
    }
    return () => {
      stopped = true
      cancelAnimationFrame(frame)
      Array.from(display.children).forEach((bar) => bar.classList.remove('is-lit'))
      void audio?.close().catch(() => {})
    }
  }, [stream, active])

  return <span ref={meter} className="mic-meter" aria-hidden="true">
    {Array.from({ length: segments }, (_, index) => <i key={index} />)}
  </span>
}
