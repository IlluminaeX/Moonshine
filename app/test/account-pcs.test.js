'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { findPc, knownAddresses } = require('../lib/account-pcs');

const pc = (hostUuid, device, extra = {}) => ({ hostUuid, device, port: 47989, name: hostUuid, online: true, hosting: true, tunnel: true, addrs: [], ...extra });
const data = {
  mine: [pc('own', 1, { addrs: ['100.70.0.1', '192.168.1.5', '8.8.8.8'] }), pc('own-off', 2, { online: false })],
  minePhones: [{ device: 3, addrs: ['100.70.0.3', '192.168.1.9'] }],
  friends: [
    { username: 'pal', status: 'accepted', pcs: [pc('pals', 4, { addrs: ['100.80.0.1', '192.168.1.7', '100.70.0.1'] })] },
    { username: 'stranger', status: 'incoming', pcs: [pc('no', 5, { addrs: ['100.90.0.1'] })] },
  ],
};

test('your own other PC is found, as well as a friend’s', () => {
  assert.strictEqual(findPc(data, 'me', 'own').device, 1);
  assert.strictEqual(findPc(data, 'me', 'own').username, 'me');
  assert.strictEqual(findPc(data, 'me', 'pals').username, 'pal');
});

test('a PC that is off, unknown, or not a friend’s yet is not found', () => {
  for (const id of ['own-off', 'no', 'nobody']) assert.strictEqual(findPc(data, 'me', id), null);
  assert.strictEqual(findPc(null, 'me', 'own'), null);
});

test('only Tailscale addresses prove a device is yours, and a friend can’t claim one', () => {
  const known = knownAddresses(data, 'me');
  assert.strictEqual(known.get('100.70.0.1'), 'me');
  assert.strictEqual(known.get('100.70.0.3'), 'me');
  assert.strictEqual(known.get('100.80.0.1'), 'pal');
  assert.strictEqual(known.get('192.168.1.7'), 'pal');
  for (const a of ['192.168.1.5', '192.168.1.9', '8.8.8.8', '100.90.0.1']) assert.ok(!known.has(a), a);
});
