// Where a bot's running turn's work started, read as cheaply as an optional answer allows.
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { BotRequestAsker } from '../../../../../../shared/bots/bot-acts-for'
import { readBotActingTurnWithin, type BotWakingPlace } from '../../../../../bots/bot-request-asker'
import { requestAskersOf } from '../../../../../bots/bot-request-askers-of'
import { requireStructuredHost } from '../../../../../bots/bot-chat-session'
import {
  isSuppressedSlackAskTurn,
  verifyDirectSlackOrigin,
  type BotItemSlackOrigin
} from '../../../../../bots/bot-item-slack-intents'
import {
  isRootTurnRecord,
  isRootUserMessage,
  turnMessages
} from '../../../../../bots/bot-turn-messages'
import { chatPaneKey } from '../../../../../external-conversations/external-conversation-chat'
import { getProfileUserDataPath } from '../../../../../orca-profiles/profile-storage-paths'
import {
  knownHostInstallationId,
  loadOrCreateHostInstallationId
} from '../../../../hosts/platform-probe/host-descriptor'
import { botRequestActsFor } from './bot-request-record'
import { workspaceOf } from '../../../../../bots/bot-stamped-askers'

async function readNewestTurn(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  sessionId: string,
  chatId: string | null
) {
  const seam = runtime.getExternalConversationSeam()
  const link = seam?.linkForSession(sessionId) ?? null
  const key = seam?.replyTarget(chatPaneKey(sessionId))?.key ?? link
  const recorded = chatId ? db.getBotConversationActsFor(chatId)?.actsFor : undefined
  const reads = await (await requireStructuredHost(runtime)).journalReads(sessionId)
  const { snapshot } = await reads.operationWindow({
    latestTurns: 1,
    turnShape: true,
    anchorsOnly: true,
    indexedOnly: true
  })
  const isBotRequest = (id: string) => db.getBotRequest(id) !== undefined
  const turn = readBotActingTurnWithin(
    snapshot.items,
    {
      isBotRequest,
      botRequestActsFor: (id) => botRequestActsFor(db, id),
      conversationActsFor: recorded ?? [],
      automationPlace: () => null,
      conversationWorkspaceId: key ? workspaceOf(key.externalId) : null
    },
    snapshot.submissions,
    null
  )!
  const lastTurn = snapshot.items.findLast(isRootTurnRecord)
  const lastMsg = lastTurn ? null : snapshot.items.findLast(isRootUserMessage)
  const newestWindow = lastTurn
    ? (turnMessages(snapshot.items, snapshot.submissions, [lastTurn])[0] ?? [])
    : lastMsg
      ? [lastMsg]
      : []
  return { link, recorded, turn, newestWindow, isBotRequest }
}

/** The thread, issue or pull request the running turn's work started in; null when none. */
export async function readBotTurnOrigin(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  sessionId: string
): Promise<BotWakingPlace | null> {
  return (await readBotTurnStart(runtime, db, sessionId, null)).place
}

/** `readBotTurnOrigin`, plus firm `actsFor` and (when `botId` is passed) verified direct human Slack provenance. */
export async function readBotTurnStart(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  sessionId: string,
  chatId: string | null,
  botId?: string
): Promise<{
  place: BotWakingPlace | null
  actsFor: BotRequestAsker[] | null
  slackOrigin: BotItemSlackOrigin | null
}> {
  const { link, recorded, turn, newestWindow } = await readNewestTurn(
    runtime,
    db,
    sessionId,
    chatId
  )
  const firm =
    chatId !== null &&
    turn.rootItemId !== null &&
    turn.readBack !== true &&
    (recorded !== undefined || turn.automationRun === true)
  let slackOrigin: BotItemSlackOrigin | null = null
  if (botId && chatId !== null && link?.source === 'slack') {
    const accountId = runtime.getConnectorCloud?.()?.signedInAccount() ?? null
    const hostId = accountId
      ? await (async () => {
          try {
            const dir = getProfileUserDataPath()
            return knownHostInstallationId(dir) ?? (await loadOrCreateHostInstallationId(dir))
          } catch {
            return null
          }
        })()
      : null
    slackOrigin = verifyDirectSlackOrigin({
      accountId,
      hostId,
      botId,
      rootChatId: chatId,
      link,
      turn,
      newestWindow
    })
  }
  return {
    place: turn.originPlace ?? null,
    actsFor: firm ? requestAskersOf(turn) : null,
    slackOrigin
  }
}

/** True when a `bots.items.set` ask on a Slack-origin item must be suppressed. */
export async function shouldSuppressSlackOriginAsk(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  sessionId: string,
  chatId: string,
  origin: BotItemSlackOrigin
): Promise<boolean> {
  try {
    const { turn, newestWindow, isBotRequest } = await readNewestTurn(
      runtime,
      db,
      sessionId,
      chatId
    )
    return isSuppressedSlackAskTurn({ origin, turn, newestWindow, isBotRequest })
  } catch {
    return true
  }
}
