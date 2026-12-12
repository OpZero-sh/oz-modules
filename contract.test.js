import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { evaluate, parseModule } from './contract.js'

const bytes = readFileSync('module.json')
const example = parseModule(bytes)
const encode = value => Buffer.from(JSON.stringify(value, null, 2) + '\n')

test('the deployment rule includes its threshold and filters unrelated events', () => {
  for (const [type, severity, expected] of [
    ['deploy.failed', 'warning', true],
    ['deploy.rolled_back', 'critical', true],
    ['deploy.failed', 'notice', false],
    ['deploy.succeeded', 'critical', false],
  ]) assert.equal(evaluate(example, { type, severity }), expected)
  assert.throws(() => evaluate(example, { type: 'deploy.failed', severity: 'urgent' }))
})

test('a different module can select another event and threshold', () => {
  const other = parseModule(encode({
    ...example, id: 'quota', rule: { eventTypes: ['quota.low'], minSeverity: 'error' },
  }))
  assert.equal(evaluate(other, { type: 'quota.low', severity: 'warning' }), false)
  assert.equal(evaluate(other, { type: 'quota.low', severity: 'error' }), true)
})

test('tag and version must match', () => {
  assert.equal(parseModule(bytes, 'v' + example.version).id, example.id)
  assert.throws(() => parseModule(bytes, 'latest'), /tag/)
})

for (const [field, value] of Object.entries({
  manifestVersion: 2, id: '../other', version: 'latest', kind: 'package', trust: 'platform',
  capabilities: ['signals.evaluate/v1', 'tools.call'], dependencies: ['npm:example'],
  permissions: ['network'], entrypoint: 'run.js', defaultAction: 'notify',
})) {
  test('refuses unsupported ' + field, () => {
    assert.throws(() => parseModule(encode({ ...example, [field]: value })))
  })
}

test('rejects ambiguous, malformed and oversized input', () => {
  assert.throws(() => parseModule(Buffer.from('{"id":"other",' + bytes.toString().slice(1))))
  assert.throws(() => parseModule(Buffer.from([0xff])))
  assert.throws(() => parseModule(Buffer.alloc(8193)), /8192/)
  for (const change of [
    { minSeverity: 'urgent' }, { eventTypes: [] }, { eventTypes: ['a', 'a'] },
    { eventTypes: ['a" or true'] }, { matchExpr: 'true' },
    { eventTypes: Array.from({ length: 17 }, (_, i) => 'event' + i) },
  ]) {
    assert.throws(() => parseModule(encode({ ...example, rule: { ...example.rule, ...change } })))
  }
})
