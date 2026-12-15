// Single-intent open and terminal sync execution for BotItemSlackDrain.
import type { Bot } from '../../shared/bot-types'
import { formatBotItemNumber } from '../../shared/bots/bot-items'
import type {
  ConnectorItemAskSyncRequest,
  ConnectorItemAskSyncResponse,
  ConnectorItemAskTerminalReason
} from '../../shared/connector-item-ask-contract'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type { ConnectorResult } from '../connector-cloud/connector-cloud-request'
import { sanitizeSlackItemAskPayload } from '../connector-cloud/connector-slack-text'
import { botItemLinkMatchesOrigin } from './bot-item-answer-format'
import { BOT_ITEM_QUESTION_ORIGIN_CARD_ENABLED } from './bot-item-question-origin-card'
import { cancelConfirm, scheduleConfirm } from './bot-item-slack-drain-confirm'
import type { BotItemSlackIntentRecord } from './bot-item-slack-origin'
import type { BotItemsRemote } from './bot-items-ops'

const RETRY_MS = [1_000, 2_000, 4_000, 8_000, 15_000, 30_000] as const
const PERMANENT_HTTP = new Set([400, 403, 404, 413, 422])
const MAX_STATE_KEYS = 500
export type TimerHandle = { cancel: () => void }
export type RetryState = { attempts: number; nextAt: number; exhausted: boolean }
export type SlackDrainUnlinkedBinding = { source: string; externalId: string; botId?: string }
export type SlackDrainLinkLookup =
  | Pick<ExternalConversationLink, 'source' | 'externalId' | 'bot' | 'muted'>
  | null
  | 'unavailable'
export type BotItemSlackDrainDeps = {
  enabled?: () => boolean
  existingStore: () => Promise<BotItemsRemote | null>
  accountId: () => string | null
  hostId: () => Promise<string | null> | string | null
  cloudFeatures: () => ReadonlySet<string> | null
  bot: (
    id: string
  ) => (Pick<Bot, 'id' | 'paused'> & { notifications?: { needsPermission: boolean } }) | undefined
  linkOfChat: (botId: string, rootChatId: string) => Promise<SlackDrainLinkLookup>
  sync: (
    req: ConnectorItemAskSyncRequest,
    signal: AbortSignal
  ) => Promise<ConnectorResult<ConnectorItemAskSyncResponse>>
  note: (botId: string, rootChatId: string, noteId: string, text: string) => Promise<unknown>
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => TimerHandle
  maxConcurrency?: number
  retryDelaysMs?: readonly number[]
  confirmDelaysMs?: readonly number[]
  warn?: (error: unknown) => void
}
export type DrainRuntime = {
  deps: BotItemSlackDrainDeps
  now: () => number
  setTimer: (fn: () => void, ms: number) => TimerHandle
  warn: (error: unknown) => void
  stale: (epoch: number, signal: AbortSignal) => boolean
  signal: () => AbortSignal
  requestRerun: () => void
  retries: Map<string, RetryState>
  receipts: Map<string, string>
  noted: Set<string>
  confirmTimers: Map<string, TimerHandle>
  confirmGen: Map<string, number>
}
export type DrainPassCtx = {
  rt: DrainRuntime
  store: BotItemsRemote
  accountId: string
  epoch: number
  signal: AbortSignal
}
type Intent = BotItemSlackIntentRecord

export const cycleKey = (uid: string, cycle: number) => `${uid}:${cycle}`
export const revKey = (uid: string, cycle: number, rev: number) => `${uid}:${cycle}:${rev}`
export function setBounded<V>(map: Map<string, V>, key: string, value: V): void {
  map.delete(key)
  map.set(key, value)
  if (map.size > MAX_STATE_KEYS) {
    map.delete(map.keys().next().value!)
  }
}
const baseReq = (i: Intent) => ({
  v: 1 as const,
  botId: i.botId,
  itemUid: i.itemUid,
  cycle: i.cycle,
  revision: i.revision,
  conversation: { source: 'slack' as const, externalId: i.externalId }
})
const recordRetry = (rt: DrainRuntime, rKey: string, after: number | null, exhaust = false) => {
  const d = rt.deps.retryDelaysMs ?? RETRY_MS
  const n = exhaust ? d.length + 1 : (rt.retries.get(rKey)?.attempts ?? 0) + 1
  const done = n > d.length
  const nextAt = done ? Infinity : rt.now() + Math.max(d[n - 1]!, after ?? 0)
  setBounded(rt.retries, rKey, { attempts: done ? d.length : n, nextAt, exhausted: done })
  return done
}
export async function noteOnce(rt: DrainRuntime, i: Intent, num: number, reason: string) {
  const key = revKey(i.itemUid, i.cycle, i.revision)
  if (!rt.noted.has(key)) {
    rt.noted.add(key)
    if (rt.noted.size > MAX_STATE_KEYS) {
      rt.noted.delete(rt.noted.values().next().value!)
    }
    const msg = `Item ${formatBotItemNumber(num)}'s question wasn't posted in the Slack thread: ${reason}.`
    await rt.deps.note(i.botId, i.rootChatId, `item-slack-drain:${key}`, msg).catch(rt.warn)
  }
}
const retire = async (c: DrainPassCtx, i: Intent, r: ConnectorItemAskTerminalReason) => (
  c.rt.retries.delete(revKey(i.itemUid, i.cycle, i.revision)),
  await c.store.retireSlackIntents({ uid: i.itemUid, cycle: i.cycle }, r, c.rt.now()),
  c.rt.requestRerun(),
  false
)

async function sendAndSettle(
  ctx: DrainPassCtx,
  i: Intent,
  req: ConnectorItemAskSyncRequest,
  num?: number
) {
  const { rt, store, accountId, epoch, signal } = ctx
  const [cKey, rKey] = [cycleKey(i.itemUid, i.cycle), revKey(i.itemUid, i.cycle, i.revision)]
  if (rt.stale(epoch, signal) || rt.deps.accountId() !== accountId) {
    return false
  }
  const res = await rt.deps.sync(req, signal)
  if (rt.stale(epoch, signal)) {
    return false
  }
  if (!res.ok) {
    if (res.status === 401) {
      rt.retries.delete(rKey)
      return false
    }
    const perm = res.status !== null && PERMANENT_HTTP.has(res.status)
    if (recordRetry(rt, rKey, res.retryAfterMs, perm) && num !== undefined) {
      await noteOnce(
        rt,
        i,
        num,
        perm ? (res.error ?? 'Slack refused it') : "Orca Cloud couldn't post it"
      )
    }
    return false
  }
  const { status, receiptId, error } = res.value
  const openOk = req.state === 'open' && (status === 'posted' || status === 'queued')
  if (status !== 'retired' && status !== 'stale' && !openOk) {
    if (recordRetry(rt, rKey, null) && num !== undefined) {
      await noteOnce(rt, i, num, error ?? "Orca Cloud couldn't post it")
    }
    return false
  }
  const acked = await store.ackSlackIntent(i.itemUid, i.cycle, i.revision)
  rt.retries.delete(rKey)
  if (!acked) {
    rt.requestRerun()
    return false
  }
  if (!openOk) {
    return (rt.receipts.delete(cKey), cancelConfirm(rt, cKey), true)
  }
  if (receiptId) {
    setBounded(rt.receipts, cKey, receiptId)
  }
  return (
    status === 'queued' ? scheduleConfirm(ctx, i, num!, req, 0) : cancelConfirm(rt, cKey), true
  )
}

/** Sends terminal retirement using ONLY original cycle and bound externalId (never new title/content). */
export const executeTerminalIntent = (ctx: DrainPassCtx, i: Intent): Promise<boolean> => {
  const cKey = cycleKey(i.itemUid, i.cycle)
  cancelConfirm(ctx.rt, cKey)
  ctx.rt.receipts.delete(cKey)
  return sendAndSettle(ctx, i, {
    ...baseReq(i),
    state: 'terminal',
    reason: i.terminalReason ?? 'moved_on'
  })
}

export async function executeOpenIntent(ctx: DrainPassCtx, i: Intent): Promise<boolean> {
  const { rt, store, epoch, signal } = ctx
  const rKey = revKey(i.itemUid, i.cycle, i.revision)
  if (!(rt.deps.enabled ? rt.deps.enabled() : BOT_ITEM_QUESTION_ORIGIN_CARD_ENABLED)) {
    rt.retries.delete(rKey)
    return false
  }
  // Check synchronous bot authority before paying DB worker RPCs or link lookups.
  const bot = rt.deps.bot(i.botId)
  if (!bot) {
    return await retire(ctx, i, 'canceled')
  }
  if (bot.paused || bot.notifications?.needsPermission === false) {
    return i.ackedRevision > 0 ? await retire(ctx, i, 'moved_on') : (rt.retries.delete(rKey), false)
  }
  const [item, link, [ev]] = await Promise.all([
    store.get(i.itemUid),
    rt.deps.linkOfChat(i.botId, i.rootChatId),
    store.events(i.itemUid, i.desiredEvent - 1, 1)
  ])
  if (rt.stale(epoch, signal)) {
    return false
  }
  if (!item) {
    return await retire(ctx, i, 'canceled')
  }
  if (link === 'unavailable') {
    rt.retries.delete(rKey)
    return false
  }
  const badItem =
    item.status !== 'needs_you' ||
    item.ownerBotId !== i.botId ||
    item.chatId !== i.rootChatId ||
    item.assigneeKind !== null
  const badEv =
    !ev ||
    ev.id !== i.desiredEvent ||
    ev.kind !== 'commented' ||
    ev.actor.kind !== 'bot' ||
    ev.actor.botId !== i.botId ||
    ev.actor.chatId !== i.rootChatId ||
    ev.data.suppressSlackOriginCard === true
  if (badItem || !botItemLinkMatchesOrigin(link, i) || badEv) {
    return await retire(
      ctx,
      i,
      badItem && (item.status === 'done' || item.status === 'canceled') ? item.status : 'moved_on'
    )
  }
  const clean = sanitizeSlackItemAskPayload({ title: item.title, questionData: ev.data })
  if (!clean.ok) {
    const col =
      clean.reason === 'indistinguishable_options' || clean.reason === 'indistinguishable_prompts'
    if (col) {
      await noteOnce(
        rt,
        i,
        item.number,
        'redacting local paths made choices indistinguishable — answer it in Orca'
      )
    }
    if (i.ackedRevision > 0) {
      return await retire(ctx, i, col ? 'continue_in_orca' : 'moved_on')
    }
    return (
      await store.ackSlackIntent(i.itemUid, i.cycle, i.revision), rt.retries.delete(rKey), false
    )
  }
  return await sendAndSettle(
    ctx,
    i,
    {
      ...baseReq(i),
      state: 'open',
      askEventId: i.desiredEvent,
      itemNumber: item.number,
      title: clean.title,
      content: clean.content
    },
    item.number
  )
}
