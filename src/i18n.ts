/** The game's own texts. The host's `uiLocale` picks the language, English stands in for the rest. */
const en = {
  loading: 'Loading Canon Potato…',
  intro: 'Turn the cannon and shoot the bubble with the translation of the word.',
  mouseAim: 'Move the mouse, or press ◀ ▶ or A D, to aim.',
  mouseFire: 'Click or press Space to shoot.',
  touchAim: 'Slide a finger across the field to aim.',
  touchFire: 'Lift the finger to shoot.',
  reload: 'The cannon reloads after every shot.',
  time: 'You have {seconds} seconds for each word.',
  start: 'Start',
  score: 'Score',
  timer: 'Time',
  shoot: 'Shoot',
  reloading: 'Reloading…',
  over: 'Game over',
  missed: 'The word was',
  again: 'Play again',
  finish: 'Finish',
  exit: 'Exit',
  mute: 'Mute word sounds',
  unmute: 'Unmute word sounds',
  errOpen: 'Open this game from the Translator app',
  errLogin: 'Please log in to the Translator app first',
  errLoad: 'Failed to load cards',
  errFew: 'You need at least {count} cards to play this game',
}

type Texts = typeof en

const ru: Texts = {
  loading: 'Canon Potato загружается…',
  intro: 'Поверните пушку и выстрелите в пузырь с переводом слова.',
  mouseAim: 'Наводите мышью, стрелками ◀ ▶ или клавишами A D.',
  mouseFire: 'Щёлкните или нажмите пробел, чтобы выстрелить.',
  touchAim: 'Ведите пальцем по полю, чтобы навести пушку.',
  touchFire: 'Отпустите палец, чтобы выстрелить.',
  reload: 'После каждого выстрела пушка перезаряжается.',
  time: 'На каждое слово {seconds} секунд.',
  start: 'Начать',
  score: 'Счёт',
  timer: 'Время',
  shoot: 'Цель',
  reloading: 'Перезарядка…',
  over: 'Игра окончена',
  missed: 'Правильный ответ',
  again: 'Сыграть ещё раз',
  finish: 'Завершить',
  exit: 'Выйти',
  mute: 'Выключить озвучку слов',
  unmute: 'Включить озвучку слов',
  errOpen: 'Откройте игру из приложения Translator',
  errLogin: 'Сначала войдите в приложение Translator',
  errLoad: 'Не удалось загрузить карточки',
  errFew: 'Для игры нужно карточек: {count}',
}

const PARTS_OF_SPEECH_RU: Record<string, string> = {
  noun: 'существительное', verb: 'глагол', adjective: 'прилагательное', adverb: 'наречие',
  pronoun: 'местоимение', preposition: 'предлог', conjunction: 'союз', numeral: 'числительное',
  interjection: 'междометие', particle: 'частица', determiner: 'определитель', phrase: 'фраза',
}

let russian = false

export function setLocale(uiLocale: string | undefined): void {
  russian = uiLocale?.toLowerCase().split('-')[0] === 'ru'
  document.documentElement.lang = russian ? 'ru' : 'en'
}

export function t(key: keyof Texts, values: Record<string, number> = {}): string {
  return (russian ? ru : en)[key].replace(/\{(\w+)\}/g, (_, name: string) => String(values[name]))
}

export const partOfSpeechName = (name: string) => (russian ? PARTS_OF_SPEECH_RU[name.toLowerCase()] ?? name : name)
