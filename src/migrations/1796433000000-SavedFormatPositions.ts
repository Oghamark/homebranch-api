import { MigrationInterface, QueryRunner } from 'typeorm';

export class SavedFormatPositions1796433000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE saved_position_entity ADD COLUMN format varchar NULL, ADD COLUMN format_positions jsonb NULL',
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE saved_position_entity DROP COLUMN format_positions, DROP COLUMN format');
  }
}
