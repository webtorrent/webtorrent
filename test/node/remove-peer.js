import { once } from 'events'
import net from 'net'
import test from 'tape'
import WebTorrent from '../../index.js'

for (const readd of [false, true]) {
  const name = readd ? 're-added peer goes to the back of the queue' : 'skip a removed peer in the dial queue'
  test(`removePeer: ${name}`, async t => {
    const client = new WebTorrent({
      torrentPort: { host: '127.0.0.1', port: 0 },
      maxConns: 1,
      dht: false,
      tracker: false,
      lsd: false,
      natUpnp: false,
      natPmp: false,
      utp: false
    })
    const sockets = []
    const dials = []
    const servers = ['A', 'B', 'C'].map(label => net.createServer(socket => {
      dials.push(label)
      sockets.push(socket)
      socket.on('error', err => t.fail(err))
      socket.resume()
    }))
    const signal = AbortSignal.timeout(5000)
    const accept = server => once(server, 'connection', { signal }).then(([socket]) => socket)

    try {
      await Promise.all(servers.map(server => once(server.listen(0, '127.0.0.1'), 'listening', { signal })))
      const [a, b, c] = servers.map(server => `127.0.0.1:${server.address().port}`)
      const torrent = client.add('magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567')
      await once(torrent, 'infoHash', { signal })

      // A occupies the only slot. Removing B should make C next in line.
      const fromA = accept(servers[0])
      torrent.addPeer(a)
      const active = await fromA
      await once(active, 'data', { signal })

      const fromB = accept(servers[1])
      const next = Promise.race([fromB, accept(servers[2])])
      torrent.addPeer(b)
      torrent.addPeer(c)
      torrent.removePeer(b)
      if (readd) t.ok(torrent.addPeer(b), 'the same address can be queued again')

      active.destroy()
      const second = await next
      if (readd) {
        second.destroy()
        await fromB
      }
      t.deepEqual(dials, readd ? ['A', 'C', 'B'] : ['A', 'C'], 'C gets the freed slot')
    } finally {
      client.destroy()
      for (const socket of sockets) socket.destroy()
      for (const server of servers) server.close()
    }
  })
}
