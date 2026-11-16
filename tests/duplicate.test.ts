import assert from 'node:assert/strict'
import { test } from 'node:test'
import { duplicate } from '../src/flow/service.js'

test('Drizzle wrapped MySQL duplicate errors are recognized', () => {
  const mysqlError = Object.assign(new Error('Duplicate entry'), { code: 'ER_DUP_ENTRY' })
  assert.equal(duplicate(mysqlError), true)
  assert.equal(duplicate(new Error('Failed query', { cause: mysqlError })), true)
  assert.equal(duplicate(new Error('Connection lost')), false)
})
