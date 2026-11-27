export function sendAssetBytes(request, response, {bytes, mimeType}) {
  const size = bytes.length;
  response.setHeader('Accept-Ranges', 'bytes');
  response.setHeader('Content-Type', mimeType);
  const range = request.method === 'GET' && /^bytes=(\d*)-(\d*)$/i.exec(request.headers.range ?? '');

  if (range && (range[1] || range[2])) {
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;

    if (start > end || start >= size) {
      response.writeHead(416, {'Content-Range': `bytes */${size}`, 'Content-Length': 0});
      response.end();
      return;
    }

    response.writeHead(206, {'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1});
    response.end(bytes.subarray(start, end + 1));
    return;
  }

  response.writeHead(200, {'Content-Length': size});
  response.end(request.method === 'HEAD' ? undefined : bytes);
}
