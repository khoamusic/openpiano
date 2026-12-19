import type { Hand, PlayedNote } from '@openpiano/score'
import type { Part } from './hands'
import type { Pose, Touch } from './pose'
import { compatible, insideLimits, poses, spanEffort } from './pose'
import { motion } from './motion'
import { repeatFingers, runFingers } from './runs'

interface Path {
  pose: Pose
  cost: number
  held: Touch[]
  previous?: Path
}

// Account for voices which continue from earlier chords. The pedal can
// sustain sound, but it cannot keep a fingertip on two different keys.
function extend(path: Path, pose: Pose): Path {
  let cost = path.cost + pose.score + motion(path.previous?.pose, path.pose, pose)
  const held = pose.keys.slice()
  for (const old of path.held) {
    const overlap = old.end - pose.time
    if (overlap <= 0) continue
    let strain = 0
    let hold = true
    for (const key of pose.keys) {
      if (!compatible(old, key)) {
        hold = false
        break
      }
      strain = Math.max(strain, spanEffort(old, key))
    }
    if (hold) {
      held.push(old)
      cost += strain * Math.min(0.36, overlap * 1.6)
    } else if (!pose.keys.some((key) => old.at === key.at)) {
      const cut = Math.max(0, overlap - 0.021)
      cost += Math.min(5.2, cut * 19) + Math.min(1, cut / old.note.duration)
    }
  }
  return { pose, cost, held, previous: path }
}

function sameContext(a: Path, b: Path): boolean {
  if (a.previous?.pose !== b.previous?.pose || a.held.length !== b.held.length) return false
  for (let i = a.pose.keys.length; i < a.held.length; i++) {
    if (a.held[i] !== b.held[i]) return false
  }
  return true
}

function advance(paths: Path[], pose: Pose): Path[] {
  if (!paths.length) return [{ pose, cost: pose.score, held: pose.keys }]
  const options = paths.map((path) => extend(path, pose)).sort((a, b) => a.cost - b.cost)
  const best: Path[] = []
  for (const option of options) {
    if (best.some((prior) => sameContext(prior, option))) continue
    best.push(option)
    if (best.length === 8) break
  }
  return best
}

export function assign(hand: Hand, parts: Part[], other: Part[]): PlayedNote[] {
  const limits = insideLimits(parts, other, hand)
  const preferred = runFingers(hand, parts)
  // Repeated notes change fingers (khoamusic fork).
  const repeats = repeatFingers(hand, parts)
  for (let i = 0; i < parts.length; i++) preferred[i] ||= repeats[i]!
  let paths: Path[] = []
  for (let i = 0; i < parts.length; i++) {
    const next = poses(parts[i], hand, limits[i])
    if (preferred[i]) {
      for (const pose of next) {
        if (pose.keys[0].finger !== preferred[i]) pose.score += 2.6
      }
    }
    paths = next.flatMap((pose) => advance(paths, pose))
  }
  const result: PlayedNote[] = []
  let path: Path | undefined = paths.sort((a, b) => a.cost - b.cost)[0]
  while (path) {
    for (const key of path.pose.keys) {
      result.push({
        ...key.note,
        finger: key.finger,
        hand,
        release: key.end,
        ...(path.pose.forced ? { forced: true } : {}),
      })
    }
    path = path.previous
  }
  return result
}
