import type { RouteLike } from '@discordjs/rest';
import { CDN, REST, type RequestData } from '@discordjs/rest';
import type { APIUser } from 'discord-api-types/v10';

export class RestClient {
  readonly raw: REST;
  readonly cdn: CDN;

  constructor(token: string) {
    this.raw = new REST({ version: '10' }).setToken(token);
    this.cdn = new CDN();
  }

  userAvatar(user: APIUser, options?: Parameters<CDN['avatar']>[2]): string {
    if (user.avatar) return this.cdn.avatar(user.id, user.avatar, options);
    const index = user.discriminator === '0' ? Number((BigInt(user.id) >> 22n) % 6n) : Number(user.discriminator) % 5;
    return this.cdn.defaultAvatar(index);
  }

  get<T = unknown>(route: RouteLike, options?: Pick<RequestOptions, 'query'>): Promise<T> {
    return this.raw.get(route, options) as Promise<T>;
  }

  post<T = unknown>(route: RouteLike, options?: RequestOptions): Promise<T> {
    return this.raw.post(route, options) as Promise<T>;
  }

  put<T = unknown>(route: RouteLike, options?: RequestOptions): Promise<T> {
    return this.raw.put(route, options) as Promise<T>;
  }

  patch<T = unknown>(route: RouteLike, options?: RequestOptions): Promise<T> {
    return this.raw.patch(route, options) as Promise<T>;
  }
}

type RequestOptions = Pick<RequestData, 'body' | 'query' | 'files'>;
