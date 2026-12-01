'use strict';

const { app } = require('electron');
const brand = require('../src/main/brand');

app.setName('DROPs');
app.setPath('userData', brand.appDataDir());
app.whenReady().then(async () => {
  await require('../src/main/store').init();
  await require('../src/cli').main(process.argv.slice(2));
  app.exit(process.exitCode || 0);
}).catch((error) => {
  console.error(`Could not start the desktop-backed CLI: ${error.message}`);
  app.exit(1);
});
