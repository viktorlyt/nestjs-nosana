import { Module } from '@nestjs/common';
import { NosanaModule } from 'nestjs-nosana';
import { ExtractController } from './extract.controller';
import { ExtractService } from './extract.service';

@Module({
  imports: [NosanaModule.forRoot({ apiKey: process.env.NOSANA_API_KEY })],
  controllers: [ExtractController],
  providers: [ExtractService],
})
export class AppModule {}
