// Looking things up in the friends service's answer. Your own other devices are not in anyone's friends
// list (they come as `mine` and `minePhones`), so every lookup of a PC has to go through here.
'use strict';

const isTailnetAddress = (a) => /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(a) || /^fd7a:115c:a1e0:/i.test(a);
const isPrivateAddress = (a) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a);

const accepted = (data) => ((data && data.friends) || []).filter((f) => f.status === 'accepted');

/** One of your own other PCs, or a friend's, that is online and hosting; null if there is none. */
function findPc(data, me, hostUuid) {
  for (const f of [{ username: me, pcs: (data && data.mine) || [] }, ...accepted(data)]) {
    const pc = (f.pcs || []).find((p) => p.hostUuid === hostUuid && p.online && p.hosting);
    if (pc) return { device: pc.device, port: pc.port, name: pc.name, tunnel: Boolean(pc.tunnel), username: f.username };
  }
  return null;
}

/**
 * The addresses people's devices connect from -> their username. A device of yours gets everything, so for those
 * only Tailscale addresses count: a home-network address could be anyone's. Yours go last, so no friend can claim one.
 */
function knownAddresses(data, me) {
  const out = new Map();
  const add = (devices, who, ok) => {
    for (const d of devices || []) for (const a of d.addrs || []) if (ok(a)) out.set(a, who);
  };
  for (const f of accepted(data)) add([...(f.pcs || []), ...(f.phones || [])], f.username, (a) => isTailnetAddress(a) || isPrivateAddress(a));
  if (data && me) add([...(data.mine || []), ...(data.minePhones || [])], me, isTailnetAddress);
  return out;
}

module.exports = { findPc, knownAddresses, isTailnetAddress, isPrivateAddress };
