import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { useRuntimeHostStatusViewSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  resolveExecutionHostAgentStartupShell,
  resolveWorktreeExecutionHostPlatform
} from '@/runtime/hosts/platform/execution-host-facts'
import { splitWorktreeIdForFilesystem } from '../../../../../shared/worktree/id'
import {
  quoteStartupArg,
  resolveStartupShell,
  type AgentStartupShell
} from '../../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { Fragment, useSyncExternalStore } from 'react'
import { readLocalGitBashAvailability } from '@/runtime/hosts/capabilities/local-git-bash-availability'
import { subscribeLocalRuntimeCapabilityObservation } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { MERGE_COMMAND } from '../../../../../shared/git/remotes/git-upstream-status'
import { Check, Copy } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useClipboardTextCopyFeedback } from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
import { useTranslate } from '@/i18n/use-translate'

const subscribeToNothing = (): (() => void) => () => {}

type CommandProps = { command: string; worktreeId: string | null | undefined }

export function CopyMergeCommandButton({
  command: raw,
  worktreeId
}: CommandProps): React.JSX.Element {
  const command = useTerminalCommand(raw, worktreeId)
  const t = useTranslate()
  const { copyText, status } = useClipboardTextCopyFeedback(command)
  return (
    <Button type="button" variant="outline" size="xs" onClick={() => void copyText()}>
      {status === 'copied' ? <Check className="size-3" /> : <Copy className="size-3" />}
      {status === 'copied'
        ? t('auto.components.right.sidebar.checks.panel.content.1e53e45072', 'Copied')
        : status === 'failed'
          ? t('auto.components.editor.CheckRunCopyButton.failed', "Couldn't copy")
          : t('auto.components.right.sidebar.checks.panel.content.084c516efb', 'Copy Commands')}
    </Button>
  )
}

// Only copy the two shell-quoted Git ref words, never free-form error text or translated prose.
const TARGET =
  /^ --end-of-options ((?:[a-zA-Z0-9_./-]+|'(?:[^'\\ \r\n\t]|'\\'')*')) ((?:[a-zA-Z0-9_./-]+|'(?:[^'\\ \r\n\t]|'\\'')*'))(?= |$)/

export function mergeCommandInMessage(message: string): string | null {
  const start = message.indexOf(MERGE_COMMAND)
  if (start === -1) {
    return null
  }
  const rest = message.slice(start + MERGE_COMMAND.length)
  if (!rest.startsWith(' --end-of-options')) {
    return MERGE_COMMAND
  }
  const target = TARGET.exec(rest)
  return target ? `${MERGE_COMMAND}${target[0]}` : null
}

export function remoteErrorAlongsideTwins(
  error: string | null,
  twins?: string | null
): string | null {
  if (!twins || !error) {
    return error
  }
  const command = mergeCommandInMessage(twins)
  return command && mergeCommandInMessage(error) === command ? null : error
}

// The runtime sends canonical POSIX words. Requote only those two words for the owning terminal.
export function terminalMergeCommand(command: string, shell: AgentStartupShell): string {
  const target = TARGET.exec(command.slice(MERGE_COMMAND.length))
  if (!target) {
    return command
  }
  const words = target
    .slice(1)
    .map((word) =>
      word.startsWith("'")
        ? quoteStartupArg(word.slice(1, -1).replaceAll("'\\''", "'"), shell)
        : word
    )
  return `${MERGE_COMMAND} --end-of-options ${words.join(' ')}`
}

export function useTerminalCommand(
  command: string,
  worktreeId: CommandProps['worktreeId']
): string {
  const enabled = !!worktreeId && command.includes("'")
  const environmentId = useAppStoreFieldsWhen(
    enabled,
    workspaceOwnerKeys,
    (state) => {
      const owner = parseExecutionHostId(getExecutionHostIdForWorktree(state, worktreeId))
      return owner?.kind === 'runtime' ? owner.environmentId : null
    },
    null
  )
  const entry = useRuntimeHostStatusViewSelector(environmentId, (status) => status)
  const gitBashAvailable = useSyncExternalStore(
    enabled && !environmentId ? subscribeLocalRuntimeCapabilityObservation : subscribeToNothing,
    readLocalGitBashAvailability,
    readLocalGitBashAvailability
  )
  const shell = useAppStoreFieldsWhen(
    enabled,
    [
      ...workspaceOwnerKeys,
      'activeRepoId',
      'projects',
      'sshConnectionStates',
      'sshStateByEnvironment'
    ],
    (state): AgentStartupShell => {
      if (!worktreeId) {
        return 'posix'
      }
      const host = resolveWorktreeExecutionHostPlatform(
        state,
        new Map(environmentId && entry ? [[environmentId, entry]] : []),
        worktreeId,
        splitWorktreeIdForFilesystem(worktreeId)?.worktreePath
      )
      return resolveStartupShell(
        host.kind === 'known' ? host.platform : null,
        resolveExecutionHostAgentStartupShell(
          host,
          state.settings?.terminalWindowsShell,
          gitBashAvailable
        )
      )
    },
    'posix' as const
  )
  return terminalMergeCommand(command, shell)
}

export function renderPullError(
  message: string,
  worktreeId: CommandProps['worktreeId'],
  override?: string
): React.ReactNode {
  const match = mergeCommandInMessage(message)
  if (!match) {
    return message
  }
  const start = message.indexOf(match)
  const command = override ?? match
  return (
    <>
      {message.slice(0, start)}
      <CommandBlock command={command} worktreeId={worktreeId} />
      {message.slice(start + match.length)}
      {!override && (
        <span className="mt-2 flex text-foreground">
          <CopyMergeCommandButton command={command} worktreeId={worktreeId} />
        </span>
      )}
    </>
  )
}

function CommandBlock({ command: raw, worktreeId }: CommandProps): React.JSX.Element {
  const command = useTerminalCommand(raw, worktreeId)
  return (
    <code className="mt-1.5 block rounded-md bg-muted px-2 py-1.5 font-mono text-xs text-foreground [overflow-wrap:normal] hyphens-none">
      {Array.from(command.matchAll(/[^ ]+/g), (word) => (
        <Fragment key={word.index}>
          {word.index > 0 && ' '}
          <span className="inline-block max-w-full align-bottom">
            {Array.from(word[0].matchAll(/[^/]+\/?|\//g), (part) => (
              <Fragment key={part.index}>
                {part.index > 0 && <wbr />}
                <span className="inline-block max-w-full align-bottom [overflow-wrap:anywhere]">
                  {part[0]}
                </span>
              </Fragment>
            ))}
          </span>
        </Fragment>
      ))}
    </code>
  )
}
