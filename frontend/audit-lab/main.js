import './style.css'
import {
  amendReview,
  attributeEvidence,
  findReport,
  isSignable,
  publishReport,
  readLedger,
  reopenReview,
  rereviewBudget,
  returnForReview,
  reviewBudget,
  saveEvidence,
} from './ledger.js'
import { captureTarget } from './measurement.js'

const TARGETS = {
  graph: () => import('./targets/graph.js'),
  compat: () => import('./targets/compat.js'),
  catalogue: () => import('./targets/catalogue.js'),
}

const REVIEW_STATUS = {
  pending: '待签',
  returned: '退回重审',
  superseded: '已被更正取代',
  signed: '已签发',
  ended: '已结束',
}

const captureForm = document.querySelector('#capture-form')
const evidenceSelect = document.querySelector('#evidence-select')
const reviewSelect = document.querySelector('#review-select')
const amendSelect = document.querySelector('#amend-select')
const reportList = document.querySelector('#report-list')

// 接班人可以从页面读到的复核线：哪份是原凭据、哪份当前可签。
function publishReviewView(state) {
  window.bundleAuditReviews = state.reviews.map(item => ({
    id: item.id,
    registration: item.registration,
    target: item.target,
    version: item.version ?? 1,
    status: item.status,
    limit: item.limit,
    transferred: item.transferred,
    approved: item.approved,
    rootReviewId: item.rootReviewId ?? item.id,
    replacesReviewId: item.replacesReviewId ?? null,
    supersededById: item.supersededById ?? null,
    signable: isSignable(state, item),
    signedReportId: findReport(item.id)?.id ?? null,
  }))
}

function setStatus(id, message) {
  document.getElementById(id).textContent = message
}

function textItems(element, labels) {
  element.replaceChildren(...labels.map(label => {
    const item = document.createElement('li')
    item.textContent = label
    return item
  }))
}

function reviewLabel(state, review) {
  const status = REVIEW_STATUS[review.status] ?? review.status
  const successor = review.supersededById
    ? state.reviews.find(item => item.id === review.supersededById)
    : null
  const takeover = successor ? ` → 第 ${successor.version} 版接管` : ''
  return `${review.registration} · ${review.target} · ${review.transferred} / ${review.limit} B · ${review.approved ? '通过' : '超限'} · 第 ${review.version ?? 1} 版 · ${status}${takeover}`
}

function reflectEvidence() {
  const state = readLedger()
  const record = state.evidence.find(item => item.id === evidenceSelect.value)
  const result = document.querySelector('#result')
  const body = document.querySelector('#resources')
  body.replaceChildren()
  result.replaceChildren()
  if (!record) return

  // 取证页显示实际总量；下面按入口归属标出哪些资源有权计入。
  const attribution = attributeEvidence(record)
  const title = document.createElement('strong')
  title.textContent = `${record.registration} · ${record.label} · 实际传输 ${record.observed ?? record.transferred} B · 有权计入 ${attribution.transferred} B`
  const facts = document.createElement('ul')
  textItems(facts, [
    ...record.facts,
    `归属依据：${attribution.policy.source === 'manifest' ? '构建清单依赖闭包' : '本入口模块兜底'}`,
    `有权计入 ${attribution.counted.length} 条，无权计入 ${attribution.excluded.length} 条`,
  ])
  result.append(title, facts)

  for (const resource of attribution.resources) {
    const row = body.insertRow()
    const values = [
      resource.path,
      resource.initiator,
      resource.started,
      resource.ended,
      resource.transferred,
      resource.body,
      `${resource.reason}（计入 ${resource.counted ? resource.transferred : 0} B）`,
    ]
    for (const value of values) row.insertCell().textContent = value
  }
}

function reviewOptions(state, reviews) {
  return reviews.map(item => new Option(reviewLabel(state, item), item.id))
}

function loadSelections(evidenceId = evidenceSelect.value, reviewId = reviewSelect.value) {
  const state = readLedger()
  evidenceSelect.replaceChildren(...state.evidence.map(item => new Option(`${item.registration} · ${item.label} · ${item.transferred} B`, item.id)))
  reviewSelect.replaceChildren(...reviewOptions(state, state.reviews.filter(item => isSignable(state, item))))
  amendSelect.replaceChildren(...reviewOptions(state, state.reviews))
  if (state.evidence.some(item => item.id === evidenceId)) evidenceSelect.value = evidenceId
  if (state.reviews.some(item => item.id === reviewId)) {
    reviewSelect.value = reviewId
    amendSelect.value = reviewId
  }
  reflectEvidence()
  textItems(document.querySelector('#reviews'), state.reviews.flatMap(item => {
    const report = findReport(item.id)
    const counts = item.attribution?.counted?.length ?? 0
    const excluded = item.attribution?.excluded?.length ?? 0
    const lines = [
      `${reviewLabel(state, item)} · 计入 ${counts} 条、剔除 ${excluded} 条${report ? ` · 签发编号 ${report.id}` : ''}`,
    ]
    for (const resource of item.attribution?.excluded ?? []) {
      lines.push(`　剔除 ${resource.path} · ${resource.transferred} B · ${resource.reason}`)
    }
    return lines
  }))
  textItems(reportList, state.reports.map(
    item => `${item.registration} · ${item.target} · ${item.transferred} / ${item.limit} B · 签发编号 ${item.id}`,
  ))
  const signable = state.reviews.filter(item => isSignable(state, item))
  if (!signable.length) reviewSelect.replaceChildren(new Option('没有可签的复核', ''))
  publishReviewView(state)
  return state
}

captureForm.addEventListener('submit', async event => {
  event.preventDefault()
  const button = captureForm.querySelector('button')
  button.disabled = true
  setStatus('capture-status', '正在采集所选入口…')
  try {
    const input = new FormData(captureForm)
    const registration = input.get('registration').trim()
    const target = input.get('target')
    if (!registration) throw new Error('登记编号不能为空')
    const record = await captureTarget(TARGETS[target], { detail: input.has('detail'), registration, target })
    const stored = saveEvidence(record)
    const counted = stored.resources.filter(item => item.counted).length
    loadSelections(stored.id)
    setStatus('capture-status', `已保存 ${stored.resources.length} 条资源请求，其中 ${counted} 条有权计入，实际传输 ${stored.observed ?? stored.transferred} B、计入 ${stored.transferred} B`)
  } catch (error) {
    setStatus('capture-status', error.message)
  } finally {
    button.disabled = false
  }
})

document.querySelector('#review-form').addEventListener('submit', event => {
  event.preventDefault()
  try {
    const reviewed = reviewBudget(evidenceSelect.value, Number(document.querySelector('#limit').value))
    loadSelections(reviewed.evidenceId, reviewed.id)
    setStatus('review-status', reviewed.approved
      ? `预算复核通过，计入 ${reviewed.transferred} B`
      : `超过传输上限，计入 ${reviewed.transferred} B`)
  } catch (error) {
    setStatus('review-status', error.message)
  }
})

document.querySelector('#amend-form').addEventListener('submit', event => {
  event.preventDefault()
  const action = event.submitter?.value ?? 'amend'
  try {
    const review = readLedger().reviews.find(item => item.id === amendSelect.value)
    if (!review) throw new Error('请先选择一份复核')
    const limit = Number(document.querySelector('#amend-limit').value)
    let result
    if (action === 'reopen') {
      result = reopenReview(review.id, limit)
    } else if (action === 'return') {
      result = returnForReview(review.id)
    } else if (action === 'rereview') {
      result = rereviewBudget(review.id, limit)
    } else {
      result = amendReview(review.id, limit)
    }
    loadSelections(result.evidenceId, result.id)
    const messages = {
      reopen: `已结束原复核并另领第 ${result.version} 版，原凭据不能再签`,
      return: `已退回重审，按 ${result.transferred} B 重新核对归属`,
      rereview: `已按同一次实采另领第 ${result.version} 版`,
      amend: `已更正为第 ${result.version} 版，计入 ${result.transferred} / ${result.limit} B`,
    }
    setStatus('review-status', messages[action])
  } catch (error) {
    setStatus('review-status', error.message)
  }
})

document.querySelector('#publish-form').addEventListener('submit', event => {
  event.preventDefault()
  try {
    const report = publishReport(reviewSelect.value)
    loadSelections(report.evidenceId, report.reviewId)
    setStatus('publish-status', `已签发审计报告 · ${report.transferred} / ${report.limit} B`)
  } catch (error) {
    setStatus('publish-status', error.message)
  }
})

evidenceSelect.addEventListener('change', reflectEvidence)
loadSelections()
