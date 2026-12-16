import { useCallback, useState } from 'react'
import type { UnconfirmedSendDeadlines } from './unconfirmed-send-deadlines'

type Unresolved = {
  /** Each unresolved send's chat. */
  ids: ReadonlyMap<string, string>
  /** How many each chat has, so a render asks one lookup rather than scanning every send. */
  chats: ReadonlyMap<string, number>
}

function count(chats: Map<string, number>, chat: string, by: 1 | -1): void {
  const next = (chats.get(chat) ?? 0) + by
  if (next > 0) {
    chats.set(chat, next)
  } else {
    chats.delete(chat)
  }
}

/** Held sends whose outcome is unknown, by chat, until the host records them or they are handed back. */
export function useMobileUnresolvedSends(
  sessionKey: string,
  holds: UnconfirmedSendDeadlines<string>
) {
  const [unresolved, setUnresolved] = useState<Unresolved>(() => ({
    ids: new Map(),
    chats: new Map()
  }))
  const resolve = useCallback((ids: Iterable<string>) => {
    setUnresolved((previous) => {
      let next: { ids: Map<string, string>; chats: Map<string, number> } | null = null
      for (const id of ids) {
        const chat = previous.ids.get(id)
        if (chat !== undefined) {
          next ??= { ids: new Map(previous.ids), chats: new Map(previous.chats) }
          next.ids.delete(id)
          count(next.chats, chat, -1)
        }
      }
      return next ?? previous
    })
  }, [])
  const hold = useCallback(
    (id: string, fire: () => void) => {
      setUnresolved((previous) => {
        const prior = previous.ids.get(id)
        if (prior === sessionKey) {
          return previous
        }
        const chats = new Map(previous.chats)
        if (prior !== undefined) {
          count(chats, prior, -1)
        }
        count(chats, sessionKey, 1)
        return { ids: new Map(previous.ids).set(id, sessionKey), chats }
      })
      holds.hold(id, fire)
    },
    [holds, sessionKey]
  )
  const settle = useCallback(
    (ids: ReadonlySet<string>) => {
      for (const id of ids) {
        holds.cancel(id)
      }
      resolve(ids)
    },
    [holds, resolve]
  )
  return {
    hold,
    settle,
    resolve,
    /** Every held or still-asked send, whichever chat: a new one makes the settle check run again. */
    held: unresolved.ids,
    unconfirmed: unresolved.chats.has(sessionKey)
  }
}
