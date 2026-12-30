import { DynamicModule, Module, Provider } from '@nestjs/common';
import { NOSANA_OPTIONS, NosanaModuleAsyncOptions, NosanaModuleOptions } from './interfaces';
import { NosanaService } from './nosana.service';

@Module({})
export class NosanaModule {
  /** Register the module with options, for example `NosanaModule.forRoot({ apiKey: process.env.NOSANA_API_KEY })`. */
  static forRoot(options: NosanaModuleOptions = {}): DynamicModule {
    return {
      module: NosanaModule,
      providers: [{ provide: NOSANA_OPTIONS, useValue: options }, NosanaService],
      exports: [NosanaService],
    };
  }

  /** Register the module with options from a factory, for example NestJS ConfigService. */
  static forRootAsync(options: NosanaModuleAsyncOptions): DynamicModule {
    const provider: Provider = {
      provide: NOSANA_OPTIONS,
      useFactory: options.useFactory,
      inject: options.inject ?? [],
    };
    return {
      module: NosanaModule,
      imports: options.imports ?? [],
      providers: [provider, NosanaService],
      exports: [NosanaService],
    };
  }
}
