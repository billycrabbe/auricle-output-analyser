// Writes tests/demo.html from index.html: the same page, paths one folder up, plus demo-boot.js
// (the mock LUNA session). Run after changing index.html: node tests/make-demo.mjs
import { readFileSync, writeFileSync } from 'node:fs';
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8')
  .replace('<title>Output Analyser</title>', '<title>Output Analyser (demo: mock LUNA session)</title>')
  .replaceAll('url(fonts/', 'url(../fonts/')
  .replace(/<script src="(?!http)([^"]+)"><\/script>/g, '<script src="../$1"></script>')
  .replace('<script src="../main.js"></script>', '<script src="demo-boot.js"></script>\n  <script src="../main.js"></script>');
writeFileSync(new URL('./demo.html', import.meta.url), html);
