import { useCallback, useState } from 'react'
import type { UnconfirmedSendDeadlines } from './unconfirmed-send-deadlines'

/** Held sends whose outcome is unknown, by chat, until the host records them or they are handed back. */
export function useMobileUnresolvedSends(
  sessionKey: string,
  holds: UnconfirmedSendDeadlines<string>
) {
  const [unresolved, setUnresolved] = useState<ReadonlyMap<string, string>>(() => new Map())
  const resolve = useCallback((ids: Iterable<string>) => {
    setUnresolved((previous) => {
      const next = new Map(previous)
      for (const id of ids) {
        next.delete(id)
      }
      return next.size === previous.size ? previous : next
    })
  }, [])
  const hold = useCallback(
    (id: string, fire: () => void) => {
      setUnresolved((previous) => new Map(previous).set(id, sessionKey))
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
  return { hold, settle, resolve, unconfirmed: [...unresolved.values()].includes(sessionKey) }
}
