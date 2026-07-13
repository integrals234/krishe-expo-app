import { Model } from '@nozbe/watermelondb';
import { text, field, readonly, date } from '@nozbe/watermelondb/decorators';

/**
 * WatermelonDB model for locally queued kiln batches (plain JSON from firmware).
 */
export class LocalKilnBatch extends Model {
  static table = 'local_kiln_batches';

  @text('batch_name') batchName!: string;
  @text('kiln_id') kilnId!: string;
  @text('source_filename') sourceFilename!: string;
  @text('created_at') createdAt!: string;
  @field('duration_seconds') durationSeconds!: number;
  @field('latitude') latitude!: number;
  @field('longitude') longitude!: number;
  @text('data_points_json') dataPointsJson!: string;
  @field('is_synced') isSynced!: boolean;
  @readonly @date('received_at') receivedAt!: Date;
}
