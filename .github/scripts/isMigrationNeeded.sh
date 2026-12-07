set -e
# The output for this script is somewhat misleading in the success case; the
# migration:generate script will print a fail because there is no migration to generate.
# This is fine because you want there to be no migration generated. 

SUB='No changes in database schema were found'
{
  log=$(yarn migration:generate migration/CHECK 2>&1)
} || {
  echo "$log"
  if [[ "$log" == *"$SUB"* ]]; then
    echo 'NO MIGRATIONS NEEDED.'
    exit 0
  fi
  # NOTE: any other failure (e.g. DB connection) must not pass the check
  echo 'migration:generate failed for an unexpected reason.'
  exit 1
}

echo "$log"

# Check if migration file exists
if ls packages/server/migration/*-CHECK.ts 1> /dev/null 2>&1; then
  # NOTE: GITHUB_BASE_REF is set by the pull_request event
  BASE=${GITHUB_BASE_REF:-main}
  rm -f packages/server/migration/*-CHECK.ts
  git fetch origin "$BASE"
  FILE=$(git diff "origin/$BASE" --name-only packages/server/**/*.entity.ts | head -n 1)
  echo "File $FILE: TypeORM entities were changed. You must generate a migration with: yarn migration:generate migration/MIGRATION_NAME."
  exit 1
fi