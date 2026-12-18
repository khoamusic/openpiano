/**
 * Count-in before playback (khoamusic fork).
 *
 * Clicks one bar of the piece's meter at the current tempo and shows the count in large digits
 * with a row of beat dots, so a class can start singing together with the piano.
 *
 * The clicks are scheduled on the audio clock and the display follows the same clock on every
 * animation frame, so a busy page cannot make the numbers lag behind the clicks.
 */
import type { CountIn } from './player'

export interface Beat {
  /** Seconds between two clicks. */
  seconds: number
  /** Clicks in the count. */
  count: number
  /** Clicks in one bar. The first click of each bar is higher. */
  perBar: number
}

/** The beat of a count-in from the score tempo, its meter and the playback speed. */
export function beatOf(
  bpm: number | undefined,
  meter: [number, number] | undefined,
  speed: number,
): Beat {
  const [beats, unit] = meter ?? [4, 4]
  const quarter = 60 / ((bpm || 100) * speed)
  // In 6/8, 9/8 and 12/8 the beat is a dotted quarter.
  const compound = unit === 8 && beats % 3 === 0 && beats > 3
  const seconds = compound ? quarter * 1.5 : quarter * (4 / unit)
  const perBar = compound ? beats / 3 : beats
  // Count two bars when one bar has fewer than three beats.
  const count = perBar < 3 ? perBar * 2 : perBar
  return { seconds: Math.min(2.5, Math.max(0.25, seconds)), count, perBar }
}

export function createCountIn(beat: () => Beat, overlay: HTMLElement): CountIn {
  let context: AudioContext | undefined
  let sources: OscillatorNode[] = []
  let frame = 0
  let finish: ((done: boolean) => void) | undefined
  let shown = -1

  // The big number and a row of dots, one dot per beat of the bar.
  const digit = document.createElement('span')
  digit.className = 'count-digit'
  const dots = document.createElement('span')
  dots.className = 'count-dots'
  overlay.replaceChildren(digit, dots)

  function click(at: number, accent: boolean) {
    const ctx = context!
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.frequency.value = accent ? 1760 : 1175
    gain.gain.setValueAtTime(0.0001, at)
    gain.gain.exponentialRampToValueAtTime(accent ? 0.55 : 0.35, at + 0.002)
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.09)
    osc.connect(gain).connect(ctx.destination)
    osc.start(at)
    osc.stop(at + 0.1)
    sources.push(osc)
  }

  function show(index: number, perBar: number) {
    if (index === shown) return
    shown = index
    if (index < 0) {
      overlay.hidden = true
      return
    }
    const inBar = index % perBar
    digit.textContent = String(inBar + 1)
    dots.replaceChildren(
      ...Array.from({ length: perBar }, (_, i) => {
        const dot = document.createElement('i')
        if (i <= inBar) dot.className = i === inBar ? 'now' : 'done'
        return dot
      }),
    )
    overlay.hidden = false
    // Restart the pulse animation for each beat.
    overlay.classList.remove('beat')
    void overlay.offsetWidth
    overlay.classList.add('beat')
  }

  function end(done: boolean) {
    cancelAnimationFrame(frame)
    if (!done) for (const osc of sources) osc.stop()
    sources = []
    shown = -2
    show(-1, 1)
    const resolve = finish
    finish = undefined
    resolve?.(done)
  }

  return {
    prime() {
      // Create and resume the context inside the click that started the count.
      context ??= new AudioContext({ latencyHint: 'interactive' })
      void context.resume()
    },
    run() {
      context ??= new AudioContext({ latencyHint: 'interactive' })
      const ctx = context
      const { seconds, count, perBar } = beat()
      return new Promise<boolean>((resolve) => {
        finish = resolve
        void ctx.resume().then(() => {
          if (finish !== resolve) return
          const start = ctx.currentTime + 0.12
          for (let i = 0; i < count; i++) click(start + i * seconds, i % perBar === 0)
          const lag = ctx.outputLatency || ctx.baseLatency || 0
          const step = () => {
            const heard = ctx.currentTime - lag - start
            if (heard >= count * seconds - 0.02) return end(true)
            show(heard < 0 ? -1 : Math.floor(heard / seconds), perBar)
            frame = requestAnimationFrame(step)
          }
          frame = requestAnimationFrame(step)
        })
      })
    },
    cancel() {
      end(false)
    },
  }
}
