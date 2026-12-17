// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { SettingsUpdate } from '../../../../../shared/rpc-contract/client-ui/client-settings-params'
import {
  projectHostOwnedSettings,
  resolveHostOwnedSetting,
  settingScope
} from '../../../../../shared/settings/host-owned-settings'
import { LOCAL_SETTINGS_HOST_SCOPE } from '../host-scope/settings-host-scope'
import { ExperimentalPane } from './ExperimentalPane'
import { getOptInOnlyExperimentVisibility } from './experimental-search'

const { mockState, useAppStoreMock, rpcCallMock } = vi.hoisted(() => {
  const mockState = {
    settingsSearchQuery: '',
    runtimeEnvironments: [{ id: 'ssh-berlin', name: 'Berlin SSH' }]
  }
  const useAppStoreMock = Object.assign(
    (selector?: (state: typeof mockState) => unknown) =>
      selector ? selector(mockState) : mockState,
    { getState: () => mockState }
  )
  return {
    mockState,
    useAppStoreMock,
    rpcCallMock: vi.fn()
  }
})

vi.mock('../../../store/index', () => ({ useAppStore: useAppStoreMock }))
vi.mock('@/store/index', () => ({ useAppStore: useAppStoreMock }))
vi.mock('@/store', () => ({ useAppStore: useAppStoreMock }))
vi.mock('@/store/retained-views/app-state-view', () => ({
  useAppStateValue: (selector: (state: typeof mockState) => unknown) => selector(mockState)
}))
vi.mock('@/store/slices/runtime-status/views/use-runtime-status-view', () => ({
  useRuntimeHostStatusSelector: () => true
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => rpcCallMock(...args)
}))
vi.mock('../../dashboard/settings/AgentDashboardExperimentalSetting', () => ({
  AgentDashboardExperimentalSetting: () => null
}))
vi.mock('../../app-rail/AppRailExperimentalSetting', () => ({
  AppRailExperimentalSetting: () => null
}))
vi.mock('../../activity/settings/ActivityCenterExperimentalSetting', () => ({
  ActivityCenterExperimentalSetting: () => null
}))
vi.mock('../virtual-machines/recipes/EphemeralVmsExperimentalSetting', () => ({
  EphemeralVmsExperimentalSetting: () => null
}))
vi.mock('./BunAotRuntimeExperimentalSetting', () => ({
  BunAotRuntimeExperimentalSetting: () => null
}))

afterEach(() => {
  cleanup()
  rpcCallMock.mockReset()
})

const baseSettings = () => getDefaultSettings('/tmp/fixture-home')

describe('experimentalSlackQuestionCards host-owned schema and ExperimentalPane row', () => {
  it('declares experimentalSlackQuestionCards as host-owned with false default and strict RPC update shape', () => {
    expect(settingScope('experimentalSlackQuestionCards')).toBe('host')
    expect(resolveHostOwnedSetting({}, 'experimentalSlackQuestionCards')).toBe(false)
    expect(
      resolveHostOwnedSetting(
        { experimentalSlackQuestionCards: true },
        'experimentalSlackQuestionCards'
      )
    ).toBe(true)

    const projectedDefault = projectHostOwnedSettings({})
    expect(projectedDefault.experimentalSlackQuestionCards).toBe(false)
    expect(projectedDefault.hostSettingWrites).toContain('experimentalSlackQuestionCards')

    const projectedOn = projectHostOwnedSettings({ experimentalSlackQuestionCards: true })
    expect(projectedOn.experimentalSlackQuestionCards).toBe(true)

    expect(SettingsUpdate.parse({ experimentalSlackQuestionCards: true })).toEqual({
      experimentalSlackQuestionCards: true
    })
    expect(() => SettingsUpdate.parse({ experimentalSlackQuestionCards: 'yes' })).toThrow()
  })

  it('renders Slack question cards last in ExperimentalPane, defaults off, and toggles local settings', () => {
    const updateSettings = vi.fn()
    const settings = baseSettings()

    const { container, rerender } = render(
      <ExperimentalPane
        settings={settings}
        updateSettings={updateSettings}
        hostScope={LOCAL_SETTINGS_HOST_SCOPE}
        optInOnlyExperimentRows={getOptInOnlyExperimentVisibility(settings)}
      />
    )

    const switches = screen.getAllByRole('switch')
    const slackSwitch = screen.getByRole('switch', { name: 'Slack question cards' })
    expect(switches.at(-1)).toBe(slackSwitch)
    expect(
      screen.getByText('Bots ask in Slack with a card when an item needs your answer.')
    ).toBeDefined()
    expect(slackSwitch.getAttribute('aria-checked')).toBe('false')
    expect(slackSwitch.hasAttribute('disabled')).toBe(false)
    expect(container.querySelector('#experimental-slack-question-cards')).not.toBeNull()

    fireEvent.click(slackSwitch)
    expect(updateSettings).toHaveBeenCalledWith({ experimentalSlackQuestionCards: true })

    rerender(
      <ExperimentalPane
        settings={{ ...settings, experimentalSlackQuestionCards: true }}
        updateSettings={updateSettings}
        hostScope={LOCAL_SETTINGS_HOST_SCOPE}
        optInOnlyExperimentRows={getOptInOnlyExperimentVisibility(settings)}
      />
    )
    expect(
      screen.getByRole('switch', { name: 'Slack question cards' }).getAttribute('aria-checked')
    ).toBe('true')
    fireEvent.click(screen.getByRole('switch', { name: 'Slack question cards' }))
    expect(updateSettings).toHaveBeenLastCalledWith({ experimentalSlackQuestionCards: false })
  })

  it('reads and updates Slack question cards on a remote host while keeping local rows local', async () => {
    rpcCallMock.mockImplementation((_target: unknown, method: string) => {
      if (method === 'settings.get') {
        return Promise.resolve({
          settings: {
            experimentalSlackQuestionCards: true,
            hostSettingWrites: ['experimentalSlackQuestionCards']
          }
        })
      }
      if (method === 'settings.update') {
        return Promise.resolve({
          settings: {
            experimentalSlackQuestionCards: false,
            hostSettingWrites: ['experimentalSlackQuestionCards']
          }
        })
      }
      throw new Error(`Unexpected RPC method: ${method}`)
    })
    const updateLocalSettings = vi.fn()
    const settings = {
      ...baseSettings(),
      experimentalPet: false,
      experimentalSlackQuestionCards: false
    }

    render(
      <ExperimentalPane
        settings={settings}
        updateSettings={updateLocalSettings}
        hostScope={{
          target: { kind: 'environment', environmentId: 'ssh-berlin' },
          available: true
        }}
        optInOnlyExperimentRows={getOptInOnlyExperimentVisibility(settings)}
      />
    )

    const slackSwitch = await waitFor(() => {
      const el = screen.getByRole('switch', { name: 'Slack question cards' })
      expect(el.hasAttribute('disabled')).toBe(false)
      return el
    })
    expect(slackSwitch.getAttribute('aria-checked')).toBe('true')

    fireEvent.click(slackSwitch)
    await waitFor(() => {
      expect(rpcCallMock).toHaveBeenCalledWith(
        { kind: 'environment', environmentId: 'ssh-berlin' },
        'settings.update',
        { experimentalSlackQuestionCards: false },
        expect.objectContaining({ timeoutMs: 15_000 })
      )
    })
    expect(updateLocalSettings).not.toHaveBeenCalled()

    // Existing local-only rows (e.g. Pet) still write local settings identically when a remote host is picked.
    const petSwitch = screen.getByRole('switch', { name: 'Pet' })
    expect(petSwitch.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(petSwitch)
    expect(updateLocalSettings).toHaveBeenCalledWith({ experimentalPet: true })
  })

  it('shows the Update Orca on host state and disables the switch for older remote hosts', async () => {
    rpcCallMock.mockResolvedValue({ settings: {} })
    const settings = baseSettings()

    render(
      <ExperimentalPane
        settings={settings}
        updateSettings={vi.fn()}
        hostScope={{
          target: { kind: 'environment', environmentId: 'ssh-berlin' },
          available: true
        }}
        optInOnlyExperimentRows={getOptInOnlyExperimentVisibility(settings)}
      />
    )

    await waitFor(() => {
      expect(
        screen.getByText('Update Orca on Berlin SSH to change this setting there.')
      ).toBeDefined()
    })
    const slackSwitch = screen.getByRole('switch', { name: 'Slack question cards' })
    expect(slackSwitch.hasAttribute('disabled')).toBe(true)
    expect(slackSwitch.getAttribute('aria-checked')).toBe('false')
  })
})
