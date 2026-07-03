import { Injectable } from '@nestjs/common';
import { QueryRunner } from 'typeorm';

/**
 * Generates human-readable, collision-proof Order IDs.
 *
 * Format: {CATEGORY:3}-{PRODUCT:3}-{YYMMDD}-{SEQ:4}
 * Example: ELE-WIR-260703-0001
 *
 * Uniqueness comes from an atomic per-category-per-day counter row in
 * `order_sequences`, incremented via a single `INSERT ... ON DUPLICATE KEY
 * UPDATE` statement executed inside the caller's transaction. See README
 * for the full explanation of why this is safe under concurrent requests.
 */
@Injectable()
export class OrderIdService {
  async generate(
    queryRunner: QueryRunner,
    category: string,
    productName: string,
  ): Promise<string> {
    const categoryCode = this.deriveCode(category);
    const productCode = this.deriveCode(productName);
    const datePart = this.formatDate(new Date());
    const seqKey = `${categoryCode}-${datePart}`;

    await queryRunner.query(
      `INSERT INTO order_sequences (seq_key, current_value) VALUES (?, 1)
       ON DUPLICATE KEY UPDATE current_value = current_value + 1`,
      [seqKey],
    );

    const rows: Array<{ current_value: number }> = await queryRunner.query(
      `SELECT current_value FROM order_sequences WHERE seq_key = ?`,
      [seqKey],
    );
    const sequence = rows[0].current_value;
    const seqPart = String(sequence).padStart(4, '0');

    return `${categoryCode}-${productCode}-${datePart}-${seqPart}`;
  }

  private deriveCode(text: string): string {
    const cleaned = text.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
    return cleaned.padEnd(3, 'X').slice(0, 3);
  }

  private formatDate(date: Date): string {
    const yy = String(date.getFullYear()).slice(-2);
    const mm = String(date.getMonth() + 1).padStart(2, '0');
    const dd = String(date.getDate()).padStart(2, '0');
    return `${yy}${mm}${dd}`;
  }
}
