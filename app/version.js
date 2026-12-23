// Loaded by Expo's configuration and by tests. Keep it free of Expo imports.

/**
 * Turn the root package version into store versions. A build number grows
 * with every version, and a release is newer than its own prereleases, so
 * Android accepts each later build as an update.
 * @param {string} version
 */
function mobileVersion(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?$/.exec(version);
  if (!match) throw Error(`Unsupported version ${version}`);
  const [major, minor, patch] = match.slice(1, 4).map(Number);
  // Android rejects a versionCode above 2100000000.
  if (major > 209 || minor > 999 || patch > 999)
    throw Error(`Version ${version} does not fit a build number`);
  return {
    // iOS (untested) allows only three integers here.
    release: `${major}.${minor}.${patch}`,
    code: ((major * 1000 + minor) * 1000 + patch) * 10 + (match[4] ? 0 : 9),
  };
}

module.exports = { mobileVersion };
