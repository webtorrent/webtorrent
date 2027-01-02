import net from 'net'
import test from 'tape'
import fixtures from 'webtorrent-fixtures'
import MemoryChunkStore from 'memory-chunk-store'
import WebTorrent from '../../index.js'
import utp from '../../lib/utp.cjs'

test('client.localAddress binds TCP and uTP listeners', t => {
  t.plan(4)

  const client = new WebTorrent({
    dht: false,
    tracker: false,
    lsd: false,
    natUpnp: false,
    natPmp: false,
    utp: true,
    localAddress: '127.0.0.1'
  })
  client.on('error', err => { t.fail(err) })
  client.on('warning', err => { t.fail(err) })

  client.on('listening', () => {
    t.equal(client.localAddress, '127.0.0.1')
    t.equal(client.address().address, '127.0.0.1')
    if (client.utp) {
      t.equal(client._utpServer.address().address, '127.0.0.1')
    } else {
      t.pass('uTP not supported')
    }
    client.destroy(err => { t.error(err, 'client destroyed') })
  })
})

test('client.localAddress binds outgoing TCP peer connections', t => {
  t.plan(2)

  let client

  const server = net.createServer(socket => {
    t.equal(socket.remoteAddress, '127.0.0.2')
    socket.destroy()
    server.close()
    client.destroy(err => { t.error(err, 'client destroyed') })
  })

  server.listen(0, '127.0.0.1', () => {
    client = new WebTorrent({
      dht: false,
      tracker: false,
      lsd: false,
      natUpnp: false,
      natPmp: false,
      utp: false,
      localAddress: '127.0.0.2'
    })
    client.on('error', err => { t.fail(err) })
    client.on('warning', err => { t.fail(err) })

    client.on('listening', () => {
      const torrent = client.add(fixtures.leaves.parsedTorrent.infoHash, { store: MemoryChunkStore })
      torrent.on('infoHash', () => {
        torrent.addPeer(`127.0.0.1:${server.address().port}`)
      })
    })
  })
})

test('client.localAddress binds the DHT UDP socket', t => {
  t.plan(2)

  const client = new WebTorrent({
    dht: { bootstrap: false },
    tracker: false,
    lsd: false,
    natUpnp: false,
    natPmp: false,
    localAddress: '127.0.0.1'
  })
  client.on('error', err => { t.fail(err) })
  client.on('warning', err => { t.fail(err) })

  client.dht.once('listening', () => {
    t.equal(client.dht.address().address, '127.0.0.1')
    client.destroy(err => { t.error(err, 'client destroyed') })
  })
})

test('client.localAddress binds outgoing uTP peer connections', t => {
  t.plan(2)

  let client

  const server = utp.createServer()
  server.on('connection', conn => {
    t.equal(conn.remoteAddress, '127.0.0.2')
    conn.destroy()
    server.close()
    client.destroy(err => { t.error(err, 'client destroyed') })
  })

  server.listen(0, '127.0.0.1', () => {
    client = new WebTorrent({
      dht: false,
      tracker: false,
      lsd: false,
      natUpnp: false,
      natPmp: false,
      utp: true,
      localAddress: '127.0.0.2'
    })
    client.on('error', err => { t.fail(err) })
    client.on('warning', err => { t.fail(err) })

    client.on('listening', () => {
      const torrent = client.add(fixtures.leaves.parsedTorrent.infoHash, { store: MemoryChunkStore })
      torrent.on('infoHash', () => {
        torrent.addPeer(`127.0.0.1:${server.address().port}`)
      })
    })
  })
})

test('client.localAddress uTP fallback does not leak when binding fails', t => {
  t.plan(3)

  let connections = 0
  let client

  const server = utp.createServer()
  server.on('connection', conn => {
    connections += 1
    conn.destroy()
  })

  server.listen(0, '127.0.0.1', () => {
    client = new WebTorrent({
      dht: false,
      tracker: false,
      lsd: false,
      natUpnp: false,
      natPmp: false,
      utp: false,
      localAddress: '127.0.0.2'
    })
    client.on('error', err => { t.fail(err) })
    client.on('warning', err => { t.fail(err) })

    client.on('listening', () => {
      // Simulate uTP enabled before its server is bound, then a broken tunnel IP
      client.utp = true
      client.localAddress = '192.0.2.55'

      const torrent = client.add(fixtures.leaves.parsedTorrent.infoHash, { store: MemoryChunkStore })
      torrent.on('infoHash', () => {
        torrent.addPeer(`127.0.0.1:${server.address().port}`)

        setTimeout(() => {
          t.equal(connections, 0, 'server received no connection')
          t.equal(torrent._peers.size, 0, 'failed peer was destroyed')
          server.close()
          client.destroy(err => { t.error(err, 'client destroyed') })
        }, 250)
      })
    })
  })
})

test('client.localAddress IPv6 disables uTP and binds TCP to ::1', t => {
  t.plan(3)

  const client = new WebTorrent({
    dht: false,
    tracker: false,
    lsd: false,
    natUpnp: false,
    natPmp: false,
    utp: true,
    localAddress: '::1'
  })
  client.on('error', err => { t.fail(err) })
  client.on('warning', err => { t.fail(err) })

  client.on('listening', () => {
    t.equal(client.utp, false)
    t.equal(client.address().address, '::1')
    client.destroy(err => { t.error(err, 'client destroyed') })
  })
})
