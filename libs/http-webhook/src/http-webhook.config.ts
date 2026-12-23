import {
  ArrayNotEmpty,
  IsArray,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
} from 'class-validator';
import { TransformCommaSeparated } from '@dismissible/nestjs-validation';

/**
 * Injection token for the HTTP webhook configuration.
 */
export const DISMISSIBLE_HTTP_WEBHOOK_CONFIG = Symbol('DISMISSIBLE_HTTP_WEBHOOK_CONFIG');

export enum HttpWebhookEvent {
  CREATE = 'create',
  RETRIEVED = 'retrieved',
  DISMISS = 'dismiss',
  RESTORE = 'restore',
}

/**
 * Every event except `retrieved`, which happens on each read of an existing item.
 */
export const DEFAULT_HTTP_WEBHOOK_EVENTS = [
  HttpWebhookEvent.CREATE,
  HttpWebhookEvent.DISMISS,
  HttpWebhookEvent.RESTORE,
];

export class HttpWebhookConfig {
  /**
   * The endpoint that events are sent to.
   */
  @IsUrl({
    protocols: ['http', 'https'],
    require_protocol: true,
    // Allows hosts such as `localhost` and container names
    require_tld: false,
    // fetch rejects URLs that contain credentials
    disallow_auth: true,
  })
  public readonly url!: string;

  /**
   * The key used to sign requests.
   */
  @IsString()
  @IsNotEmpty()
  public readonly secret!: string;

  /**
   * Optional: The events to send, as an array or a comma-separated string.
   * Defaults to `create`, `dismiss` and `restore`.
   */
  @IsOptional()
  @IsArray()
  @ArrayNotEmpty()
  @IsEnum(HttpWebhookEvent, { each: true })
  @TransformCommaSeparated()
  public readonly events?: HttpWebhookEvent[];
}
