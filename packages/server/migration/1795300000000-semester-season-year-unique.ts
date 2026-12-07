import { MigrationInterface, QueryRunner } from 'typeorm';

const IDX = 'IDX_semester_model_season_year';

export class semesterSeasonYearUnique1795300000000
  implements MigrationInterface
{
  name = 'semesterSeasonYearUnique1795300000000';

  // NOTE: duplicates are not merged here because courses point at them; the operator must repoint courses and delete the extras
  public async up(queryRunner: QueryRunner): Promise<void> {
    const dups: { season: string; year: number; ids: number[] }[] =
      await queryRunner.query(
        `SELECT season, year, array_agg(id ORDER BY id) AS ids FROM "semester_model" GROUP BY season, year HAVING COUNT(*) > 1 LIMIT 5`,
      );
    if (dups.length > 0) {
      throw new Error(
        `Cannot add the unique (season, year) index: duplicate semesters exist, merge them first (move their courses to one id, delete the rest): ${dups
          .map((d) => `${d.season} ${d.year} ids ${d.ids.join('/')}`)
          .join(', ')}`,
      );
    }
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "${IDX}" ON "semester_model" ("season", "year")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "public"."${IDX}"`);
  }
}
