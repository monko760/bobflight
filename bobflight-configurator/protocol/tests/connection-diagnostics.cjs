// SPDX-License-Identifier: Apache-2.0
// Offline only. Run with node --test tests/connection-diagnostics.cjs after tsc.
const test = require('node:test');
const assert = require('node:assert/strict');
const { BobFlightCliClient, ResponseCollector } = require('../dist');
const { WebSerialTransportFactory, pathForWebSerialPort } = require('../dist/web-serial');

function timeout(endMarker, text = '') {
  return new Promise((resolve, reject) => {
    const collector = new ResponseCollector(() => reject(Error('accepted partial response')),
      resolve, { endMarker, timeoutMs: 10 });
    if (text) collector.push(text);
  });
}

test('sensor timeout distinguishes silence from observed text without echoing it', async () => {
  const warning = 'Incomplete sensors response: terminator missing (sensors_end: 1). ' +
    'Reconnect for a fresh report. Verify any pending changes before repeating an action.';
  assert.equal((await timeout('sensors_end: 1')).message, warning + ' No text received before timeout.');
  assert.equal((await timeout('sensors_end: 1', 'private')).message, warning + ' Text received before timeout.');
  assert.equal((await timeout(undefined)).message, 'CLI command timed out with empty response');
});

test('only known report names appear in timeout errors', async () => {
  for (const name of ['timing', 'ports', 'modes', 'storage', 'calibration']) {
    const { message } = await timeout(name + '_end: 1', 'private');
    assert.ok(message.startsWith('Incomplete ' + name + ' response: terminator missing'));
    assert.doesNotMatch(message, /private|sensor/);
  }
  const unknown = await timeout('private marker', 'private data');
  assert.match(unknown.message, /terminator missing/);
  assert.doesNotMatch(unknown.message, /sensor|private/);
});

test('missing selection and native open failure remain distinct without retries', async t => {
  const calls = [];
  const serial = { getPorts: async () => { calls.push('list'); return []; } };
  for (const [key, value] of [['navigator', { serial }], ['isSecureContext', true]]) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]);
  }
  const failure = new DOMException('Failed to open serial port.', 'NetworkError');
  const native = { getInfo: () => ({}), open: async () => { calls.push('open'); throw failure; } };
  for (const path of ['webserial:absent', pathForWebSerialPort(native)]) {
    const client = new BobFlightCliClient(new WebSerialTransportFactory());
    const states = [];
    client.onStatus(s => states.push(s));
    await assert.rejects(client.connect({ path, baudRate: 115200, transport: 'webserial' }),
      e => path === 'webserial:absent' ? /port not found.*Request USB port/.test(e.message) : e === failure);
    assert.deepEqual(states, ['disconnected', 'connecting', 'error']);
  }
  assert.deepEqual(calls, ['list', 'open']);
});
