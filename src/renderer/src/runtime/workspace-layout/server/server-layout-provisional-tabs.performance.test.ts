import { afterEach, describe, expect, it, vi } from 'vitest'
import * as ownership from '@/lib/workspace/ownership/window-ownership-client'
import * as persistence from '@/lib/agent-session/launch/structured-agent-session-launch-persistence'
import { noteStructuredAgentSessionLaunchesHostListed } from '@/lib/agent-session/launch/structured-agent-session-launch-publication'
import {
  listedNow,
  provisionalChatHolds
} from '@/store/workspace-layout/frames/provisional-chat-tabs'
import {
  desktopCreatedServerTabHolds,
  forgetPublishedServerTabs,
  pruneDesktopCreatedServerTabs,
  noteDesktopCreatedServerTab,
  forgetDesktopCreatedServerTabsOf
} from '@/store/workspace-layout/frames/desktop-created-server-tabs'
import { isDesktopCreatedTabInFrameDrawnServerWorkspace } from '@/store/workspace-layout/frames/frame-drawn-desktop-created-tabs'
import { useAppStore } from '@/store/index'
import { makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { withoutCancelledChats } from '../frames/other-desktop-browser-tabs'
import { serverLayout, WT, ENV } from './testing/server-layout-frames.test-fixture'

describe('paired frame Chat work', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    persistence.resetStructuredAgentLaunchPersistenceForTests()
  })
  it.each([100, 1000])(
    'skips layout indexing, ownership, storage and cancellation scans for %i ordinary rows',
    (count) => {
      const host = 'runtime:web-env-1' as const
      const rows = Array.from({ length: count }, (_, i) => ({
        id: `chat-tab-${i}`,
        entityId: `session-${i}`,
        kind: 'agent-session' as const,
        executionHostId: host,
        createdAt: 0,
        color: null,
        customTitle: null
      }))
      const layout = {
        ...serverLayout(rows),
        get tabs() {
          return rows
        }
      }
      const cancelled = JSON.stringify(
        rows.map((_, i) => ({
          sessionId: `closed-${i}`,
          executionHostId: host,
          cancelledAt: Date.now()
        }))
      )
      vi.stubGlobal('localStorage', {
        getItem: (key: string) => (key.includes('Cancelled') ? cancelled : null)
      })
      persistence.resetStructuredAgentLaunchPersistenceForTests()
      expect(
        persistence.readStructuredAgentLaunchCancellationTombstoneSessionIds(host)
      ).toHaveLength(count)
      pruneDesktopCreatedServerTabs({ unifiedTabsByWorktree: {} })
      const storage = vi.fn()
      vi.stubGlobal('localStorage', { getItem: storage, setItem: storage, removeItem: storage })
      const owner = vi.spyOn(ownership, 'ownerWindowKeyOfAgentSession')
      const enumerate = vi.spyOn(
        persistence,
        'readStructuredAgentLaunchCancellationTombstoneSessionIds'
      )
      const readLayout = vi.fn(() => layout)
      const holds = provisionalChatHolds(host, readLayout)
      const tabs = vi.spyOn(layout, 'tabs', 'get')
      const lists = vi.fn((_: string, id: string) => listedNow(layout, id))
      noteStructuredAgentSessionLaunchesHostListed(host, lists)
      forgetPublishedServerTabs(ENV, () => layout.tabs)
      expect(lists).not.toHaveBeenCalled()
      expect(tabs).not.toHaveBeenCalled()
      for (const tab of rows) {
        if (holds.isTabHeld(WT, tab.id) || holds.keepsInMainGroups?.(WT, tab.entityId)) {
          throw new Error('ordinary tab held')
        }
      }
      expect(withoutCancelledChats(layout, host)).toBe(layout)
      expect(readLayout).not.toHaveBeenCalled()
      expect(owner).not.toHaveBeenCalled()
      expect(storage).not.toHaveBeenCalled()
      expect(enumerate).not.toHaveBeenCalled()
    }
  )

  it('skips replaced local rows and uses the exact Simulator bucket', () => {
    const store = useAppStore.getState()
    let visits = 0
    const replaced = () =>
      new Proxy(
        [makeUnifiedTab({ id: 'local', worktreeId: WT, groupId: 'g', contentType: 'terminal' })],
        {
          get(target, key, receiver) {
            if (key === '0') {
              visits++
            }
            return Reflect.get(target, key, receiver)
          }
        }
      )
    const state = { ...store, unifiedTabsByWorktree: { [WT]: replaced() } }
    vi.spyOn(useAppStore, 'getState').mockReturnValue(state)
    const keys = Array.from({ length: 50 }, (_, i) => `unrelated-${i}`)
    for (const key of keys) {
      noteDesktopCreatedServerTab(ENV, key, 'sim')
    }
    const holds = desktopCreatedServerTabHolds(ENV)
    const buckets = vi.spyOn(Map.prototype, 'values')
    const results: boolean[] = []
    for (let i = 0; i < 100; i++) {
      state.unifiedTabsByWorktree[WT] = replaced()
      results.push(
        isDesktopCreatedTabInFrameDrawnServerWorkspace(WT, 'local'),
        holds.isTabHeld(WT, `tab-${i}`)
      )
    }
    const scans = buckets.mock.calls.length
    buckets.mockRestore()
    for (const key of keys) {
      forgetDesktopCreatedServerTabsOf(key)
    }
    expect(scans).toBe(0)
    expect(visits).toBe(0)
    expect(results.some(Boolean)).toBe(false)
  })
})
