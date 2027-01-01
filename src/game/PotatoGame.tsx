import { useEffect, useRef, useState, useCallback } from 'react'
import type { CardAudioClient } from '@memdecks/mp-client'
import { Card } from '../types'
import { partOfSpeechName, t } from '../i18n'

interface PotatoGameProps {
  cards: Card[]
  /** Absent in the sample deck, which has no recordings. */
  audio: CardAudioClient | null
  /** One answer about the card of the round. */
  onPractice: (cardId: string, correct: boolean) => void
  /** The player is done with the finished game. */
  onFinish: () => void
  onExit: () => void
  devMode?: boolean
}

/** Normalize Unicode text to NFC so Armenian և (U+0587) stays a single glyph */
function nfc(s: string): string {
  return s.normalize('NFC')
}

// ----- Playfield geometry (SVG viewBox units) -----
const VIEW_W = 1000
const VIEW_H = 600
const PIVOT_X = VIEW_W / 2
const PIVOT_Y = 545
const BARREL_LEN = 130
const OVAL_RX = 92
const OVAL_RY = 52
const OVAL_Y = 120
// The reading stands under its oval. In portrait the field is scaled down to about a third,
// so the type is larger there. READING_ROOM keeps the readings of neighbours apart.
const READING_SIZE = 22
const READING_SIZE_PORTRAIT = 28
const READING_ROOM = 184

// ----- Tuning -----
const MAX_ANGLE = 72          // degrees from vertical, each side
const ROT_SPEED = 95          // deg / second while a key is held
const SHOT_SPEED = 1100       // units / second
const POTATO_R = 18
const ROUND_TIME = 12         // seconds per word
const RELOAD_TIME = 3.3       // seconds to reload after every shot
const MAX_OVALS = 5
// Long enough to cross the clipped SVG even when portrait layout shifts the
// cannon far below the 1000×600 playfield.
const AIM_GUIDE_LEN = Math.hypot(VIEW_W, VIEW_H) * 2

/** The main pointer is a finger, so there is no mouse and most likely no keyboard. */
const TOUCH = window.matchMedia('(pointer: coarse)').matches

type Phase = 'ready' | 'playing' | 'over'

const MUTE_STORAGE_KEY = 'canonPotatoMuted'

interface Oval {
  cardId: string
  word: string
  reading?: string
  correct: boolean
  x: number
  y: number
}

interface Projectile {
  x: number
  y: number
  vx: number
  vy: number
}

interface GameModel {
  phase: Phase
  angleDeg: number
  ovals: Oval[]
  english: string
  pos?: string
  projectile: Projectile | null
  timeLeft: number
  loaded: boolean
  reloadLeft: number
  score: number
  flash: { x: number; y: number; t: number } | null
  recentTargetId: string | null
}

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

/** Build a fresh round: pick a target card + distractor ovals. */
function buildRound(cards: Card[], avoidId: string | null): {
  ovals: Oval[]
  english: string
  pos?: string
  targetId: string
} {
  const pool = cards.length > 1 && avoidId ? cards.filter(c => c.id !== avoidId) : cards
  const target = pool[Math.floor(Math.random() * pool.length)]
  const count = Math.min(MAX_OVALS, cards.length)

  const distractors = shuffle(cards.filter(c => c.id !== target.id)).slice(0, count - 1)
  const chosen = shuffle([target, ...distractors])

  // Spread ovals evenly across the top, leaving margins.
  const margin = OVAL_RX + 20
  const span = VIEW_W - margin * 2
  const ovals: Oval[] = chosen.map((c, i) => ({
    cardId: c.id,
    word: nfc(c.translation.foreignWord.value),
    reading: nfc(c.translation.transliteration ?? '') || undefined,
    correct: c.id === target.id,
    x: count === 1 ? VIEW_W / 2 : margin + (span * i) / (count - 1),
    y: OVAL_Y,
  }))

  return {
    ovals,
    english: target.translation.englishWord.value,
    pos: target.translation.partOfSpeech,
    targetId: target.id,
  }
}

// The field is drawn again on every frame, so each reading is measured once.
const readingSizes = new Map<string, number>()

/** The largest size up to `size` at which the reading is not wider than READING_ROOM. */
function readingSize(text: string, size: number): number {
  const key = `${size}|${text}`
  let fitted = readingSizes.get(key)
  if (fitted === undefined) {
    const pen = document.createElement('canvas').getContext('2d')
    if (!pen) return size
    pen.font = `italic 600 ${size}px ${getComputedStyle(document.body).fontFamily}`
    fitted = Math.min(size, (size * READING_ROOM) / pen.measureText(text).width)
    readingSizes.set(key, fitted)
  }
  return fitted
}

function pointInOval(px: number, py: number, o: Oval): boolean {
  const dx = (px - o.x) / (OVAL_RX + POTATO_R)
  const dy = (py - o.y) / (OVAL_RY + POTATO_R)
  return dx * dx + dy * dy <= 1
}

/** Gun-tip position for the current angle. */
function barrelTip(angleDeg: number, pivotY = PIVOT_Y): { x: number; y: number } {
  const r = (angleDeg * Math.PI) / 180
  return {
    x: PIVOT_X + BARREL_LEN * Math.sin(r),
    y: pivotY - BARREL_LEN * Math.cos(r),
  }
}

export default function PotatoGame({ cards, audio, onPractice, onFinish, onExit, devMode }: PotatoGameProps) {
  const [, forceRender] = useState(0)
  const tick = useCallback(() => forceRender(v => (v + 1) & 0xffff), [])

  const svgRef = useRef<SVGSVGElement | null>(null)
  const keys = useRef({ left: false, right: false })
  const fireReq = useRef(false)
  const skipNextUp = useRef(false)

  // Portrait letterboxes the 1000x600 playfield, centering it vertically and
  // leaving empty bands top/bottom. Keep the ovals where they are (xMidYMid) but
  // nudge the gun down into the lower band — by HALF the gap between the centered
  // and bottom-anchored positions — so it sits lower without dragging the ovals.
  const [gunDy, setGunDy] = useState(0)
  const [isPortrait, setIsPortrait] = useState(false)
  const pivotYRef = useRef(PIVOT_Y)
  useEffect(() => {
    function measure() {
      const svg = svgRef.current
      const portrait = window.matchMedia('(orientation: portrait)').matches
      setIsPortrait(portrait)
      if (!svg || !portrait) { pivotYRef.current = PIVOT_Y; setGunDy(0); return }
      const rect = svg.getBoundingClientRect()
      const scale = rect.width / VIEW_W            // meet → fit width in portrait
      const freeSpace = rect.height - VIEW_H * scale // empty band, screen px
      // Half the center→bottom shift, converted from screen px to viewBox units.
      const dy = (freeSpace / 4) / scale
      pivotYRef.current = PIVOT_Y + dy
      setGunDy(dy)
    }
    measure()
    window.addEventListener('resize', measure)
    window.addEventListener('orientationchange', measure)
    return () => {
      window.removeEventListener('resize', measure)
      window.removeEventListener('orientationchange', measure)
    }
  }, [])
  const rafRef = useRef<number | null>(null)
  const lastTs = useRef<number | null>(null)
  // Read by the main loop, which must not start again on every render of the parent.
  const practiceRef = useRef(onPractice)
  practiceRef.current = onPractice

  // The learned word is heard on a correct hit. A card without a recording stays silent.
  const [muted, setMuted] = useState(() => localStorage.getItem(MUTE_STORAGE_KEY) === '1')
  const mutedRef = useRef(muted)
  const wordAudio = useRef(new Map<string, Promise<HTMLAudioElement | null>>())
  const queuedRound = useRef<ReturnType<typeof buildRound> | null>(null)
  useEffect(() => {
    const loaded = wordAudio.current
    return () => {
      loaded.forEach(sound => void sound.then(element => element?.pause()))
      loaded.clear()
    }
  }, [cards])

  const ensureWordAudio = useCallback((cardId: string): Promise<HTMLAudioElement | null> => {
    const known = wordAudio.current.get(cardId)
    if (known) return known
    const request = (async () => {
      const answer = await audio?.resolve(cardId)
      if (answer?.status !== 'ready') return null
      const element = new Audio(answer.url)
      element.preload = 'auto'
      element.load()
      return element
    })().catch(err => {
      console.warn('Word audio failed to load:', err)
      return null
    })
    wordAudio.current.set(cardId, request)
    // A recording that is not there yet is asked for again the next time.
    void request.then(element => { if (!element) wordAudio.current.delete(cardId) })
    return request
  }, [audio])

  function toggleMute() {
    setMuted(prev => {
      const next = !prev
      mutedRef.current = next
      localStorage.setItem(MUTE_STORAGE_KEY, next ? '1' : '0')
      if (!next) {
        const currentId = model.current.recentTargetId
        const queuedId = queuedRound.current?.targetId
        if (currentId) void ensureWordAudio(currentId)
        if (queuedId && queuedId !== currentId) void ensureWordAudio(queuedId)
      }
      return next
    })
  }

  function playWordSound(cardId: string) {
    if (mutedRef.current) return
    void ensureWordAudio(cardId).then(sound => {
      if (!sound || mutedRef.current) return
      sound.currentTime = 0
      sound.play().catch(err => console.warn('TTS playback failed:', err))
    })
  }

  const model = useRef<GameModel>({
    phase: 'ready',
    angleDeg: 0,
    ovals: [],
    english: '',
    pos: undefined,
    projectile: null,
    timeLeft: ROUND_TIME,
    loaded: true,
    reloadLeft: 0,
    score: 0,
    flash: null,
    recentTargetId: null,
  })

  // Prepare the opening word while the instructions are visible. Afterwards,
  // each active round keeps the following word warm so a correct hit can play
  // at once instead of waiting for the network.
  useEffect(() => {
    const firstRound = buildRound(cards, null)
    queuedRound.current = firstRound
    if (!mutedRef.current) void ensureWordAudio(firstRound.targetId)
    return () => { queuedRound.current = null }
  }, [cards, ensureWordAudio])

  const newRound = useCallback(() => {
    const m = model.current
    const r = queuedRound.current ?? buildRound(cards, m.recentTargetId)
    queuedRound.current = null
    m.ovals = r.ovals
    m.english = r.english
    m.pos = r.pos
    m.recentTargetId = r.targetId
    m.projectile = null
    m.timeLeft = ROUND_TIME
    const nextRound = buildRound(cards, r.targetId)
    queuedRound.current = nextRound
    if (!mutedRef.current) {
      void ensureWordAudio(r.targetId)
      void ensureWordAudio(nextRound.targetId)
    }
  }, [cards, ensureWordAudio])

  const fire = useCallback(() => {
    const m = model.current
    // One potato chambered at a time: must be loaded and have no shot in flight.
    if (m.phase !== 'playing' || m.projectile || !m.loaded) return
    const tip = barrelTip(m.angleDeg, pivotYRef.current)
    const r = (m.angleDeg * Math.PI) / 180
    m.projectile = {
      x: tip.x,
      y: tip.y,
      vx: SHOT_SPEED * Math.sin(r),
      vy: -SHOT_SPEED * Math.cos(r),
    }
    // Firing empties the gun — start reloading immediately.
    m.loaded = false
    m.reloadLeft = RELOAD_TIME
  }, [])

  const finish = useCallback(() => {
    const m = model.current
    m.phase = 'over'
    m.projectile = null
    if (m.recentTargetId) practiceRef.current(m.recentTargetId, false)
  }, [])

  // Main loop.
  useEffect(() => {
    function step(ts: number) {
      const m = model.current
      if (lastTs.current == null) lastTs.current = ts
      let dt = (ts - lastTs.current) / 1000
      lastTs.current = ts
      if (dt > 0.05) dt = 0.05 // clamp after tab-switch / hitches

      if (m.phase === 'playing') {
        // Rotate
        if (keys.current.left) m.angleDeg -= ROT_SPEED * dt
        if (keys.current.right) m.angleDeg += ROT_SPEED * dt
        if (m.angleDeg < -MAX_ANGLE) m.angleDeg = -MAX_ANGLE
        if (m.angleDeg > MAX_ANGLE) m.angleDeg = MAX_ANGLE

        if (fireReq.current) {
          fireReq.current = false
          fire()
        }

        // Reload after each shot.
        if (!m.loaded) {
          m.reloadLeft -= dt
          if (m.reloadLeft <= 0) {
            m.reloadLeft = 0
            m.loaded = true
          }
        }

        // Round timer
        m.timeLeft -= dt
        if (m.timeLeft <= 0) {
          m.timeLeft = 0
          finish()
        }

        // Projectile
        const p = m.projectile
        if (p) {
          p.x += p.vx * dt
          p.y += p.vy * dt
          let resolved = false
          for (const o of m.ovals) {
            if (pointInOval(p.x, p.y, o)) {
              resolved = true
              if (o.correct) {
                m.score += 1
                practiceRef.current(o.cardId, true)
                m.flash = { x: o.x, y: o.y, t: 0.4 }
                playWordSound(o.cardId)
                newRound() // advance; reload (if any) continues into the new word
              } else {
                m.projectile = null // wrong oval: shot wasted, keep playing
                if (m.recentTargetId) practiceRef.current(m.recentTargetId, false)
              }
              break
            }
          }
          if (!resolved && (p.y < -40 || p.x < -40 || p.x > VIEW_W + 40)) {
            m.projectile = null // flew off screen: shot wasted
          }
        }
      }

      if (m.flash) {
        m.flash.t -= dt
        if (m.flash.t <= 0) m.flash = null
      }

      tick()
      rafRef.current = requestAnimationFrame(step)
    }
    rafRef.current = requestAnimationFrame(step)
    return () => {
      if (rafRef.current != null) cancelAnimationFrame(rafRef.current)
      lastTs.current = null
    }
  }, [fire, finish, newRound, tick])

  // Keyboard controls.
  useEffect(() => {
    function down(e: KeyboardEvent) {
      const m = model.current
      if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A') keys.current.left = true
      else if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D') keys.current.right = true
      else if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault()
        if (m.phase === 'ready') startPlaying()
        else if (m.phase === 'playing') fireReq.current = true
      } else return
      e.preventDefault()
    }
    function up(e: KeyboardEvent) {
      if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A') keys.current.left = false
      else if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D') keys.current.right = false
    }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function startPlaying() {
    const m = model.current
    newRound()
    m.score = 0
    m.angleDeg = 0
    m.loaded = true
    m.reloadLeft = 0
    m.flash = null
    m.phase = 'playing'
  }

  function restart() {
    startPlaying()
  }

  // Aim the gun at a screen point (clamped to the allowed arc).
  function aimAt(clientX: number, clientY: number) {
    const m = model.current
    if (m.phase !== 'playing' || !svgRef.current) return
    // Map the screen point into viewBox coordinates exactly — getBoundingClientRect
    // ignores letterboxing from preserveAspectRatio="meet", which skewed the aim.
    const ctm = svgRef.current.getScreenCTM()
    if (!ctm) return
    const pt = svgRef.current.createSVGPoint()
    pt.x = clientX
    pt.y = clientY
    const loc = pt.matrixTransform(ctm.inverse())
    const x = loc.x
    const y = loc.y
    let ang = (Math.atan2(x - PIVOT_X, -(y - pivotYRef.current)) * 180) / Math.PI
    if (ang < -MAX_ANGLE) ang = -MAX_ANGLE
    if (ang > MAX_ANGLE) ang = MAX_ANGLE
    m.angleDeg = ang
  }

  // Pointer (mouse or finger) follows the cursor in real time; the shot fires on
  // release, so dragging to aim never fires until you lift. This works for every
  // pointerType, so it doesn't rely on the device reporting 'touch' correctly.
  function onPointerMove(e: React.PointerEvent<SVGSVGElement>) {
    aimAt(e.clientX, e.clientY)
  }

  function onPointerDown(e: React.PointerEvent<SVGSVGElement>) {
    const m = model.current
    if (m.phase === 'ready') {
      startPlaying()
      // The release of this same gesture must not fire a shot.
      skipNextUp.current = true
    } else {
      aimAt(e.clientX, e.clientY)
    }
    // Capture so the matching pointerup is always delivered here, even if the
    // finger/cursor drifts off the SVG before release.
    try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* ignore */ }
  }

  function onPointerUp(e: React.PointerEvent<SVGSVGElement>) {
    try { e.currentTarget.releasePointerCapture(e.pointerId) } catch { /* ignore */ }
    if (skipNextUp.current) { skipNextUp.current = false; return }
    const m = model.current
    if (m.phase !== 'playing') return
    aimAt(e.clientX, e.clientY)
    fireReq.current = true // fire on release
  }

  const m = model.current
  const secs = Math.ceil(m.timeLeft)
  const lowTime = m.timeLeft <= 5
  const missed = m.ovals.find(o => o.correct)

  return (
    <div className="screen game-screen">
      {/* HUD */}
      <div className="hud">
        <div className="hud-item">
          <span className="hud-label">{t('score')}</span>
          <span className="hud-value">{m.score}</span>
        </div>
        <div className={`hud-item timer${lowTime ? ' timer-low' : ''}`}>
          <span className="hud-label">{t('timer')}</span>
          <span className="hud-value">{secs}</span>
        </div>
        {import.meta.env.DEV && devMode && <span className="dev-badge">DEV</span>}
        <button className="btn btn-exit" onClick={onExit} aria-label={t('exit')}>✕</button>
      </div>

      <button
        className="btn btn-sound"
        onClick={toggleMute}
        aria-label={t(muted ? 'unmute' : 'mute')}
      >
        {muted ? '🔇' : '🔊'}
      </button>

      <div className="playfield-wrap">
        <svg
          ref={svgRef}
          className="playfield"
          viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
          preserveAspectRatio="xMidYMid meet"
          onPointerMove={onPointerMove}
          onPointerDown={onPointerDown}
          onPointerUp={onPointerUp}
        >
          {/* Ovals (target words in study language) */}
          {m.ovals.map((o, i) => {
            const len = o.word.length
            const fontSize = len > 14 ? 18 : len > 9 ? 24 : 30
            const readingBase = isPortrait ? READING_SIZE_PORTRAIT : READING_SIZE
            return (
              <g key={`${o.cardId}-${i}`}>
                <ellipse
                  cx={o.x}
                  cy={o.y}
                  rx={OVAL_RX}
                  ry={OVAL_RY}
                  className="oval"
                />
                <text
                  x={o.x}
                  y={o.y}
                  className="oval-text"
                  fontSize={fontSize}
                  textAnchor="middle"
                  dominantBaseline="central"
                >
                  {o.word}
                </text>
                {o.reading && (
                  <text
                    x={o.x}
                    y={o.y + OVAL_RY + readingBase}
                    className="oval-reading"
                    fontSize={readingSize(o.reading, readingBase)}
                    textAnchor="middle"
                    dominantBaseline="central"
                  >
                    {o.reading}
                  </text>
                )}
              </g>
            )
          })}

          {/* Hit flash */}
          {m.flash && (
            <circle
              cx={m.flash.x}
              cy={m.flash.y}
              r={OVAL_RX * (1.4 - m.flash.t)}
              className="hit-flash"
              opacity={m.flash.t / 0.4}
            />
          )}

          {/* Aim guide (shifted with the gun in portrait) */}
          {m.phase === 'playing' && (
            <line
              x1={PIVOT_X}
              y1={PIVOT_Y}
              x2={PIVOT_X + AIM_GUIDE_LEN * Math.sin((m.angleDeg * Math.PI) / 180)}
              y2={PIVOT_Y - AIM_GUIDE_LEN * Math.cos((m.angleDeg * Math.PI) / 180)}
              className="aim-line"
              transform={`translate(0 ${gunDy})`}
            />
          )}

          {/* Projectile potato */}
          {m.projectile && (
            <g transform={`translate(${m.projectile.x} ${m.projectile.y})`}>
              <ellipse rx={POTATO_R} ry={POTATO_R * 0.82} className="potato" />
              <ellipse cx={-5} cy={-3} rx={2} ry={2.6} className="potato-eye" />
              <ellipse cx={5} cy={-3} rx={2} ry={2.6} className="potato-eye" />
            </g>
          )}

          {/* Pistol — top-down view, rotates as a single piece around the grip */}
          <g
            transform={`translate(0 ${gunDy}) rotate(${m.angleDeg} ${PIVOT_X} ${PIVOT_Y})`}
            className={`pistol${m.loaded ? ' loaded' : ' reloading'}`}
          >
            {/* grip (behind everything) */}
            <rect x={PIVOT_X - 25} y={PIVOT_Y + 2} width={50} height={50} rx={18} className="pistol-grip" />
            <line x1={PIVOT_X - 14} y1={PIVOT_Y + 16} x2={PIVOT_X + 14} y2={PIVOT_Y + 16} className="pistol-line" />
            <line x1={PIVOT_X - 14} y1={PIVOT_Y + 28} x2={PIVOT_X + 14} y2={PIVOT_Y + 28} className="pistol-line" />
            <line x1={PIVOT_X - 14} y1={PIVOT_Y + 40} x2={PIVOT_X + 14} y2={PIVOT_Y + 40} className="pistol-line" />
            {/* trigger guard ring at the slide/grip junction */}
            <circle cx={PIVOT_X} cy={PIVOT_Y + 6} r={14} className="pistol-guard" />
            {/* slide / barrel */}
            <rect x={PIVOT_X - 18} y={PIVOT_Y - BARREL_LEN} width={36} height={BARREL_LEN + 8} rx={11} className="pistol-slide" />
            {/* ejection port */}
            <rect x={PIVOT_X - 6} y={PIVOT_Y - 62} width={12} height={24} rx={3} className="pistol-port" />
            {/* rear-slide serrations */}
            <line x1={PIVOT_X - 11} y1={PIVOT_Y - 14} x2={PIVOT_X + 11} y2={PIVOT_Y - 14} className="pistol-serration" />
            <line x1={PIVOT_X - 11} y1={PIVOT_Y - 6} x2={PIVOT_X + 11} y2={PIVOT_Y - 6} className="pistol-serration" />
            {/* front sight + muzzle bore */}
            <rect x={PIVOT_X - 4} y={PIVOT_Y - BARREL_LEN + 1} width={8} height={6} rx={1} className="pistol-detail" />
            <circle cx={PIVOT_X} cy={PIVOT_Y - BARREL_LEN + 12} r={6} className="pistol-bore" />
            {/* chambered potato — only visible while loaded */}
            {m.loaded && (
              <circle cx={PIVOT_X} cy={PIVOT_Y - BARREL_LEN + 12} r={4} className="pistol-chamber" />
            )}
          </g>

          {/* Reload indicator — fixed ring around the grip (does not rotate) */}
          {m.phase === 'playing' && !m.loaded && (() => {
            const R = 46
            const C = 2 * Math.PI * R
            const prog = Math.min(1, 1 - m.reloadLeft / RELOAD_TIME)
            return (
              <g transform={`translate(0 ${gunDy})`}>
                <circle cx={PIVOT_X} cy={PIVOT_Y} r={R} className="reload-track" />
                <circle
                  cx={PIVOT_X}
                  cy={PIVOT_Y}
                  r={R}
                  className="reload-progress"
                  transform={`rotate(-90 ${PIVOT_X} ${PIVOT_Y})`}
                  strokeDasharray={C}
                  strokeDashoffset={C * (1 - prog)}
                />
              </g>
            )
          })()}
        </svg>

        {/* Word to shoot — bottom-right per the design sketch */}
        {m.phase === 'playing' && (
          <div className="target-word">
            <span className="target-label">{t('shoot')}</span>
            <span className="target-en">{m.english}</span>
            {m.pos && <span className="target-pos">{partOfSpeechName(m.pos)}</span>}
          </div>
        )}

        {/* Reloading label near the gun */}
        {m.phase === 'playing' && !m.loaded && (
          <div className="reload-label">{t('reloading')}</div>
        )}

        {/* Ready overlay */}
        {m.phase === 'ready' && (
          <div className="overlay start-overlay" onClick={startPlaying}>
            <div className="panel">
              <h1>Canon Potato</h1>
              <p>{t('intro')}</p>
              <ul className="help">
                <li>{t(TOUCH ? 'touchAim' : 'mouseAim')}</li>
                <li>{t(TOUCH ? 'touchFire' : 'mouseFire')}</li>
                <li>{t('reload')}</li>
                <li>{t('time', { seconds: ROUND_TIME })}</li>
              </ul>
              <button className="btn btn-primary" onClick={startPlaying}>{t('start')}</button>
            </div>
          </div>
        )}

        {/* Game over overlay */}
        {m.phase === 'over' && (
          <div className="overlay over-overlay">
            <div className="panel">
              <h1>{t('over')}</h1>
              <p className="final-score">{t('score')}: <b>{m.score}</b></p>
              {missed && (
                <div className="missed-word" aria-label={t('missed')}>
                  <span className="missed-word-label">{t('missed')}</span>
                  <span className="missed-word-pair">
                    <span className="missed-word-english">{m.english}</span>
                    <span className="missed-word-divider" aria-hidden="true">→</span>
                    <span className="missed-word-learned">
                      {missed.word}
                      {missed.reading && <small className="missed-word-reading">{missed.reading}</small>}
                    </span>
                  </span>
                </div>
              )}
              <div className="game-actions">
                <button className="btn btn-primary" onClick={restart}>{t('again')}</button>
                <button className="btn btn-secondary" onClick={onFinish}>{t('finish')}</button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
