const http = require('http'), https = require('https');

http.createServer((req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET,POST,OPTIONS',
      'access-control-allow-headers': '*',
    });
    return res.end();
  }

  const proxy = https.request({
    hostname: 'developer.zhihu.com',
    path: req.url,
    method: req.method,
    headers: { ...req.headers, host: 'developer.zhihu.com' },
  }, (p) => {
    res.writeHead(p.statusCode, {
      ...p.headers,
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
    });
    p.pipe(res);
  });

  proxy.on('error', () => {
    res.writeHead(502, { 'access-control-allow-origin': '*' });
    res.end('proxy error');
  });
  req.pipe(proxy);
}).listen(8787, () => console.log('proxy on http://localhost:8787'));
