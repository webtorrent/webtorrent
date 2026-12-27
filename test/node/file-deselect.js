import { once } from 'node:events'
import { promisify } from 'node:util'
import MemoryChunkStore from 'memory-chunk-store'
import parseTorrent from 'parse-torrent'
import test from 'tape'
import WebTorrent from '../../index.js'

const pieceLength = 16 * 1024
const clientOpts = {
  torrentPort: { host: '127.0.0.1', port: 0 },
  tracker: false,
  dht: false,
  lsd: false,
  natUpnp: false,
  natPmp: false,
  utp: false,
  utPex: false
}

async function withFiles (lengths, opts, check) {
  const seed = new WebTorrent(clientOpts)
  const client = new WebTorrent(clientOpts)
  const files = lengths.map((length, i) => Object.assign(Buffer.alloc(length, i + 1), { name: String(i) }))
  const signal = AbortSignal.timeout(5000)

  try {
    const source = seed.seed(files, { name: 'files', announce: [], pieceLength, store: MemoryChunkStore })
    await once(source, 'seed', { signal })
    const metadata = await parseTorrent(source.torrentFile)
    if (opts.so) metadata.so = opts.so
    const store = new MemoryChunkStore(pieceLength, { length: metadata.length })
    if (opts.resume) await promisify(store.put.bind(store))(0, files[0].subarray(0, pieceLength))
    const torrent = client.add(metadata, { preloadedStore: store, deselect: opts.deselect })
    await once(torrent, 'ready', { signal })
    await check(torrent, async () => {
      const idle = once(torrent, 'idle', { signal })
      torrent.addPeer(`127.0.0.1:${seed.torrentPort}`)
      await idle
    })
  } finally {
    await Promise.all([seed, client].map(c => promisify(c.destroy.bind(c))()))
  }
}

test('file.deselect: keep the last piece of a selected download', async t => {
  // Piece 2 contains the end of the video and the start of the subtitles.
  await withFiles([3 * pieceLength - 1024, 2048], {}, async (torrent, download) => {
    const [video, subtitles] = torrent.files
    subtitles.deselect()
    await download()
    t.ok(video.done, 'video completed')
    t.ok(torrent.bitfield.get(2), 'downloaded the shared piece')
    t.notOk(torrent.bitfield.get(3), 'skipped the subtitle-only piece')
  })
})

test('file.deselect: preserve both ends, then release the last selection', async t => {
  await withFiles([1024, 2 * pieceLength, 1024], {}, torrent => {
    const [first, middle, last] = torrent.files
    middle.deselect()
    t.deepEqual([...torrent._selections].map(s => [s.from, s.to]), [[0, 0], [2, 2]])
    first.deselect()
    last.deselect()
    t.equal(torrent._selections.length, 0)
    middle.select()
    first.select()
    first.deselect()
    t.equal(torrent._selections.get(0).from, 0, 'the re-selected middle file needs piece 0')
  })
})

test('file.deselect: several files can share one piece', async t => {
  await withFiles([100, 100, 100], { deselect: true }, torrent => {
    const [first, middle, last] = torrent.files
    first.select()
    last.select()
    first.deselect()
    t.equal(torrent._selections.length, 1, 'last file still needs the piece')
    last.deselect()
    t.equal(torrent._selections.length, 0, 'unselected middle file does not keep it')
    first.select()
    torrent.deselect(0, 0)
    middle.select()
    middle.deselect()
    t.equal(torrent._selections.length, 0, 'no stale file selections after a torrent reset')
  })
})

test('file.deselect: respect the BEP 53 file list', async t => {
  await withFiles([pieceLength + 100, pieceLength], { so: [1] }, torrent => {
    t.deepEqual([...torrent._selections].map(s => [s.from, s.to]), [[1, 2]])
    torrent.files[1].deselect()
    t.equal(torrent._selections.length, 0, 'the excluded file does not keep the shared piece')
  })
})

test('file.deselect: range resets and re-selection do not leave stale boundaries', async t => {
  await withFiles([pieceLength + 100, pieceLength], {}, torrent => {
    const [first, last] = torrent.files
    torrent.deselect(0, 0)
    torrent.deselect(1, 2)
    last.select()
    last.deselect()
    t.equal(torrent._selections.length, 0, 'first file was deselected in two steps')
    t.throws(() => torrent.select(0, 3), /invalid selection/)
    first.select()
    first.deselect()
    t.equal(torrent._selections.length, 0, 'rejected selection did not change file state')
    torrent.once('interested', () => first.deselect())
    torrent.select(0, 2)
    t.deepEqual([...torrent._selections].map(s => [s.from, s.to]), [[1, 2]])
  })
})

test('file.deselect: a completed prefix must not skip the next shared piece', async t => {
  await withFiles([pieceLength + 100, pieceLength], { resume: true }, async (torrent, download) => {
    t.ok(torrent.bitfield.get(0), 'first piece verified from the store')
    torrent.files[0].deselect()
    const pending = torrent._selections.get(0)
    t.equal(pending.from + pending.offset, 1, 'the shared piece is next')
    await download()
    t.ok(torrent.files[1].done, 'the remaining file completed')
  })
})

test('file.deselect: aligned files do not share pieces', async t => {
  await withFiles([pieceLength, pieceLength], {}, torrent => {
    torrent.files[0].deselect()
    t.deepEqual([...torrent._selections].map(s => [s.from, s.to]), [[1, 1]])
  })
})
