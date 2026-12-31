import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// public/_headers (Cloudflare's format) as { path: { header: value } }.
export function siteHeaders(): Record<string, Record<string, string>> {
  const rules: Record<string, Record<string, string>> = {}
  let path = ''
  for (const line of readFileSync(resolve(process.cwd(), 'public/_headers'), 'utf8').split('\n')) {
    if (!line.trim()) continue
    if (!line.startsWith(' ')) {
      path = line.trim()
      rules[path] = {}
      continue
    }
    const colon = line.indexOf(':')
    rules[path][line.slice(0, colon).trim()] = line.slice(colon + 1).trim()
  }
  return rules
}
