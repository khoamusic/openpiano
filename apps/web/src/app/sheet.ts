/**
 * Sheet music view (khoamusic fork).
 *
 * Opens a MusicXML file (exported from MuseScore), shows it one line of a few bars at a time on a
 * dark panel, and gives the player the notes to play, with grace notes, dynamics and pedalling.
 * During playback a glowing playhead glides through the line, the sounding notes light up in the
 * colour of their hand, and the next line fades in when the playhead reaches it.
 *
 * The panel is a fixed band above the piano: it keeps its size when the camera changes, and the
 * music is laid out again only when the window changes size.
 *
 * The drawing uses OpenSheetMusicDisplay, loaded only when a MusicXML file is opened.
 */
import type { OpenSheetMusicDisplay } from 'opensheetmusicdisplay'
import type { MidiScore, Note, Pedal } from '@openpiano/score'

type Hand = 'right' | 'left'
type OsmdNote = Parameters<OpenSheetMusicDisplay['EngravingRules']['GNote']>[0]
type Fraction = OsmdNote['Length']

interface Head {
  note: OsmdNote
  hand: Hand
  start: number
  end: number
  el?: SVGGElement
  /** The notehead box in the drawn music, for the video. */
  box?: { x: number; y: number; w: number; h: number }
}

interface Event {
  /** Score seconds. */
  time: number
  /** The written position of the step, in whole notes. */
  source: Fraction
  heads: Head[]
}

interface Line {
  /** Top and bottom of everything drawn on the line, and of its staves, in pixels. */
  top: number
  bottom: number
  staffTop: number
  staffBottom: number
}

interface Layout {
  width: number
  height: number
  zoom: number
  lines: Line[]
  /** For each event: its x and line. */
  xs: number[]
  lineOf: number[]
}

export interface Box {
  x: number
  y: number
  w: number
  h: number
}

export function isSheetFile(name: string) {
  return /\.(musicxml|mxl|xml)$/i.test(name)
}

/** Notes play for this share of their written length, so repeated notes stay distinct. */
const LEGATO = 0.94
/** The volume before the first dynamic marking: mezzo forte. */
const DEFAULT_VOLUME = 0.5
const PAD_X = 18
const PAD_Y = 8

/** The band for the sheet above the piano picture `scene` inside an area `box`, below `top`. */
export function sheetBand(scene: Box, box: { w: number }, top: number): Box {
  const x = Math.max(scene.x, 0) + 8
  const right = Math.min(scene.x + scene.w, box.w) - 8
  const h = Math.round(Math.min(300, Math.max(140, scene.h * 0.3)))
  return { x, y: top + 6, w: Math.max(200, right - x), h }
}

export function createSheetView(root: HTMLElement, onChange?: () => void) {
  root.innerHTML = `
    <div class="sheet-window"><div class="sheet-music"><div class="sheet-score"></div><div class="sheet-head"></div></div></div>
    <p class="sheet-empty">Open a MusicXML file (MuseScore: File → Export → MusicXML) to show the sheet music.</p>`
  // The score and the playhead move together, so a new line slides in with its playhead.
  const music = root.querySelector<HTMLElement>('.sheet-music')!
  const scoreEl = root.querySelector<HTMLElement>('.sheet-score')!
  const head = root.querySelector<HTMLElement>('.sheet-head')!

  let osmd: OpenSheetMusicDisplay | undefined
  let events: Event[] = []
  let layout: Layout | undefined
  let loaded = false
  let shown = false
  let lit = new Set<Head>()
  let line = -1
  let relayout = 0
  let wanted = { w: 0, h: 0 }

  /** How long a note sounds (share of its written length) and how much louder, from its marks. */
  function articulation(marks: number[]) {
    // OSMD ArticulationEnum: accent 0, strongaccent 1, marcatoup 3, marcatodown 4, staccato 6,
    // staccatissimo 7, spiccato 8, tenuto 9, detachedlegato 25.
    const has = (...kinds: number[]) => kinds.some((k) => marks.includes(k))
    let share = LEGATO
    if (has(6)) share = 0.42
    if (has(7, 8)) share = 0.28
    if (has(25)) share = 0.7
    if (has(9) && !has(6, 7, 8)) share = 1
    const accent = has(1, 3, 4) ? 0.16 : has(0) ? 0.1 : 0
    return { share, accent, short: has(6, 7, 8) }
  }

  function handOf(staff: number, staves: number): Hand {
    // With two or more staves, the lowest staff is the left hand.
    return staves > 1 && staff === staves - 1 ? 'left' : 'right'
  }

  // Reading the score: notes, grace notes, dynamics and pedal, in playing order with repeats.
  function read(): { score: MidiScore; composer: string } {
    const sheet = osmd!.Sheet
    const staves = sheet.Staves.length
    // Dynamics and pedal marks in written time (whole notes).
    const dynamics: { at: number; volume: number }[] = []
    const ramps: { from: number; to: number; up: boolean }[] = []
    const pedalMarks: { at: number; down: boolean }[] = []
    for (const measure of sheet.SourceMeasures) {
      for (const staffMarks of measure.StaffLinkedExpressions) {
        for (const mark of staffMarks ?? []) {
          const at = mark.AbsoluteTimestamp.RealValue
          const instant = mark.InstantaneousDynamic
          if (instant && Number.isFinite(instant.Volume)) {
            dynamics.push({ at, volume: instant.Volume })
          }
          const ramp = mark.StartingContinuousDynamic
          if (ramp) {
            const end = ramp.EndMultiExpression?.AbsoluteTimestamp.RealValue ?? at + 1
            ramps.push({ from: at, to: Math.max(end, at + 0.0625), up: ramp.DynamicType === 0 })
          }
          if (mark.PedalEnd) pedalMarks.push({ at, down: false })
          if (mark.PedalStart) pedalMarks.push({ at, down: true })
        }
      }
    }
    dynamics.sort((a, b) => a.at - b.at)
    // A crescendo or diminuendo written as text has no end: it lasts until the next dynamic, and
    // never more than eight bars of four beats.
    for (const ramp of ramps) {
      const next = dynamics.find((d) => d.at > ramp.from + 1e-6)
      ramp.to = Math.min(ramp.to, next ? next.at : Infinity, ramp.from + 8)
    }
    if (new URLSearchParams(location.search).has('debug')) {
      Object.assign(window, { khoaMarks: { dynamics, ramps, pedalMarks } })
    }
    pedalMarks.sort((a, b) => a.at - b.at || Number(a.down) - Number(b.down))

    const volumeBefore = (at: number) => {
      let volume = DEFAULT_VOLUME
      for (const d of dynamics) {
        if (d.at > at + 1e-6) break
        volume = d.volume
      }
      return volume
    }
    const volumeAt = (at: number) => {
      for (const ramp of ramps) {
        if (at <= ramp.from || at >= ramp.to + 1e-6) continue
        const start = volumeBefore(ramp.from)
        const next = dynamics.find((d) => d.at >= ramp.to - 1e-6 && d.at <= ramp.to + 1)
        const target = next ? next.volume : start + (ramp.up ? 0.2 : -0.2)
        return start + ((target - start) * (at - ramp.from)) / (ramp.to - ramp.from)
      }
      return volumeBefore(at)
    }
    // OSMD gives p about 0.22 and f about 0.85: a gentler curve keeps p audible.
    const velocityOf = (volume: number) => Math.min(1, Math.max(0.2, 0.3 + 0.62 * volume))

    const it = sheet.MusicPartManager.getIterator()
    const notes: Note[] = []
    const pedals: Pedal[] = []
    const found: Event[] = []
    let seconds = 0
    let lastWhole = 0
    let lastSource = -1
    let bpm = it.CurrentMeasure?.TempoInBPM || 120
    const firstBpm = bpm
    const signature = it.CurrentMeasure?.ActiveTimeSignature
    let pedalAt = 0
    let pedalDown = -1
    let guard = 0
    while (!it.EndReached && guard++ < 100000) {
      const whole = it.CurrentEnrolledTimestamp.RealValue
      // The time since the last step passed at the tempo of that step.
      seconds += Math.max(0, whole - lastWhole) * (240 / bpm)
      lastWhole = whole
      bpm = it.CurrentMeasure?.TempoInBPM || bpm
      const perWhole = 240 / bpm
      const source = it.currentTimeStamp.clone()
      const written = source.RealValue

      // Pedal marks up to this step. A jump back in the written music is a repeat.
      if (written < lastSource) {
        pedalAt = pedalMarks.findIndex((p) => p.at >= written - 1e-6)
        if (pedalAt < 0) pedalAt = pedalMarks.length
      }
      while (pedalAt < pedalMarks.length && pedalMarks[pedalAt]!.at <= written + 1e-6) {
        const mark = pedalMarks[pedalAt++]!
        if (pedalDown >= 0) {
          pedals.push({
            time: pedalDown,
            duration: Math.max(0.02, seconds - pedalDown),
            channel: 0,
          })
          pedalDown = -1
        }
        if (mark.down) pedalDown = seconds + 0.01
      }
      lastSource = written

      const velocity = velocityOf(volumeAt(written))
      const heads: Head[] = []
      const graces: { note: OsmdNote; staff: number }[][] = []
      for (const entry of it.CurrentVoiceEntries ?? []) {
        const playing = entry.Notes.filter((n) => !n.isRest() && n.Pitch)
        if (entry.IsGrace) {
          if (playing.length) {
            graces.push(
              playing.map((n) => ({ note: n, staff: n.ParentStaff?.idInMusicSheet ?? 0 })),
            )
          }
          continue
        }
        const touch = articulation(entry.Articulations?.map((a) => a.articulationEnum) ?? [])
        for (const note of playing) {
          const tie = note.NoteTie
          // A note tied from an earlier one is already sounding.
          if (tie && tie.StartNote !== note) continue
          const length = (tie ? tie.Duration : note.Length).RealValue * perWhole
          const staff = note.ParentStaff?.idInMusicSheet ?? 0
          // Staccato under a slur is portato: shorter than legato, longer than staccato.
          const share =
            touch.short && note.NoteSlurs?.length ? Math.max(touch.share, 0.62) : touch.share
          notes.push({
            id: 0,
            pitch: note.halfTone + 12,
            time: seconds,
            duration: Math.max(0.06, length * share),
            velocity: Math.min(1, velocity + touch.accent),
            track: staff,
            channel: 0,
          })
          heads.push({ note, hand: handOf(staff, staves), start: seconds, end: seconds + length })
        }
      }
      // Grace notes are played quickly just before the beat.
      if (graces.length) {
        const previous = found.at(-1)?.time ?? 0
        const room = Math.max(0.03, seconds - previous - 0.02)
        const step = Math.min(0.075, 15 / bpm, room / graces.length)
        graces.forEach((chord, i) => {
          const time = Math.max(0, seconds - (graces.length - i) * step)
          for (const { note, staff } of chord) {
            notes.push({
              id: 0,
              pitch: note.halfTone + 12,
              time,
              duration: step * 0.95,
              velocity: velocity * 0.9,
              track: staff,
              channel: 0,
            })
            heads.push({ note, hand: handOf(staff, staves), start: time, end: time + step })
          }
        })
      }
      found.push({ time: seconds, source, heads })
      it.moveToNext()
    }
    if (pedalDown >= 0)
      pedals.push({ time: pedalDown, duration: seconds + 1 - pedalDown, channel: 0 })
    events = found
    notes.sort((a, b) => a.time - b.time || a.pitch - b.pitch)
    notes.forEach((n, i) => (n.id = i))
    const duration = notes.reduce((end, n) => Math.max(end, n.time + n.duration), 0) + 1
    const meter: [number, number] | undefined = signature
      ? [signature.Numerator, signature.Denominator]
      : undefined
    return {
      score: {
        notes,
        pedals,
        title: sheet.TitleString || '',
        duration,
        warnings: [],
        bpm: firstBpm,
        ...(meter ? { meter } : {}),
      },
      composer: sheet.ComposerString ?? '',
    }
  }

  function systems() {
    return osmd!.GraphicSheet.MusicPages.flatMap((page) => page.MusicSystems)
  }

  function lines(zoom: number): Line[] {
    const scale = 10 * zoom
    return systems().map((system) => {
      const box = system.PositionAndShape
      const y = box.AbsolutePosition.y
      const staffLines = system.StaffLines
      const first = staffLines[0]!.PositionAndShape.RelativePosition.y
      const last = staffLines.at(-1)!.PositionAndShape.RelativePosition.y + 4
      return {
        top: (y + Math.min(box.BorderMarginTop, first - 2)) * scale,
        bottom: (y + Math.max(box.BorderMarginBottom, last + 2)) * scale,
        staffTop: (y + first) * scale,
        staffBottom: (y + last) * scale,
      }
    })
  }

  /** Render the music for a band of `width` × `height` pixels: one line of a few bars. */
  function render(width: number, height: number): Layout {
    const o = osmd!
    const inner = width - PAD_X * 2
    // About 250 pixels a bar: six bars on a wide screen.
    o.EngravingRules.RenderXMeasuresPerLineAkaSystem = Math.max(
      2,
      Math.min(7, Math.floor(inner / 250)),
    )
    // A gap wide enough to keep the next line out of the band, short enough for a quick slide.
    o.EngravingRules.MinimumDistanceBetweenSystems = 20
    o.EngravingRules.NewSystemAtXMLNewSystemAttribute = false
    o.EngravingRules.NewPageAtXMLNewPageAttribute = false
    music.style.width = inner + 'px'
    scoreEl.style.width = inner + 'px'
    const draw = (zoom: number) => {
      o.Zoom = zoom
      o.render()
      return lines(zoom)
    }
    let found = draw(1)
    // The staves take half the band, so the marks above and below them still fit.
    const tall = found[0] ? found[0].staffBottom - found[0].staffTop : 80
    const zoom = Math.min(1.8, Math.max(0.4, ((height - PAD_Y * 2) * 0.44) / Math.max(20, tall)))
    if (Math.abs(zoom - 1) > 0.03) found = draw(zoom)
    const all = systems()
    const xs: number[] = []
    const lineOf: number[] = []
    for (const event of events) {
      const [x, system] = o.GraphicSheet.calculateXPositionFromTimestamp(event.source)
      xs.push((x ?? 0) * 10 * zoom)
      lineOf.push(Math.max(0, all.indexOf(system)))
      for (const h of event.heads) {
        const graphic = o.EngravingRules.GNote(h.note) as unknown as {
          getSVGGElement?: () => SVGGElement
        }
        h.el = graphic?.getSVGGElement?.()
        h.box = undefined
      }
    }
    return { width, height, zoom, lines: found, xs, lineOf }
  }

  function eventAt(t: number) {
    let low = 0
    let high = events.length
    while (low < high) {
      const mid = (low + high) >>> 1
      if (events[mid]!.time <= t) low = mid + 1
      else high = mid
    }
    return Math.max(0, low - 1)
  }

  /** The playhead x at time `t`, and the index of its line. */
  function playhead(l: Layout, t: number) {
    const i = eventAt(t)
    const a = events[i]!
    const b = events[i + 1]
    let x = l.xs[i]!
    if (b && t > a.time) {
      const k = Math.min(1, (t - a.time) / Math.max(0.001, b.time - a.time))
      const sameLine = l.lineOf[i + 1] === l.lineOf[i] && l.xs[i + 1]! > x
      x = sameLine ? x + (l.xs[i + 1]! - x) * k : x + 24 * k * l.zoom
    }
    return { i, x, line: l.lineOf[i]! }
  }

  /** The vertical shift that centres line `n` in a band of `height`. */
  function shift(l: Layout, n: number, height: number) {
    const ln = l.lines[n]
    if (!ln) return 0
    const inner = height - PAD_Y * 2
    const content = ln.bottom - ln.top
    if (content <= inner) return PAD_Y + (inner - content) / 2 - ln.top
    // Too tall: keep the staves in the middle.
    return PAD_Y + inner / 2 - (ln.staffTop + ln.staffBottom) / 2
  }

  /** The notes that sound at `t`, near event `i`. Grace notes sound just before their event. */
  function sounding(i: number, t: number) {
    const now = new Set<Head>()
    for (let j = Math.min(i + 1, events.length - 1); j >= 0 && events[j]!.time > t - 10; j--) {
      for (const h of events[j]!.heads) if (h.start <= t && h.end > t) now.add(h)
    }
    return now
  }

  function relayoutSoon(w: number, h: number) {
    if (w === wanted.w && h === wanted.h) return
    wanted = { w, h }
    clearTimeout(relayout)
    relayout = window.setTimeout(
      () => {
        if (!loaded) return
        layout = render(w, h)
        line = -1
        lit = new Set()
        onChange?.()
      },
      layout ? 300 : 0,
    )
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
      events = []
      layout = undefined
      lit = new Set()
      line = -1
      wanted = { w: 0, h: 0 }
      clearTimeout(relayout)
      try {
        osmd?.clear()
      } catch {
        // Nothing drawn yet.
      }
      root.classList.remove('has-music')
    },
    /** Read a MusicXML file and return the notes for the piano. Drawing waits for the band. */
    async load(file: File): Promise<MidiScore & { composer: string }> {
      const { OpenSheetMusicDisplay } = await import('opensheetmusicdisplay')
      this.clear()
      osmd ??= new OpenSheetMusicDisplay(scoreEl, {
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
      const source = /\.mxl$/i.test(file.name) ? file : await file.text()
      await osmd.load(source as string | Blob)
      const { score, composer } = read()
      if (!score.notes.length) throw new Error('This sheet has no notes to play.')
      score.title ||= file.name.replace(/\.[^.]+$/, '')
      loaded = true
      root.classList.add('has-music')
      return { ...score, composer }
    },
    /** Place the band, move the playhead to `t` and show the line it is on. */
    render(t: number, area: HTMLElement) {
      if (!shown) return
      const art = area.querySelector('#scene')?.getBoundingClientRect()
      const box = area.getBoundingClientRect()
      if (!art) return
      const band = sheetBand(
        { x: art.left - box.left, y: art.top - box.top, w: art.width, h: art.height },
        { w: box.width },
        Math.max(0, 64 - box.top),
      )
      root.style.left = band.x + 'px'
      root.style.top = band.y + 'px'
      root.style.width = band.w + 'px'
      root.style.height = band.h + 'px'
      if (!loaded || !events.length) return
      if (!layout || Math.abs(layout.width - band.w) > 8 || Math.abs(layout.height - band.h) > 8) {
        relayoutSoon(band.w, band.h)
        if (!layout) return
      }
      const l = layout
      const p = playhead(l, t)
      const ln = l.lines[p.line]
      if (!ln) return
      const y = shift(l, p.line, band.h)
      if (p.line !== line) {
        // The next line slides up into the band. The first line, or a jump, appears at once.
        const jump = line < 0 || Math.abs(p.line - line) > 1
        line = p.line
        music.classList.toggle('instant', jump)
        music.style.transform = `translateY(${y}px)`
        if (jump) void music.offsetWidth
      }
      head.style.transform = `translate(${p.x}px, ${ln.staffTop - 6}px)`
      head.style.height = ln.staffBottom - ln.staffTop + 12 + 'px'
      // Light the notes that sound now.
      const now = sounding(p.i, t)
      for (const h of lit) if (!now.has(h)) h.el?.classList.remove('lit-right', 'lit-left')
      for (const h of now) {
        if (!lit.has(h)) h.el?.classList.add(h.hand === 'left' ? 'lit-left' : 'lit-right')
      }
      lit = now
    },
    /**
     * Lay the music out for a video band of `width` × `height` and return a function that draws
     * the band at time `t`. Call `done()` afterwards to lay the music out for the screen again.
     */
    async video(width: number, height: number) {
      if (!loaded || !osmd || !events.length) return undefined
      const wasHidden = root.hidden
      root.hidden = false
      root.style.visibility = 'hidden'
      const l = render(width, height)
      const svg = scoreEl.querySelector('svg')!
      const origin = svg.getBoundingClientRect()
      const svgW = svg.width.baseVal.value || origin.width
      const svgH = svg.height.baseVal.value || origin.height
      const sx = svgW / Math.max(1, origin.width)
      const sy = svgH / Math.max(1, origin.height)
      for (const e of events) {
        for (const h of e.heads) {
          const target = h.el?.querySelector('.vf-notehead') ?? h.el
          if (!target) continue
          const r = target.getBoundingClientRect()
          h.box = {
            x: (r.left - origin.left) * sx,
            y: (r.top - origin.top) * sy,
            w: r.width * sx,
            h: r.height * sy,
          }
        }
      }
      const text = new XMLSerializer().serializeToString(svg)
      const url = URL.createObjectURL(new Blob([text], { type: 'image/svg+xml' }))
      const image = new Image()
      image.src = url
      await image.decode()
      root.style.visibility = ''
      root.hidden = wasHidden
      const cache = new Map<number, HTMLCanvasElement>()
      const lineImage = (n: number) => {
        let canvas = cache.get(n)
        if (canvas) return canvas
        const ln = l.lines[n]!
        canvas = document.createElement('canvas')
        canvas.width = Math.ceil(svgW)
        canvas.height = Math.ceil(ln.bottom - ln.top + 4)
        canvas.getContext('2d')!.drawImage(image, 0, -ln.top + 2, svgW, svgH)
        cache.set(n, canvas)
        if (cache.size > 6) cache.delete(cache.keys().next().value!)
        return canvas
      }
      const draw = (ctx: CanvasRenderingContext2D, rect: Box, t: number) => {
        const p = playhead(l, t)
        const ln = l.lines[p.line]
        if (!ln) return
        ctx.save()
        ctx.beginPath()
        ctx.roundRect(rect.x, rect.y, rect.w, rect.h, Math.min(16, rect.h * 0.06))
        const fill = ctx.createLinearGradient(0, rect.y, 0, rect.y + rect.h)
        fill.addColorStop(0, 'rgba(13, 10, 8, 0.92)')
        fill.addColorStop(1, 'rgba(7, 6, 5, 0.95)')
        ctx.fillStyle = fill
        ctx.fill()
        ctx.strokeStyle = 'rgba(233, 197, 141, 0.22)'
        ctx.lineWidth = 1
        ctx.stroke()
        ctx.clip()
        const y = rect.y + shift(l, p.line, rect.h)
        ctx.drawImage(lineImage(p.line), rect.x + PAD_X, y + ln.top - 2)
        // The notes that sound now glow in the colour of their hand.
        for (const h of sounding(p.i, t)) {
          if (!h.box) continue
          ctx.shadowColor = h.hand === 'left' ? '#5aa8ff' : '#ffb84d'
          ctx.shadowBlur = 14
          ctx.fillStyle = h.hand === 'left' ? '#8fc8ff' : '#ffd68f'
          ctx.beginPath()
          ctx.ellipse(
            rect.x + PAD_X + h.box.x + h.box.w / 2,
            y + h.box.y + h.box.h / 2,
            Math.max(2, h.box.w * 0.55),
            Math.max(2, h.box.h * 0.55),
            -0.35,
            0,
            Math.PI * 2,
          )
          ctx.fill()
        }
        ctx.shadowBlur = 0
        // The playhead with its trail.
        const x = rect.x + PAD_X + p.x
        const top = y + ln.staffTop - 6
        const tall = ln.staffBottom - ln.staffTop + 12
        const trail = ctx.createLinearGradient(x - 90, 0, x, 0)
        trail.addColorStop(0, 'rgba(255, 196, 110, 0)')
        trail.addColorStop(1, 'rgba(255, 196, 110, 0.16)')
        ctx.fillStyle = trail
        ctx.fillRect(x - 90, top + tall * 0.06, 90, tall * 0.88)
        ctx.shadowColor = 'rgba(255, 196, 110, 0.9)'
        ctx.shadowBlur = 16
        const bar = ctx.createLinearGradient(0, top, 0, top + tall)
        bar.addColorStop(0, 'rgba(255, 231, 184, 0)')
        bar.addColorStop(0.15, '#fff4dc')
        bar.addColorStop(0.5, '#ffe0a6')
        bar.addColorStop(0.85, '#fff4dc')
        bar.addColorStop(1, 'rgba(255, 231, 184, 0)')
        ctx.fillStyle = bar
        ctx.fillRect(x - 1.5, top, 3, tall)
        ctx.beginPath()
        ctx.arc(x, top, 4.5, 0, Math.PI * 2)
        ctx.fillStyle = '#fff4dc'
        ctx.fill()
        ctx.restore()
      }
      const done = () => {
        URL.revokeObjectURL(url)
        layout = undefined
        line = -1
        lit = new Set()
        const w = wanted.w
        const h = wanted.h
        wanted = { w: 0, h: 0 }
        if (w && h) relayoutSoon(w, h)
        onChange?.()
      }
      return { draw, done }
    },
  }
}
