// BACKUP do banco do app (Turso). SÓ LÊ o banco: nunca altera nada nele.
//
// Como usar (no terminal, dentro da pasta do projeto):
//   node scripts/backup-banco.js
//
// Ele lê o endereço e a chave do banco do arquivo .env.producao (que fica só no seu computador e o git ignora)
// ou das variáveis de ambiente. O arquivo .env.producao tem 2 linhas:
//   TURSO_URL=libsql://...
//   TURSO_TOKEN=...
// O backup vira um arquivo em backups/backup-AAAA-MM-DD-HHMMSS.json.
// ATENÇÃO: o backup tem dados pessoais dos alunos (nomes e e-mails, inclusive de responsáveis). Guarde só no seu
// computador (ou num lugar privado), nunca no GitHub nem em pastas compartilhadas.

const fs = require('fs');
const path = require('path');
const { createClient } = require('@libsql/client');

const arquivoEnv = path.join(__dirname, '..', process.env.ARQUIVO_ENV || '.env.producao');
if (fs.existsSync(arquivoEnv)) {
  fs.readFileSync(arquivoEnv, 'utf8').split(/\r?\n/).forEach((linha) => {
    const m = linha.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  });
}

const url = process.env.TURSO_URL;
const token = process.env.TURSO_TOKEN;
if (!url) {
  console.error('\n[ERRO] Não achei TURSO_URL. Crie o arquivo .env.producao (2 linhas: TURSO_URL=... e TURSO_TOKEN=...) e rode de novo.\n');
  process.exit(1);
}
if (/teste/i.test(url)) console.log('\n[AVISO] Este endereço parece ser o banco de TESTE (tem "teste" no nome). Se você queria o banco real, confira o .env.producao.\n');

// tabelas que se refazem sozinhas (cópia do Notion) não entram no backup
const IGNORAR = new Set(['cache_notion']);

(async () => {
  const db = createClient(url.startsWith('file:') ? { url } : { url, authToken: token });
  const tabelas = (await db.execute("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'libsql_%' AND name NOT LIKE '_litestream%' ORDER BY name")).rows
    .filter((t) => !IGNORAR.has(t.name));
  const indices = (await db.execute("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY name")).rows.map((i) => i.sql);

  const saida = { feito_em: new Date().toISOString(), banco: (() => { try { return new URL(url.replace(/^libsql:/, 'https:')).host || 'arquivo local'; } catch (e) { return 'arquivo local'; } })(), tabelas: {}, indices };
  console.log('\nLendo o banco (só leitura)...');
  for (const t of tabelas) {
    const linhas = (await db.execute(`SELECT * FROM "${t.name}"`)).rows.map((r) => ({ ...r }));
    saida.tabelas[t.name] = { sql: t.sql, linhas };
    console.log(`  ${t.name}: ${linhas.length} linha(s)`);
  }

  // confere: cada tabela, contada de novo, tem a mesma quantidade que foi guardada
  let ok = true;
  for (const t of tabelas) {
    const n = Number((await db.execute(`SELECT COUNT(*) AS n FROM "${t.name}"`)).rows[0].n);
    if (n !== saida.tabelas[t.name].linhas.length) { ok = false; console.error(`  [ATENÇÃO] ${t.name}: mudou durante a leitura (${n} agora). Rode o backup de novo.`); }
  }

  const pasta = path.join(__dirname, '..', 'backups');
  fs.mkdirSync(pasta, { recursive: true });
  const nome = 'backup-' + new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19) + '.json';
  const caminho = path.join(pasta, nome);
  fs.writeFileSync(caminho, JSON.stringify(saida));
  const kb = Math.ceil(fs.statSync(caminho).size / 1024);
  console.log(`\nBackup ${ok ? 'conferido e ' : ''}salvo: ${caminho} (${kb} KB)`);
  console.log('Guarde esse arquivo só no seu computador: ele tem dados pessoais dos alunos.\n');
  process.exit(ok ? 0 : 2);
})().catch((e) => { console.error('\n[ERRO] Não consegui ler o banco:', String(e.message || e).slice(0, 300), '\n'); process.exit(1); });
