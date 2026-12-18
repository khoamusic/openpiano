/**
 * Sheet music view (khoamusic fork).
 *
 * Opens a MusicXML file (exported from MuseScore), draws it as a page of staves on a dark panel,
 * and gives the player the notes to play. During playback a glowing playhead glides through the
 * music, the sounding notes light up in the colour of their hand, and the page turns by itself.
 *
 * The drawing uses OpenSheetMusicDisplay, loaded only when a MusicXML file is opened.
 */
import type { OpenSheetMusicDisplay } from 'opensheetmusicdisplay'
import type { MidiScore, Note } from '@openpiano/score'
import type { Angle } from '@openpiano/motion'
import { fallsRect } from './falling'

type Hand = 'right' | 'left'

interface Head {
  el: SVGGElement
  hand: Hand
  end: number
}

interface Step {
  /** Score seconds. */
  time: number
  x: number
  y: number
  h: number
  heads: Head[]
}

export function isSheetFile(name: string) {
  return /\.(musicxml|mxl|xml)$/i.test(name)
}

const VELOCITY = 0.6
/** Notes play for this share of their written length, so repeated notes stay distinct. */
const LEGATO = 0.94

export function createSheetView(root: HTMLElement, onChange?: () => void) {
  root.innerHTML = `
    <div class="sheet-scroll"><div class="sheet-music"></div><div class="sheet-head"></div></div>
    <p class="sheet-empty">Open a MusicXML file (MuseScore: File → Export → MusicXML) to show the sheet music.</p>`
  const scroller = root.querySelector<HTMLElement>('.sheet-scroll')!
  const music = root.querySelector<HTMLElement>('.sheet-music')!
  const head = root.querySelector<HTMLElement>('.sheet-head')!

  let osmd: OpenSheetMusicDisplay | undefined
  let steps: Step[] = []
  let loaded = false
  let shown = false
  let laidOutWidth = 0
  let laidOutHeight = 0
  let lit = new Set<Head>()
  let scrollTarget = 0
  let relayout = 0
  let pendingWidth = 0
  let pendingHeight = 0

  function walk(): { notes: Note[]; meter?: [number, number]; bpm?: number; duration: number } {
    const cursor = osmd!.cursor
    cursor.show()
    cursor.reset()
    const it = cursor.Iterator
    const notes: Note[] = []
    const found: Step[] = []
    const staves = new Set<number>()
    let seconds = 0
    let lastWhole = 0
    let bpm = it.CurrentMeasure?.TempoInBPM || 120
    const firstBpm = bpm
    const signature = it.CurrentMeasure?.ActiveTimeSignature
    let guard = 0
    while (!it.EndReached && guard++ < 50000) {
      const whole = it.CurrentEnrolledTimestamp.RealValue
      // The time since the last step passed at the tempo of that step.
      seconds += Math.max(0, whole - lastWhole) * (240 / bpm)
      lastWhole = whole
      bpm = it.CurrentMeasure?.TempoInBPM || bpm
      const perWhole = 240 / bpm
      const ends = new Map<unknown, number>()
      for (const entry of it.CurrentVoiceEntries ?? []) {
        if (entry.IsGrace) continue
        for (const note of entry.Notes) {
          if (note.isRest() || !note.Pitch) continue
          const tie = note.NoteTie
          // A note tied from an earlier one is already sounding.
          if (tie && tie.StartNote !== note) continue
          const length = (tie ? tie.Duration : note.Length).RealValue * perWhole
          const staff = note.ParentStaff?.idInMusicSheet ?? 0
          staves.add(staff)
          ends.set(note, seconds + length)
          notes.push({
            id: notes.length,
            pitch: note.halfTone + 12,
            time: seconds,
            duration: Math.max(0.05, length * LEGATO),
            velocity: VELOCITY,
            track: staff,
            channel: 0,
          })
        }
      }
      const el = cursor.cursorElement
      const heads: Head[] = []
      for (const g of cursor.GNotesUnderCursor()) {
        const end = ends.get(g.sourceNote)
        const svg = (g as unknown as { getSVGGElement?: () => SVGGElement }).getSVGGElement?.()
        if (end === undefined || !svg) continue
        heads.push({ el: svg, hand: 'right', end })
        ;(heads.at(-1) as Head & { staff?: number }).staff =
          g.sourceNote.ParentStaff?.idInMusicSheet ?? 0
      }
      found.push({
        time: seconds,
        x: parseFloat(el.style.left) || 0,
        y: parseFloat(el.style.top) || 0,
        h: parseFloat(el.style.height) || 0,
        heads,
      })
      cursor.next()
    }
    cursor.hide()
    // The lowest staff is the left hand when there are two or more staves.
    const lowest = Math.max(...staves)
    for (const step of found) {
      for (const h of step.heads) {
        const staff = (h as Head & { staff?: number }).staff ?? 0
        h.hand = staves.size > 1 && staff === lowest ? 'left' : 'right'
      }
    }
    steps = found
    const duration = notes.reduce((end, n) => Math.max(end, n.time + n.duration), 0) + 1
    const meter: [number, number] | undefined = signature
      ? [signature.Numerator, signature.Denominator]
      : undefined
    return { notes, duration, bpm: firstBpm, ...(meter ? { meter } : {}) }
  }

  /** Lay the music out for the width of the panel, at a size that shows two systems. */
  function layout() {
    if (!osmd || !loaded) return
    const width = scroller.clientWidth
    const height = scroller.clientHeight
    if (width < 50 || height < 50) return
    music.style.width = width + 'px'
    osmd.Zoom = 1
    osmd.render()
    walk()
    const tall = median(steps.map((s) => s.h).filter((h) => h > 0)) || 100
    const zoom = Math.min(1.6, Math.max(0.45, (height * 0.4) / tall))
    if (Math.abs(zoom - 1) > 0.04) {
      osmd.Zoom = zoom
      osmd.render()
      walk()
    }
    laidOutWidth = width
    laidOutHeight = height
    lit = new Set()
    scroller.scrollTop = 0
    scrollTarget = 0
  }

  function median(values: number[]) {
    const sorted = [...values].sort((a, b) => a - b)
    return sorted[Math.floor(sorted.length / 2)] ?? 0
  }

  function stepAt(t: number) {
    let low = 0
    let high = steps.length
    while (low < high) {
      const mid = (low + high) >>> 1
      if (steps[mid]!.time <= t) low = mid + 1
      else high = mid
    }
    return Math.max(0, low - 1)
  }

  function place(rect: { x: number; y: number; w: number; h: number }) {
    root.style.left = rect.x + 'px'
    root.style.top = rect.y + 'px'
    root.style.width = rect.w + 'px'
    root.style.height = rect.h + 'px'
  }

  return {
    get loaded() {
      return loaded
    },
    get shown() {
      return shown
    },
    show(value: boolean) {
      shown = value
      root.hidden = !value
    },
    clear() {
      loaded = false
      steps = []
      lit = new Set()
      osmd?.clear()
      root.classList.remove('has-music')
    },
    /** Read a MusicXML file, draw it and return the notes for the piano. */
    async load(file: File): Promise<MidiScore> {
      const { OpenSheetMusicDisplay } = await import('opensheetmusicdisplay')
      osmd ??= new OpenSheetMusicDisplay(music, {
        autoResize: false,
        backend: 'svg',
        drawTitle: false,
        drawSubtitle: false,
        drawComposer: false,
        drawLyricist: false,
        drawCredits: false,
        drawPartNames: false,
        drawMeasureNumbers: true,
        drawMeasureNumbersOnlyAtSystemStart: true,
        followCursor: false,
        defaultColorMusic: '#efe4d0',
        pageBackgroundColor: '#00000000',
      })
      const text = /\.mxl$/i.test(file.name) ? file : await file.text()
      await osmd.load(text as string | Blob)
      loaded = true
      root.classList.add('has-music')
      // Lay out once now for the notes; the visible size comes with the first frame.
      const wasHidden = root.hidden
      root.hidden = false
      root.style.visibility = wasHidden ? 'hidden' : ''
      if (scroller.clientWidth < 50) place({ x: 0, y: 0, w: 1200, h: 400 })
      music.style.width = Math.max(600, scroller.clientWidth) + 'px'
      osmd.Zoom = 1
      osmd.render()
      const result = walk()
      root.hidden = wasHidden
      root.style.visibility = ''
      laidOutWidth = 0
      const sheet = osmd.Sheet
      const title = sheet?.TitleString || file.name.replace(/\.[^.]+$/, '')
      if (!result.notes.length) throw new Error('This sheet has no notes to play.')
      return {
        notes: result.notes,
        pedals: [],
        title,
        duration: result.duration,
        warnings: [],
        ...(result.bpm ? { bpm: result.bpm } : {}),
        ...(result.meter ? { meter: result.meter } : {}),
      }
    },
    get composer() {
      return osmd?.Sheet?.ComposerString ?? ''
    },
    /** Move the panel to its place for the camera, the playhead to `t`, and turn the page. */
    render(
      t: number,
      shot: { angle: Angle; scale: number } | undefined,
      area: HTMLElement,
      playing = false,
    ) {
      if (!shown) return
      const art = area.querySelector('#scene')?.getBoundingClientRect()
      const box = area.getBoundingClientRect()
      if (!art || !shot) return
      const top = Math.max(0, 64 - box.top)
      const rect = fallsRect(
        shot.angle,
        shot.scale,
        { x: art.left - box.left, y: art.top - box.top, w: art.width, h: art.height },
        top,
      )
      if (!rect) {
        root.style.visibility = 'hidden'
        return
      }
      root.style.visibility = ''
      // Keep the page inside the window and leave a margin around it.
      const left = Math.max(rect.x, 8)
      const right = Math.min(rect.x + rect.w, box.width - 8)
      place({ x: left, y: rect.y + 6, w: right - left, h: rect.h - 12 })
      if (!loaded) return
      const width = scroller.clientWidth
      const height = scroller.clientHeight
      if (Math.abs(width - laidOutWidth) > 24 || Math.abs(height - laidOutHeight) > 40) {
        // Lay out again once the size has settled for a moment.
        if (width !== pendingWidth || height !== pendingHeight) {
          pendingWidth = width
          pendingHeight = height
          clearTimeout(relayout)
          relayout = window.setTimeout(() => {
            layout()
            onChange?.()
          }, 200)
        }
        return
      }
      if (!steps.length) return
      const i = stepAt(t)
      const a = steps[i]!
      const b = steps[i + 1]
      let x = a.x
      if (b && t > a.time) {
        const k = Math.min(1, (t - a.time) / Math.max(0.001, b.time - a.time))
        // Glide to the next note on the same line, or a little ahead at the end of a line.
        x = b.y === a.y && b.x > a.x ? a.x + (b.x - a.x) * k : a.x + 18 * k
      }
      head.style.transform = `translate(${x}px, ${a.y}px)`
      head.style.height = a.h + 'px'
      // Turn the page when the line with the playhead is not fully in view. Leave room above the
      // staves for tempo marks, dynamics and slurs.
      const view = scroller.clientHeight
      const margin = Math.min(a.h * 0.45, view * 0.2)
      if (a.y - margin < scrollTarget - 1 || a.y + a.h > scrollTarget + view) {
        scrollTarget = Math.max(0, a.y - margin)
        scroller.scrollTo({ top: scrollTarget, behavior: playing ? 'smooth' : 'auto' })
      }
      // Light the notes that sound now.
      const next = new Set<Head>()
      for (let j = i; j >= 0 && steps[j]!.time > t - 8; j--) {
        for (const h of steps[j]!.heads) if (h.end > t && steps[j]!.time <= t) next.add(h)
      }
      for (const h of lit) if (!next.has(h)) h.el.classList.remove('lit-right', 'lit-left')
      for (const h of next)
        if (!lit.has(h)) h.el.classList.add(h.hand === 'left' ? 'lit-left' : 'lit-right')
      lit = next
    },
  }
}
