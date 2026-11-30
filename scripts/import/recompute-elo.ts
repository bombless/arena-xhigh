import { loadConfig, openDatabase, recomputeAllRatings } from '@hma/api';

function parseScope(argv: string[]): 'real' | 'demo' | 'all' {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--scope' && argv[i + 1]) {
      const val = argv[i + 1];
      if (val === 'real' || val === 'demo' || val === 'all') {
        return val;
      }
    }
  }
  return 'all';
}

function main() {
  const scope = parseScope(process.argv.slice(2));
  const config = loadConfig();
  const db = openDatabase({
    databasePath: config.databasePath,
    initialEloRating: config.eloInitialRating,
  });

  try {
    const result = recomputeAllRatings(db, config, scope);
    console.log(
      JSON.stringify(
        {
          scope,
          initialRating: config.eloInitialRating,
          kFactor: config.eloKFactor,
          ...result,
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
