import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentSessionQueuedMessage } from '../../../../../../src/shared/agent-session/requests/agent-session-queued-message-wire'
import { registerSavedMobileNativeChatInFlightSends } from './mobile-native-chat-in-flight-sends'
import { UNCONFIRMED_SEND_DEADLINE_MS } from './unconfirmed-send-deadlines'
import { useMobileStructuredSends, type MobileStructuredSends } from './use-mobile-structured-sends'

vi.mock('../drafts/mobile-native-chat-draft-persistence', () => ({
  saveMobileNativeChatDraft: () => {}
}))
vi.mock('../drafts/mobile-native-chat-draft-store', () => ({
  returnMobileNativeChatInFlightSend: () => {}
}))

type Args = Parameters<typeof useMobileStructuredSends>[0]
let renderer: ReactTestRenderer | undefined
let sends: MobileStructuredSends | undefined

function Sends(args: Args): null {
  sends = useMobileStructuredSends(args)
  return null
}

function show(args: Args): MobileStructuredSends {
  act(() => {
    const element = createElement(Sends, args)
    if (renderer) {
      renderer.update(element)
    } else {
      renderer = create(element)
    }
  })
  return sends!
}

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
  vi.useRealTimers()
})

const base: Args = {
  sessionKey: 'chat-a',
  sessionId: 'chat-a',
  submissions: [],
  queuedMessages: null,
  onSendError: () => {}
}
// The host holds the send as a queued card: its record has arrived.
const echo = (messageId: string): AgentSessionQueuedMessage[] => [
  {
    messageId,
    position: 0,
    state: 'waiting',
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hi' }] }
  }
]
const send = (clientMessageId: string) => ({
  clientMessageId,
  body: { kind: 'message' as const, role: 'user' as const, blocks: [] },
  queuedAt: 0
})

it('stays unconfirmed from a lost reply until a late echo or the hand-back', () => {
  vi.useFakeTimers()
  expect(show(base).unconfirmed).toBe(false)
  act(() => {
    sends!.accept(send('lost'))
    sends!.holdUnconfirmed('lost', () => {})
  })
  expect(sends!.unconfirmed).toBe(true)
  // Another chat on the same screen is not held by it.
  expect(show({ ...base, sessionKey: 'chat-b', sessionId: 'chat-b' }).unconfirmed).toBe(false)
  expect(show(base).unconfirmed).toBe(true)
  expect(show({ ...base, queuedMessages: echo('lost') }).unconfirmed).toBe(false)

  const handedBack = vi.fn()
  act(() => {
    sends!.accept(send('dropped'))
    sends!.holdUnconfirmed('dropped', handedBack)
  })
  expect(sends!.unconfirmed).toBe(true)
  act(() => {
    vi.advanceTimersByTime(UNCONFIRMED_SEND_DEADLINE_MS)
  })
  expect(handedBack).toHaveBeenCalledOnce()
  expect(sends!.unconfirmed).toBe(false)
})

it('holds a send saved before the chat reopened until the host records it', () => {
  act(() =>
    registerSavedMobileNativeChatInFlightSends('scope', [
      {
        id: 'saved',
        kind: 'structured',
        text: 'hi',
        skills: [],
        images: [],
        files: [],
        sessionId: 'chat-a',
        clientMessageId: 'reclaimed',
        normalizedText: 'hi',
        baselineTailMessageId: null
      }
    ])
  )
  expect(show(base).unconfirmed).toBe(true)
  expect(show({ ...base, queuedMessages: echo('reclaimed') }).unconfirmed).toBe(false)
})

it('settles a lost reply at once when the host already holds the send', () => {
  const snapshot = { ...base, queuedMessages: echo('early') }
  show(snapshot)
  act(() => {
    sends!.accept(send('early'))
  })
  act(() => {
    sends!.holdUnconfirmed('early', () => {})
  })
  expect(sends!.unconfirmed).toBe(false)
  expect(show(snapshot).unconfirmed).toBe(false)
})

it.each([51, 510])('answers for its chat without visiting %i unresolved sends', (count) => {
  vi.useFakeTimers()
  show(base)
  act(() => {
    for (let index = 0; index < count; index += 1) {
      sends!.holdUnconfirmed(`lost-${index}`, () => {})
    }
  })
  // Entries visited in maps holding the unresolved sends, through any iteration.
  let visits = 0
  const proto = Map.prototype as unknown as Record<PropertyKey, (...a: unknown[]) => unknown>
  const spied = ['keys', 'values', 'entries', 'forEach', Symbol.iterator] as const
  const originals = spied.map((name) => proto[name]!)
  spied.forEach((name, index) => {
    proto[name] = function (this: unknown, ...input: unknown[]) {
      // Only the unresolved sends count: React's own bookkeeping maps are tiny.
      const size = (this as Map<unknown, unknown>).size
      visits += size >= count ? size : 0
      return originals[index]!.apply(this, input)
    }
  })
  try {
    for (let render = 0; render < 100; render += 1) {
      expect(show(base).unconfirmed).toBe(true)
    }
  } finally {
    spied.forEach((name, index) => {
      proto[name] = originals[index]!
    })
  }
  expect(visits).toBe(0)
  // Another chat has none; a late echo for one send leaves the rest; the hand-back ends them all.
  expect(show({ ...base, sessionKey: 'chat-b', sessionId: 'chat-b' }).unconfirmed).toBe(false)
  expect(show({ ...base, queuedMessages: echo('lost-0') }).unconfirmed).toBe(true)
  act(() => {
    vi.advanceTimersByTime(UNCONFIRMED_SEND_DEADLINE_MS)
  })
  expect(show(base).unconfirmed).toBe(false)
})
