'use strict';

const test = require('node:test');
const assert = require('node:assert');
const net = require('net');
const dgram = require('dgram');
const { once } = require('events');
const { Tunnel } = require('../lib/tunnel-engine');
const { TurnClient, build, xorAddr, M, A } = require('../lib/turn');

/** Two connected tunnels on this PC, with no STUN lookups (so no internet is needed). */
async function pair(hostBase = 47989) {
  const client = new Tunnel('client', { allowLoopback: true });
  const host = new Tunnel('host', { allowLoopback: true, hostBase, srcIp: '127.0.0.1' });
  for (const t of [client, host]) t.stun = async () => null;
  const [c, h] = await Promise.all([client.prepare(), host.prepare()]);
  const local = (t) => [{ a: '127.0.0.1', p: t.sock4.address().port }];
  await Promise.all([
    client.start({ peerPub: h.pub, peerCands: local(host), session: 's' }),
    host.start({ peerPub: c.pub, peerCands: local(client), session: 's' }),
  ]);
  return { client, host };
}

test('a relay is only asked to reach public addresses', () => {
  const t = new Tunnel('client');
  for (const a of ['8.8.8.8', '73.1.2.3', '101.2.3.4', '104.28.1.1', '108.20.3.4', '172.32.0.1']) assert.ok(t.relayable(a), a);
  for (const a of ['10.0.0.1', '127.0.0.1', '169.254.1.1', '172.16.0.1', '172.20.0.1', '172.31.255.1', '192.168.1.2', '100.70.0.1', '::1']) {
    assert.ok(!t.relayable(a), a);
  }
});

test('addresses no other PC can have are ignored', () => {
  const t = new Tunnel('host');
  for (const a of ['192.168.1.2', '10.0.0.5', '8.8.8.8', '2600::1', 'fd00::2']) assert.ok(t.usable({ a, p: 5000 }), a);
  for (const a of ['127.0.0.1', '0.0.0.0', '169.254.3.3', '224.0.0.251', '255.255.255.255', '::1', '0:0:0:0:0:0:0:1', 'fe80::1', 'ff02::1', 'example.com']) {
    assert.ok(!t.usable({ a, p: 5000 }), a);
  }
  assert.ok(!t.usable({ a: '8.8.8.8', p: 0 }));
  assert.ok(!t.usable(null));
});

test('a tunnel carries TCP, survives a network check and closes when nobody answers', async (t) => {
  const server = net.createServer((s) => s.pipe(s)).listen(0, '127.0.0.1');
  await once(server, 'listening');
  // The HTTP port (offset 0) is the echo server
  const { client, host } = await pair(server.address().port);
  t.after(() => { client.close(); host.close(); server.close(); });
  const offset = await client.listen('127.0.0.1', server.address().port, 1000);
  const socket = net.connect(server.address().port + offset, '127.0.0.1');
  socket.write('hello');
  const [reply] = await once(socket, 'data');
  assert.strictEqual(String(reply), 'hello');
  socket.destroy();

  client.check();
  await new Promise((r) => setTimeout(r, 6300));
  assert.ok(!client.closed, 'the other side answered');

  host.sendRaw = () => {}; // the other PC goes silent
  host.sendFrame = () => {};
  client.check();
  const [reason] = await once(client, 'closed');
  assert.strictEqual(reason, 'peer-gone');
});

test('an answer lost while the connection stalls arrives soon after it is back', async (t) => {
  const server = net.createServer((s) => s.pipe(s)).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { client, host } = await pair(server.address().port);
  t.after(() => { client.close(); host.close(); server.close(); });
  const offset = await client.listen('127.0.0.1', server.address().port, 1000);
  host.rto = 3000; // as after a busy moment on that PC
  host.dropRate = 1;
  const socket = net.connect(server.address().port + offset, '127.0.0.1');
  t.after(() => socket.destroy());
  socket.write('hello');
  await new Promise((r) => setTimeout(r, 3500));
  host.dropRate = 0;
  const back = Date.now();
  await once(socket, 'data');
  assert.ok(Date.now() - back < 1500, `took ${Date.now() - back} ms`);
});

test('an unanswered control connection is reported', async (t) => {
  const { client, host } = await pair(1); // nothing listens on port 11
  t.after(() => { client.close(); host.close(); });
  const offset = await client.listen('127.0.0.1', 47989, 3000);
  const socket = dgram.createSocket('udp4');
  t.after(() => socket.close());
  const reported = once(host, 'no-reply');
  socket.send(Buffer.from('connect'), 47989 + 10 + offset, '127.0.0.1');
  await reported;
});

test('a relay address that refuses doesn’t stop the next one being tried', async (t) => {
  // Two stand-in relays on TCP: the first says no, the second hands out an address
  const fake = (answer) => net.createServer((s) => {
    s.on('error', () => {});
    s.on('data', (d) => s.write(build(answer.type, answer.attrs, null, Buffer.from(d.subarray(8, 20))).msg));
  });
  const refuses = fake({ type: M.ALLOCATE_ERR, attrs: [[A.ERROR, Buffer.from([0, 0, 4, 3])]] });
  const works = fake({ type: M.ALLOCATE_OK, attrs: [[A.RELAYED, xorAddr('203.0.113.7', 5000)]] });
  for (const s of [refuses, works]) await once(s.listen(0, '127.0.0.1'), 'listening');
  const relay = new TurnClient({ urls: [refuses, works].map((s) => `turn:127.0.0.1:${s.address().port}?transport=tcp`), username: 'u', credential: 'c' });
  t.after(() => { relay.close(); refuses.close(); works.close(); });
  assert.deepStrictEqual(await relay.allocate(), { address: '203.0.113.7', port: 5000 });
});
