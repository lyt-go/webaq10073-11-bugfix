// 入口归属：决定同一等待窗口里的哪些实际传输有权计到某个入口的账上。
//
// 归属不靠「谁先完成」来抢，而由该入口自己的依赖闭包决定：
// 图谱与目录都要用同一份共享字典（placement），它同时出现在两边的白名单里，
// 所以两边都能保留它，先完成的一方吸不走另一方的归属。
// 同一窗口里由别的入口或路线图册触发的传输不在闭包里，一律不计。
//
// 这里只读清单，不额外发请求：清单由目标入口办理时自己取回并缓存，
// 避免归属判定本身又制造一笔同窗口传输。

const TARGET_MANIFEST_KEY = {
  graph: 'audit-lab/targets/graph.js',
  compat: 'audit-lab/targets/compat.js',
  catalogue: 'audit-lab/targets/catalogue.js',
}

// 目标入口依赖的源码模块。清单缺失（dev server 等）时按模块名兜底。
const TARGET_MODULES = {
  graph: ['graph', 'graph-details', 'placement', 'build-material', 'preload-helper'],
  compat: ['compat', 'compat-patch', 'placement', 'preload-helper'],
  catalogue: ['catalogue', 'placement', 'build-material', 'preload-helper'],
}

const MANIFEST_PATH = '/audit-build-manifest.json'

// 路线图册剖面：会出现在同一等待窗口里，但从来不是取证入口的办理范围。
const ROUTE_ATLAS = /^\/(?:desk|profile|north|ridge|valley)(?:-[^/]*)?\.(?:js|css|png|jpe?g|webp)$|^\/(?:desk-segments|assets)\/(?:desk|profile|north|ridge|valley)[^/]*$/

function chunkPattern(name) {
  const base = name.replace(/^.*\//, '').replace(/\.js$/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  // 同时命中带哈希的生产产物与 dev server 的源码路径。
  return `(?:^|/)${base}(?:-[A-Za-z0-9_-]+)?\\.js$`
}

function isRouteAtlas(path) {
  return Boolean(path) && ROUTE_ATLAS.test(path)
}

function asPath(file) {
  return typeof file === 'string' && file ? (file.startsWith('/') ? file : `/${file}`) : null
}

function addPath(set, file) {
  const path = asPath(file)
  if (path) set.add(path)
}

/** 该入口自己的依赖闭包：它办理时会实际取回的构建产物。 */
function manifestPolicy(target, manifest) {
  const root = manifest?.[TARGET_MANIFEST_KEY[target]]
  if (!root) return null
  const allowed = new Set()
  const seen = new Set()
  const visit = (node) => {
    if (!node || !node.file || seen.has(node.file)) return
    seen.add(node.file)
    // 路线图册剖面即使被同页顺带请求、出现在依赖图里，也不归任何取证入口。
    if (!isRouteAtlas(asPath(node.file))) addPath(allowed, node.file)
    for (const file of node.css ?? []) if (!isRouteAtlas(asPath(file))) addPath(allowed, file)
    for (const file of node.assets ?? []) if (!isRouteAtlas(asPath(file))) addPath(allowed, file)
    // 构建清单是查依赖时顺带取回的，属于本入口的办理。
    if (node.name === 'build-material') addPath(allowed, MANIFEST_PATH)
    for (const key of [...(node.imports ?? []), ...(node.dynamicImports ?? [])]) visit(manifest[key])
  }
  visit(root)
  return { target, source: 'manifest', allowed: [...allowed], patterns: [] }
}

function fallbackPolicy(target) {
  const names = TARGET_MODULES[target] ?? []
  if (!names.length) return { target, source: 'fallback', allowed: [], patterns: [] }
  const patterns = names.map(chunkPattern)
  if (target !== 'compat') patterns.push(`${MANIFEST_PATH.replace(/\./g, '\\.')}$`)
  return { target, source: 'fallback', allowed: [], patterns }
}

function cachedManifest() {
  return globalThis.__bundleAuditBuildManifest ?? null
}

/** 采集/复核共用的归属规则；只读已缓存的清单。 */
export function policyFor(target) {
  if (!TARGET_MANIFEST_KEY[target]) return { target, source: 'fallback', allowed: [], patterns: [] }
  return manifestPolicy(target, cachedManifest()) ?? fallbackPolicy(target)
}

function pathnameOf(url) {
  try {
    return new URL(url, document.baseURI).pathname
  } catch {
    return String(url ?? '')
  }
}

export function isAllowedPath(path, policy) {
  if (!path || !policy) return false
  if (policy.allowed.includes(path)) return true
  return policy.patterns.some((pattern) => {
    try {
      return new RegExp(pattern).test(path)
    } catch {
      return false
    }
  })
}

function exclusionReason(path) {
  if (ROUTE_ATLAS.test(path)) {
    return '无权计入：路线图册剖面资源，不属于本入口办理'
  }
  return '无权计入：同一次等待窗口里其他入口的无关传输'
}

/** 把资源分成「有权计入」与「无权计入」两组，并保留可核对的理由。 */
export function classifyResources(resources, policy) {
  return (resources ?? []).map((resource) => {
    const path = resource.path ?? pathnameOf(resource.url)
    const counted = isAllowedPath(path, policy)
    return {
      ...resource,
      path,
      counted,
      reason: counted ? '有权计入：本入口本次办理实际引发的资源' : exclusionReason(path),
    }
  })
}

export function sumTransferred(resources) {
  return resources.reduce((total, resource) => total + (Number(resource.transferred) || 0), 0)
}
