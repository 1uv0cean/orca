// Confirmation readback and startup unlink reconciliation for BotItemSlackDrain.
import type { ConnectorItemAskSyncRequest } from '../../shared/connector-item-ask-contract'
import { botItemLinkMatchesOrigin } from './bot-item-answer-format'
import {
  cycleKey,
  noteOnce,
  setBounded,
  type DrainPassCtx,
  type DrainRuntime
} from './bot-item-slack-drain-step'
import type { BotItemSlackIntentRecord } from './bot-item-slack-origin'

const CONFIRM_MS = [2_000, 5_000, 10_000] as const

const bumpConfirmGen = (rt: DrainRuntime, cKey: string): number => {
  const next = (rt.confirmGen.get(cKey) ?? 0) + 1
  setBounded(rt.confirmGen, cKey, next)
  return next
}

export const cancelConfirm = (rt: DrainRuntime, cKey: string): void => {
  bumpConfirmGen(rt, cKey)
  rt.confirmTimers.get(cKey)?.cancel()
  rt.confirmTimers.delete(cKey)
}

export function scheduleConfirm(
  ctx: DrainPassCtx,
  i: BotItemSlackIntentRecord,
  num: number,
  req: ConnectorItemAskSyncRequest,
  attempt: number
): void {
  const { rt, accountId, epoch } = ctx
  const delays = rt.deps.confirmDelaysMs ?? CONFIRM_MS
  const cKey = cycleKey(i.itemUid, i.cycle)
  const gen = bumpConfirmGen(rt, cKey)
  rt.confirmTimers.get(cKey)?.cancel()
  rt.confirmTimers.delete(cKey)
  if (attempt >= delays.length || rt.stale(epoch, rt.signal())) {
    return
  }
  const obsolete = (sig: AbortSignal) =>
    rt.stale(epoch, sig) || rt.confirmGen.get(cKey) !== gen || rt.deps.accountId() !== accountId
  const run = async () => {
    const sig = rt.signal()
    if (obsolete(sig)) {
      return
    }
    const store = await rt.deps.existingStore()
    if (!store || obsolete(sig)) {
      return
    }
    const cur = (await store.slackIntentsForItem(i.itemUid)).find((r) => r.cycle === i.cycle)
    if (!cur || cur.state !== 'open' || cur.revision !== i.revision || obsolete(sig)) {
      return
    }
    const res = await rt.deps.sync(req, sig)
    if (obsolete(sig)) {
      return
    }
    if (!res.ok) {
      return res.status !== 401 ? scheduleConfirm(ctx, i, num, req, attempt + 1) : undefined
    }
    const { status, receiptId, error } = res.value
    if (receiptId) {
      setBounded(rt.receipts, cKey, receiptId)
    }
    if (status === 'retired') {
      rt.receipts.delete(cKey)
    } else if (status === 'failed') {
      await noteOnce(rt, i, num, error ?? 'Slack delivery failed')
    } else if (status === 'queued') {
      scheduleConfirm(ctx, i, num, req, attempt + 1)
    }
  }
  const timer = rt.setTimer(() => {
    rt.confirmTimers.delete(cKey)
    void run().catch((e) => !rt.stale(epoch, rt.signal()) && rt.warn(e))
  }, delays[attempt]!)
  rt.confirmTimers.set(cKey, timer)
}

export async function reconcileUnlinkedOpenIntents({
  rt,
  store,
  epoch,
  signal
}: DrainPassCtx): Promise<void> {
  const hostId = await rt.deps.hostId()
  if (!hostId || rt.stale(epoch, signal)) {
    return
  }
  for (let afterUid = '', afterCycle = 0; ;) {
    const page = await store.slackIntentsOpen(200, afterUid, afterCycle)
    if (page.length === 0 || rt.stale(epoch, signal)) {
      return
    }
    for (const i of page) {
      if (rt.stale(epoch, signal)) {
        return
      }
      if (i.hostId !== hostId) {
        continue
      }
      if (!rt.deps.bot(i.botId)) {
        await store.retireSlackIntents({ uid: i.itemUid, cycle: i.cycle }, 'canceled', rt.now())
        continue
      }
      const link = await rt.deps.linkOfChat(i.botId, i.rootChatId)
      if (
        link !== 'unavailable' &&
        !rt.stale(epoch, signal) &&
        !botItemLinkMatchesOrigin(link, i)
      ) {
        await store.retireSlackIntents({ uid: i.itemUid, cycle: i.cycle }, 'moved_on', rt.now())
      }
    }
    if (page.length < 200) {
      return
    }
    ;({ itemUid: afterUid, cycle: afterCycle } = page.at(-1)!)
  }
}
