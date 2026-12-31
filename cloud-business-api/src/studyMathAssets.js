'use strict';

const { readFile } = require('node:fs/promises');
const path = require('node:path');
const dist = path.dirname(require.resolve('katex'));
const shared = path.resolve(__dirname, '../../shared');
const js = 'application/javascript; charset=utf-8';

// Expose only the renderer and fonts shipped with this build.
async function studyMathAsset(name) {
  switch (name) {
    case 'math/katex.min.js':
      return { body: await readFile(path.join(dist, 'katex.min.js')), contentType: js };
    case 'math/katex.min.css': {
      const styles = await Promise.all([
        readFile(path.join(dist, 'katex.min.css')),
        readFile(path.join(shared, 'physicsKaTeX.css')),
      ]);
      return { body: Buffer.concat(styles), contentType: 'text/css; charset=utf-8' };
    }
    case 'math/physics.js': {
      const source = await readFile(path.join(shared, 'physicsKaTeX.js'), 'utf8');
      const body = Buffer.from('(function(){const module={exports:{}};\n' + source +
        '\nwindow.physicsKaTeX=module.exports;})();');
      return { body, contentType: js };
    }
    case 'math/LICENSE':
      return { body: await readFile(path.join(dist, '../LICENSE')), contentType: 'text/plain; charset=utf-8' };
    default: {
      const font = /^math\/fonts\/(KaTeX_[A-Za-z0-9-]+\.(woff2|woff|ttf))$/.exec(name);
      if (!font) return null;
      try {
        return { body: await readFile(path.join(dist, 'fonts', font[1])), contentType: 'font/' + font[2] };
      } catch (err) {
        if (err.code === 'ENOENT') return null;
        throw err;
      }
    }
  }
}

module.exports = { studyMathAsset };
