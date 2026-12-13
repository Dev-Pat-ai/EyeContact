import { useEffect, useRef, useState, type DragEvent } from 'react'
import { createRoot } from 'react-dom/client'
import type { SkipReason, Strength } from './gaze'
import { Icon } from './icons'
import { clock, inspectClip, type Clip } from './media'
import { MicrophoneMeter } from './microphone'
import { useRecording } from './recording'
import type { Diagnostics, RenderResult, RenderUpdate } from './render'
import { TeleprompterOverlay, TeleprompterSettings, useTeleprompter } from './teleprompter'
import './style.css'

type View = 'original' | 'corrected' | 'compare'
type WorkerMessage = RenderUpdate | { phase: 'done'; result: RenderResult } | { phase: 'error'; message: string }
type CompletedRender = { format: 'mp4' | 'webm'; url: string; strength: Strength; exampleTime: number }

const strengthName = { gentle: 'Gentle', stronger: 'Stronger' }
const skipLabels: Record<SkipReason, string> = {
  'no-face': 'No face detected', 'multiple-faces': 'Multiple faces', tracking: 'Unreliable eye landmarks',
  blink: 'Blink or nearly closed eyes', 'head-turn': 'Strong head turn', 'large-gaze': 'Gaze deviation too large',
  'near-lens': 'Gaze already near the lens estimate', 'eye-detail': 'Low eye contrast or glare',
  'too-small': 'Movement below threshold', unstable: 'Low correction confidence',
}

function download(url: string, name: string) {
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
}

function ProcessingDetails({ report, name }: { report: Diagnostics & { strength: Strength }; name: string }) {
  function saveLog() {
    const log = new Blob([JSON.stringify(report)], { type: 'application/json' })
    const url = URL.createObjectURL(log)
    download(url, `${name}-gaze-details.json`)
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return <details className="diagnostics">
    <summary>Processing details</summary>
    <dl>
      <div><dt>Strength analyzed</dt><dd>{strengthName[report.strength]}</dd></div>
      <div><dt>Frames analyzed</dt><dd>{report.frames.length.toLocaleString()}</dd></div>
      <div><dt>Face detected</dt><dd>{report.detected.toLocaleString()}</dd></div>
      <div><dt>Eligible for correction</dt><dd>{report.eligible.toLocaleString()}</dd></div>
      <div><dt>Pixels moved</dt><dd>{report.modified.toLocaleString()}</dd></div>
      <div><dt>Skipped</dt><dd>{(report.frames.length - report.modified).toLocaleString()}</dd></div>
    </dl>
    <ul>
      {(Object.entries(report.skipped) as [SkipReason, number][]).map(([reason, count]) =>
        <li key={reason}>{skipLabels[reason]} <span>{count.toLocaleString()}</span></li>)}
    </ul>
    <p className="setting-note">The log records proposed and applied iris movement in pixels. The lens estimate is approximate.</p>
    <button type="button" className="text-button" onClick={saveLog}>Download frame log</button>
  </details>
}

function App() {
  const [clip, setClip] = useState<Clip | null>(null)
  const [result, setResult] = useState<CompletedRender | null>(null)
  const [diagnostics, setDiagnostics] = useState<(Diagnostics & { strength: Strength }) | null>(null)
  const [view, setView] = useState<View>('original')
  const [strength, setStrength] = useState<Strength>('gentle')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [job, setJob] = useState<RenderUpdate | { phase: 'prepare' } | null>(null)
  const [importing, setImporting] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [time, setTime] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [previewReady, setPreviewReady] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const player = useRef<HTMLVideoElement>(null)
  const match = useRef<HTMLVideoElement>(null)
  const live = useRef<HTMLVideoElement>(null)
  const worker = useRef<Worker | null>(null)
  const setup = useRef<AbortController | null>(null)
  const importer = useRef<AbortController | null>(null)
  const originalUrl = useRef('')
  const correctedUrl = useRef('')
  const resume = useRef({ time: 0, playing: false })
  const dragDepth = useRef(0)
  const renderSupported = typeof VideoEncoder !== 'undefined' && typeof VideoDecoder !== 'undefined' &&
    typeof OffscreenCanvas !== 'undefined' && typeof Worker !== 'undefined'

  const camera = useRecording((file) => { void importFile(file, true) }, setError)
  const prompter = useTeleprompter(camera.status)
  const cameraOpen = camera.status !== 'closed'
  const recording = camera.status === 'recording'
  const saving = camera.status === 'stopping'
  const starting = camera.status === 'starting'
  const showPrompter = !!camera.stream && prompter.enabled && prompter.hasScript
  const locked = cameraOpen || importing || !!job
  const selectedUrl = view === 'original' ? clip?.url : result?.url
  const comparing = view === 'compare' && !cameraOpen
  const stale = !!result && result.strength !== strength
  const playable = !!clip && previewReady && !cameraOpen
  const readout = comparing ? `${clock(time)}.${String(Math.floor((time % 1) * 100)).padStart(2, '0')}` : clock(time)
  const format = result ? (result.format === 'mp4' ? 'MP4' : 'WebM') : ''
  const name = clip?.file.name.replace(/\.[^.]+$/, '') || 'video'

  useEffect(() => () => {
    importer.current?.abort()
    setup.current?.abort()
    worker.current?.terminate()
    if (originalUrl.current) URL.revokeObjectURL(originalUrl.current)
    if (correctedUrl.current) URL.revokeObjectURL(correctedUrl.current)
  }, [])

  useEffect(() => {
    const video = live.current
    if (!video || !camera.stream) return
    video.srcObject = camera.stream
    void video.play().catch(() => {
      if (video.srcObject === camera.stream) setError('The camera preview could not start. Close the camera and try again.')
    })
    return () => { video.srcObject = null }
  }, [camera.stream])

  function switchView(next: View, seekTo?: number) {
    if (view === next && seekTo === undefined) return
    const video = player.current
    const position = seekTo ?? video?.currentTime ?? time
    const changingSource = (next === 'original') !== (view === 'original')
    if (changingSource) {
      if (previewReady) resume.current = { time: position, playing: next !== 'compare' && !!video && !video.paused }
      pausePreview()
      setPreviewReady(false)
    } else {
      if (next === 'compare') pausePreview()
      else match.current?.pause()
      if (seekTo !== undefined && video) video.currentTime = position
      syncMatch(position)
      setTime(position)
    }
    setView(next)
  }

  function clearResult() {
    if (view !== 'original') switchView('original')
    setResult(null)
    if (correctedUrl.current) URL.revokeObjectURL(correctedUrl.current)
    correctedUrl.current = ''
  }

  async function importFile(file: File, recorded = false) {
    if (importer.current || setup.current || (cameraOpen && !recorded)) return
    const controller = new AbortController()
    importer.current = controller
    setError('')
    setNotice('')
    setImporting(true)
    try {
      const next = await inspectClip(file, recorded, controller.signal)
      if (controller.signal.aborted) {
        URL.revokeObjectURL(next.url)
        return
      }
      clearResult()
      setDiagnostics(null)
      pausePreview()
      resume.current = { time: 0, playing: false }
      setTime(0)
      setPreviewReady(false)
      setView('original')
      if (originalUrl.current) URL.revokeObjectURL(originalUrl.current)
      originalUrl.current = next.url
      setClip(next)
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'The video could not be opened.')
    } finally {
      if (importer.current === controller) {
        importer.current = null
        if (!controller.signal.aborted) setImporting(false)
      }
    }
  }

  async function apply() {
    if (!clip || !previewReady || locked || importer.current || setup.current || !renderSupported) return
    setError('')
    setNotice('')
    pausePreview()
    const request = new AbortController()
    setup.current = request
    setJob({ phase: 'prepare' })
    const finish = () => {
      setup.current = null
      worker.current?.terminate()
      worker.current = null
      setJob(null)
    }
    try {
      // The blob worker inherits the page's connection policy in the static build.
      const { default: RenderWorker } = await import('./render.worker?worker&inline')
      if (request.signal.aborted) return
      const running = new RenderWorker()
      worker.current = running
      running.onmessage = ({ data }: MessageEvent<WorkerMessage>) => {
        if (worker.current !== running) return
        if (data.phase === 'error') {
          setError(data.message)
          finish()
        } else if (data.phase === 'done') {
          setDiagnostics({ ...data.result.diagnostics, strength })
          if (!data.result.blob) {
            if (result?.strength === strength) clearResult()
            setNotice('No sustained correction was found at this strength. The original is still available. Open Processing details to see which frames were skipped.')
            finish()
            return
          }
          if (correctedUrl.current) URL.revokeObjectURL(correctedUrl.current)
          correctedUrl.current = URL.createObjectURL(data.result.blob)
          setResult({ format: data.result.format, url: correctedUrl.current, strength, exampleTime: data.result.exampleTime })
          if (player.current) resume.current = { time: player.current.currentTime, playing: false }
          setPreviewReady(false)
          setView('corrected')
          finish()
        } else {
          setJob(data)
        }
      }
      running.onerror = () => {
        if (worker.current !== running) return
        setError('The video processor stopped unexpectedly. Try a shorter clip or restart the browser.')
        finish()
      }
      const assets = new URL(`${import.meta.env.BASE_URL}vision/`, document.baseURI).href.replace(/\/$/, '')
      running.postMessage({ file: clip.file, strength, assets })
    } catch {
      if (request.signal.aborted) return
      setError('This browser could not start the local video processor.')
      finish()
    }
  }

  function cancel() {
    setup.current?.abort()
    setup.current = null
    worker.current?.terminate()
    worker.current = null
    setJob(null)
    setNotice('Processing canceled.')
  }

  function loaded() {
    const video = player.current
    if (!video || !clip) return
    const nextTime = Math.min(resume.current.time, Number.isFinite(video.duration) ? video.duration : clip.duration)
    if (nextTime > 0) video.currentTime = nextTime
    syncMatch(nextTime)
    setTime(nextTime)
    setPreviewReady(true)
    if (resume.current.playing) void video.play().catch(() => setPlaying(false))
    resume.current = { time: 0, playing: false }
  }

  function syncMatch(position: number, tolerance = 0.004) {
    const original = match.current
    if (!original || original.readyState < 1) return
    const target = Math.min(position, original.duration || position)
    if (Math.abs(original.currentTime - target) > tolerance) {
      original.currentTime = target
    }
  }

  function followPlayback() {
    const video = player.current
    const original = match.current
    if (!video || !original) return
    const running = !video.paused && !video.ended && !video.seeking && video.readyState >= 3
    if (!running) original.pause()
    // Let both decoders play normally, with the audible preview setting the clock.
    syncMatch(video.currentTime, running && !original.paused ? 0.055 : undefined)
    if (running && original.paused && !original.ended && original.readyState >= 2) {
      void original.play().catch((cause: unknown) => {
        if (match.current !== original || (cause instanceof DOMException && cause.name === 'AbortError')) return
        pausePreview()
        setError('The original video could not play in Compare.')
      })
    }
  }

  function pausePreview() {
    player.current?.pause()
    match.current?.pause()
  }

  function playPause() {
    const video = player.current
    if (!video) return
    if (video.paused) void video.play().catch(() => setError('Playback could not start. Try opening the video again.'))
    else pausePreview()
  }

  function openCamera() {
    if (locked || importer.current || setup.current) return
    setError('')
    setNotice('')
    pausePreview()
    void camera.open()
  }

  function drop(event: DragEvent) {
    event.preventDefault()
    dragDepth.current = 0
    setDragging(false)
    const file = event.dataTransfer.files[0]
    if (file && !locked) void importFile(file)
  }

  let hint = 'Record or upload a video to get started.'
  if (clip && !previewReady) hint = 'Preparing the preview.'
  if (clip && previewReady) hint = 'The original stays available after rendering.'
  if (result) hint = 'Use Compare to inspect both versions at the same time.'
  if (stale) hint = `Current preview uses ${strengthName[result.strength]}. Apply again to use ${strengthName[strength]} and enable download.`
  if (cameraOpen) hint = 'Available after recording.'
  if (importing) hint = 'Checking the video and reading its duration.'
  if (!renderSupported) hint = 'Correction needs WebCodecs and OffscreenCanvas. Try a recent Chrome or Edge.'
  const jobText = job?.phase === 'render'
    ? `Tracking, correcting, and encoding · ${Math.min(100, Math.floor(job.progress * 100))}%`
    : job?.phase === 'model' ? 'Loading the face model' : 'Checking available video and audio codecs'

  return (
    <>
      <header className="app-header">
        <div className="shell header-inner">
          <div className="brand"><Icon name="eye" /><strong>Tingin</strong><span>Eye Contact Studio</span></div>
          <span className="privacy"><Icon name="device" />On-device processing</span>
        </div>
      </header>
      <main className="shell">
        <div className="studio-heading">
          <div className="studio-intro"><h1>Recording Studio</h1><p>Record your next take with a little guidance.</p></div>
          <div className="sources">
            <button type="button" className="button primary" disabled={locked} onClick={openCamera}>
              <Icon name="camera" />{clip?.recorded && !cameraOpen ? 'Retake' : 'Record Video'}
            </button>
            <button type="button" className="button secondary" disabled={locked} onClick={() => picker.current?.click()}>
              <Icon name="upload" />Upload Video
            </button>
            <input ref={picker} type="file" accept="video/*,.mp4,.webm,.mov,.m4v,.mkv" hidden onChange={(event) => {
              const file = event.currentTarget.files?.[0]
              event.currentTarget.value = ''
              if (file && !locked) void importFile(file)
            }} />
          </div>
        </div>
        <div className="workspace">
          <section className="preview card" aria-labelledby="preview-title">
            <div className="preview-header">
              <h2 id="preview-title">{cameraOpen || !clip ? 'Camera preview' : 'Video preview'}</h2>
              <div className="compare" role="group" aria-label="Preview version">
                <button type="button" aria-pressed={view === 'original' || cameraOpen} onClick={() => switchView('original')} disabled={!clip || locked}>Original</button>
                <button type="button" aria-pressed={view === 'corrected' && !cameraOpen} onClick={() => switchView('corrected')} disabled={!result || locked} title={result ? undefined : 'Apply correction to unlock this preview'}>Corrected</button>
                <button type="button" aria-pressed={comparing} onClick={() => switchView('compare')} disabled={!result || locked} title="Play both videos side by side">Compare</button>
              </div>
            </div>
            <div className={`stage${dragging ? ' dragging' : ''}${comparing ? ' stage-compare' : ''}${cameraOpen ? ' stage-camera' : ''}${showPrompter ? ' stage-prompter' : ''}${recording ? ' stage-recording' : ''}`}
              style={comparing && clip ? { aspectRatio: 2 * clip.width / clip.height } : undefined}
              onDragEnter={(event) => {
                if (!event.dataTransfer.types.includes('Files')) return
                event.preventDefault()
                if (!locked && ++dragDepth.current === 1) setDragging(true)
              }}
              onDragOver={(event) => {
                if (!event.dataTransfer.types.includes('Files')) return
                event.preventDefault()
                event.dataTransfer.dropEffect = locked ? 'none' : 'copy'
              }}
              onDragLeave={() => { if (dragDepth.current > 0 && --dragDepth.current === 0) setDragging(false) }}
              onDrop={drop}>
              {comparing && <video className="match-video" ref={match} src={clip?.url} muted playsInline preload="auto"
                aria-label="Original comparison video" onLoadedMetadata={() => syncMatch(player.current?.currentTime ?? time)}
                onCanPlay={followPlayback} onError={() => {
                  pausePreview()
                  setError('The original video could not play in Compare.')
                }} />}
              {clip && <video className={`main-video${cameraOpen ? ' concealed' : ''}`} ref={player} src={selectedUrl}
                playsInline preload="auto" aria-label={`${view === 'original' ? 'Original' : 'Corrected'} video`}
                onLoadedMetadata={loaded} onTimeUpdate={() => {
                  if (!previewReady) return
                  const position = player.current?.currentTime ?? 0
                  setTime(position)
                  followPlayback()
                }}
                onPlay={() => setPlaying(true)} onPlaying={followPlayback}
                onPause={() => { setPlaying(false); followPlayback() }}
                onEnded={() => { setPlaying(false); followPlayback() }}
                onWaiting={followPlayback} onSeeking={followPlayback} onSeeked={followPlayback}
                onError={() => {
                  pausePreview()
                  setPreviewReady(false)
                  setError('The selected preview could not play in this browser.')
                }} />}
              {comparing && <div className="match-labels" aria-hidden="true"><span>Original</span><span>Corrected</span></div>}
              {stale && view !== 'original' && !cameraOpen && <span className="stale-preview">Previous strength</span>}
              {camera.stream && <video className="live" ref={live} autoPlay muted playsInline aria-label="Live camera preview" />}
              {camera.status === 'requesting' && <div className="stage-message"><strong>Opening camera</strong><span>Allow camera and microphone access to continue.</span></div>}
              {recording && <div className="recording" aria-label={`Recording ${clock(camera.elapsed)}`}><i /> <strong>REC</strong> <span>{clock(camera.elapsed)}</span></div>}
              {showPrompter && <TeleprompterOverlay prompter={prompter} />}
              {!clip && !cameraOpen && <div className="stage-message">
                <span className="focus-graphic" aria-hidden="true"><Icon name="camera" /></span>
                <strong>{dragging ? 'Drop your video here' : 'Add a video'}</strong>
                <span>{importing ? 'Opening your video…' : 'Drop an MP4 or WebM here, or choose a source.'}</span>
              </div>}
              {dragging && clip && <div className="stage-message drag-message"><strong>Drop your video here</strong></div>}
            </div>
            {cameraOpen ? <>
              <div className="camera-actions">
                {camera.stream && <div className="mic-monitor">
                  <span className="mic-status"><Icon name="mic" />{camera.mic ? 'Mic on' : 'Mic unavailable'}</span>
                  <MicrophoneMeter stream={camera.stream} active={camera.mic} />
                </div>}
                {camera.stream && <button type="button" className="button primary record-action" disabled={starting || saving}
                  onClick={recording ? camera.stop : camera.start}>
                  <Icon name={recording || saving ? 'stop' : 'camera'} />
                  {recording ? 'Stop recording' : saving ? 'Saving recording…' : starting ? 'Starting recording…' : 'Start recording'}
                </button>}
                <button type="button" className="button secondary close-camera" disabled={starting || saving}
                  onClick={recording ? camera.stop : camera.close}>
                  <Icon name="camera" />{camera.status === 'requesting' ? 'Cancel' : 'Close camera'}
                </button>
              </div>
              <p className="preview-note"><Icon name="info" />Your script is visible only to you — not in the recording.</p>
            </> : <div className="transport">
              <button type="button" className="button secondary play" aria-label={playing ? 'Pause' : 'Play'} disabled={!playable} onClick={playPause}><Icon name={playing ? 'pause' : 'play'} /></button>
              <span className="time">{readout}</span>
              <input type="range" aria-label="Seek video" aria-valuetext={readout} min="0" max={clip?.duration ?? 0} step="0.01"
                value={Math.min(time, clip?.duration ?? 0)} disabled={!playable} onChange={(event) => {
                  const next = Number(event.currentTarget.value)
                  if (player.current) player.current.currentTime = next
                  syncMatch(next)
                  setTime(next)
                }} />
              <span className="time">{clock(clip?.duration ?? 0)}</span>
            </div>}
            {!cameraOpen && <div className="file-bar">
              {clip ? <>
                <div className="file-details"><strong title={clip.file.name}>{clip.file.name}</strong><span>{clock(clip.duration)} · {clip.width} × {clip.height}</span></div>
                <button type="button" className="text-button" disabled={locked} onClick={() => download(clip.url, clip.file.name)}>Download original</button>
              </> : <span>Recommended formats · MP4 and WebM</span>}
            </div>}
          </section>
          <aside className="settings card" aria-label="Studio controls">
            {error && <p className="feedback error" role="alert">{error}</p>}
            {notice && <p className="feedback" role="status">{notice}</p>}
            <TeleprompterSettings prompter={prompter} />
            <section className="settings-section">
              <h2>Eye contact <span className="tag">Experimental</span></h2>
              <fieldset disabled={locked}>
                <legend>Correction strength</legend>
                <div className="strength">
                  <label><input type="radio" name="strength" checked={strength === 'gentle'} onChange={() => setStrength('gentle')} />Gentle</label>
                  <label><input type="radio" name="strength" checked={strength === 'stronger'} onChange={() => setStrength('stronger')} />Stronger</label>
                </div>
              </fieldset>
              <button type="button" className="button primary apply" disabled={locked || !clip || !previewReady || !renderSupported} onClick={apply}><Icon name="wand" />Apply Eye Contact</button>
              {!job && <p className={`setting-note${stale ? ' stale-note' : ''}`} role="status">{hint}</p>}
              {result && !locked && !stale && <button type="button" className="text-button example"
                onClick={() => switchView('compare', result.exampleTime)}>Inspect an adjusted frame</button>}
              {job && <div className="job">
                <p className="setting-note" role="status">{jobText}</p>
                <progress aria-label="Video rendering progress" max="1" value={job.phase === 'render' ? job.progress : undefined} />
                <button type="button" className="text-button" onClick={cancel}>Cancel processing</button>
              </div>}
            </section>
            <section className="settings-section export">
              <h2>Export</h2>
              <button type="button" className="button primary download" disabled={!result || locked || stale} onClick={() => {
                if (result && !stale) download(result.url, `${name}-eye-contact.${result.format}`)
              }}><Icon name="download" />{format ? `Download ${format}` : 'Download video'}</button>
              <p className="setting-note">{stale ? 'Apply the selected strength to download.' : result ? 'Includes the original audio when present.' : 'Apply correction to enable download.'}</p>
            </section>
            {diagnostics && <ProcessingDetails report={diagnostics} name={name} />}
          </aside>
        </div>
      </main>
    </>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
