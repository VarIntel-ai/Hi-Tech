/** Which unit each request goes to when several units are ticked: run with `npm test`. */
import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'

const store = new Map<string, string>()
const g = globalThis as Record<string, unknown>
g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) }
const loc = { pathname: '/' }
g.window = { location: loc }
let sent: Headers[] = []
let reply: unknown = {}
let hold: Promise<void> | null = null
g.fetch = async (_url: string, init: { headers: Headers }) => {
  sent.push(init.headers)
  if (hold) await hold
  return new Response(JSON.stringify(reply), { status: 200, headers: { 'Content-Type': 'application/json' } })
}
const { api, setRowUnitHandler, fromThisUnit } = await import('./client.ts')
let switched: number[] = []
setRowUnitHandler((u) => switched.push(u))

beforeEach(() => {
  store.clear()
  store.set('erp.company', '1')
  store.set('erp.units', '[1,2]')
  sent = []
  switched = []
  reply = {}
})
const last = () => sent[sent.length - 1]!

test('only lists that ask read every ticked unit', async () => {
  loc.pathname = '/sales/invoices'
  await api('/sales/invoices/', { allUnits: true })
  assert.equal(last().get('X-Companies'), '1,2')
  await api('/masters/locations/')
  assert.equal(last().get('X-Companies'), null, 'a dropdown stays in the working unit')
  assert.equal(last().get('X-Company'), '1')
  await api('/sales/invoices/', { method: 'POST', allUnits: true, json: {} })
  assert.equal(last().get('X-Companies'), null, 'never on a write')
})

test('opening a record with nothing remembered (from search) finds it and moves to its unit', async () => {
  loc.pathname = '/sales/invoices/77'
  reply = { id: 77, _unit: 2, _unit_code: 'HT2' }
  await api('/sales/invoices/77/')
  assert.equal(last().get('X-Companies'), '1,2')
  assert.deepEqual(switched, [2])
  await api('/sales/invoices/77/pdf/')
  assert.equal(last().get('X-Company'), '2', 'later requests about it go to its unit')
  assert.equal(last().get('X-Companies'), null)
})

test('other reads on an entry screen stay in the working unit', async () => {
  loc.pathname = '/sales/invoices/77'
  await api('/masters/parties/5/')
  assert.equal(last().get('X-Companies'), null)
  loc.pathname = '/sales/invoices/new'
  await api('/sales/orders/pending-lines/')
  assert.equal(last().get('X-Companies'), null)
})

test('a row from a combined list keeps its unit for actions', async () => {
  loc.pathname = '/sales/invoices'
  reply = { results: [{ id: 9, _unit: 2 }] }
  await api('/sales/invoices/', { allUnits: true })
  await api('/sales/invoices/9/post/', { method: 'POST' })
  assert.equal(last().get('X-Company'), '2')
  store.set('erp.units', '[]')
  await api('/sales/invoices/9/post/', { method: 'POST' })
  assert.equal(last().get('X-Company'), '1', 'with one unit ticked the working unit wins')
})

test('a late reply does not move a screen the user has since left', async () => {
  loc.pathname = '/sales/invoices/177'
  reply = { id: 177, _unit: 2 }
  let release = () => {}
  hold = new Promise((r) => { release = r })
  const pending = api('/sales/invoices/177/')
  loc.pathname = '/sales/orders/new'
  store.set('erp.units', '[]')
  release()
  await pending
  hold = null
  assert.deepEqual(switched, [])
})

test('a new document made from another unit\'s record moves to that unit', async () => {
  loc.pathname = '/gate/entries'
  reply = { results: [{ id: 5, _unit: 2 }] }
  await api('/gate/entries/', { allUnits: true })
  loc.pathname = '/gate/receipts/new'
  reply = { id: 5, _unit: 2 }
  await api('/gate/entries/5/')
  assert.equal(last().get('X-Company'), '2')
  assert.deepEqual(switched, [2], 'the receipt is made in the gate entry\'s unit')
})

test('a document started from the record on show carries that record\'s unit', async () => {
  // Opened straight at /sales/invoices/177/transport: the screen moved to HT2 when the invoice loaded.
  loc.pathname = '/sales/invoices/277/transport'
  reply = { id: 277, _unit: 2 }
  await api('/sales/invoices/277/')
  assert.deepEqual(switched, [2])
  store.set('erp.company', '2') // what the session handler does
  assert.equal(fromThisUnit('/gst/eway-bills/new?invoice=277'), '/gst/eway-bills/new?invoice=277&unit=2')
  store.set('erp.units', '[]')
  assert.equal(fromThisUnit('/gst/eway-bills/new?invoice=277'), '/gst/eway-bills/new?invoice=277', 'one unit: nothing to say')
})
