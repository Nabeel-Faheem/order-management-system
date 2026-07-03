import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, QueryFailedError, QueryRunner, Repository } from 'typeorm';
import { Order } from './entities/order.entity';
import { OrderItem } from './entities/order-item.entity';
import { Product } from '../products/entities/product.entity';
import { CreateOrderDto } from './dto/create-order.dto';
import { QueryOrderDto } from './dto/query-order.dto';
import { UpdateOrderStatusDto } from './dto/update-order-status.dto';
import { OrderStatus } from './enums/order-status.enum';
import { OrderIdService } from './order-id.service';
import { buildPaginatedResult } from '../common/utils/paginate.util';
import { PaginatedResult } from '../common/interfaces/paginated-result.interface';

const MYSQL_DUPLICATE_ENTRY = 1062;
const MAX_ORDER_ID_ATTEMPTS = 3;
const SORTABLE_COLUMNS = ['id', 'orderId', 'status', 'totalAmount', 'createdAt'];

@Injectable()
export class OrdersService {
  constructor(
    @InjectRepository(Order)
    private readonly ordersRepository: Repository<Order>,
    private readonly dataSource: DataSource,
    private readonly orderIdService: OrderIdService,
  ) {}

  async create(userId: number, dto: CreateOrderDto): Promise<Order> {
    for (let attempt = 1; attempt <= MAX_ORDER_ID_ATTEMPTS; attempt++) {
      const queryRunner = this.dataSource.createQueryRunner();
      await queryRunner.connect();
      await queryRunner.startTransaction();

      try {
        const order = await this.createOrderInTransaction(queryRunner, userId, dto);
        await queryRunner.commitTransaction();
        return order;
      } catch (error) {
        await queryRunner.rollbackTransaction();

        const isDuplicateOrderId =
          error instanceof QueryFailedError &&
          (error as any).driverError?.errno === MYSQL_DUPLICATE_ENTRY;

        if (isDuplicateOrderId && attempt < MAX_ORDER_ID_ATTEMPTS) {
          const backoffMs = 50 * attempt + Math.random() * 50;
          await new Promise((resolve) => setTimeout(resolve, backoffMs));
          continue;
        }

        throw error;
      } finally {
        await queryRunner.release();
      }
    }

    throw new BadRequestException('Failed to generate a unique order id, please retry.');
  }

  private async createOrderInTransaction(
    queryRunner: QueryRunner,
    userId: number,
    dto: CreateOrderDto,
  ): Promise<Order> {
    const manager = queryRunner.manager;

    const orderItems: OrderItem[] = [];
    let totalAmount = 0;
    let primaryProduct: Product | null = null;

    for (const [index, itemDto] of dto.items.entries()) {
      const product = await manager
        .getRepository(Product)
        .createQueryBuilder('product')
        .setLock('pessimistic_write')
        .where('product.id = :id', { id: itemDto.productId })
        .getOne();

      if (!product) {
        throw new NotFoundException(`Product with id ${itemDto.productId} not found`);
      }

      if (product.stockQuantity < itemDto.quantity) {
        throw new BadRequestException(
          `Insufficient stock for product "${product.name}" (available: ${product.stockQuantity}, requested: ${itemDto.quantity})`,
        );
      }

      product.stockQuantity -= itemDto.quantity;
      await manager.save(product);

      const subtotal = Number(product.price) * itemDto.quantity;
      totalAmount += subtotal;

      const orderItem = manager.create(OrderItem, {
        productId: product.id,
        quantity: itemDto.quantity,
        unitPrice: product.price,
        subtotal,
      });
      orderItems.push(orderItem);

      if (index === 0) {
        primaryProduct = product;
      }
    }

    const orderId = await this.orderIdService.generate(
      queryRunner,
      primaryProduct!.category,
      primaryProduct!.name,
    );

    const order = manager.create(Order, {
      orderId,
      userId,
      status: OrderStatus.PENDING,
      totalAmount,
      items: orderItems,
    });

    return manager.save(order);
  }

  async findAll(query: QueryOrderDto): Promise<PaginatedResult<Order>> {
    const { page, limit, sortBy, sortOrder, status, dateFrom, dateTo } = query;

    const qb = this.ordersRepository
      .createQueryBuilder('order')
      .leftJoinAndSelect('order.items', 'items')
      .leftJoinAndSelect('items.product', 'product');

    if (status) {
      qb.andWhere('order.status = :status', { status });
    }
    if (dateFrom) {
      qb.andWhere('order.createdAt >= :dateFrom', { dateFrom });
    }
    if (dateTo) {
      qb.andWhere('order.createdAt <= :dateTo', { dateTo });
    }

    const sortColumn = SORTABLE_COLUMNS.includes(sortBy ?? '') ? sortBy! : 'createdAt';
    qb.orderBy(`order.${sortColumn}`, sortOrder);

    qb.skip((page - 1) * limit).take(limit);

    const [data, total] = await qb.getManyAndCount();
    return buildPaginatedResult(data, total, page, limit);
  }

  async findOne(id: number): Promise<Order> {
    const order = await this.ordersRepository.findOne({ where: { id } });
    if (!order) {
      throw new NotFoundException(`Order with id ${id} not found`);
    }
    return order;
  }

  async updateStatus(id: number, dto: UpdateOrderStatusDto): Promise<Order> {
    const order = await this.findOne(id);

    if (order.status === OrderStatus.CANCELLED) {
      throw new BadRequestException('Cannot change the status of a cancelled order.');
    }

    order.status = dto.status;
    return this.ordersRepository.save(order);
  }

  async cancel(id: number): Promise<Order> {
    return this.dataSource.transaction(async (manager) => {
      const order = await manager.findOne(Order, { where: { id } });
      if (!order) {
        throw new NotFoundException(`Order with id ${id} not found`);
      }

      if (order.status === OrderStatus.CANCELLED) {
        throw new BadRequestException('Order is already cancelled.');
      }
      if (order.status === OrderStatus.DELIVERED) {
        throw new BadRequestException('Cannot cancel an order that has already been delivered.');
      }

      for (const item of order.items) {
        await manager.increment(Product, { id: item.productId }, 'stockQuantity', item.quantity);
      }

      order.status = OrderStatus.CANCELLED;
      return manager.save(order);
    });
  }
}
