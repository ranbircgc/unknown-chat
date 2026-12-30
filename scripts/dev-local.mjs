import fs from 'node:fs/promises';
import path from 'node:path';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { build } from 'esbuild';

// A local-only fallback for platforms where the Wrangler dev proxy cannot start.
// All data is ephemeral and no account credentials or provider secrets are loaded.
const bundle = await build({entryPoints:['worker/index.ts'],bundle:true,format:'esm',target:'es2022',write:false,external:['cloudflare:workers']});
const mf = new Miniflare(convertV4MiniflareOptions({
  modules:true,script:bundle.outputFiles[0].text,compatibilityDate:'2026-11-04',
  host:'127.0.0.1',port:8787,bindings:{APP_ORIGIN:'http://localhost:5173'},
  d1Databases:{DB:'unknown-dev-ephemeral'},durableObjects:{
    MATCHMAKER:{className:'MatchmakerDO',useSQLite:true},
    SESSION_LIMITER:{className:'RateLimiterDO',useSQLite:true}
  }
}));
try {
  const db=await mf.getD1Database('DB');
  for (const file of (await fs.readdir('migrations')).sort().filter(f=>f.endsWith('.sql'))) {
    const sql=(await fs.readFile(path.join('migrations',file),'utf8')).replace(/^--.*$/gm,'');
    await db.batch(sql.split(';').map(x=>x.trim()).filter(Boolean).map(x=>db.prepare(x)));
  }
  const url=await mf.ready;
  if (url.port!=='8787') throw new Error('Expected local Worker port 8787; stop any conflicting service.');
  console.log('Ephemeral local Worker ready: '+url.origin+' (no cloud resources or secrets).');
  console.log('Run npm run dev in a second terminal; open http://localhost:5173.');
  await new Promise(resolve=>{process.once('SIGINT',resolve);process.once('SIGTERM',resolve);});
} finally {await mf.dispose();}
