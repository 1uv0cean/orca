import { quotePosixShellUnlessPlainNoAt } from '../../shell/launch/shell-argument-quoting'
import type { GitUpstreamStatus } from '../status/git-status-types'

export type GitUpstreamDivergedProbeMode = 'exact' | 'fast'

export type DivergedUpstreamProbe = {
  behindCommitsArePatchEquivalent?: boolean
  hasPatchIdCollision?: boolean
  // Tip OIDs so rebase markers and fast polls notice any ref movement on either side.
  headOid?: string
  upstreamOid?: string
}

/** Keep an earlier exact-diff verdict across fast polls while both tips and counts still match. */
export function preserveVerifiedDivergenceFields(
  prev: GitUpstreamStatus | undefined,
  next: GitUpstreamStatus
): GitUpstreamStatus {
  if (
    next.behindCommitsArePatchEquivalent !== undefined ||
    !prev ||
    prev.behindCommitsArePatchEquivalent === undefined ||
    !next.hasUpstream ||
    !prev.hasUpstream ||
    next.ahead <= 0 ||
    next.behind <= 0 ||
    prev.upstreamName !== next.upstreamName ||
    prev.ahead !== next.ahead ||
    prev.behind !== next.behind ||
    !next.headOid ||
    !next.upstreamOid ||
    prev.headOid !== next.headOid ||
    prev.upstreamOid !== next.upstreamOid
  ) {
    return next
  }
  return {
    ...next,
    behindCommitsArePatchEquivalent: prev.behindCommitsArePatchEquivalent,
    ...(prev.pullTarget ? { pullTarget: prev.pullTarget } : {}),
    ...(prev.hasPatchIdCollision ? { hasPatchIdCollision: true } : {}),
    ...(prev.pushesToUpstream ? { pushesToUpstream: true } : {})
  }
}

export function shouldForcePushWithLeaseForUpstream(
  status: GitUpstreamStatus | undefined
): boolean {
  return (
    status?.hasUpstream === true &&
    status.ahead > 0 &&
    status.behind > 0 &&
    status.behindCommitsArePatchEquivalent === true
  )
}

export function hasUpstreamPatchIdCollision(status: GitUpstreamStatus | undefined): boolean {
  return (
    status?.hasUpstream === true &&
    status.ahead > 0 &&
    status.behind > 0 &&
    status.hasPatchIdCollision === true &&
    status.behindCommitsArePatchEquivalent !== true
  )
}

// Create PR auto-prepare can fast-forward only behind-only branches with no local unique commits; share eligibility with intent resolution.
export function isBehindOnlyUpstream(status: GitUpstreamStatus | undefined): boolean {
  return status?.hasUpstream === true && status.ahead === 0 && status.behind > 0
}

export function syncComparisonInconclusive(status: GitUpstreamStatus): boolean {
  return (
    status.ahead > 0 &&
    status.behind > 0 &&
    (!status.headOid || !status.upstreamOid || status.behindCommitsArePatchEquivalent === undefined)
  )
}

export const MERGE_COMMAND = 'git pull --no-rebase --no-ff'

export function pullMergeCommand(target?: GitUpstreamStatus['pullTarget']): string {
  if (!target) {
    return MERGE_COMMAND
  }
  const args = [target.remoteName, target.branchName].map(quotePosixShellUnlessPlainNoAt)
  return `${MERGE_COMMAND} --end-of-options ${args.join(' ')}`
}
