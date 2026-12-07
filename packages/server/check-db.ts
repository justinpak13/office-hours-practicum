import { ormconfig } from './ormconfig';

// NOTE: resolves the URL via ormconfig, so it matches what the TypeORM CLI uses
const name = new URL((ormconfig as { url: string }).url).pathname.slice(1);
if (!['dev', 'test'].includes(name)) {
  console.error(
    `Refusing to drop database "${name}": only "dev" and "test" may be reset.`,
  );
  process.exit(1);
}
