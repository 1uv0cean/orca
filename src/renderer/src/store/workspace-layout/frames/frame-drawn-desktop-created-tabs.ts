// Project desktop-created tab exceptions into current server-frame groups; keep this outside the record so store slices need no frame-runtime imports.

import { frameDrawnServerEnvironmentOf } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { isDesktopCreatedServerTab } from './desktop-created-server-tabs'
import { isProvisionalChatTab } from './provisional-chat-tabs'

/** By tab-bar or entity id. Such a tab moves only within the server's groups: it never splits off. */
export function isDesktopCreatedTabInFrameDrawnServerWorkspace(
  workspace: string,
  id: string
): boolean {
  const env = frameDrawnServerEnvironmentOf(workspace)
  return (
    !!env &&
    (isDesktopCreatedServerTab(env, workspace, id) || isProvisionalChatTab(env, workspace, id))
  )
}

/** A group's tabs the server's group has too: all but this desktop's own. */
export function serverTabCount(workspace: string, tabOrder: readonly string[]): number {
  return tabOrder.filter((id) => !isDesktopCreatedTabInFrameDrawnServerWorkspace(workspace, id))
    .length
}
