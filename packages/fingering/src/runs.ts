import type { Hand } from '@openpiano/score'
import type { Part } from './hands'
import { black, side } from './reach'

function rotation(pitches: number[], cycle: number[]): number {
  // A scale has one group of three fingers and one group of four per
  // octave. Rotate the groups to put each thumb on a white key. Prefer
  // the tonic, then the white key just after a group of black keys.
  const period = cycle.length
  let offset = 0
  let best = Infinity
  for (let start = 0; start < period; start++) {
    let cost = !black[pitches[0]] && cycle[start] !== 1 ? 4 : 0
    for (let i = 0; i < period; i++) {
      if (cycle[(start + i) % period] !== 1) continue
      if (black[pitches[i]]) cost += 20
      if (!black[pitches[(i + period - 1) % period]]) cost++
    }
    if (cost < best) {
      best = cost
      offset = start
    }
  }
  return offset
}

// Read each run from the thumb side of the hand. This gives the same
// fingering when the player starts at the other end of the run.
function pattern(pitches: number[], hand: Hand): number[] | undefined {
  const last = pitches.length - 1
  const intervals = pitches.slice(1).map((p, i) => Math.abs(p - pitches[i]))
  if (last >= 5 && intervals.every((d) => d === 1)) {
    // Put the middle finger on each black key. Use the index finger
    // for the second white key in a pair.
    return pitches.map((p, i) => (black[p] ? 3 : i && !black[pitches[i - 1]] ? 2 : 1))
  }

  const arpeggio = intervals.every((d) => d >= 3 && d <= 5)
  const period = arpeggio ? 3 : 7
  if (
    last % period !== 0 ||
    intervals.some((d, i) => (!arpeggio && d > 3) || d !== intervals[i % period]) ||
    Math.abs(pitches[period] - pitches[0]) !== 12
  )
    return

  // A single octave fits one position. Keep the thumb on the inside key.
  if (arpeggio && last === 3) {
    const fourth =
      intervals[1] === 5 || (hand === 'left' && intervals[2] === 4 && !black[pitches[2]])
    return [1, 2, fourth ? 4 : 3, 5]
  }

  const cycle = arpeggio ? [1, 2, 3] : [1, 2, 3, 1, 2, 3, 4]
  const offset = rotation(pitches, cycle)
  const fingers = pitches.map((_, i) => cycle[(i + offset) % period])
  if (arpeggio) {
    // Start a black-key arpeggio with the index finger. Use the ring
    // finger just before the next thumb when the hand must turn.
    const fourth = offset !== 0 || (hand === 'left' && !black[pitches[2]])
    if (fourth) {
      for (let i = 2 - offset; i <= last; i += period) fingers[i] = 4
    }
    if (offset !== 0) fingers[0] = 2
  }
  if (fingers[last] === 1) fingers[last] = arpeggio ? 5 : fingers[last - 1] + 1
  return fingers
}

function step(a: Part, b: Part): number {
  if (a.notes.length !== 1 || b.notes.length !== 1) return 0
  const previous = a.notes[0]
  const dt = b.time - a.time
  if (dt > 0.65 || dt > previous.duration + 0.18) return 0
  const distance = b.notes[0].pitch - previous.pitch
  return Math.abs(distance) > 5 ? 0 : Math.sign(distance)
}

/** Give the search a preference for a regular run. Other voices can take priority. */
export function runFingers(hand: Hand, parts: Part[]): number[] {
  const result = new Array<number>(parts.length).fill(0)
  for (let first = 0; first + 3 < parts.length;) {
    const direction = step(parts[first], parts[first + 1])
    if (!direction) {
      first++
      continue
    }
    let last = first + 1
    while (last + 1 < parts.length && step(parts[last], parts[last + 1]) === direction) last++
    if (last - first >= 3) {
      const pitches = parts.slice(first, last + 1).map((part) => part.notes[0].pitch)
      const reverse = direction !== side(hand)
      const fingers = pattern(reverse ? pitches.reverse() : pitches, hand)
      if (fingers) {
        for (let i = first; i <= last; i++) result[i] = fingers[reverse ? last - i : i - first]
      }
    }
    first = last
  }
  return result
}

/**
 * Finger changes on repeated notes (khoamusic fork).
 *
 * A pianist changes fingers on a key struck again and again: two strikes 2-3, three strikes
 * 4-3-2, four strikes 5-4-3-2, and a longer stream alternates 1-2. The fingers walk toward the
 * side of the next note, so the hand ends ready for it. These are preferences: the planner still
 * weighs them against the reach of the notes around them.
 */
const REPEAT_GAP = 0.8

export function repeatFingers(hand: Hand, parts: Part[]): number[] {
  const result = new Array<number>(parts.length).fill(0)
  const single = (i: number) => parts[i]?.notes.length === 1
  for (let first = 0; first < parts.length;) {
    if (!single(first)) {
      first++
      continue
    }
    const pitch = parts[first].notes[0].pitch
    let last = first
    while (
      single(last + 1) &&
      parts[last + 1].notes[0].pitch === pitch &&
      parts[last + 1].time - parts[last].time <= REPEAT_GAP
    ) {
      last++
    }
    const count = last - first + 1
    if (count >= 2) {
      // The finger number that moves toward the next note: +1 or -1.
      const next = parts[last + 1]?.notes
      const before = parts[first - 1]?.notes
      const target = next?.length
        ? next[0].pitch
        : before?.length
          ? 2 * pitch - before[0].pitch
          : pitch + side(hand)
      const toward = Math.sign(target - pitch || side(hand)) * side(hand)
      // End on the finger farthest from the next note, so the hand can reach it.
      const walk =
        count === 2 ? [2, 3] : count === 3 ? [2, 3, 4] : count === 4 ? [2, 3, 4, 5] : undefined
      for (let i = 0; i < count; i++) {
        if (walk) {
          // Walking toward the next note means ending on a low finger: 5-4-3-2.
          result[first + i] = toward > 0 ? walk[count - 1 - i] : walk[i]
        } else {
          result[first + i] = i % 2 ? 2 : 1
        }
      }
    }
    first = last + 1
  }
  return result
}
