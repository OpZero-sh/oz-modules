import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { evaluate, parseModule } from './contract.js'

const [command, arg] = process.argv.slice(2)
const bytes = readFileSync('module.json')
const config = parseModule(bytes, command === 'check' ? arg : undefined)
if (command === 'check') {
  console.log(config.id, config.version, 'sha256', createHash('sha256').update(bytes).digest('hex'))
} else if (command === 'evaluate') {
  console.log(evaluate(config, JSON.parse(arg)) ? 'passed' : 'filtered')
} else {
  throw new Error('Expected check [tag] or evaluate <event-json>')
}
