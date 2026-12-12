const path = require('node:path');
const { getDefaultConfig } = require('expo/metro-config');

// Share only the website's artwork, translations and framework-free helpers.
const config = getDefaultConfig(__dirname);
config.watchFolders.push(...['public', 'src/locales', 'src/lib'].map(dir => path.resolve(__dirname, '../client', dir)));
module.exports = config;
