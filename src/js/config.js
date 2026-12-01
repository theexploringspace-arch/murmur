// config.js — deployment settings. tools/build.mjs --relay URL rewrites this
// (and the CSP in index.html) for local testing; production uses the values below.
export const RELAY_URL = 'https://relay.princeisgenius.com';
// Which build this is: 'web' (the website) or 'app' (the Android app). tools/build.mjs
// --target app rewrites it; nothing else should. See src/js/platform.js.
export const TARGET = 'web';
// The website's public address. The app uses it for links other people open (invite links),
// because the app's own address (https://app.murmur.princeisgenius.com/) only exists inside the app.
export const PUBLIC_URL = 'https://murmur.princeisgenius.com/';
