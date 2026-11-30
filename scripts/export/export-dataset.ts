import fs from 'node:fs';
import path from 'node:path';
import { exportDatasetJson, exportVotesCsv, loadConfig, openDatabase } from '@hma/api';
import type { DatasetScope } from '@hma/shared';

function parseArgs(argv: string[]): { scope: DatasetScope; outDir: string } {
  let scope: DatasetScope = 'real';
  let outDir = '';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--scope' && argv[i + 1]) {
      const val = argv[i + 1];
      if (val === 'real' || val === 'demo') scope = val;
      i++;
    } else if (argv[i] === '--out' && argv[i + 1]) {
      outDir = argv[i + 1]!;
      i++;
    }
  }
  const timestamp = new Date().toISOString().replaceAll(':', '-').replace(/\..+$/, '');
  const resolvedOut = outDir
    ? path.resolve(outDir)
    : path.resolve(process.cwd(), 'data', 'exports', `${scope}-${timestamp}`);
  return { scope, outDir: resolvedOut };
}

function main() {
  const { scope, outDir } = parseArgs(process.argv.slice(2));
  const config = loadConfig();
  const db = openDatabase({
    databasePath: config.databasePath,
    initialEloRating: config.eloInitialRating,
  });

  try {
    fs.mkdirSync(outDir, { recursive: true });
    const csv = exportVotesCsv(db, config, scope);
    const snapshot = exportDatasetJson(db, config, scope);

    const csvPath = path.join(outDir, 'votes.csv');
    const jsonPath = path.join(outDir, 'export.json');

    fs.writeFileSync(csvPath, csv, 'utf8');
    fs.writeFileSync(jsonPath, JSON.stringify(snapshot, null, 2), 'utf8');

    console.log(
      JSON.stringify(
        {
          scope,
          csvPath: path.relative(process.cwd(), csvPath),
          jsonPath: path.relative(process.cwd(), jsonPath),
          votesExported: Array.isArray(snapshot.votes) ? snapshot.votes.length : 0,
        },
        null,
        2,
      ),
    );
  } finally {
    db.close();
  }
}

main();
