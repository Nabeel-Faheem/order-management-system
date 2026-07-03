import { ConfigService } from '@nestjs/config';
import { TypeOrmModuleOptions } from '@nestjs/typeorm';
import { User } from '../users/entities/user.entity';
import { Product } from '../products/entities/product.entity';
import { Order } from '../orders/entities/order.entity';
import { OrderItem } from '../orders/entities/order-item.entity';
import { OrderSequence } from '../orders/entities/order-sequence.entity';

export function buildTypeOrmConfig(config: ConfigService): TypeOrmModuleOptions {
  return {
    type: 'mysql',
    host: config.get<string>('DB_HOST'),
    port: config.get<number>('DB_PORT'),
    username: config.get<string>('DB_USER'),
    password: config.get<string>('DB_PASSWORD'),
    database: config.get<string>('DB_NAME'),
    entities: [User, Product, Order, OrderItem, OrderSequence],
    // synchronize: true is used instead of migrations given the same-day
    // deadline for this take-home assignment. In a production system this
    // would be replaced with versioned TypeORM migrations.
    synchronize: true,
  };
}
