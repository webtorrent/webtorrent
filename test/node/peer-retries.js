import { EventEmitter } from 'events'
import net from 'net'
import { mock } from 'node:test'
import test from 'tape'
import Torrent from '../../lib/torrent.js'

function withSockets (utp, run) {
  const attempts = []
  function connect (transport, host) {
    const socket = new EventEmitter()
    socket.destroy = () => {}
    attempts.push({ transport, host, socket })
    return socket
  }

  const client = {
    maxConns: 1,
    utp,
    _utpServer: { connect: (port, host) => connect('utp', host) }
  }
  mock.method(net, 'connect', opts => connect('tcp', opts.host))
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const torrent = new Torrent(null, client, {})
    torrent.infoHash = '0'.repeat(40)
    run(torrent, attempts)
  } finally {
    mock.timers.reset()
    mock.restoreAll()
  }
}

test('only uTP peers fall back to TCP, and only once', t => {
  const tcp = ['tcp', 'tcp', 'tcp', 'tcp']
  for (const [addr, utp, expected] of [
    ['192.0.2.1:6881', true, ['utp', 'utp', 'utp', 'utp', ...tcp]],
    ['192.0.2.1:6881', false, tcp],
    ['[2001:db8::1]:6881', true, tcp]
  ]) {
    withSockets(utp, (torrent, attempts) => {
      torrent.addPeer(addr)
      // Each transport gets an initial attempt plus three delayed retries.
      for (const delay of [1000, 5000, 15000, 0, 1000, 5000, 15000, 0]) {
        const peer = torrent._peers.get(addr)
        if (!peer) break
        const socket = peer.conn
        socket.emit('error', new Error('connection refused'))
        socket.emit('close')
        mock.timers.tick(delay)
      }
      mock.timers.tick(60000)
      t.deepEqual(attempts.map(a => a.transport), expected)
      t.equal(torrent._peers.size, 0, 'exhausted peer is no longer scheduled')
      t.equal(torrent._numPending, 0, 'all pending slots released')
    })
  }
  t.end()
})

test('a timeout frees the last dial slot even with late socket events', t => {
  for (const late of ['close', 'error', 'connect']) {
    withSockets(false, (torrent, attempts) => {
      torrent.addPeer('192.0.2.1:6881')
      torrent.addPeer('192.0.2.2:6881')
      torrent.addPeer('192.0.2.3:6881')
      // The final retry will have no future timer to wake the queue.
      torrent._peers.get('192.0.2.1:6881').retries = 3
      mock.timers.tick(5000)
      const { socket } = attempts[0]
      if (late !== 'close') socket.emit(late, new Error('late error'))
      socket.emit('close')
      t.deepEqual(attempts.map(a => a.host), ['192.0.2.1', '192.0.2.2'], late)
      t.equal(torrent._numPending, 1, 'exactly one replacement dial')
      t.equal(torrent._numConns, 0, 'no connection to a destroyed peer')
    })
  }
  t.end()
})

test('dropped queued peers are skipped when the next slot opens', t => {
  withSockets(false, (torrent, attempts) => {
    torrent.addPeer('192.0.2.1:6881')
    torrent.addPeer('192.0.2.2:6881')
    torrent.addPeer('192.0.2.3:6881')
    torrent.removePeer('192.0.2.2:6881')
    attempts[0].socket.emit('error', new Error('connection refused'))
    attempts[0].socket.emit('close')
    t.deepEqual(attempts.map(a => a.host), ['192.0.2.1', '192.0.2.3'])
    t.equal(torrent._numPending, 1)
  })
  t.end()
})
