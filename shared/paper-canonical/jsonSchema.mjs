import { digestJson, isRecordValue } from './stable.mjs'

function issue(code, path, message) {
  return { code, path, message }
}

export function validateJsonSchema(value, schema, path = '$') {
  const issues = []
  function walk(candidate, rule, candidatePath) {
    if (!isRecordValue(rule)) return
    if (
      Object.hasOwn(rule, 'const')
      && digestJson(candidate) !== digestJson(rule.const)
    ) {
      issues.push(issue('SCHEMA_CONST', candidatePath, `Expected ${JSON.stringify(rule.const)}`))
      return
    }
    if (Array.isArray(rule.enum) && !rule.enum.includes(candidate)) {
      issues.push(issue('SCHEMA_ENUM', candidatePath, 'Value is outside the closed enum'))
      return
    }
    if (rule.type === 'object') {
      if (!isRecordValue(candidate)) {
        issues.push(issue('SCHEMA_TYPE', candidatePath, 'Expected an object'))
        return
      }
      for (const key of rule.required || []) {
        if (!Object.hasOwn(candidate, key)) issues.push(issue('SCHEMA_REQUIRED', candidatePath, `Missing ${key}`))
      }
      const properties = rule.properties || {}
      if (rule.additionalProperties === false) {
        for (const key of Object.keys(candidate)) {
          if (!Object.hasOwn(properties, key)) issues.push(issue('SCHEMA_UNKNOWN_FIELD', `${candidatePath}.${key}`, 'Unknown field'))
        }
      }
      for (const [key, childRule] of Object.entries(properties)) {
        if (Object.hasOwn(candidate, key)) walk(candidate[key], childRule, `${candidatePath}.${key}`)
      }
      return
    }
    if (rule.type === 'array') {
      if (!Array.isArray(candidate)) issues.push(issue('SCHEMA_TYPE', candidatePath, 'Expected an array'))
      else if (rule.items) candidate.forEach((item, index) => walk(item, rule.items, `${candidatePath}[${index}]`))
      return
    }
    if (rule.type === 'string' && typeof candidate !== 'string') issues.push(issue('SCHEMA_TYPE', candidatePath, 'Expected a string'))
    if (rule.type === 'number' && (typeof candidate !== 'number' || !Number.isFinite(candidate))) issues.push(issue('SCHEMA_TYPE', candidatePath, 'Expected a finite number'))
    if (rule.type === 'integer' && !Number.isInteger(candidate)) issues.push(issue('SCHEMA_TYPE', candidatePath, 'Expected a finite integer'))
    if (typeof candidate === 'number' && Number.isFinite(candidate) && typeof rule.minimum === 'number' && candidate < rule.minimum) issues.push(issue('SCHEMA_MINIMUM', candidatePath, `Expected at least ${rule.minimum}`))
  }
  walk(value, schema, path)
  return issues
}
