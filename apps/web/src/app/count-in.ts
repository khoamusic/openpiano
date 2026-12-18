/**
 * Count-in before playback (khoamusic fork).
 *
 * Clicks one bar of the piece's meter at the current tempo and shows the count in large digits,
 * so a class can start singing together with the piano.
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
  return { seconds: Math.min(2.5, Math.max(0.2, seconds)), count, perBar }
}

export function createCountIn(beat: () => Beat, overlay: HTMLElement): CountIn {
  let context: AudioContext | undefined
  let timers: number[] = []
  let sources: OscillatorNode[] = []
  let finish: ((done: boolean) => void) | undefined

  function click(at: number, accent: boolean) {
    const ctx = context!
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.frequency.value = accent ? 1760 : 1175
    gain.gain.setValueAtTime(0.0001, at)
    gain.gain.exponentialRampToValueAtTime(accent ? 0.5 : 0.32, at + 0.002)
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.09)
    osc.connect(gain).connect(ctx.destination)
    osc.start(at)
    osc.stop(at + 0.1)
    sources.push(osc)
  }

  function show(text: string) {
    overlay.textContent = text
    overlay.hidden = !text
    overlay.classList.remove('beat')
    // Restart the pulse animation for each number.
    void overlay.offsetWidth
    if (text) overlay.classList.add('beat')
  }

  function end(done: boolean) {
    for (const id of timers) clearTimeout(id)
    timers = []
    if (!done) for (const osc of sources) osc.stop()
    sources = []
    show('')
    const resolve = finish
    finish = undefined
    resolve?.(done)
  }

  return {
    run() {
      // Create and resume the context inside the click that started the count.
      context ??= new AudioContext({ latencyHint: 'interactive' })
      void context.resume()
      const { seconds, count, perBar } = beat()
      const start = context.currentTime + 0.08
      for (let i = 0; i < count; i++) {
        click(start + i * seconds, i % perBar === 0)
        timers.push(
          window.setTimeout(() => show(String((i % perBar) + 1)), 80 + i * seconds * 1000),
        )
      }
      return new Promise<boolean>((resolve) => {
        finish = resolve
        timers.push(window.setTimeout(() => end(true), 80 + count * seconds * 1000))
      })
    },
    cancel() {
      end(false)
    },
  }
}
