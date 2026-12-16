// Forhåndsvisning af Visio-tegninger: konverterer .vsd/.vsdx til SVG/PDF med LibreOffice, hvis installeret.
const { execFile } = require('child_process');
const path = require('path');
const fs = require('fs');

const SOFFICE = process.env.SOFFICE_PATH || 'soffice';
function available() {
  return new Promise((res) => execFile(SOFFICE, ['--version'], { timeout: 15000 }, (err) => res(!err)));
}
// Returnerer filnavn på preview (i samme mappe) eller null
function convert(dir, storedName, format = 'pdf') {
  return new Promise((resolve) => {
    const src = path.join(dir, storedName);
    const outDir = path.join(dir, '.conv-' + storedName);
    fs.mkdirSync(outDir, { recursive: true });
    execFile(SOFFICE, ['--headless', '--norestore', `-env:UserInstallation=file:///tmp/lo-${process.pid}`, '--convert-to', format, '--outdir', outDir, src], { timeout: 120000 }, (err) => {
      try {
        const f = fs.readdirSync(outDir).find((x) => x.endsWith('.' + format));
        if (err || !f) { fs.rmSync(outDir, { recursive: true, force: true }); return resolve(null); }
        const name = storedName + '.preview.' + format;
        fs.renameSync(path.join(outDir, f), path.join(dir, name));
        fs.rmSync(outDir, { recursive: true, force: true });
        resolve(name);
      } catch { resolve(null); }
    });
  });
}
module.exports = { available, convert };
