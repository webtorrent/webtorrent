import { once } from 'node:events'
import { createReadStream } from 'node:fs'
import { mock } from 'node:test'
import MemoryChunkStore from 'memory-chunk-store'
import test from 'tape'
import fixtures from 'webtorrent-fixtures'
import WebTorrent from '../../index.js'

const opts = {
  dht: false,
  tracker: false,
  lsd: false,
  natUpnp: false,
  natPmp: false,
  utp: false,
  torrentPort: { host: '127.0.0.1', port: 0 }
}

for (const { name, seedOutgoingConnections, finish, reconnect } of [
  { name: 'skip reconnect when already done', seedOutgoingConnections: false, finish: 'before close', reconnect: false },
  { name: 'skip reconnect when done during backoff', seedOutgoingConnections: false, finish: 'after close', reconnect: false },
  { name: 'reconnect while still downloading', seedOutgoingConnections: false, reconnect: true },
  { name: 'reconnect after completion by default', finish: 'before close', reconnect: true }
]) {
  test('torrent: ' + name, async t => {
    const client = new WebTorrent({ ...opts, seedOutgoingConnections })
    const peer = new WebTorrent(opts)
    try {
      const torrent = client.add(fixtures.leaves.torrent, { store: MemoryChunkStore })
      const remote = peer.add(fixtures.leaves.torrent, { store: MemoryChunkStore })
      await Promise.all([once(torrent, 'ready'), once(remote, 'ready')])

      const addr = `127.0.0.1:${peer.torrentPort}`
      torrent.addPeer(addr)
      await Promise.all([once(torrent, 'wire'), once(remote, 'wire')])

      if (finish === 'before close') await torrent.load(createReadStream(fixtures.leaves.contentPath))
      mock.timers.enable({ apis: ['setTimeout'] })
      await new Promise(resolve => {
        torrent._peers.get(addr).conn.once('close', resolve)
        remote.wires[0].destroy()
      })
      t.notOk(torrent._peers.has(addr), 'disconnected')

      if (finish === 'after close') await torrent.load(createReadStream(fixtures.leaves.contentPath))
      t.equal(torrent.done, !!finish, 'completion state before retry')

      mock.timers.tick(1000)
      t.equal(torrent._peers.has(addr), reconnect, 'reconnect matches policy')
    } finally {
      mock.timers.reset()
      await Promise.all([client, peer].map(c => new Promise(resolve => c.destroy(resolve))))
    }
  })
}
