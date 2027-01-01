import { once } from 'node:events'
import MemoryChunkStore from 'memory-chunk-store'
import test from 'tape'
import WebTorrent from '../../index.js'

const opts = {
  torrentPort: { host: '127.0.0.1', port: 0 },
  dht: false,
  tracker: false,
  lsd: false,
  natUpnp: false,
  natPmp: false,
  secure: 0,
  utp: false
}

for (const uploads of [false, 0, 1, undefined]) {
  test(`seed: first interested peer with uploads = ${uploads ?? 'default'}`, async t => {
    const seeder = new WebTorrent(opts)
    const downloader = new WebTorrent(opts)
    const signal = AbortSignal.timeout(10000)
    const data = new Uint8Array(16384).fill(42)

    try {
      const seed = seeder.seed(data, { name: 'data.bin', uploads, announce: [], store: MemoryChunkStore })
      await once(seed, 'seed', { signal })
      const torrent = downloader.add(seed.torrentFile, { store: MemoryChunkStore })
      await once(torrent, 'ready', { signal })

      const connected = once(seed, 'wire', { signal })
      torrent.addPeer(`127.0.0.1:${seeder.torrentPort}`)
      const [wire] = await connected
      if (!wire.peerInterested) await once(wire, 'interested', { signal })

      const disabled = uploads === false || uploads === 0
      t.equal(wire.amChoking, disabled, 'initial choke state respects the upload slots')

      // Let an unchoked peer finish before checking how much data was sent.
      if (!wire.amChoking && !torrent.done) await once(torrent, 'done', { signal })
      t.equal(wire.uploaded, disabled ? 0 : data.length, 'file bytes uploaded')
    } finally {
      await Promise.all([seeder, downloader].map(client => new Promise(resolve => client.destroy(resolve))))
    }
  })
}
