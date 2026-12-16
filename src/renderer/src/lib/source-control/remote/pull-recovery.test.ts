// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import {
  refreshLocalRuntimeCapabilities,
  setLocalRuntimeCapabilitiesForTests
} from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { createGlobalSettingsFixture } from '../../../../../shared/settings/global-settings-test-fixture'
import { pullMergeCommand } from '../../../../../shared/git/remotes/git-upstream-status'
import { remoteErrorAlongsideTwins, useTerminalCommand } from './render-pull-error'
import { resolveRemoteOperationErrorMessage } from './source-control-remote-error'

vi.mock('@/runtime/hosts/platform/execution-host-facts', async (original) => ({
  ...(await original<object>()),
  resolveWorktreeExecutionHostPlatform: () => ({
    kind: 'known',
    hostKind: 'local',
    platform: 'win32'
  })
}))

it('keeps the twin recovery instead of a duplicate fast-forward refusal for the same target', () => {
  const command = pullMergeCommand()
  const refusal = resolveRemoteOperationErrorMessage(
    new Error('fatal: Not possible to fast-forward, aborting.')
  )
  const twins = `origin/topic ${command}`
  expect(remoteErrorAlongsideTwins(refusal, twins)).toBeNull()
  expect(remoteErrorAlongsideTwins(refusal, null)).toBe(refusal)
  expect(remoteErrorAlongsideTwins('network error', twins)).toBe('network error')
  expect(remoteErrorAlongsideTwins(refusal, `${twins} --end-of-options team other`)).toBe(refusal)
})

it('requotes a mounted recovery command when the startup probe rules out Git Bash', async () => {
  const { settings } = useAppStore.getState()
  const probe = Promise.withResolvers<{ gitBashAvailable: boolean }>()
  vi.stubGlobal('api', { runtime: { getStatus: () => probe.promise } })
  setLocalRuntimeCapabilitiesForTests(null)
  useAppStore.setState({
    settings: createGlobalSettingsFixture({ terminalWindowsShell: 'git-bash' })
  })
  const pending = refreshLocalRuntimeCapabilities()
  const command = pullMergeCommand({ remoteName: 'origin', branchName: "fix/it's&ready" })
  const view = renderHook(() => useTerminalCommand(command, 'wt'))
  try {
    expect(view.result.current).toBe(
      `git pull --no-rebase --no-ff --end-of-options origin 'fix/it'"'"'s&ready'`
    )
    await act(async () => {
      probe.resolve({ gitBashAvailable: false })
      await pending
    })
    expect(view.result.current).toBe(
      "git pull --no-rebase --no-ff --end-of-options origin 'fix/it''s&ready'"
    )
  } finally {
    view.unmount()
    useAppStore.setState({ settings })
    setLocalRuntimeCapabilitiesForTests(null)
    vi.unstubAllGlobals()
  }
})
