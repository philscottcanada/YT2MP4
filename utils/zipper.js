const archiver = require('archiver');
const fs = require('fs');
const path = require('path');

/**
 * Sanitizes a filename for filesystem safety.
 * @param {string} name - The original filename.
 * @returns {string} - The sanitized filename.
 */
function sanitizeFilename(name) {
  return name.replace(/[^a-zA-Z0-9_\-\.]/g, '_').substring(0, 100);
}

/**
 * Creates a ZIP archive of given file paths.
 * @param {string[]} filePaths - The files to include in the ZIP.
 * @param {string} outputDir - The directory where the ZIP should be saved.
 * @param {string} baseName - The base name for the ZIP file (e.g. video title).
 * @returns {Promise<string>} - The full path to the created ZIP file.
 */
function createZip(filePaths, outputDir, baseName) {
  return new Promise((resolve, reject) => {
    const safeName = sanitizeFilename(baseName);
    const zipPath = path.join(outputDir, `${safeName}.zip`);
    const output = fs.createWriteStream(zipPath);
    const archive = archiver('zip', { zlib: { level: 0 } }); // No compression for video files

    output.on('close', () => resolve(zipPath));
    archive.on('error', (err) => reject(err));

    archive.pipe(output);

    filePaths.forEach(filePath => {
      archive.file(filePath, { name: path.basename(filePath) });
    });

    archive.finalize();
  });
}

module.exports = { createZip };
