import test from 'tape'
import File from '../lib/file.js'

test('file progress includes the last piece when the file ends on a piece boundary', t => {
  const torrent = {
    pieceLength: 100,
    lastPieceLength: 50,
    pieces: new Array(3),
    bitfield: { get: () => true }
  }

  for (const [offset, length] of [[0, 200], [150, 50], [200, 50]]) {
    const file = new File(torrent, { name: 'file.bin', path: 'file.bin', offset, length })
    t.equal(file.downloaded, length, `counts all bytes for the file at offset ${offset}`)
    t.equal(file.progress, 1, `reports complete progress for the file at offset ${offset}`)
  }

  t.end()
})
