import { useEffect, useRef, useState } from 'react'
import { createCardAudio, initGame } from '@memdecks/mp-client'
import type { CardAudioClient, GameSession, TranslatorBridge } from '@memdecks/mp-client'
import { Card } from './types'
import { reportCardPractice } from './translatorBridge'
import { setLocale, t } from './i18n'
import PotatoGame from './game/PotatoGame'
import { DEV_CARDS } from './devCards'
import './App.css'

const MIN_CARDS = 4

/** Normalize Unicode text to NFC so Armenian և (U+0587) stays a single glyph */
function nfc(s: string): string {
  return s.normalize('NFC')
}

function toOptionalNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

function rowToCard(row: Record<string, unknown>): Card {
  const wordId = toOptionalNumber(row['word_id'])
  const partOfSpeech = typeof row['part_of_speech'] === 'string' && row['part_of_speech']
    ? (row['part_of_speech'] as string)
    : undefined
  return {
    id: row['id'] as string,
    createdAt: row['created_at'] as number,
    updatedAt: row['updated_at'] as number,
    wordId,
    languagePair: [row['source_lang'], row['target_lang']] as Card['languagePair'],
    translation: {
      id: row['id'] as string,
      wordId,
      partOfSpeech,
      englishWord: { id: crypto.randomUUID(), value: nfc(row['source_word'] as string), language: row['source_lang'] as Card['languagePair'][0] },
      foreignWord: { id: crypto.randomUUID(), value: nfc(row['target_word'] as string), language: row['target_lang'] as Card['languagePair'][0] },
      transliteration: (row['transliteration'] as string | null) ? nfc(row['transliteration'] as string) : undefined,
    },
    imageUrlSmall: row['img_url_small'] as string,
    imageUrlLarge: row['img_url_large'] as string,
    score: row['score'] as number | undefined,
  }
}

async function loadCards(session: GameSession): Promise<Card[]> {
  // The website also hands its session to this game; the game token is enough everywhere.
  const token = session.gameToken ?? session.accessToken
  if (!token) throw new Error(t('errLogin'))
  const answer = await fetch(`${session.apiBase}/api/cards`, { headers: { Authorization: `Bearer ${token}` } })
  if (!answer.ok) throw new Error(t('errLoad'))
  const rows: unknown = await answer.json()
  const all = Array.isArray(rows) ? rows.map(rowToCard) : []
  const allowed = session.cards?.length ? new Set(session.cards.map(card => card.cardId)) : null
  const cards = allowed ? all.filter(card => allowed.has(card.id)) : all
  if (cards.length < MIN_CARDS) throw new Error(t('errFew', { count: MIN_CARDS }))
  return cards
}

function App() {
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [cards, setCards] = useState<Card[]>([])
  const [devMode, setDevMode] = useState(false)
  const [audio, setAudio] = useState<CardAudioClient | null>(null)
  const bridge = useRef<TranslatorBridge | null>(null)
  const practised = useRef(false)

  useEffect(() => {
    let cancelled = false
    async function boot() {
      const host = await initGame()
      if (cancelled) return
      bridge.current = host
      setLocale(host.session?.uiLocale)
      if (host.session) {
        const loaded = await loadCards(host.session)
        if (cancelled) return
        setAudio(createCardAudio(host.session))
        setCards(loaded)
      } else if (window.parent !== window) {
        throw new Error(t('errOpen'))
      } else {
        // Opened directly, without a host: the sample deck.
        setDevMode(true)
        setCards(DEV_CARDS)
      }
    }
    boot()
      .catch(reason => { if (!cancelled) setError(reason instanceof Error ? reason.message : t('errLoad')) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [])

  function practise(cardId: string, correct: boolean) {
    practised.current = true
    reportCardPractice(cardId, correct)
  }

  function exit() {
    if (window.parent !== window) bridge.current?.close()
    else window.location.reload()
  }

  // The host shows its summary of the practised words after a result, and takes the player
  // out of the game from there. So the result is sent when the player is done, not after each round.
  function finish() {
    if (window.parent !== window && practised.current) bridge.current?.reportResult({ outcome: 'completed' })
    else exit()
  }

  if (loading) {
    return (
      <div className="screen">
        <div className="panel"><p>{t('loading')}</p></div>
      </div>
    )
  }

  if (error) {
    return (
      <div className="screen">
        <div className="panel">
          <h1>Canon Potato</h1>
          <p className="error-message">{error}</p>
          <button onClick={exit} className="btn btn-primary">{t('exit')}</button>
        </div>
      </div>
    )
  }

  return (
    <PotatoGame
      cards={cards}
      audio={audio}
      onPractice={practise}
      onFinish={finish}
      onExit={exit}
      devMode={devMode}
    />
  )
}

export default App
