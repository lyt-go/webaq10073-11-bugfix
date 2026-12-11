import { readBuildManifest } from './build-material.js'

export async function graphEdges() {
  // 等待清单响应时，同一页面也发起一次路线图册剖面请求。
  // 这段资源属于路线图册入口，不计入依赖图谱的传输账。
  const routeProfile = import('../../desk-segments/ridge.js').catch(() => null)
  const manifest = await readBuildManifest()
  await routeProfile
  const root = manifest['audit-lab.html']
  if (!root) throw new Error('构建清单缺少取证入口')

  const seen = new Set()
  const result = []
  function visit(parent) {
    if (seen.has(parent.file)) return
    seen.add(parent.file)
    const edges = [
      ...(parent.imports ?? []).map(key => [key, '同步']),
      ...(parent.dynamicImports ?? []).map(key => [key, '按需']),
    ]
    for (const [key, label] of edges) {
      const child = manifest[key]
      if (!child) continue
      result.push(`${label} ${parent.file} → ${child.file}`)
      visit(child)
    }
  }
  visit(root)
  return result
}
