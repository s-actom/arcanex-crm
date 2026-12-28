/**
 * A history import cursor without the chat it stopped in: `fichaChatId` is the customer's phone. Without the record
 * decided for that chat, the conversation is read again from its start, so that a resume decides it anew
 * (deduplication absorbs the repetition).
 */
export function semFichaNoCursor(cursor: Record<string, unknown>): Record<string, unknown> {
  const { fichaChatId: _chat, fichaContactId: _contact, ...posicao } = cursor;
  return { ...posicao, offsetMensagens: 0, conferida: false };
}
