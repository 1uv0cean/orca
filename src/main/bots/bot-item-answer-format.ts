// Canonical Slack answer formatting and transactional target guard for item_answer admission.
import {
  botItemPicksText,
  botItemQuestionShape,
  botItemQuickReplyText
} from '../../shared/bots/bot-item-ask'
import { botItemAnswersText } from '../../shared/bots/bot-item-answer-lines'
import { BOT_ITEM_LIMITS, isOpenBotItemStatus } from '../../shared/bots/bot-items'
import type { ConnectorItemAnswerPayload } from '../../shared/connector-item-ask-contract'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type SyncDatabase from '../sqlite/sync-database'
import { BotItemError } from './bot-item-error'
import { hasItemSlackIntentsTable, readItemSlackOrigin } from './bot-item-slack-intents'
import type { BotItemSlackOrigin } from './bot-item-slack-origin'
import { integer, text } from './bot-items-rows'
import type { BotItemEventRecord, BotItemRecord } from './bot-items-schema'

/** Transactional guard for Slack card answers: enforces exact active cycle, origin, and question. */
export type BotItemSlackAnswerGuard = {
  accountId: string
  hostId: string
  botId: string
  rootChatId: string
  externalId: string
  cycle: number
  askEventId: number
}

export function botItemOriginMatches(
  origin: BotItemSlackOrigin | null,
  expected: Omit<BotItemSlackOrigin, 'source'>
): origin is BotItemSlackOrigin {
  return Boolean(
    origin &&
    origin.source === 'slack' &&
    origin.accountId === expected.accountId &&
    origin.hostId === expected.hostId &&
    origin.botId === expected.botId &&
    origin.rootChatId === expected.rootChatId &&
    origin.externalId === expected.externalId
  )
}

export function botItemLinkMatchesOrigin(
  link: Pick<ExternalConversationLink, 'source' | 'externalId' | 'bot' | 'muted'> | null,
  origin: BotItemSlackOrigin
): boolean {
  return Boolean(
    link &&
    !link.muted &&
    link.source === origin.source &&
    link.externalId === origin.externalId &&
    link.bot?.kind === 'bot' &&
    link.bot.botId === origin.botId
  )
}

/** Validates either a strict Slack card answer or a general owner quick-reply target inside the tx. */
export function assertBotItemOwnerQuestionTarget(
  db: SyncDatabase,
  item: BotItemRecord,
  question: BotItemEventRecord | null,
  waitingAsk: number | null,
  botQuestion: (eventId: number) => BotItemEventRecord | null,
  questionEventId: number | undefined,
  slackAnswer: BotItemSlackAnswerGuard | undefined
): void {
  if (slackAnswer) {
    if (questionEventId !== undefined && questionEventId !== slackAnswer.askEventId) {
      throw new BotItemError('item_changed', 'This question is no longer active.')
    }
    assertBotItemSlackAnswerTarget(db, item, question, waitingAsk, botQuestion, slackAnswer)
    return
  }
  if (questionEventId === undefined) {
    return
  }
  if (!isOpenBotItemStatus(item.status)) {
    throw new BotItemError('item_closed', `Item ${item.number} is closed.`)
  }
  if (question === null && waitingAsk === null) {
    throw new BotItemError(
      'item_changed',
      `Item ${item.number} is no longer waiting on that question.`
    )
  }
  if (question?.id !== questionEventId && waitingAsk !== questionEventId) {
    throw new BotItemError(
      'item_changed',
      `Item ${item.number} has a new question. Read it, then reply.`
    )
  }
}

/** Enforces exact active Slack cycle, status, bot, root, origin, and question inside the write tx. */
export function assertBotItemSlackAnswerTarget(
  db: SyncDatabase,
  item: BotItemRecord,
  question: BotItemEventRecord | null,
  waitingAsk: number | null,
  botQuestion: (eventId: number) => BotItemEventRecord | null,
  guard: BotItemSlackAnswerGuard
): void {
  if (!isOpenBotItemStatus(item.status)) {
    throw new BotItemError('item_closed', 'This item is closed.')
  }
  if (
    item.status !== 'needs_you' ||
    item.ownerBotId !== guard.botId ||
    item.chatId !== guard.rootChatId ||
    item.assigneeKind !== null
  ) {
    throw new BotItemError('item_changed', 'This question is no longer open.')
  }
  if (!botItemOriginMatches(readItemSlackOrigin(db, item.uid), guard)) {
    throw new BotItemError('item_changed', 'This question origin no longer matches.')
  }
  if (!hasItemSlackIntentsTable(db)) {
    throw new BotItemError('item_changed', 'This question is no longer active.')
  }
  const intent = db
    .prepare(
      `SELECT desired_event, account_id, host_id, bot_id, root_chat_id, source, external_id
         FROM item_slack_intents
        WHERE item_uid = ? AND cycle = ? AND state = 'open'
        LIMIT 1`
    )
    .get(item.uid, guard.cycle)
  if (
    !intent ||
    integer(intent, 'desired_event') !== guard.askEventId ||
    text(intent, 'account_id') !== guard.accountId ||
    text(intent, 'host_id') !== guard.hostId ||
    text(intent, 'bot_id') !== guard.botId ||
    text(intent, 'root_chat_id') !== guard.rootChatId ||
    text(intent, 'source') !== 'slack' ||
    text(intent, 'external_id') !== guard.externalId
  ) {
    throw new BotItemError('item_changed', 'This question is no longer active.')
  }
  const target = botQuestion(guard.askEventId)
  if (
    !target ||
    target.itemUid !== item.uid ||
    target.kind !== 'commented' ||
    target.actor.kind !== 'bot' ||
    target.actor.botId !== guard.botId ||
    target.actor.chatId !== guard.rootChatId ||
    target.data.suppressSlackOriginCard === true
  ) {
    throw new BotItemError('item_changed', 'This question is no longer active.')
  }
  const isStructured = botItemQuestionShape(target.data).decisions.length > 0
  const matchesActive = isStructured
    ? question?.id === guard.askEventId ||
      (question !== null &&
        botItemQuestionShape(question.data).decisions.length === 0 &&
        waitingAsk === guard.askEventId)
    : question?.id === guard.askEventId && waitingAsk === null
  if (!matchesActive) {
    throw new BotItemError('item_changed', 'This question is no longer active.')
  }
}

/** Formats a structured or prose Slack answer from the live canonical question on the host. */
export function formatBotItemAnswerText(
  questionData: Record<string, unknown>,
  payload: ConnectorItemAnswerPayload
): string | null {
  const shape = botItemQuestionShape(questionData)
  if (shape.decisions.length === 0) {
    if (
      payload.mode !== 'prose' ||
      typeof questionData.text !== 'string' ||
      questionData.text.trim().length === 0
    ) {
      return null
    }
    const body = payload.text.trim()
    return body.length > 0 && body.length <= BOT_ITEM_LIMITS.text ? body : null
  }
  if (payload.mode !== 'structured' || payload.answers.length !== shape.decisions.length) {
    return null
  }
  const wordsPerDecision: string[] = []
  for (let i = 0; i < shape.decisions.length; i++) {
    const decision = shape.decisions[i]!
    const entry = payload.answers[i]!
    const indices = entry.optionIndices
    const typed = entry.text?.trim() ?? ''
    if (
      new Set(indices).size !== indices.length ||
      indices.some((idx) => !Number.isSafeInteger(idx) || idx < 0 || idx >= decision.replies.length)
    ) {
      return null
    }
    if (decision.replies.length === 0) {
      if (indices.length !== 0 || !typed) {
        return null
      }
      wordsPerDecision.push(typed)
    } else if (decision.multi) {
      if (indices.length === 0 && !typed) {
        return null
      }
      const checked = new Set(indices.map((idx) => decision.replies[idx]!.label))
      wordsPerDecision.push(botItemPicksText(decision.replies, checked, typed || undefined))
    } else if (indices.length === 1 && !typed) {
      const reply = decision.replies[indices[0]!]!
      wordsPerDecision.push(
        shape.decisions.length === 1 ? botItemQuickReplyText(shape, decision, reply) : reply.label
      )
    } else if (indices.length === 0 && typed) {
      wordsPerDecision.push(typed)
    } else {
      return null
    }
  }
  const formatted =
    shape.decisions.length === 1
      ? wordsPerDecision[0]!
      : botItemAnswersText(shape, wordsPerDecision)
  return formatted.trim().length > 0 && formatted.length <= BOT_ITEM_LIMITS.text ? formatted : null
}
