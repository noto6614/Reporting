// Menyalin library PowerPoint ke folder publik saat build, supaya file PPT dibuat di browser.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const src = path.join(root, 'node_modules', 'pptxgenjs', 'dist', 'pptxgen.bundle.js');
const dest = path.join(root, 'public', 'static', 'vendor', 'pptxgen.bundle.js');
fs.mkdirSync(path.dirname(dest), {recursive: true});
fs.copyFileSync(src, dest);
console.log('pptxgenjs disalin ke', path.relative(process.cwd(), dest));
