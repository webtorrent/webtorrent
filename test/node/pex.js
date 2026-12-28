import { once } from 'node:events'
import { mock } from 'node:test'
import MemoryChunkStore from 'memory-chunk-store'
import test from 'tape'
import WebTorrent from '../../index.js'

const opts = {
  torrentPort: { host: '127.0.0.1', port: 0 },
  dht: false,
  tracker: false,
  lsd: false,
  utp: false,
  natUpnp: false,
  natPmp: false
}

const addr = torrent => `127.0.0.1:${torrent.client.torrentPort}`
const wait = (target, event) => once(target, event, { signal: AbortSignal.timeout(5000) })

async function seed (client, isPrivate = false) {
  const torrent = client.seed(Buffer.from('pex'), {
    name: 'pex.txt', announce: [], store: MemoryChunkStore, private: isPrivate
  })
  await wait(torrent, 'seed')
  return torrent
}

async function connect (from, to) {
  const wires = [from, to].map(async torrent => {
    const [wire] = await wait(torrent, 'wire')
    if (!wire.peerExtendedHandshake.m) await wait(wire, 'extended')
    return wire
  })
  from.addPeer(addr(to))
  return Promise.all(wires)
}

async function cleanup (clients) {
  await Promise.all(clients.map(client => new Promise(resolve => client.destroy(resolve))))
  mock.timers.reset()
}

test('PEX introduces connected peers and reports disconnections', async t => {
  const clients = [
    new WebTorrent(opts),
    new WebTorrent(opts),
    // Only B should dial the new peer, so B and C do not race to connect.
    new WebTorrent({ ...opts, seedOutgoingConnections: false })
  ]
  try {
    const [a, b, c] = await Promise.all(clients.map(client => seed(client)))
    // Advance the PEX interval without waiting a minute between messages.
    mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() })
    const [, ba] = await connect(a, b)
    const [ca, ac] = await connect(c, a)
    const learned = wait(b, 'wire')
    const added = []
    const existing = []
    ba.ut_pex.on('peer', peer => added.push(peer))
    ca.ut_pex.on('peer', peer => existing.push(peer))
    const advertised = wait(ca.ut_pex, 'peer')
    mock.timers.tick(65000)
    const [[bc]] = await Promise.all([learned, advertised])
    t.deepEqual(added, [addr(c)], 'B learns the incoming peer’s listening port')
    t.deepEqual(existing, [addr(b)], 'C learns the existing outgoing peer')
    t.equal(bc.peerId, c.client.peerId, 'B connects to C through PEX')

    const closed = wait(ac, 'close')
    ca.destroy()
    await closed
    const dropped = wait(ba.ut_pex, 'dropped')
    mock.timers.tick(65000)
    t.equal((await dropped)[0], addr(c), 'B receives the drop for the same address')
  } finally {
    await cleanup(clients)
  }
})

test('PEX only sends while negotiated', async t => {
  const clients = [new WebTorrent(opts), new WebTorrent({ ...opts, utPex: false })]
  try {
    const [a, b] = await Promise.all(clients.map(client => seed(client)))
    mock.timers.enable({ apis: ['setInterval'] })
    const [ab, ba] = await connect(a, b)
    t.notOk(ba.ut_pex, 'disabled client does not install the extension')
    const sent = mock.method(ab, 'extended')
    mock.timers.tick(65000)
    t.equal(sent.mock.callCount(), 0, 'no messages to an unsupported peer')

    for (const id of [7, 0]) {
      const handshake = wait(ab, 'extended')
      ba.extended(0, { m: { ut_pex: id } })
      await handshake
      mock.timers.tick(65000)
    }
    t.deepEqual(sent.mock.calls.map(call => call.arguments[0]), ['ut_pex'], 'only sends between enable and disable')
    sent.mock.restore()
  } finally {
    await cleanup(clients)
  }
})

test('private torrents do not advertise PEX', async t => {
  const clients = [new WebTorrent(opts), new WebTorrent(opts)]
  try {
    const [a, b] = await Promise.all(clients.map(client => seed(client, true)))
    const [ab, ba] = await connect(a, b)
    t.notOk(ab.ut_pex, 'no outgoing PEX')
    t.notOk(ba.ut_pex, 'no incoming PEX')
  } finally {
    await cleanup(clients)
  }
})
