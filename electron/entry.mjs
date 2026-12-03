/* Application entry point: the data-migration helper when asked for, Tado° Manager otherwise. */
if (process.argv.includes('--tadomngr-legacy-decrypt')) await import('./legacy-decrypt.mjs');
else await import('./main.mjs');
