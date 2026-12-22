const { resolve } = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");

const config = getDefaultConfig(__dirname);
// Bundle the shared modules from their own directories. The compiler can add
// helper imports to them, which resolve only from this package.
config.watchFolders = [
  ...(config.watchFolders ?? []),
  resolve(__dirname, "../client"),
  resolve(__dirname, "../ui"),
];
config.resolver.nodeModulesPaths = [resolve(__dirname, "node_modules")];

module.exports = config;
