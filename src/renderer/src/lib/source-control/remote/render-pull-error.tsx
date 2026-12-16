import { Fragment } from 'react'
import { MERGE_COMMAND } from '../../../../../shared/git/remotes/git-upstream-status'
import { Check, Copy } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useClipboardTextCopyFeedback } from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
import { useTranslate } from '@/i18n/use-translate'

export { MERGE_COMMAND }

export function CopyMergeCommandButton({ command }: { command: string }): React.JSX.Element {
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
  /^ --end-of-options ((?:[a-zA-Z0-9_./-]+|'(?:[^'\\\s]|'\\'')*')) ((?:[a-zA-Z0-9_./-]+|'(?:[^'\\\s]|'\\'')*'))(?=\s|$)/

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

export function renderPullError(message: string, override?: string): React.ReactNode {
  const match = mergeCommandInMessage(message)
  if (!match) {
    return message
  }
  const start = message.indexOf(match)
  const command = override ?? match
  return (
    <>
      {message.slice(0, start)}
      <code className="mt-1.5 block rounded-md bg-muted px-2 py-1.5 font-mono text-xs text-foreground [overflow-wrap:normal] hyphens-none">
        {Array.from(command.matchAll(/\S+/g), (word) => (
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
      {message.slice(start + match.length)}
      {!override && (
        <span className="mt-2 flex text-foreground">
          <CopyMergeCommandButton command={command} />
        </span>
      )}
    </>
  )
}
