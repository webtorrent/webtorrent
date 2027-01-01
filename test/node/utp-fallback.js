import { once } from 'node:events'
import net from 'node:net'
import { mock } from 'node:test'
import MemoryChunkStore from 'memory-chunk-store'
import test from 'tape'
import fixtures from 'webtorrent-fixtures'
import WebTorrent from '../../index.js'
import Peer from '../../lib/peer.js'

const addr = '127.0.0.1:12345'
const nextAddr = '127.0.0.1:12346'

for (const reason of ['timeout', 'error', 'close', 'removed']) {
  test('outgoing uTP: ' + reason, async t => {
    const client = new WebTorrent({
      dht: false,
      tracker: false,
      lsd: false,
      utp: false,
      maxConns: 1,
      natUpnp: false,
      natPmp: false,
      torrentPort: { host: '127.0.0.1', port: 0 }
    })
    try {
      const torrent = client.add(fixtures.leaves.torrent, { store: MemoryChunkStore })
      await once(torrent, 'ready')

      // Leave both transports pending without requiring native uTP.
      client.utp = true
      Object.defineProperty(client, '_utpServer', { value: { connect: () => new net.Socket() } })
      mock.method(net, 'connect', () => new net.Socket())
      mock.timers.enable({ apis: ['setTimeout'] })

      torrent.addPeer(addr, Peer.SOURCE_TRACKER)
      const peer = torrent._peers.get(addr)
      t.equal(peer.type, Peer.TYPE_UTP_OUTGOING, 'tries uTP first')
      const firstClose = new Promise(resolve => peer.conn.once('close', resolve))
      if (reason === 'timeout') mock.timers.tick(5000)
      if (reason === 'error') peer.conn.destroy(new Error('connection failed'))
      if (reason === 'close') peer.conn.destroy()
      if (reason === 'removed') {
        torrent.addPeer(nextAddr)
        t.notOk(torrent._peers.get(nextAddr).conn, 'respects the connection limit')
        torrent.removePeer(addr)
      }
      await firstClose

      if (reason === 'removed') {
        t.ok(torrent._peers.get(nextAddr).conn, 'the next queued peer can connect')
        mock.timers.tick(1000)
        t.notOk(torrent._peers.has(addr), 'does not redial a removed peer')
        return
      }

      const fallback = torrent._peers.get(addr)
      t.equal(fallback?.type, Peer.TYPE_TCP_OUTGOING, 'tries TCP on the first failure')
      if (fallback?.type !== Peer.TYPE_TCP_OUTGOING) return
      t.equal(fallback.source, Peer.SOURCE_TRACKER, 'keeps the discovery source')
      t.equal(torrent._numPending, 1, 'only TCP is pending')

      if (reason !== 'timeout') return
      for (const delay of [1000, 5000, 15000]) {
        const conn = torrent._peers.get(addr).conn
        const closed = once(conn, 'close')
        mock.timers.tick(5000)
        await closed
        mock.timers.tick(delay - 1)
        t.notOk(torrent._peers.has(addr), 'waits before reconnecting')
        mock.timers.tick(1)
        t.equal(torrent._peers.get(addr)?.type, Peer.TYPE_TCP_OUTGOING, 'retries TCP')
      }
      const last = once(torrent._peers.get(addr).conn, 'close')
      mock.timers.tick(5000)
      await last
      mock.timers.tick(30000)
      t.notOk(torrent._peers.has(addr), 'stops when retries run out')
    } finally {
      mock.reset()
      await new Promise(resolve => client.destroy(resolve))
    }
  })
}
