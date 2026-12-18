import {
  DepthTexture,
  DoubleSide,
  HalfFloatType,
  LessEqualCompare,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix4,
  Mesh,
  NearestFilter,
  PerspectiveCamera,
  RGFormat,
  Scene,
  ShaderMaterial,
  Vector2,
  Vector3,
  WebGLRenderer,
  WebGLRenderTarget,
} from 'three'
import type { PlayedNote } from '@openpiano/score'
import {
  Action,
  clonePoseSnapshot,
  createPoseSnapshot,
  Director,
  Performer,
  prepare,
  shots,
  views,
} from '@openpiano/motion'
import type { Angle, PoseSnapshot, View } from '@openpiano/motion'
import { grainTexture, handGeometry, instrumentGeometry, lightmaps } from './assets'
import type { Plates } from './assets'
import { pianoVertex, pianoId, pianoFragment } from './materials'
import { makeFigure } from './figure'
import { createLens } from './lens'
import type { Optics } from './lens'
import rigs from './data/lights.json'

const V = (x = 0, y = 0, z = 0) => new Vector3(x, y, z)
function target(w: number, h: number, samples = 0) {
  return new WebGLRenderTarget(w, h, {
    samples,
    depthBuffer: true,
    depthTexture: new DepthTexture(w, h),
  })
}
// The beam starts above the frame on the side of the key light.
const optical: Record<Angle, Optics> = {
  treble: { blur: 5.8, sun: [-0.14, 1.42], aim: [0.22, 0.62], haze: 0.9 },
  bass: { blur: 6.4, sun: [1.14, 1.42], aim: [0.78, 0.62], haze: 0.9 },
  touch: { blur: 9.2, sun: [1.12, 1.38], aim: [0.8, 0.58], haze: 0.85 },
  level: { blur: 7.4, sun: [-0.12, 1.38], aim: [0.2, 0.6], haze: 0.85 },
  intimate: { blur: 2.8, sun: [-0.28, 1.2], aim: [0.22, 0.7], haze: 0.35 },
  pov: { blur: 4.0, sun: [-0.18, 1.32], aim: [0.24, 0.64], haze: 0.55 },
}

export type QualityTier = 'high' | 'mobile'

/** Heuristic for mobile / touch / constrained-memory devices where lighter GPU targets keep 60 fps. */
export function detectMobileTier(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false
  const coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false
  const shortSide = Math.min(
    window.screen.width || window.innerWidth,
    window.screen.height || window.innerHeight,
  )
  const lowMem = ((navigator as { deviceMemory?: number }).deviceMemory ?? 8) <= 4
  const lowCpu = (navigator.hardwareConcurrency ?? 8) <= 4
  return (coarse && shortSide <= 900) || (coarse && (lowMem || lowCpu))
}

export interface StageOptions {
  /** Override auto-detected GPU quality tier (`'mobile'` reduces VRAM and per-frame shader load). */
  quality?: QualityTier
  /** Called whenever a deferred camera angle finishes loading its lightmaps. */
  onAngleReady?: (angle: Angle) => void
  /** Called if a background camera lightmap fails to load. */
  onAngleError?: (angle: Angle, error: unknown) => void
}

export interface Stage {
  setNotes(notes: PlayedNote[], transitionMs?: number): void
  /** Smoothly blend live hand poses from the last rendered frame into the new score/time. */
  transition(durationMs?: number): void
  cancelTransition(): void
  readonly transitioning: boolean
  /** The time in milliseconds until the live blend ends, or 0 when no blend is in progress. */
  readonly transitionLeft: number
  frame(t: number, view: View, shutter?: number): void
  /** The camera angle and the slow zoom at time `t` for `view` (khoamusic fork). */
  shotAt(t: number, view: View): { angle: Angle; scale: number }
  /** Show or hide the performer. The keys and the action move in the two cases. */
  showHands(visible: boolean): void
  size(w: number, h: number): void
  /** Resolves once all camera angles have loaded (triggers full preload when accessed). */
  readonly ready: Promise<void>
  dispose(): void
}

// Secondary camera angles loaded sequentially after first paint so boot only transfers treble.
const PREFETCH_ORDER: readonly Angle[] = ['intimate', 'bass', 'touch', 'level', 'pov']
const MOBILE_PREFETCH_ORDER: readonly Angle[] = ['intimate', 'bass']

export async function createStage(
  canvas: HTMLCanvasElement,
  options: StageOptions = {},
): Promise<Stage> {
  const mobile = options.quality ? options.quality === 'mobile' : detectMobileTier()
  const maxLightmapWidth = mobile ? 1280 : undefined
  const renderer = new WebGLRenderer({
    canvas,
    antialias: false,
    powerPreference: mobile ? 'default' : 'high-performance',
    preserveDrawingBuffer: !mobile,
    alpha: false,
    stencil: false,
  })
  const plates = new Map<Angle, Plates>()
  const [pianoGeo, handGeo, initial] = await Promise.all([
    instrumentGeometry(),
    handGeometry(),
    lightmaps('treble', maxLightmapWidth),
  ])
  plates.set('treble', initial)
  const camera = new PerspectiveCamera(24, 16 / 9, 10, 6000)
  const shadowCam = new PerspectiveCamera(73, 1, 320, 2200)
  const mirrorCam = new PerspectiveCamera()
  const mirrorMat = new Matrix4().makeScale(1, -1, 1)
  const initW = mobile ? 768 : 1280
  const initH = mobile ? 432 : 720
  const msaa = Math.min(mobile ? 2 : 4, renderer.capabilities.maxSamples)
  const film = target(initW, initH, msaa)
  const rest = target(mobile ? 1280 : 1920, mobile ? 720 : 1080)
  rest.texture.minFilter = rest.texture.magFilter = NearestFilter
  // The depth comparison gives coverage at each sample. The colour channels
  // hold depth and opacity so a mip level gives a mean distance to the blocker.
  const shadowSize = mobile ? 1024 : 2048
  const shadow = target(shadowSize, shadowSize)
  shadow.depthTexture!.compareFunction = LessEqualCompare
  shadow.depthTexture!.minFilter = shadow.depthTexture!.magFilter = LinearFilter
  if (renderer.extensions.has('EXT_color_buffer_float')) {
    shadow.texture.format = RGFormat
    shadow.texture.type = HalfFloatType
  }
  shadow.texture.generateMipmaps = true
  shadow.texture.minFilter = LinearMipmapLinearFilter
  const reflection = target(mobile ? 480 : 960, mobile ? 270 : 540)
  reflection.texture.generateMipmaps = true
  reflection.texture.minFilter = LinearMipmapLinearFilter
  const lens = createLens(renderer, mobile)
  // The canvas can start at this size. Then size() makes no change, so set the lens here.
  lens.size(initW, initH)
  const noise = grainTexture()
  const u = {
    uLightVP: { value: new Matrix4() },
    uKeyLight: { value: V() },
    uFrameHeight: { value: film.height },
    uKeyAxis: { value: V() },
    uShadowScale: { value: 1 / shadowCam.near - 1 / shadowCam.far },
    uLamp: { value: new Vector2() },
    uHands: { value: true },
    uShadowPass: { value: false },
    uBlockers: { value: shadow.texture as typeof shadow.texture | null },
    uShadow: { value: shadow.depthTexture },
    uNoise: { value: noise },
    uReflection: { value: false },
    uMirrorVP: { value: new Matrix4() },
    uMirror: { value: reflection.texture },
    uMirrorDepth: { value: reflection.depthTexture },
    uTravel: { value: new Float32Array(176) },
    uRest: { value: rest.texture },
    uRestDepth: { value: rest.depthTexture },
    uPads: { value: Array.from({ length: 10 }, () => V()) },
    uPalms: { value: [V(), V()] },
    uKnuckles: { value: Array.from({ length: 10 }, () => V()) },
    uLit: { value: initial.lit },
    uEmpty: { value: initial.empty },
  }
  const pianoMat = new ShaderMaterial({
    uniforms: u,
    defines: mobile ? { MOBILE: 1 } : undefined,
    vertexShader: pianoVertex,
    fragmentShader: pianoFragment,
    side: DoubleSide,
  })
  const restMat = new ShaderMaterial({
    uniforms: u,
    vertexShader: pianoVertex,
    fragmentShader: pianoId,
    side: DoubleSide,
  })
  const instrument = new Mesh(pianoGeo, pianoMat)
  const figure = makeFigure(handGeo, u, mobile)
  const scene = new Scene()
  scene.add(instrument, figure.scene)
  let actual: Angle | undefined
  const restMotion = new Float32Array(176)
  let action: Action
  let player: Performer
  let director: Director
  let disposed = false
  const pendingAngles = new Map<Angle, Promise<void>>()
  let prefetchStarted = false
  let allReady: Promise<void> | undefined

  function ensureAngle(angle: Angle): Promise<void> {
    if (plates.has(angle) || disposed) return Promise.resolve()
    const inflight = pendingAngles.get(angle)
    if (inflight) return inflight
    const load = lightmaps(angle, maxLightmapWidth)
      .then((maps) => {
        if (disposed) {
          maps.lit.dispose()
          maps.empty.dispose()
          return
        }
        plates.set(angle, maps)
        options.onAngleReady?.(angle)
      })
      .catch((err) => {
        pendingAngles.delete(angle)
        options.onAngleError?.(angle, err)
        throw err
      })
    pendingAngles.set(angle, load)
    return load
  }

  function scheduleBackgroundPrefetch() {
    if (prefetchStarted || disposed) return
    prefetchStarted = true
    const order = mobile ? MOBILE_PREFETCH_ORDER : PREFETCH_ORDER
    const run = async () => {
      for (const angle of order) {
        if (disposed) return
        if (plates.has(angle)) continue
        try {
          await ensureAngle(angle)
        } catch {
          // Reported through options.onAngleError; continue loading other angles.
        }
      }
    }
    if (typeof requestIdleCallback === 'function') {
      requestIdleCallback(() => void run(), { timeout: 600 })
    } else {
      setTimeout(() => void run(), 150)
    }
  }

  const setupLook = V()
  const setupLight = V()
  const setupAim = V()
  function setup(angle: Angle) {
    const maps = plates.get(angle)!
    const [eye, look, fov, roll] = views[angle]
    camera.position.set(eye[0], eye[1], eye[2])
    camera.lookAt(setupLook.set(look[0], look[1], look[2]))
    camera.rotateZ((roll * Math.PI) / 180)
    camera.fov = fov
    camera.updateProjectionMatrix()
    camera.updateMatrixWorld()
    mirrorCam.copy(camera)
    mirrorCam.matrixAutoUpdate = false
    mirrorCam.matrix.multiplyMatrices(mirrorMat, camera.matrixWorld)
    mirrorCam.updateMatrixWorld(true)
    u.uMirrorVP.value.multiplyMatrices(mirrorCam.projectionMatrix, mirrorCam.matrixWorldInverse)
    const { key, aim, width, height } = rigs[angle]
    setupLight.set(key[0], key[1], key[2])
    setupAim.set(aim[0], aim[1], aim[2])
    u.uKeyLight.value.copy(setupLight)
    u.uKeyAxis.value.copy(setupLight).sub(setupAim).normalize()
    shadowCam.position.copy(setupLight)
    // Centre the frustum on the keyboard as seen from the lamp. The keys
    // nearest to it occupy a much larger angle than the ones at the far end.
    shadowCam.lookAt(Math.sign(setupLight.x) * 230, 0, -114)
    shadowCam.updateMatrixWorld()
    u.uLightVP.value.multiplyMatrices(shadowCam.projectionMatrix, shadowCam.matrixWorldInverse)
    // In light space, the penumbra radius is proportional to the difference
    // of reciprocal distances. Convert a depth buffer difference to UV units.
    u.uLamp.value
      .set(width, height)
      .multiplyScalar(0.25 * shadowCam.projectionMatrix.elements[5] * u.uShadowScale.value)
    lens.setOptics(optical[angle])
    sharp.clear()
    u.uLit.value = maps.lit
    u.uEmpty.value = maps.empty
    figure.scene.visible = false
    instrument.visible = true
    instrument.material = restMat
    u.uTravel.value = restMotion
    renderer.setRenderTarget(rest)
    renderer.setClearColor(0, 0)
    renderer.render(scene, camera)
    instrument.material = pianoMat
    figure.scene.visible = hands
    actual = angle
  }
  // Sample one exposure in score time. Slow gestures need only one sample.
  // Measure the travel in the image, so the estimate also works for close shots.
  const project = V()
  const initialPads = Array.from({ length: 10 }, () => V())
  const firstKeys = new Float32Array(176)
  function exposures(t: number, shutter: number) {
    if (!shutter) return 1
    let distance = 0
    for (let pass = 0; pass < 2; pass++) {
      const at = t + (pass - 0.5) * shutter
      player.at(at)
      const mechanical = action.at(at)
      if (pass === 0) firstKeys.set(mechanical)
      else
        for (let i = 1; i < mechanical.length; i += 2) {
          distance = Math.max(distance, Math.abs(mechanical[i] - firstKeys[i]) * film.width * 0.021)
        }
      for (let j = 0; j < 10; j++) {
        const hand = j < 5 ? player.left : player.right
        project.copy(hand.pads[j % 5])
        if (j < 5) project.x *= -1
        project.project(camera)
        const start = initialPads[j]
        if (!pass) start.copy(project)
        else if (Math.abs(project.x) < 1.2 && Math.abs(project.y) < 1.2)
          distance = Math.max(
            distance,
            Math.hypot((project.x - start.x) * film.width, (project.y - start.y) * film.height) *
              0.5,
          )
      }
    }
    if (distance < 1.25) return 1
    return Math.min(11, 1 + 2 * Math.ceil(distance / 6))
  }
  // Keep the sharp plane on the keys below the hands, as a focus puller
  // does. A fixed grid in score time makes a seek and an export agree.
  const sharp = new Map<number, number>()
  const contact = V()
  function focusAt(t: number) {
    let sum = 0,
      weight = 0
    const phase = t * 4
    for (let k = Math.floor(phase) - 3; k <= Math.floor(phase) + 4; k++) {
      let distance = sharp.get(k)
      if (distance === undefined) {
        if (sharp.size >= 64) sharp.delete(sharp.keys().next().value!)
        player.at(k / 4)
        const [a, b] = [-player.left.origin.x, player.right.origin.x]
          .map((x) => contact.set(x, 24, -62).distanceTo(camera.position))
          .sort((p, q) => p - q)
        // Favour the nearer hand. The other hand stays close to the plane.
        distance = a + (b - a) * 0.2
        sharp.set(k, distance)
      }
      const w = Math.exp(-(((k - phase) / 1.5) ** 2))
      sum += distance * w
      weight += w
    }
    return sum / weight
  }
  let focus = 900
  let scale = 1
  let hands = true
  const lastSnapshot = createPoseSnapshot()
  let hasSnapshot = false
  let blend: { from: PoseSnapshot; start: number; duration: number } | undefined
  const palmOffset = V()

  function drawPerformer(t: number, allowBlend: boolean) {
    player.at(t)
    if (allowBlend && blend) {
      const progress = (performance.now() - blend.start) / blend.duration
      if (progress >= 1) {
        blend = undefined
      } else if (progress >= 0) {
        player.blendFrom(blend.from, progress)
      }
    }
    if (allowBlend) {
      player.captureInto(lastSnapshot)
      hasSnapshot = true
    }
    figure.update(player, t)
    for (let i = 0; i < 2; i++) {
      const hand = i === 0 ? player.left : player.right
      const side = i === 0 ? -1 : 1
      const palm = u.uPalms.value[i].copy(hand.origin)
      palmOffset.set(0, 0, -68).applyQuaternion(hand.rot)
      palm.add(palmOffset)
      palm.x *= side
      for (let j = 0; j < 5; j++) {
        u.uPads.value[i * 5 + j].copy(hand.pads[j]).x *= side
        u.uKnuckles.value[i * 5 + j].copy(hand.handJoints[j][1]).x *= side
      }
    }
    // Render the performer alone to get self shadows, shadows on the keys
    // and a reflection in the polished top surfaces.
    instrument.visible = false
    renderer.setClearColor(0, 0)
    u.uShadowPass.value = true
    u.uBlockers.value = null
    u.uShadow.value = null
    renderer.setRenderTarget(shadow)
    renderer.render(scene, shadowCam)
    u.uShadowPass.value = false
    u.uBlockers.value = shadow.texture
    u.uShadow.value = shadow.depthTexture
    u.uReflection.value = true
    renderer.setRenderTarget(reflection)
    renderer.render(scene, mirrorCam)
    u.uReflection.value = false
    instrument.visible = true
  }
  function expose(t: number, step: number, allowBlend: boolean) {
    if (hands) drawPerformer(t, allowBlend)
    u.uTravel.value = action.at(t)
    renderer.setClearColor(0x040708, 1)
    renderer.setRenderTarget(film)
    scene.background = u.uEmpty.value
    renderer.render(scene, camera)
    scene.background = null
    lens.draw(film, { focus, scale, time: frameTime, weight: 1 / (step + 1) }, step === 0)
  }
  function transitionLeft() {
    return blend ? Math.max(0, blend.start + blend.duration - performance.now()) : 0
  }
  let frameTime = 0
  return {
    get ready() {
      allReady ??= Promise.all(shots.map((angle) => ensureAngle(angle))).then(() => {})
      return allReady
    },
    get transitioning() {
      return transitionLeft() > 0
    },
    get transitionLeft() {
      return transitionLeft()
    },
    transition(durationMs = 850) {
      if (durationMs > 0 && hasSnapshot) {
        blend = {
          from: clonePoseSnapshot(lastSnapshot),
          start: performance.now(),
          duration: durationMs,
        }
      }
    },
    cancelTransition() {
      blend = undefined
    },
    setNotes(notes, transitionMs = 0) {
      const live = transitionMs > 0 && hasSnapshot
      if (live) {
        blend = {
          from: clonePoseSnapshot(lastSnapshot),
          start: performance.now(),
          duration: transitionMs,
        }
      } else {
        blend = undefined
      }
      const { events, keysDown } = prepare(notes)
      director = new Director(events)
      // The hands move from the old keys to the new keys, and not through the lap.
      player = new Performer(events, live)
      sharp.clear()
      action = new Action(keysDown)
    },
    size(w, h) {
      if (w === canvas.width && h === canvas.height) return
      renderer.setSize(w, h, false)
      film.setSize(w, h)
      u.uFrameHeight.value = h
      lens.size(w, h)
    },
    showHands(visible) {
      hands = visible
      u.uHands.value = visible
      figure.scene.visible = visible
    },
    shotAt(t, view) {
      if (!director) return { angle: view === 'auto' ? 'treble' : view, scale: 1 }
      const cut = director.at(t, view)
      return { angle: plates.has(cut.angle) ? cut.angle : 'treble', scale: cut.scale }
    },
    frame(t, view, shutter = 0) {
      const cut = director.at(t, view)
      if (!plates.has(cut.angle)) void ensureAngle(cut.angle).catch(() => {})
      const angle = plates.has(cut.angle) ? cut.angle : 'treble'
      if (angle !== actual) setup(angle)
      focus = focusAt(t)
      scale = cut.scale
      frameTime = t
      const allowBlend = shutter === 0
      const count = exposures(t, shutter)
      // The camera, the focus and the grain stay fixed for the whole exposure, even at a cut.
      for (let i = 0; i < count; i++) {
        expose(t + shutter * ((i + 0.5) / count - 0.5), i, allowBlend)
      }
      scheduleBackgroundPrefetch()
    },
    dispose() {
      disposed = true
      for (const tex of plates.values()) {
        tex.lit.dispose()
        tex.empty.dispose()
      }
      for (const rt of [rest, shadow, reflection, film]) rt.dispose()
      scene.traverse((obj) => {
        if (obj instanceof Mesh) {
          obj.material.dispose()
          obj.geometry.dispose()
        }
      })
      lens.dispose()
      noise.dispose()
      restMat.dispose()
      renderer.dispose()
    },
  }
}
