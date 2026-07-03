import { Column, Entity, PrimaryColumn } from 'typeorm';

/**
 * One row per category-per-day (seqKey = "<CATEGORY_CODE>-<YYMMDD>").
 * The row is the serialization point that makes Order ID generation
 * safe under concurrent order creation — see OrderIdService.
 */
@Entity('order_sequences')
export class OrderSequence {
  @PrimaryColumn({ name: 'seq_key', length: 20 })
  seqKey: string;

  @Column({ name: 'current_value', type: 'int', default: 0 })
  currentValue: number;
}
