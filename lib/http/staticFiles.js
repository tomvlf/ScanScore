'use strict';

/* Static file serving: the vendor scripts and the files under public/, path-
   contained under public/. One instance per app. */

const fs = require('node:fs');
const path = require('node:path');

function createStaticFiles(ctx) {
  const { config, sec } = ctx;

  function handle(req, res) {
    let u = req.url.split('?')[0];
    if (u === '/') u = '/index.html';
    if (Object.hasOwn(config.vendorFiles, u)) {
      sec.sec(res, 'text/javascript; charset=utf-8');
      const vendor = fs.createReadStream(config.vendorFiles[u]);
      vendor.on('error', error => {
        sec.log('error', 'vendor_read_failed', { message: error.message });
        if (!res.headersSent) {
          res.writeHead(500);
          res.end();
        } else res.destroy();
      });
      return vendor.pipe(res);
    }
    const f = path.normalize(path.join(config.publicDir, u));
    if (!f.startsWith(config.publicDir + path.sep)) {
      sec.sec(res);
      res.writeHead(403);
      return res.end();
    }
    const types = {
      '.html': 'text/html; charset=utf-8',
      '.js': 'text/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.webmanifest': 'application/manifest+json; charset=utf-8',
      '.png': 'image/png',
      '.svg': 'image/svg+xml',
      '.woff2': 'font/woff2'
    };
    sec.sec(res, types[path.extname(f)] || 'application/octet-stream');
    fs.stat(f, (e, s) => {
      if (e || !s.isFile()) {
        res.writeHead(404);
        res.end();
      } else {
        const stream = fs.createReadStream(f);
        stream.on('error', error => {
          sec.log('warning', 'static_read_failed', { message: error.message });
          if (!res.headersSent) {
            res.writeHead(404);
            res.end();
          } else res.destroy();
        });
        stream.pipe(res);
      }
    });
  }

  return { handle };
}

module.exports = { createStaticFiles };
