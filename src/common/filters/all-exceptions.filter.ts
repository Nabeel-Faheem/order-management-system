import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { QueryFailedError } from 'typeorm';

interface ErrorBody {
  statusCode: number;
  timestamp: string;
  path: string;
  method: string;
  message: string | string[];
  error: string;
}

const MYSQL_DUPLICATE_ENTRY = 1062;
const MYSQL_FK_NO_REFERENCED_ROW = 1452;
const MYSQL_FK_ROW_IS_REFERENCED = 1451;

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const { status, message, error } = this.resolveException(exception);

    const body: ErrorBody = {
      statusCode: status,
      timestamp: new Date().toISOString(),
      path: request.url,
      method: request.method,
      message,
      error,
    };

    if (status >= 500) {
      this.logger.error(
        `${request.method} ${request.url} -> ${status}`,
        exception instanceof Error ? exception.stack : String(exception),
      );
    }

    response.status(status).json(body);
  }

  private resolveException(exception: unknown): {
    status: number;
    message: string | string[];
    error: string;
  } {
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const response = exception.getResponse();

      if (typeof response === 'string') {
        return { status, message: response, error: exception.name };
      }

      const responseObj = response as Record<string, unknown>;
      return {
        status,
        message: (responseObj.message as string | string[]) ?? exception.message,
        error: (responseObj.error as string) ?? exception.name,
      };
    }

    if (exception instanceof QueryFailedError) {
      const driverError = (exception as any).driverError ?? {};
      const errno = driverError.errno;

      if (errno === MYSQL_DUPLICATE_ENTRY) {
        return {
          status: HttpStatus.CONFLICT,
          message: 'Duplicate entry — resource already exists.',
          error: 'Conflict',
        };
      }

      if (errno === MYSQL_FK_ROW_IS_REFERENCED) {
        return {
          status: HttpStatus.CONFLICT,
          message: 'Cannot delete: this resource is referenced by existing records.',
          error: 'Conflict',
        };
      }

      if (errno === MYSQL_FK_NO_REFERENCED_ROW) {
        return {
          status: HttpStatus.BAD_REQUEST,
          message: 'Invalid reference: the related resource does not exist.',
          error: 'Bad Request',
        };
      }

      return {
        status: HttpStatus.INTERNAL_SERVER_ERROR,
        message: 'Database error occurred.',
        error: 'Internal Server Error',
      };
    }

    return {
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      message: 'Internal server error',
      error: 'Internal Server Error',
    };
  }
}
