import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Order } from './entities/order.entity';
import { OrderItem } from './entities/order-item.entity';
import { OrderSequence } from './entities/order-sequence.entity';
import { Product } from '../products/entities/product.entity';
import { OrdersService } from './orders.service';
import { OrdersController } from './orders.controller';
import { OrderIdService } from './order-id.service';

@Module({
  imports: [TypeOrmModule.forFeature([Order, OrderItem, OrderSequence, Product])],
  controllers: [OrdersController],
  providers: [OrdersService, OrderIdService],
})
export class OrdersModule {}
