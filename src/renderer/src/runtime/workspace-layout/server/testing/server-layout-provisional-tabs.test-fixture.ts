import { vi, expect } from 'vitest'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { useAppStore } from '@/store/index'
import { buildWorkspaceSessionPayload } from '@/lib/workspace/persistence/workspace-session'
import { applyMovedInSessionRehydration } from '@/runtime/window-ownership/window-ownership-move-in-apply'
import { createStructuredLaunchCallerGroup } from '@/lib/agent-session/launch/structured-agent-session-launch-callers'
import { restoreStructuredAgentSessionLaunchIntent } from '@/lib/agent-session/launch/structured-agent-session-launch-intent'
import * as launches from '@/lib/agent-session/launch/structured-agent-session-launch-state-store'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { mainLayoutFrameSender } from '../../testing/main-loaded-layout-frames.test-fixture'
import type {
  PublishedTab,
  PublishedWorkspaceLayout
} from '../../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import {
  type createServerHarness,
  type createFakeLayoutStreams,
  WT,
  ENV,
  CAPABLE,
  serverLayout,
  senderSnapshot,
  settle
} from './server-layout-frames.test-fixture'
export function pairedChatHarness(
  harness: ReturnType<typeof createServerHarness>,
  mocks: {
    owners: Map<string, string>
    streams: ReturnType<typeof createFakeLayoutStreams> | null
  },
  chat: PublishedTab
) {
  const host = toRuntimeExecutionHostId(ENV)
  function pending(sessionId = 'C') {
    const intent = restoreStructuredAgentSessionLaunchIntent({
      worktreeId: WT,
      executionHostId: host,
      sessionId,
      agent: 'claude',
      clientOperationId: `open-${sessionId}`,
      payloadFingerprint: 'fingerprint',
      expectedRuntimeFence: null
    })
    const state: launches.StructuredLaunchState = {
      intent,
      identity: sessionId,
      promptDelivery: 'draft',
      promise: Promise.resolve({ sessionId, fence: 0 }),
      visibilityUnknown: false,
      cancelled: false,
      onVisibilityChanged: undefined,
      callers: createStructuredLaunchCallerGroup({
        kind: 'first',
        requestId: 'open',
        stagedPrompt: null
      }),
      selection: {}
    }
    launches.setStructuredLaunchState(state)
    return state
  }
  function start() {
    const store = createTestStore()
    vi.spyOn(useAppStore, 'getState').mockImplementation(store.getState)
    mocks.owners.set(WT, ENV)
    store.setState({ activeWorktreeId: WT, activeWorkspaceExecutionHostId: host })
    harness.setServers(store, [CAPABLE])
    const draw = (tab = chat) => {
      store.getState().createUnifiedTab(WT, 'agent-session', {
        id: tab.id,
        entityId: tab.entityId,
        executionHostId: host,
        label: 'Chat',
        agentSessionAgent: 'claude'
      })
      store.getState().setActiveTabType('agent-session', WT)
    }
    const sender = mainLayoutFrameSender()
    const streams = mocks.streams!
    let seq = 0
    const send = (layout: PublishedWorkspaceLayout) => {
      if (!seq) {
        harness.install(store)
      }
      streams.send(streams.openTo(ENV), senderSnapshot(sender, { [WT]: layout }, ++seq))
      return settle()
    }
    const frame = (...tabs: PublishedTab[]) => send(serverLayout(tabs))
    const remove = () => {
      streams.send(streams.openTo(ENV), { type: 'removed', key: WT })
      return settle()
    }
    const groups = () => store.getState().groupsByWorktree[WT] ?? []
    const order = () => groups().flatMap((group) => group.tabOrder)
    const rows = () => (store.getState().unifiedTabsByWorktree[WT] ?? []).map((tab) => tab.id)
    const selection = () => [
      groups().find((group) => group.id === store.getState().activeGroupIdByWorktree[WT])
        ?.activeTabId,
      store.getState().activeTabTypeByWorktree[WT]
    ]
    const saved = () => {
      store.setState({
        worktreesByRepo: {
          repo: [
            makeWorktree({ id: WT, repoId: 'repo', hostId: host, runtimeOwnerEnvironmentId: ENV })
          ]
        }
      })
      const session = buildWorkspaceSessionPayload(store.getState())
      expect(session.unifiedTabs?.[WT]?.map((tab) => tab.id)).toContain(chat.id)
      return () =>
        applyMovedInSessionRehydration({
          store,
          session,
          stillOwned: [WT],
          entries: [],
          snapshot: { claims: [], ownerByWorkspace: {} },
          isRuntimePartition: true
        })
    }
    return { store, draw, frame, send, remove, order, rows, selection, saved }
  }

  return { start, pending }
}
