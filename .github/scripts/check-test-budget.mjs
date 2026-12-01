import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const root = new URL('../../', import.meta.url)
const readJson = path => JSON.parse(readFileSync(new URL(path, root), 'utf8'))
const { verification: { testPatterns } } = readJson('rer-project.json')
const { count, cap } = readJson('test-budget.json')
if (!Number.isSafeInteger(count) || count < 0 || !Number.isSafeInteger(cap) || cap < 1) {
  throw new Error('test-budget.json requires a nonnegative count and a positive cap.')
}
const pathspecs = testPatterns.map(pattern => `:(glob)${pattern}`)
const tracked = execFileSync('git', ['ls-files', '--deduplicate', '-z', '--', ...pathspecs], {
  cwd: root, encoding: 'utf8',
})
const actual = tracked.split('\0').filter(Boolean).length

console.log(`Linen test inventory: ${actual}/${cap} tracked modules (${testPatterns.join(', ')})`)
if (actual > cap) {
  console.error(`Test inventory exceeds the cap by ${actual - cap}.`)
  process.exitCode = 1
} else if (actual !== count) {
  console.error(`Record the current count (${actual}) in test-budget.json.`)
  process.exitCode = 1
}
