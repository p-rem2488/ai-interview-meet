const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');
const AdmZip = require('adm-zip');

// Downloads the face-api.js master zip from GitHub and extracts the `weights/` folder
// into public/weights. Use `npm run setup-weights` from the project root.

// Use codeload endpoint which returns a direct zip 200 response
const REPO_ZIP_URL = 'https://codeload.github.com/justadudewhohacks/face-api.js/zip/refs/heads/master';
const tmpZip = path.join(os.tmpdir(), 'faceapi-master.zip');
const outDir = path.join(__dirname, '..', 'public', 'weights');

function downloadZip(url, dest) {
  return new Promise((resolve, reject) => {
    const file = fs.createWriteStream(dest);
    console.log('Downloading', url);
    https.get(url, (res) => {
      if (res.statusCode !== 200) {
        return reject(new Error('Failed to download zip, status: ' + res.statusCode));
      }
      res.pipe(file);
      file.on('finish', () => file.close(resolve));
    }).on('error', (err) => {
      fs.unlink(dest, () => {});
      reject(err);
    });
  });
}

(async () => {
  try {
    if (!fs.existsSync(path.join(__dirname, '..', 'public'))) {
      fs.mkdirSync(path.join(__dirname, '..', 'public'));
    }
    if (!fs.existsSync(outDir)) {
      fs.mkdirSync(outDir, { recursive: true });
    }

  await downloadZip(REPO_ZIP_URL, tmpZip);
    console.log('Download complete, extracting...');

    const zip = new AdmZip(tmpZip);
    const entries = zip.getEntries();

    let extracted = 0;
    entries.forEach((entry) => {
      // entryName examples: "face-api.js-master/weights/ssd_mobilenetv1_model-weights_manifest.json"
      const name = entry.entryName;
      const weightsMarker = '/weights/';
      if (name.includes(weightsMarker) && !entry.isDirectory) {
        const idx = name.indexOf(weightsMarker);
        const relPath = name.substring(idx + weightsMarker.length);
        const outPath = path.join(outDir, relPath);
        const outDirPath = path.dirname(outPath);
        if (!fs.existsSync(outDirPath)) {
          fs.mkdirSync(outDirPath, { recursive: true });
        }
        fs.writeFileSync(outPath, entry.getData());
        extracted += 1;
        console.log('Extracted', relPath);
      }
    });

    // cleanup tmp zip
    try { fs.unlinkSync(tmpZip); } catch (e) { /* ignore */ }

    if (extracted === 0) {
      console.warn('No weight files were extracted. Please check the repository or network access.');
      process.exitCode = 2;
      return;
    }

    console.log(`Done. Extracted ${extracted} files into ${outDir}`);
    console.log('You can now run `npm run dev` and the frontend should load models from /weights.');
  } catch (err) {
    console.error('Failed to setup weights:', err);
    process.exitCode = 1;
  }
})();
