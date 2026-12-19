/** Server address and version checks for the Android app: run with `npm test`. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { serverFromInput, serverLabel } from './server.ts'
import { compareVersions, versionState } from './version.ts'

test('company code becomes the server address', () => {
  assert.equal(serverFromInput('hitech'), 'https://hitech.varintel.ai')
  assert.equal(serverFromInput('  HiTech '), 'https://hitech.varintel.ai')
  assert.equal(serverFromInput('demo'), 'https://demo.varintel.ai')
  assert.equal(serverFromInput('hi-tech2'), 'https://hi-tech2.varintel.ai')
})

test('a full address is accepted, https only', () => {
  assert.equal(serverFromInput('https://erp.example.com/'), 'https://erp.example.com')
  assert.equal(serverFromInput('erp.example.com'), 'https://erp.example.com')
  assert.equal(serverFromInput('https://hitech.varintel.ai/apps'), 'https://hitech.varintel.ai')
  assert.equal(serverFromInput('http://erp.example.com'), null)
})

test('plain http only for local test servers', () => {
  assert.equal(serverFromInput('http://10.0.2.2:8081'), 'http://10.0.2.2:8081')
  assert.equal(serverFromInput('http://192.168.1.20:8081'), 'http://192.168.1.20:8081')
  assert.equal(serverFromInput('http://localhost:8081'), 'http://localhost:8081')
})

test('nonsense is refused', () => {
  assert.equal(serverFromInput(''), null)
  assert.equal(serverFromInput('   '), null)
  assert.equal(serverFromInput('-bad'), null)
  assert.equal(serverFromInput('two words'), null)
  assert.equal(serverFromInput('ftp://erp.example.com'), null)
  assert.equal(serverFromInput('https://user:pw@erp.example.com'), null)
  assert.equal(serverFromInput('https://erp.example.com/?x=1'), null)
})

test('server shown back as its company code', () => {
  assert.equal(serverLabel('https://hitech.varintel.ai'), 'hitech')
  assert.equal(serverLabel('https://erp.example.com'), 'erp.example.com')
})

test('versions compare number by number', () => {
  assert.equal(compareVersions('1.10.0', '1.9.3'), 1)
  assert.equal(compareVersions('1.0', '1.0.0'), 0)
  assert.equal(compareVersions('0.9.9', '1.0.0'), -1)
})

test('version state', () => {
  const server = { min_version: '1.2.0', latest_version: '1.4.0' }
  assert.equal(versionState('1.1.9', server), 'update-required')
  assert.equal(versionState('1.3.0', server), 'update-available')
  assert.equal(versionState('1.4.0', server), 'ok')
  assert.equal(versionState('2.0.0', server), 'ok')
})
