import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { Icon } from './icons'
import type { CameraStatus } from './recording'

const placeholder = 'Magandang araw! Sa video na ito, ibabahagi ko ang aking mga ideya at mga natutunan.'
const minSize = 16, maxSize = 48
type Playback = 'idle' | 'playing' | 'paused' | 'ended'

export function useTeleprompter(camera: CameraStatus) {
  const [script, setScript] = useState('')
  const [enabled, setEnabled] = useState(true)
  const [autoStart, setAutoStart] = useState(true)
  const [size, setSize] = useState(28)
  const [wpm, setWpm] = useState(110)
  const [playback, setPlayback] = useState<Playback>('idle')
  const wordsRead = useRef(0)
  const previousCamera = useRef(camera)
  const hasScript = !!script.trim()

  const restart = useCallback((play: boolean) => {
    wordsRead.current = 0
    setPlayback(play ? 'playing' : 'idle')
  }, [])
  const finish = useCallback(() => setPlayback('ended'), [])

  useEffect(() => {
    const previous = previousCamera.current
    previousCamera.current = camera
    if (camera === previous) return
    if (camera === 'recording' && enabled && autoStart && hasScript) restart(true)
    if (camera === 'stopping' || camera === 'closed') restart(false)
  }, [camera, enabled, autoStart, hasScript, restart])

  return {
    script, enabled, autoStart, size, wpm, playback, wordsRead, hasScript, finish,
    edit(value: string) {
      setScript(value)
      restart(false)
    },
    enable(value: boolean) {
      setEnabled(value)
      if (!value) restart(false)
    },
    resize(delta: number) { setSize((value) => Math.max(minSize, Math.min(maxSize, value + delta))) },
    setWpm, setAutoStart,
    togglePlayback() {
      if (playback === 'ended') restart(true)
      else setPlayback(playback === 'playing' ? 'paused' : 'playing')
    },
    resetPosition() { restart(playback === 'playing') },
  }
}

type Teleprompter = ReturnType<typeof useTeleprompter>

export function TeleprompterSettings({ prompter }: { prompter: Teleprompter }) {
  return <section className="settings-section prompter-settings" aria-labelledby="prompter-title">
    <div className="prompter-title"><h2 id="prompter-title">Teleprompter</h2>
      <input className="switch" type="checkbox" role="switch" aria-label="Enable teleprompter"
        checked={prompter.enabled} onChange={(event) => prompter.enable(event.currentTarget.checked)} />
    </div>
    <label className="field-label" htmlFor="prompter-script">Your script</label>
    <textarea id="prompter-script" rows={3} value={prompter.script} placeholder={placeholder}
      onChange={(event) => prompter.edit(event.currentTarget.value)} />
    <div className="prompter-options">
      <div role="group" aria-labelledby="prompter-text-size">
        <span className="field-label" id="prompter-text-size">Text size</span>
        <div className="stepper">
          <button type="button" aria-label="Decrease text size" disabled={prompter.size <= minSize}
            onClick={() => prompter.resize(-2)}><Icon name="minus" /></button>
          <output aria-live="polite">{prompter.size} px</output>
          <button type="button" aria-label="Increase text size" disabled={prompter.size >= maxSize}
            onClick={() => prompter.resize(2)}><Icon name="plus" /></button>
        </div>
      </div>
      <div>
        <label className="field-label" htmlFor="prompter-speed" title="Estimated from the script’s word count and line layout">Scroll speed</label>
        <div className="speed">
          <input id="prompter-speed" type="range" min="50" max="220" step="5" value={prompter.wpm}
            style={{ '--range-fill': `${(prompter.wpm - 50) / 1.7}%` } as CSSProperties}
            aria-valuetext={`${prompter.wpm} words per minute`}
            onChange={(event) => prompter.setWpm(event.currentTarget.valueAsNumber)} />
          <span>{prompter.wpm} WPM</span>
        </div>
      </div>
    </div>
    <label className="auto-scroll"><input type="checkbox" checked={prompter.autoStart}
      onChange={(event) => prompter.setAutoStart(event.currentTarget.checked)} />
      <span aria-hidden="true"><Icon name="check" /></span> Start scrolling with recording
    </label>
  </section>
}

type ScriptLine = { start: number; top: number; words: HTMLSpanElement[] }

export function TeleprompterOverlay({ prompter }: { prompter: Teleprompter }) {
  const { script, size, wpm, playback, wordsRead, finish } = prompter
  const content = useRef<HTMLDivElement>(null)
  const layout = useRef<ScriptLine[]>([])
  const active = useRef<ScriptLine>(undefined)
  const tokens = useMemo(() => script.trim().match(/\s+|\S+/gu) ?? [], [script])
  const wordCount = useMemo(() => tokens.filter((token) => /\S/u.test(token)).length, [tokens])

  const draw = useCallback(() => {
    const element = content.current
    const lines = layout.current
    if (!element || !lines.length) return
    const nextIndex = lines.findIndex((line) => line.start > wordsRead.current)
    const index = nextIndex < 0 ? lines.length - 1 : Math.max(0, nextIndex - 1)
    const line = lines[index], next = lines[index + 1]
    if (line !== active.current) {
      active.current?.words.forEach((word) => word.classList.remove('is-current'))
      line.words.forEach((word) => word.classList.add('is-current'))
      active.current = line
    }
    const fraction = next ? Math.min(1, (wordsRead.current - line.start) / (next.start - line.start)) : 0
    const offset = line.top - lines[0].top + (next ? fraction * (next.top - line.top) : 0)
    element.style.transform = `translateY(${-offset}px)`
  }, [wordsRead])

  useLayoutEffect(() => {
    const element = content.current
    if (!element) return
    const measure = () => {
      const lines: ScriptLine[] = []
      const origin = element.getBoundingClientRect().top
      Array.from(element.querySelectorAll<HTMLSpanElement>('[data-word]')).forEach((word, index) => {
        const rectangles = Array.from(word.getClientRects())
        rectangles.forEach((rect, fragment) => {
          const top = rect.top - origin
          const previous = lines.at(-1)
          if (previous && Math.abs(top - previous.top) < 1) previous.words.push(word)
          else lines.push({ start: index + fragment / rectangles.length, top, words: [word] })
        })
      })
      layout.current = lines
      draw()
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [script, size, draw])

  useEffect(() => {
    draw()
    if (playback !== 'playing' || !wordCount) return
    let last = performance.now()
    let frame: number
    const tick = (now: number) => {
      wordsRead.current = Math.min(wordCount, wordsRead.current + Math.max(0, now - last) * wpm / 60_000)
      last = now
      draw()
      if (wordsRead.current < wordCount) frame = requestAnimationFrame(tick)
      else finish()
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [playback, wpm, wordCount, wordsRead, finish, draw])

  const running = playback === 'playing'
  const action = running ? 'Pause script' : playback === 'paused' ? 'Resume script' : 'Start script'
  return <section className="prompter-overlay" aria-label="Teleprompter preview" style={{ '--script-size': `${size}px` } as CSSProperties}>
    <div className="prompter-heading"><strong>Teleprompter</strong><span>Preview only</span></div>
    <div className="prompter-window">
      <div ref={content} className="prompter-script">{tokens.map((token, index) => /\S/u.test(token)
        ? <span key={index} data-word>{token}</span> : <Fragment key={index}>{token}</Fragment>)}</div>
    </div>
    <div className="prompter-actions">
      <button type="button" className="button script-play" onClick={prompter.togglePlayback}><Icon name={running ? 'pause' : 'play'} />{action}</button>
      <button type="button" className="button script-restart" onClick={prompter.resetPosition}><Icon name="restart" />Restart</button>
    </div>
  </section>
}
