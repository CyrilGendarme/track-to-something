// Expo defaults plus the linked TypeScript packages that live outside this folder: the
// analysis core, the WebGL visual engine (both in this monorepo) and the shared Popuri kit.
// They resolve React / React Native from this app's node_modules only (the kit has dev copies,
// which must never be bundled: two Reacts break hooks).
const path = require("path");
const { getDefaultConfig } = require("expo/metro-config");

const config = getDefaultConfig(__dirname);

const CORE_DIR = path.resolve(__dirname, "../../packages/core");
const VISUALS_DIR = path.resolve(__dirname, "../../packages/visuals");
const KIT_DIR = path.resolve(__dirname, "../../../popuri-kit");
const ROOT_NM = path.resolve(__dirname, "../../node_modules");

config.watchFolders = [CORE_DIR, VISUALS_DIR, KIT_DIR];
config.resolver.nodeModulesPaths = [path.resolve(__dirname, "node_modules")];
config.resolver.disableHierarchicalLookup = true;
const escape = (p) => p.replace(/[/\\\\]/g, "[/\\\\]").replace(/\./g, "\\.");
config.resolver.blockList = [
  new RegExp(`${escape(KIT_DIR)}[/\\\\]node_modules[/\\\\].*`),
  new RegExp(`${escape(ROOT_NM)}[/\\\\].*`),
];
config.resolver.unstable_enablePackageExports = true;

module.exports = config;
