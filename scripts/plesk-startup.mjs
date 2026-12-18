// Preserve the emitted startup code even if a proxy rewrites inline HTML.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const root = 'apps/web/dist';
for (const path of readdirSync(root, {recursive:true}).filter(p => p.endsWith('.html'))) {
  const html = readFileSync(join(root,path),'utf8');
  const output = html.replace(/<script( type="module")?>([\s\S]*?)<\/script>/g, (_, type, code) => {
    const hash = createHash('sha256').update(code).digest('base64');
    if (!html.includes('sha256-' + hash)) throw new Error('Unrecognized startup script in ' + path);
    const name = 'start-' + Buffer.from(hash,'base64').toString('hex').slice(0,20) + '.js';
    writeFileSync(join(root,'_astro',name),code);
    return '<script data-cfasync="false"' + (type || '') + ' src="/_astro/' + name + '" integrity="sha256-' + hash + '"></script>';
  });
  writeFileSync(join(root,path),output);
}
