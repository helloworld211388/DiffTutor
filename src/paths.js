const path = require("node:path");
const fs = require("node:fs/promises");

// Canonicalize the workspace prefix only. Resolving an individual file here
// would turn symlinks into ordinary files before the capture safety checks.
async function relativeFile(root, file, folder) {
  if (folder) {
    const base = folder.uri.fsPath;
    const local = path.relative(base, file);
    if (local.startsWith(".." + path.sep) || path.isAbsolute(local)) return "";
    file = path.join(await fs.realpath(base), local);
  }
  return path.relative(root, file).split(path.sep).join("/");
}

module.exports = { relativeFile };
