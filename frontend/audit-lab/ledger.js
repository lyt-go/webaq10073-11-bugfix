import { classifyResources, policyFor, sumTransferred } from './attribution.js'

const KEY = 'bundle-audit-desk:browser-evidence-v1'

// 复核状态：
//   pending    —— 待签，可按同一次实采更正金额
//   returned   —— 退回重审（例如图谱复核里混进了路线请求），不能直接签发
//   superseded —— 已被更正复核取代，旧金额不能再签
//   signed     —— 已据此签发审计报告
// 退回重审的复核不能直接签发，须按同一次实采重新领取。
const SIGN_STATES = new Set(['pending'])
const OPEN_STATES = new Set(['pending', 'returned'])

export function readLedger() {
  const stored = localStorage.getItem(KEY)
  const state = stored ? JSON.parse(stored) : { evidence: [], reviews: [], reports: [] }
  return {
    evidence: state.evidence ?? [],
    // 兼容早期记录：没有状态字段的复核按待签处理。
    reviews: (state.reviews ?? []).map((review) => ({
      ...review,
      status: review.status ?? 'pending',
      version: review.version ?? 1,
      rootReviewId: review.rootReviewId ?? review.id,
    })),
    reports: state.reports ?? [],
  }
}

function writeLedger(state) {
  localStorage.setItem(KEY, JSON.stringify(state))
  return state
}

function append(kind, row) {
  const state = readLedger()
  state[kind].push(row)
  writeLedger(state)
  return row
}

function replaceReview(state, review) {
  state.reviews = state.reviews.map((item) => (item.id === review.id ? review : item))
}

function signedReviewIds(state) {
  return new Set(state.reports.map((report) => report.reviewId))
}

function requireLimit(limit) {
  if (!Number.isSafeInteger(limit) || limit < 0) throw new Error('请输入非负整数字节上限')
}

export function saveEvidence(record) {
  return append('evidence', { id: crypto.randomUUID(), createdAt: new Date().toISOString(), ...record })
}

/**
 * 归属核对：只计入本入口这次实际办理引发、且经归属字典允许的资源。
 * 不沿用采集时的总量；同窗口混入的其他入口或路线图册传输都在这里剔除。
 */
export function attributeEvidence(evidence) {
  const policy = policyFor(evidence.target)
  const resources = classifyResources(evidence.resources ?? [], policy)
  const counted = resources.filter((resource) => resource.counted)
  return {
    policy,
    resources,
    counted,
    excluded: resources.filter((resource) => !resource.counted),
    transferred: sumTransferred(counted),
  }
}

function attributionSummary(attribution) {
  return {
    transferred: attribution.transferred,
    counted: attribution.counted.map((resource) => ({
      path: resource.path,
      transferred: resource.transferred,
      reason: resource.reason,
    })),
    excluded: attribution.excluded.map((resource) => ({
      path: resource.path,
      transferred: resource.transferred,
      reason: resource.reason,
    })),
    policySource: attribution.policy.source,
    allowed: attribution.policy.allowed,
  }
}

function newReview(evidence, limit, { version = 1, rootReviewId = null, replacesReviewId = null, correctionOf = null } = {}) {
  requireLimit(limit)
  const attribution = attributeEvidence(evidence)
  return {
    id: crypto.randomUUID(),
    evidenceId: evidence.id,
    registration: evidence.registration,
    target: evidence.target,
    detail: Boolean(evidence.detail),
    limit,
    transferred: attribution.transferred,
    approved: attribution.transferred <= limit,
    status: 'pending',
    version,
    rootReviewId,
    replacesReviewId,
    correctionOf,
    attribution: attributionSummary(attribution),
    correctedAt: null,
    endedAt: null,
    returnedAt: null,
    supersededById: null,
  }
}

function lineageOf(state, review) {
  const rootId = review.rootReviewId ?? review.id
  return state.reviews
    .filter((item) => (item.rootReviewId ?? item.id) === rootId)
    .sort((a, b) => (a.version ?? 1) - (b.version ?? 1))
}

function latestOf(state, review) {
  return lineageOf(state, review).reduce(
    (latest, item) => ((item.version ?? 1) > (latest.version ?? 1) ? item : latest),
    review,
  )
}

/** 当前可签：仍待签、未被取代、未结束，且整条复核线都还没签发过。 */
export function isSignable(state, review) {
  if (!review || !SIGN_STATES.has(review.status)) return false
  // 同一脉只签发一次：原凭据换成新版本后，旧报告仍然有效，但不能再签第二份。
  return !lineageOf(state, review).some((item) => signedReviewIds(state).has(item.id))
}

/** 从原凭据（或任一版本）出发，落在这条复核线里当前可签的那一份。 */
export function currentReviewFor(state, reviewId) {
  const review = state.reviews.find((item) => item.id === reviewId)
  if (!review) return null
  const lineage = lineageOf(state, review)
  const signed = lineage.find((item) => signedReviewIds(state).has(item.id))
  if (signed) return null
  return lineage.find((item) => isSignable(state, item)) ?? null
}

export function reviewBudget(evidenceId, limit) {
  const state = readLedger()
  const evidence = state.evidence.find((record) => record.id === evidenceId)
  if (!evidence) throw new Error('请先选择一条浏览器采集记录')
  const review = newReview(evidence, limit)
  review.rootReviewId = review.id
  state.reviews.push(review)
  writeLedger(state)
  return review
}

/** 仍待签的原复核可以直接更正金额；更正后的金额才能被签发。 */
export function amendReview(reviewId, limit) {
  const state = readLedger()
  const review = state.reviews.find((item) => item.id === reviewId)
  if (!review) throw new Error('没有找到这份预算复核')
  if (!SIGN_STATES.has(review.status)) throw new Error('只有仍待签的复核可以更正')
  if (!isSignable(state, review)) throw new Error('该复核已经签发，不能更正')
  const evidence = state.evidence.find((record) => record.id === review.evidenceId)
  if (!evidence) throw new Error('该复核的浏览器采集记录已不可用')
  requireLimit(limit)
  const attribution = attributeEvidence(evidence)
  const updated = {
    ...review,
    limit,
    transferred: attribution.transferred,
    approved: attribution.transferred <= limit,
    attribution: attributionSummary(attribution),
    correctedAt: new Date().toISOString(),
    amended: (review.amended ?? 0) + 1,
  }
  replaceReview(state, updated)
  writeLedger(state)
  return updated
}

/**
 * 结束原复核后，以同一次实采另领一份更正复核。
 * 原凭据转成 superseded，接班人从它出发只能落到新版本，旧金额不能再签。
 */
export function reopenReview(reviewId, limit) {
  const state = readLedger()
  const original = state.reviews.find((item) => item.id === reviewId)
  if (!original) throw new Error('没有找到这份预算复核')
  if (lineageOf(state, original).some((item) => signedReviewIds(state).has(item.id))) {
    throw new Error('该复核已经签发，不能另领更正')
  }
  const evidence = state.evidence.find((record) => record.id === original.evidenceId)
  if (!evidence) throw new Error('该复核的浏览器采集记录已不可用')
  const latest = latestOf(state, original)
  const review = newReview(evidence, limit, {
    version: (latest.version ?? 1) + 1,
    rootReviewId: original.rootReviewId ?? original.id,
    replacesReviewId: latest.id,
    correctionOf: original.id,
  })
  for (const item of lineageOf(state, original)) {
    if (OPEN_STATES.has(item.status)) {
      item.status = 'superseded'
      item.endedAt = new Date().toISOString()
      item.supersededById = review.id
    }
  }
  state.reviews.push(review)
  writeLedger(state)
  return review
}

/**
 * 退回重审：例如图谱复核里混进了同窗口的路线请求。
 * 只让这条复核脉重新核对归属，别的入口（例如资源目录）的复核不受影响。
 */
export function returnForReview(reviewId) {
  const state = readLedger()
  const review = state.reviews.find((item) => item.id === reviewId)
  if (!review) throw new Error('没有找到这份预算复核')
  if (!isSignable(state, review)) throw new Error('只有仍待签的复核可以退回重审')
  const evidence = state.evidence.find((record) => record.id === review.evidenceId)
  if (!evidence) throw new Error('该复核的浏览器采集记录已不可用')
  const attribution = attributeEvidence(evidence)
  const updated = {
    ...review,
    status: 'returned',
    transferred: attribution.transferred,
    approved: attribution.transferred <= review.limit,
    attribution: attributionSummary(attribution),
    returnedAt: new Date().toISOString(),
  }
  replaceReview(state, updated)
  writeLedger(state)
  return updated
}

/** 退回重审后，按更正后的归属重新领取一份待签复核（仍是同一次实采）。 */
export function rereviewBudget(reviewId, limit) {
  const state = readLedger()
  const review = state.reviews.find((item) => item.id === reviewId)
  if (!review) throw new Error('没有找到这份预算复核')
  if (review.status !== 'returned') throw new Error('只有已退回重审的复核可以重新领取')
  const evidence = state.evidence.find((record) => record.id === review.evidenceId)
  if (!evidence) throw new Error('该复核的浏览器采集记录已不可用')
  const latest = latestOf(state, review)
  const next = newReview(evidence, limit, {
    version: (latest.version ?? 1) + 1,
    rootReviewId: review.rootReviewId ?? review.id,
    replacesReviewId: review.id,
    correctionOf: review.id,
  })
  review.status = 'superseded'
  review.endedAt = new Date().toISOString()
  review.supersededById = next.id
  state.reviews.push(next)
  writeLedger(state)
  return next
}

export function publishReport(reviewId) {
  const state = readLedger()
  const requested = state.reviews.find((record) => record.id === reviewId)
  if (!requested) throw new Error('没有找到这份预算复核')
  // 从经办人手上的凭据落到这条复核线当前可签的版本，被换掉的金额不能借旧凭据再签一份。
  const review = currentReviewFor(state, reviewId)
  if (!review) {
    if (findReport(reviewId)) throw new Error('该复核已经签发，不能重复签发')
    throw new Error('该复核已更正、退回或结束，请使用当前待签版本')
  }
  if (!review.approved) throw new Error('只能使用已通过的预算复核签发')
  const evidence = state.evidence.find((record) => record.id === review.evidenceId)
  if (!evidence) throw new Error('该复核的浏览器采集记录已不可用')
  const report = {
    id: crypto.randomUUID(),
    reviewId: review.id,
    evidenceId: evidence.id,
    registration: evidence.registration,
    target: evidence.target,
    transferred: review.transferred,
    limit: review.limit,
    buildEntry: evidence.buildEntry,
  }
  review.status = 'signed'
  state.reports.push(report)
  writeLedger(state)
  return report
}

/** 已签发的凭据在其他入口办理完成后仍能查回。 */
export function findReport(rawReviewId) {
  const state = readLedger()
  const review = state.reviews.find((item) => item.id === rawReviewId)
  if (!review) return null
  const ids = new Set([review.id, ...lineageOf(state, review).map((item) => item.id)])
  return state.reports.find((report) => ids.has(report.reviewId)) ?? null
}
