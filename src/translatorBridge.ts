/** One answer about one card. The host turns the answers into points, so no amount is sent. */
export function reportCardPractice(cardId: string, correct: boolean): void {
  if (window.parent === window) return
  window.parent.postMessage({
    type: 'game:card-practiced',
    practice: { cardId, correct, attemptId: crypto.randomUUID() },
  }, '*')
}
