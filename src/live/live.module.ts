import { Global, Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { LiveHub } from './live.hub';
import { LiveInterceptor } from './live.interceptor';

/** Partout disponible. La porte d'entrée (LiveGateway) est dans AuthModule, qui sait lire un jeton. */
@Global()
@Module({ providers: [LiveHub, { provide: APP_INTERCEPTOR, useClass: LiveInterceptor }], exports: [LiveHub] })
export class LiveModule {}
