import { classifyResources, policyFor, sumTransferred } from './attribution.js'

function simpleEntry(entry) {
  return {
    url: entry.name,
    initiator: entry.initiatorType,
    started: Math.round(entry.startTime * 10) / 10,
    ended: Math.round(entry.responseEnd * 10) / 10,
    transferred: entry.transferSize,
    body: entry.encodedBodySize,
  }
}

export async function captureTarget(load, { detail, registration, target }) {
  const started = performance.now()
  const feature = await load()
  const result = await feature.inspect(detail)
  // Request entries are observed on the same page and within this actual operation.
  const finished = performance.now()
  const observed = performance.getEntriesByType('resource')
    .filter(entry => entry.startTime >= started && entry.responseEnd <= finished)
    .map(simpleEntry)
  // 同窗口里的实际请求都留档，但只有本入口经允许的资源计入传输账。
  const policy = policyFor(target)
  const resources = classifyResources(observed, policy)
  const counted = resources.filter(resource => resource.counted)
  const observedBytes = sumTransferred(resources)
  return {
    registration,
    target,
    detail,
    label: result.label,
    facts: result.facts,
    buildEntry: feature.entryURL,
    attribution: { source: policy.source, allowed: policy.allowed },
    observed: observedBytes,
    transferred: sumTransferred(counted),
    resources,
  }
}
