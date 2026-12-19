import type { LoadReport, PlayerPort } from '@openpiano/agent'
import { Piano } from '@openpiano/audio'
import type { View } from '@openpiano/motion'
import { pieceUrl } from '@openpiano/score'
import type { MidiScore, Piece, PlayedNote } from '@openpiano/score'
import { createStage, detectMobileTier } from '@openpiano/stage'
import type { Stage } from '@openpiano/stage'
import type { Chrome } from '../ui/chrome'
import type { Timeline } from '../ui/transport'
import type { WorkerResponse } from '../workers/read.worker'

export interface PlayerDeps {
  canvas: HTMLCanvasElement
  pieces: readonly Piece[]
  chrome: Chrome
  timeline: Timeline
  onPieceChange: (piece?: Piece) => void
  onViewChange?: (view: View) => void
  onSpeedChange?: (speed: number) => void
}

/** Which hand the listener hears and sees (khoamusic fork). */
export type HandPart = 'both' | 'right' | 'left'

/** A count-in before playback (khoamusic fork). */
export interface CountIn {
  /** Prepare the audio inside the user gesture, before any waiting. */
  prime(): void
  /** Resolves true when the count ends, or false when it was cancelled. */
  run(): Promise<boolean>
  cancel(): void
}

/** The time that the hands take to move from the old score to the new score, in milliseconds. */
const SCORE_TRANSITION = 850

/** Coordinates audio playback, 3D stage rendering, worker score loading, and agent control. */
export class PlayerController {
  readonly piano = new Piano()
  readonly canvas: HTMLCanvasElement
  private readonly pieces: readonly Piece[]
  private readonly chrome: Chrome
  private readonly timeline: Timeline
  private readonly onPieceChange: (piece?: Piece) => void
  private readonly onViewChange: ((view: View) => void) | undefined
  private readonly onSpeedChange: ((speed: number) => void) | undefined
  private readonly mobile = detectMobileTier()
  private readonly stageReady: Promise<Stage>

  private stageInstance: Stage | undefined
  private scoreData: MidiScore | undefined
  private currentPiece: Piece | undefined
  private scoreLabel = ''
  private scoreComposer = ''
  private currentView: View
  private handsVisible = true
  private isPlaying = false
  private isRendering = false
  private isLoading = false
  private autoStarting = false
  private loadToken = 0
  private animationFrame = 0
  private transitionFrame = 0
  private playbackSeq = 0
  private worker: Worker | undefined
  private workerBusy = false
  private rejectWorker: ((err: Error) => void) | undefined
  private loadAbort: AbortController | undefined
  private lastVolume = 0.85
  private angleErrorShown = false
  private stageFailed = false
  private resolutionScale = 1
  private lastTickAt = 0
  private slowFrames = 0
  private fastFrames = 0
  // khoamusic fork: practice tools.
  private playedAll: PlayedNote[] = []
  private playedShown: PlayedNote[] = []
  private part: HandPart = 'both'
  private shift = 0
  private lastSource: File | Piece | undefined
  private counting = false
  countIn: CountIn | undefined
  onFrame: ((t: number) => void) | undefined
  /** Reads a MusicXML file into a score and its composer (khoamusic fork). */
  sheetLoader: ((file: File) => Promise<MidiScore & { composer?: string }>) | undefined
  /** Draws the sheet into exported videos (khoamusic fork). */
  sheetVideo:
    | ((
        width: number,
        height: number,
      ) => Promise<
        | {
            draw: (
              ctx: CanvasRenderingContext2D,
              rect: { x: number; y: number; w: number; h: number },
              t: number,
            ) => void
            done: () => void
          }
        | undefined
      >)
    | undefined
  private sheetLoaded = false

  constructor(deps: PlayerDeps) {
    this.canvas = deps.canvas
    this.pieces = deps.pieces
    this.chrome = deps.chrome
    this.timeline = deps.timeline
    this.onPieceChange = deps.onPieceChange
    this.onViewChange = deps.onViewChange
    this.onSpeedChange = deps.onSpeedChange
    this.currentView = deps.chrome.motionReduced ? 'treble' : 'auto'

    this.chrome.setCamera(this.currentView)
    this.chrome.setSpeed(this.piano.speed)
    this.chrome.setVolume(this.piano.volume)
    this.chrome.setHands(this.handsVisible)

    this.stageReady = createStage(this.canvas, {
      quality: this.mobile ? 'mobile' : 'high',
      onAngleReady: () => this.draw(),
      onAngleError: () => {
        if (this.angleErrorShown) return
        this.angleErrorShown = true
        this.chrome.notify('Some cameras could not load. Reload to try again.')
      },
    })
    this.stageReady
      .then((stage) => {
        this.stageInstance = stage
        stage.showHands(this.handsVisible)
        this.resize()
      })
      .catch(() => {
        this.stageFailed = true
        this.chrome.setStatus()
        this.chrome.notify(
          'The piano needs WebGL 2. Enable hardware acceleration and reload.',
          30000,
        )
      })

    new ResizeObserver(() => this.resize()).observe(this.canvas)
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && !this.isPlaying && !this.isRendering) this.draw()
    })
    this.bindMediaSession()
  }

  get stage(): Stage | undefined {
    return this.stageInstance
  }
  get score(): MidiScore | undefined {
    return this.scoreData
  }
  get piece(): Piece | undefined {
    return this.currentPiece
  }
  get label(): string {
    return this.scoreLabel
  }
  get view(): View {
    return this.currentView
  }
  get playing(): boolean {
    return this.isPlaying
  }
  get rendering(): boolean {
    return this.isRendering
  }
  get handsShown(): boolean {
    return this.handsVisible
  }
  get composer(): string {
    return this.scoreComposer
  }
  /** The notes that the hands play now, after the hand choice. */
  get playedNotes(): readonly PlayedNote[] {
    return this.playedShown
  }
  /** The camera angle and zoom that the stage shows at score time `t`. */
  shotAt(t: number) {
    return this.stageInstance?.shotAt(t, this.currentView)
  }
  /** True when the score came from a MusicXML file. */
  get hasSheet(): boolean {
    return this.sheetLoaded
  }
  get handPart(): HandPart {
    return this.part
  }
  get transpose(): number {
    return this.shift
  }

  /** Hear and see one hand only, or both hands. */
  setHandPart(part: HandPart) {
    if (this.isRendering || this.isLoading || part === this.part) return
    this.part = part
    if (!this.scoreData || !this.stageInstance) return
    const time = this.piano.time
    const resume = this.isPlaying
    this.stop()
    this.arrange(300, true)
    this.piano.seek(time)
    this.draw()
    this.animateTransition()
    if (resume) void this.toggle(true)
  }

  /** Move the whole piece up or down by semitones and plan the fingers again. */
  async setTranspose(semitones: number) {
    const shift = Math.max(-12, Math.min(12, Math.round(semitones)))
    if (this.isRendering || shift === this.shift) return
    this.shift = shift
    if (!this.lastSource || !this.scoreData) return
    const time = this.piano.time
    const resume = this.isPlaying
    const report = await this.load(this.lastSource, false, this.scoreComposer, true)
    if (report.error) return
    this.piano.seek(Math.min(time, this.scoreData.duration))
    this.draw()
    if (resume) void this.toggle(true)
  }

  /** Give the stage and the audio the notes of the chosen hand. */
  private arrange(transitionMs: number, keepSession: boolean) {
    const score = this.scoreData
    const stage = this.stageInstance
    if (!score || !stage) return
    const part = this.part
    this.playedShown =
      part === 'both' ? this.playedAll : this.playedAll.filter((note) => note.hand === part)
    stage.setNotes(this.playedShown, transitionMs)
    if (part === 'both') {
      this.piano.load(score, keepSession)
      return
    }
    const handOf = new Map(this.playedAll.map((note) => [note.id, note.hand]))
    // A note that the hands skip goes to the hand on its side of middle C.
    const notes = score.notes.filter(
      (note) => (handOf.get(note.id) ?? (note.pitch >= 60 ? 'right' : 'left')) === part,
    )
    this.piano.load({ ...score, notes }, keepSession)
  }

  setRendering(active: boolean) {
    this.isRendering = active
    if (!active) this.resize()
  }

  setView(view: View) {
    if (this.isRendering) return
    this.currentView = view
    this.chrome.setCamera(view)
    this.onViewChange?.(view)
    this.draw()
  }

  setSpeed(speed: number) {
    if (this.isRendering) return
    this.piano.speed = speed
    this.chrome.setSpeed(speed)
    this.onSpeedChange?.(speed)
  }

  setVolume(level: number) {
    if (level > 0) this.lastVolume = level
    this.piano.volume = level
    this.chrome.setVolume(level)
  }

  toggleMute() {
    this.setVolume(this.piano.volume ? 0 : this.lastVolume)
  }

  setHandsShown(shown: boolean) {
    if (this.isRendering) return
    this.handsVisible = shown
    this.stageInstance?.showHands(shown)
    this.chrome.setHands(shown)
    this.draw()
  }

  draw(t = this.piano.time) {
    if (!this.stageInstance || !this.scoreData || this.isRendering) return
    this.stageInstance.frame(t - this.runIn(t), this.currentView)
    this.timeline.setTime(t)
    this.onFrame?.(t)
  }

  /**
   * The time before the start of the score that the stage draws while the hands move to it.
   *
   * At the start of a score with a note at 0 s, the key of that note is already down. The hands
   * need time to arrive, so the stage draws the seconds before the note. The fingers then lift
   * and press the key together with it.
   */
  private runIn(t: number) {
    if (this.isPlaying || !this.handsVisible) return 0
    if (this.scoreData!.notes.some((note) => note.time < t)) return 0
    return (this.handsTravel() / 1000) * this.piano.speed
  }

  /** The time in milliseconds until the hands can play the next note in time. */
  private handsTravel() {
    const from = this.piano.time
    const next = this.scoreData?.notes.find((note) => note.time >= from)
    if (!next || !this.stageInstance) return 0
    const lead = ((next.time - from) * 1000) / this.piano.speed
    return Math.max(0, this.stageInstance.transitionLeft - lead)
  }

  resize() {
    if (!this.stageInstance || this.isRendering) return
    const dpr = this.mobile ? Math.min(devicePixelRatio, 1.5) : devicePixelRatio
    const minW = this.mobile ? 512 : 720
    const maxW = this.mobile ? 960 : 1920
    const scaled = this.canvas.clientWidth * dpr * this.resolutionScale
    const width = Math.min(maxW, Math.max(minW, Math.round(scaled / 16) * 16))
    this.stageInstance.size(width, (width * 9) / 16)
    this.draw()
  }

  stop() {
    this.playbackSeq++
    this.lastTickAt = 0
    this.slowFrames = 0
    this.fastFrames = 0
    this.piano.pause()
    cancelAnimationFrame(this.animationFrame)
    this.setPlaying(false)
  }

  async toggle(skipCountIn = false) {
    if (this.isRendering || this.isLoading || !this.scoreData || !this.stageInstance) return
    if (this.counting) {
      // A second press during the count stops it.
      this.counting = false
      ++this.playbackSeq
      this.countIn?.cancel()
      this.chrome.setStatus()
      return
    }
    if (this.isPlaying) {
      this.stop()
      this.chrome.setStatus()
      return
    }
    const seq = ++this.playbackSeq
    if (this.countIn && !skipCountIn) {
      // Unlock the audio inside the click. The count can outlast the user gesture.
      this.piano.unlock()
      this.countIn.prime()
      this.counting = true
      // Load the samples first: loading during the count would delay the piano after it.
      this.chrome.setStatus('Preparing the piano')
      try {
        await this.piano.prepareWindow(this.piano.time, 14 * this.piano.speed)
      } catch {
        // play() reports a loading failure below.
      }
      if (seq !== this.playbackSeq || !this.counting) return
      this.chrome.setStatus()
      const done = await this.countIn.run()
      this.counting = false
      if (!done || seq !== this.playbackSeq || this.isRendering) return
    }
    this.setPlaying(true)
    try {
      await this.piano.play()
      if (this.isPlaying && seq === this.playbackSeq) {
        this.chrome.setStatus()
        this.tick()
      }
    } catch (err) {
      if (seq !== this.playbackSeq) return
      this.stop()
      this.chrome.setStatus()
      this.chrome.notify(
        err instanceof Error ? err.message : 'This browser could not play the audio.',
      )
    }
  }

  seek(seconds: number, smooth = false) {
    if (!this.scoreData || this.isRendering || this.isLoading) return
    if (smooth && Math.abs(seconds - this.piano.time) > 0.25) {
      this.stageInstance?.transition(800)
    } else {
      this.stageInstance?.cancelTransition()
    }
    this.piano.seek(seconds)
    this.draw()
    if (smooth && !this.isPlaying) this.animateTransition()
  }

  /** Go to the next or previous piece in the library while preserving play state. */
  step(direction: 1 | -1) {
    if (this.isRendering) return
    // The first press of the previous button returns to the start of the piece.
    if (direction < 0 && this.piano.time > 3 && !this.isLoading) {
      this.seek(0, this.isPlaying)
      return
    }
    const index = this.currentPiece
      ? this.pieces.indexOf(this.currentPiece)
      : direction > 0
        ? -1
        : 0
    const next = this.pieces[(index + direction + this.pieces.length) % this.pieces.length]
    void this.load(next, this.isPlaying || this.autoStarting)
  }

  /** Load a user MIDI file or built-in piece. `credit` is the composer for a non-library score. */
  async load(
    source: File | Piece,
    start = false,
    credit = '',
    smooth = start,
  ): Promise<LoadReport> {
    if (this.isRendering) {
      return { error: 'The player makes a video now. Try again later.', warnings: [] }
    }
    const replaced: LoadReport = { error: 'A newer score replaced this score.', warnings: [] }
    const seq = ++this.loadToken
    const piece = source instanceof File ? undefined : source
    if (this.counting) this.countIn?.cancel()
    this.autoStarting = start
    this.chrome.clearNotice()
    this.loadAbort?.abort()
    const loadAbort = (this.loadAbort = new AbortController())
    if (this.workerBusy) this.terminateWorker()
    this.stop()
    if (start) this.piano.unlock()
    this.isLoading = true
    this.chrome.setLoading(true, !!this.scoreData)
    this.chrome.setStatus(this.scoreData ? 'Reading the score' : 'Preparing the piano')

    let loaded = false
    let fault = ''
    const warnings: string[] = []
    try {
      const name = source instanceof File ? source.name : source.path
      // A MusicXML file is read by the sheet view; the worker only plans the fingers.
      const sheet =
        source instanceof File && /\.(musicxml|mxl|xml)$/i.test(name) && this.sheetLoader
          ? await this.sheetLoader(source)
          : undefined
      const bytes = sheet
        ? new ArrayBuffer(0)
        : await this.readSourceBytes(source, loadAbort.signal)
      if (seq !== this.loadToken) return replaced
      const [result, stage] = await Promise.all([
        this.parseInWorker(bytes, name, this.lastSource === source ? this.shift : 0, sheet),
        this.stageReady,
      ])
      this.sheetLoaded = !!sheet
      if (sheet?.composer) credit ||= sheet.composer
      if (seq !== this.loadToken) return replaced

      this.stageInstance = stage
      // A new piece starts in its own key with both hands.
      if (this.lastSource !== source) {
        this.shift = 0
        this.part = 'both'
      }
      this.lastSource = source
      this.scoreData = result.score
      this.playedAll = result.notes
      // The catalogue has a better title than the file of a built-in piece.
      if (piece) this.scoreData.title = piece.title
      this.currentPiece = piece
      this.onPieceChange(piece)
      this.arrange(smooth ? SCORE_TRANSITION : 0, start)
      this.timeline.load(this.scoreData)

      const title = this.scoreData.title || (source instanceof File && source.name) || 'Piano'
      const composer = piece?.composer ?? credit
      this.scoreComposer = composer
      this.updateMediaMetadata(title, composer)
      warnings.push(...this.scoreData.warnings)
      if (result.skipped) {
        warnings.push(
          result.skipped === 1
            ? 'The hands do not play 1 note that shares a key, is out of reach, or comes too fast. The audio includes it.'
            : `The hands do not play ${result.skipped} notes that share a key, are out of reach, or come too fast. The audio includes them.`,
        )
      }
      this.scoreLabel = this.chrome.showScoreDetails({
        score: this.scoreData,
        title,
        composer,
        piece,
        warnings,
      })
      // A built-in piece shows its warnings only in the score details.
      if (warnings.length && !piece) this.chrome.notify(warnings.join(' '), 9000)
      this.chrome.setPending(false)
      this.resize()
      if (smooth && stage.transitioning) this.animateTransition()
      this.chrome.setStatus()
      loaded = true
      // Pre-warm only the opening window at load; remaining samples stream once playback begins.
      void this.piano.prepareWindow(0, 12).catch((err) => {
        if (seq === this.loadToken) {
          this.chrome.notify(
            err instanceof Error ? err.message : 'The piano sounds could not load.',
          )
        }
      })
    } catch (err) {
      if (seq !== this.loadToken) return replaced
      this.piano.pause()
      this.chrome.setStatus()
      fault = err instanceof Error ? err.message : 'This file could not load. Choose a MIDI file.'
      if (!this.stageFailed) this.chrome.notify(fault)
    } finally {
      if (seq === this.loadToken) {
        this.isLoading = false
        this.autoStarting = false
        this.chrome.setLoading(false, !!this.scoreData)
      }
    }
    if (loaded && start && seq === this.loadToken && !this.isPlaying) void this.toggle()
    return fault ? { error: fault, warnings } : { warnings }
  }

  /** Start playback for an AI agent. Returns false when the browser holds audio until user gesture. */
  async beginForAgent(): Promise<boolean> {
    if (!this.scoreData || this.isRendering || this.isLoading) return false
    if (!this.isPlaying) {
      const token = this.loadToken
      await this.handsArrive()
      if (token !== this.loadToken || this.isRendering) return false
      if (!this.isPlaying) void this.toggle()
    }
    const start = performance.now()
    // The first play also loads the piano sounds. Give that load more time than the audio clock.
    while (this.isPlaying && !this.piano.playing && performance.now() - start < 30000) {
      if (!this.piano.audible && performance.now() - start > 1500) break
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    if (this.isPlaying && this.piano.playing) return true
    if (this.isPlaying) {
      this.stop()
      this.chrome.setStatus()
      this.chrome.setAudioHeld(true)
      this.chrome.notify('An agent sent this music. Select Play to hear it.', 12000)
    }
    return false
  }

  /**
   * Wait until the hands can be at the next note in time.
   *
   * The hands move to a new score in a short transition. Without this wait, a score that starts
   * with a note at 0 s plays that note before the hand is at the key.
   */
  private async handsArrive() {
    while (!this.isPlaying && this.handsVisible && this.handsTravel() > 0) {
      await new Promise((resolve) => setTimeout(resolve, 16))
    }
  }

  /** Expose the Clean Architecture port consumed by `@openpiano/agent`. */
  toAgentPort(): PlayerPort {
    return {
      pieces: this.pieces,
      load: (source, composer) => this.load(source, false, composer, true),
      play: () => this.beginForAgent(),
      pause: () => {
        if (this.isPlaying) this.stop()
      },
      seek: (seconds) => this.seek(seconds, true),
      configure: (config) => {
        if (this.isRendering) return
        if (config.camera) this.setView(config.camera)
        if (config.speed != null) this.setSpeed(config.speed)
        if (config.muted != null) {
          if (config.muted && this.piano.volume > 0) this.setVolume(0)
          else if (!config.muted && this.piano.volume === 0) this.setVolume(this.lastVolume)
        }
        if (config.volume != null) this.setVolume(config.volume)
        if (config.hands != null) this.setHandsShown(config.hands)
        if (config.cinema != null) this.chrome.setCinemaFrame(config.cinema)
      },
      state: () => ({
        title: this.scoreData?.title ?? '',
        composer: this.scoreComposer,
        duration: this.scoreData?.duration ?? 0,
        position: this.scoreData ? this.piano.time : 0,
        playing: this.isPlaying,
        notes: this.scoreData?.notes.length ?? 0,
        camera: this.currentView,
        speed: this.piano.speed,
        volume: this.piano.volume,
        hands: this.handsVisible,
        cinema: this.chrome.isCinemaFrame,
      }),
    }
  }

  private setPlaying(value: boolean) {
    this.isPlaying = value
    this.chrome.setPlaying(value)
    if ('mediaSession' in navigator) {
      navigator.mediaSession.playbackState = value ? 'playing' : 'paused'
    }
  }

  private bindMediaSession() {
    if (!('mediaSession' in navigator)) return
    const ms = navigator.mediaSession
    const bind = (action: MediaSessionAction, fn: () => void) => {
      try {
        ms.setActionHandler(action, fn)
      } catch {
        // Ignore unsupported MediaSession actions.
      }
    }
    bind('play', () => {
      if (!this.isPlaying) void this.toggle()
    })
    bind('pause', () => {
      if (this.isPlaying) this.stop()
    })
    bind('previoustrack', () => this.step(-1))
    bind('nexttrack', () => this.step(1))
  }

  private updateMediaMetadata(title: string, composer: string) {
    if (!('mediaSession' in navigator) || typeof MediaMetadata === 'undefined') return
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title,
        artist: composer || 'KhoaPiano',
        album: 'KhoaPiano',
      })
    } catch {
      // Ignore environments without MediaMetadata support.
    }
  }

  private tick() {
    if (!this.isPlaying || this.isRendering) return
    cancelAnimationFrame(this.transitionFrame)
    const now = performance.now()
    if (this.lastTickAt > 0) {
      const delta = now - this.lastTickAt
      if (delta < 250) {
        if (delta > 28) {
          this.slowFrames++
          this.fastFrames = 0
          if (this.slowFrames >= 24 && this.resolutionScale > 0.72) {
            this.slowFrames = 0
            this.resolutionScale = this.resolutionScale > 0.86 ? 0.85 : 0.72
            this.resize()
          }
        } else if (delta < 18.5 && this.resolutionScale < 1) {
          this.fastFrames++
          this.slowFrames = 0
          if (this.fastFrames >= 120) {
            this.fastFrames = 0
            this.resolutionScale = this.resolutionScale < 0.84 ? 0.85 : 1
            this.resize()
          }
        } else {
          this.slowFrames = Math.max(0, this.slowFrames - 1)
        }
      }
    }
    this.lastTickAt = now
    // Sample the audio clock on each display refresh, including slow replay.
    this.draw(this.piano.time)
    if (this.piano.playing) this.animationFrame = requestAnimationFrame(() => this.tick())
    else this.stop()
  }

  private animateTransition() {
    cancelAnimationFrame(this.transitionFrame)
    const step = () => {
      if (this.isPlaying || this.isRendering || !this.stageInstance?.transitioning) return
      this.draw(this.piano.time)
      if (this.stageInstance.transitioning) {
        this.transitionFrame = requestAnimationFrame(step)
      }
    }
    this.transitionFrame = requestAnimationFrame(step)
  }

  private terminateWorker() {
    const rejectPending = this.rejectWorker
    this.rejectWorker = undefined
    this.worker?.terminate()
    this.worker = undefined
    this.workerBusy = false
    rejectPending?.(Error('A newer score replaced this score.'))
  }

  private async readSourceBytes(source: File | Piece, signal?: AbortSignal): Promise<ArrayBuffer> {
    if (source instanceof File) return source.arrayBuffer()
    const response = await fetch(pieceUrl(source), { signal })
    if (!response.ok) throw Error('This piece could not load. Try again.')
    return response.arrayBuffer()
  }

  private parseInWorker(
    bytes: ArrayBuffer,
    name: string,
    transpose = 0,
    sheet?: MidiScore,
  ): Promise<{ score: MidiScore; notes: PlayedNote[]; skipped: number }> {
    const worker = (this.worker ??= new Worker(
      new URL('../workers/read.worker.ts', import.meta.url),
      { type: 'module' },
    ))
    this.workerBusy = true
    return new Promise((resolve, reject) => {
      this.rejectWorker = reject
      worker.onerror = () => {
        this.rejectWorker = undefined
        this.terminateWorker()
        reject(Error('Cannot read the score. Try a different MIDI file.'))
      }
      worker.onmessage = ({ data }: MessageEvent<WorkerResponse>) => {
        this.workerBusy = false
        this.rejectWorker = undefined
        if ('error' in data) reject(Error(data.error))
        else resolve(data)
      }
      worker.postMessage({ bytes, name, transpose, ...(sheet ? { score: sheet } : {}) }, [bytes])
    })
  }
}
