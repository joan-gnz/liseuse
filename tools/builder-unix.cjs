// Mac and Chromebook installers: same settings as package.json, but electron-builder fetches Electron itself
// (package.json points to the Windows copy already in node_modules).
const { electronDist, ...build } = require('../package.json').build;
module.exports = build;
