import { z } from 'zod'

const severities = ['debug', 'info', 'notice', 'warning', 'error', 'critical']
const severity = z.enum(severities)
const eventType = z.string().regex(/^[a-z][a-z0-9_.-]{0,63}$/)
const version = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/

const manifest = z.strictObject({
  manifestVersion: z.literal(1),
  id: z.string().regex(/^[a-z][a-z0-9-]{0,47}$/),
  version: z.string().regex(version),
  kind: z.literal('runtime'),
  trust: z.literal('third-party'),
  capabilities: z.tuple([z.literal('signals.evaluate/v1')]),
  permissions: z.tuple([]),
  dependencies: z.tuple([]),
  rule: z.strictObject({
    eventTypes: z.array(eventType).min(1).max(16)
      .refine(types => new Set(types).size === types.length, 'Duplicate event type'),
    minSeverity: severity,
  }),
})

export function parseModule(bytes, tag) {
  if (bytes.byteLength > 8192) throw new Error('Manifest exceeds 8192 bytes')
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  const value = manifest.parse(JSON.parse(text))
  // One encoding prevents duplicate keys and different interpretations across parsers.
  if (!Buffer.from(JSON.stringify(value, null, 2) + '\n').equals(bytes)) {
    throw new Error('Use the canonical module.json formatting')
  }
  if (tag !== undefined && tag !== 'v' + value.version) throw new Error('Version and tag disagree')
  return value
}

const signal = z.strictObject({ type: eventType, severity })

// Local preview. The host independently applies its own source and action policy.
export function evaluate({ rule }, input) {
  const event = signal.parse(input)
  return rule.eventTypes.includes(event.type) &&
    severities.indexOf(event.severity) >= severities.indexOf(rule.minSeverity)
}
