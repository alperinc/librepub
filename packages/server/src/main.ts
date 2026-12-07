/** Server entry point: `node dist/main.js` (configuration from LIBREPUB_* variables). */
import { loadConfig } from './config.js';
import { buildApp } from './app.js';
import { InlineRunner, ThreadRunner } from './runner.js';
import { tesseractVersion } from './tesseract.js';

const config = loadConfig();
const tesseract = config.tesseractPath ? await tesseractVersion(config.tesseractPath) : null;
const { app } = await buildApp(config, { runner: config.threads ? new ThreadRunner() : new InlineRunner(), tesseract, logger: true });
app.log.info({ tesseract, ai: config.ai ? config.ai.kind : null, tmpDir: config.tmpDir }, 'LibrePub server starting');

let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    app.log.info('Shutting down: cancelling jobs and deleting their files');
    void app.close().then(() => process.exit(0));
  });

await app.listen({ host: config.host, port: config.port });
