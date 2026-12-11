export async function readBuildManifest() {
  const response = await fetch(`${import.meta.env.BASE_URL}audit-build-manifest.json`, { cache: 'no-cache' })
  if (!response.ok) throw new Error('未找到生产构建清单，请从生产预览进入')
  const manifest = await response.json()
  // 归属判定复用这次办理实际取回的清单，不再单独发请求。
  globalThis.__bundleAuditBuildManifest = manifest
  return manifest
}
