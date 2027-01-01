import fs from 'fs'
import net from 'net'
import test from 'tape'
import fixtures from 'webtorrent-fixtures'
import MemoryChunkStore from 'memory-chunk-store'
import WebTorrent from '../../index.js'

const leavesContentPath = fixtures.leaves.contentPath

function createClient (opts = {}) {
  return new WebTorrent({
    dht: false,
    tracker: false,
    lsd: false,
    utp: false,
    ...opts
  })
}

function runTransferTest (t, seederLevel, downloaderLevel, expectedMethod) {
  const seeder = createClient({ secure: seederLevel })
  const downloader = createClient({ secure: downloaderLevel })

  seeder.on('error', err => { t.fail(err) })
  seeder.on('warning', err => { t.fail(err) })
  downloader.on('error', err => { t.fail(err) })
  downloader.on('warning', err => { t.fail(err) })

  const torrent1 = seeder.add(fixtures.leaves.parsedTorrent, { store: MemoryChunkStore })

  torrent1.on('ready', () => {
    torrent1.load(fs.createReadStream(leavesContentPath), err => {
      t.error(err, 'seeder loaded content')

      const torrent2 = downloader.add(fixtures.leaves.parsedTorrent.infoHash, { store: MemoryChunkStore })

      torrent2.on('infoHash', () => {
        torrent2.addPeer(`127.0.0.1:${seeder.torrentPort}`)
      })

      let wiresChecked = 0
      torrent2.on('wire', wire => {
        wiresChecked++
        if (expectedMethod != null) {
          t.ok(wire._cryptoHandshakeDone, 'crypto handshake completed on wire ' + wiresChecked)
          t.equal(wire._encryptionMethod, expectedMethod, 'wire ' + wiresChecked + ' uses encryption method ' + expectedMethod)
        }
      })

      torrent2.on('done', () => {
        t.pass('download completed (seeder=' + seederLevel + ', downloader=' + downloaderLevel + ')')
        downloader.destroy(() => seeder.destroy())
      })
    })
  })
}

test('PE/MSE: no encryption with secure: 0+0', t => {
  t.plan(2)
  runTransferTest(t, 0, 0, null)
})

test('PE/MSE: encrypted transfer with secure: 2+2', t => {
  t.plan(4)
  runTransferTest(t, 2, 2, 2)
})

test('PE/MSE: encrypted transfer with secure: 1+1 (prefer plaintext)', t => {
  t.plan(4)
  runTransferTest(t, 1, 1, 1)
})

test('PE/MSE: encrypted seeder=2 accepts plain downloader=0', t => {
  t.plan(2)
  runTransferTest(t, 2, 0, null)
})

test('PE/MSE: encrypted seeder=1 accepts plain downloader=0', t => {
  t.plan(2)
  runTransferTest(t, 1, 0, null)
})

test('PE/MSE: plain seeder=0 accepts encrypted downloader=1 (initiator fallback)', t => {
  t.plan(2)
  runTransferTest(t, 0, 1, null)
})

test('PE/MSE: mixed secure: 1+2 (initiator offers both, responder RC4)', t => {
  t.plan(4)
  runTransferTest(t, 2, 1, 2)
})

test('PE/MSE: mixed secure: 2+1 (initiator RC4 only, responder accepts RC4)', t => {
  t.plan(4)
  runTransferTest(t, 1, 2, 2)
})

// A peer that does not support encryption closes the connection as soon as it
// receives the PE/MSE handshake. With utp enabled a TCP dial must be retried
// over TCP, not switched back to uTP.
test('PE/MSE: plaintext fallback keeps the transport that failed', t => {
  const connections = []
  const server = net.createServer(sock => {
    connections.push(sock)
    sock.on('error', () => {})
    sock.once('data', () => sock.destroy())
  })

  server.listen(0, '127.0.0.1', () => {
    const client = createClient({ utp: true, secure: 1 })
    const torrent = client.add(fixtures.leaves.parsedTorrent.infoHash, { store: MemoryChunkStore })
    const addr = `127.0.0.1:${server.address().port}`

    let done = false
    const finish = () => {
      if (done) return
      done = true
      clearTimeout(timer)
      clearInterval(check)
      for (const sock of connections) sock.destroy()
      client.destroy(() => server.close(() => t.end()))
    }

    const timer = setTimeout(() => {
      t.fail('no plaintext redial over the failed transport')
      finish()
    }, 10_000)

    torrent.on('infoHash', () => {
      // Dial over TCP, like after the uTP retries were exhausted
      torrent._addPeer(addr, 'tcp', 'manual')
    })

    const check = setInterval(() => {
      if (connections.length < 2) return
      t.pass('redialled over TCP')
      finish()
    }, 50)
  })
})

// Some peers accept the connection but stop answering the PE/MSE handshake
// without closing the socket (seen with uTP), so only the handshake timeout
// ends the attempt. The plaintext fallback must still run in that case.
test('PE/MSE: plaintext fallback runs on handshake timeout', t => {
  const connections = []
  const server = net.createServer(sock => {
    connections.push(sock)
    sock.on('error', () => {})
    sock.on('data', () => {}) // never answer the handshake, never close
  })

  server.listen(0, '127.0.0.1', () => {
    const client = createClient({ utp: true, secure: 1 })
    const torrent = client.add(fixtures.leaves.parsedTorrent.infoHash, { store: MemoryChunkStore })
    const addr = `127.0.0.1:${server.address().port}`

    let done = false
    let timeoutSimulated = false
    const finish = () => {
      if (done) return
      done = true
      clearTimeout(timer)
      clearInterval(check)
      for (const sock of connections) sock.destroy()
      client.destroy(() => server.close(() => t.end()))
    }

    const timer = setTimeout(() => {
      t.fail('no plaintext redial after the handshake timeout')
      finish()
    }, 10_000)

    torrent.on('infoHash', () => {
      torrent._addPeer(addr, 'tcp', 'manual')
    })

    const check = setInterval(() => {
      const peer = torrent._peers.get(addr)
      if (!timeoutSimulated && peer && peer.connected) {
        timeoutSimulated = true
        // Same call Peer#startHandshakeTimeout() makes when it fires
        peer.destroy(new Error('handshake timeout'))
      }
      if (connections.length < 2) return
      t.pass('redialled over the failed transport')
      finish()
    }, 50)
  })
})
