import { Check, Copy } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useClipboardTextCopyFeedback } from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
import { useTranslate } from '@/i18n/use-translate'

export const MERGE_COMMAND = 'git pull --no-rebase --no-ff'

export function CopyMergeCommandButton(): React.JSX.Element {
  const t = useTranslate()
  const { copyText, status } = useClipboardTextCopyFeedback(MERGE_COMMAND)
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

export function renderPullError(message: string, showCopy = true): React.ReactNode {
  const start = message.indexOf(MERGE_COMMAND)
  if (start === -1) {
    return message
  }
  return (
    <>
      {message.slice(0, start)}
      <code className="inline-block max-w-full overflow-x-auto rounded bg-muted px-0.5 align-bottom font-mono text-2xs whitespace-nowrap text-foreground">
        {MERGE_COMMAND}
      </code>
      {message.slice(start + MERGE_COMMAND.length)}
      {showCopy && (
        <span className="mt-2 flex text-foreground">
          <CopyMergeCommandButton />
        </span>
      )}
    </>
  )
}
