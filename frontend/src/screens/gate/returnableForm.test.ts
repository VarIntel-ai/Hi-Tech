/** Editing a returnable issue draft: run with `npm test`. */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { asForm } from './returnableForm.ts'

test('a value the server worked out goes back to empty, so a new quantity recomputes it', () => {
  const d = asForm({ status: 'D', lines: [{ qty: '10.000', rate: '100.0000', value: '1000.00' }] })
  assert.equal(d.lines[0].value, '')
})

test('a typed value (CMC A_VAL) is kept', () => {
  const d = asForm({ status: 'D', lines: [{ qty: '10.000', rate: '100.0000', value: '750.00' }] })
  assert.equal(d.lines[0].value, '750.00')
})

test('rounding to paise still counts as worked out', () => {
  const d = asForm({ status: 'D', lines: [{ qty: '3.000', rate: '33.3333', value: '100.00' }] })
  assert.equal(d.lines[0].value, '')
})

test('a posted issue shows its values as saved', () => {
  const d = asForm({ status: 'P', lines: [{ qty: '10.000', rate: '100.0000', value: '1000.00' }] })
  assert.equal(d.lines![0].value, '1000.00')
})
