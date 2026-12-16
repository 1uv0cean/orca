import { useAppStore } from '@/store/index'
import { serverLayoutApplyRoute } from '@/runtime/workspace-layout/server/server-layout-apply-routes'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { PublishedWorkspaceLayout as Layout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { isStructuredAgentSessionLaunchUnlisted } from '@/lib/agent-session/launch/structured-agent-session-launch-registry'
import {
  currentWindowKey,
  ownerWindowKeyOfAgentSession
} from '@/lib/workspace/ownership/window-ownership-client'
import type { HeldDrawnTabs } from './workspace-layout-frame-held-tabs'

const listed = new WeakMap<Layout, Set<string>>()
const sessions = new WeakMap<readonly Tab[], Map<string, string>>()

export function listedNow(layout: Layout | undefined, sessionId: string): boolean {
  if (!layout) {
    return false
  }
  let ids = listed.get(layout)
  if (!ids) {
    ids = new Set(
      layout.tabs.flatMap((tab) => (tab.kind === 'agent-session' ? [tab.entityId] : []))
    )
    listed.set(layout, ids)
  }
  return ids.has(sessionId)
}

type LayoutOf = (key: string) => Layout | undefined

function kept(host: ExecutionHostId, workspace: string, id: string, layoutOf: LayoutOf): boolean {
  if (!isStructuredAgentSessionLaunchUnlisted(workspace, id, host)) {
    return false
  }
  const layout = layoutOf(workspace)
  return (
    !!layout &&
    !listedNow(layout, id) &&
    ownerWindowKeyOfAgentSession(workspace, id, host) === currentWindowKey()
  )
}

export function provisionalChatHolds(host: ExecutionHostId, layoutOf: LayoutOf): HeldDrawnTabs {
  const holds = (workspace: string, id: string) => kept(host, workspace, id, layoutOf)
  return { isTabHeld: holds, keepsInMainGroups: holds, isGroupLayoutHeld: () => false }
}

export function isProvisionalChatTab(env: string, workspace: string, id: string): boolean {
  const tabs = useAppStore.getState().unifiedTabsByWorktree[workspace]
  if (!tabs) {
    return false
  }
  let ids = sessions.get(tabs)
  if (!ids) {
    ids = new Map(
      tabs.flatMap((tab) =>
        tab.contentType === 'agent-session' ? [[tab.id, tab.entityId] as const] : []
      )
    )
    sessions.set(tabs, ids)
  }
  return kept(toRuntimeExecutionHostId(env), workspace, ids.get(id) ?? id, (key) =>
    serverLayoutApplyRoute(env, key)?.serverLayout?.()
  )
}
