import { Body, Controller, Get, HttpCode, HttpException, Param, Post } from '@nestjs/common';
import { ExtractService } from './extract.service';
import { NosanaError } from 'nestjs-nosana';

@Controller()
export class ExtractController {
  constructor(private readonly extract: ExtractService) {}

  @Get('health')
  health() {
    return { ok: true, deployment: this.extract.currentDeploymentId() };
  }

  /** GPU markets with prices, cheapest first. */
  @Get('markets')
  markets() {
    return this.run(() => this.extract.markets());
  }

  /** Credit balance. */
  @Get('credits')
  credits() {
    return this.run(() => this.extract.credits());
  }

  /** The sample invoices (fake data). */
  @Get('samples')
  samples() {
    return this.extract.listSamples();
  }

  @Get('samples/:name')
  sample(@Param('name') name: string) {
    return this.run(async () => ({ name, text: this.extract.readSample(name) }));
  }

  /** Start a model on a Nosana GPU. Body (optional): { market?, template?, timeoutMinutes? } */
  @Post('deployments')
  start(@Body() body: { market?: string; template?: string; timeoutMinutes?: number } = {}) {
    return this.run(() => this.extract.startDeployment(body ?? {}));
  }

  @Get('deployments/:id')
  status(@Param('id') id: string) {
    return this.run(() => this.extract.status(id));
  }

  /** Stop a deployment. */
  @Post('deployments/:id/stop')
  @HttpCode(200)
  stop(@Param('id') id: string) {
    return this.run(() => this.extract.stop(id));
  }

  /**
   * Extract fields from an invoice or receipt.
   * Body: { text: string } or { sample: "sample-invoice-1" }.
   * Optional: { deploymentId } to use a deployment started earlier.
   * If no deployment is given and none is running, one is started and stopped after the request.
   */
  @Post('extract')
  @HttpCode(200)
  doExtract(@Body() body: { text?: string; sample?: string; deploymentId?: string }) {
    return this.run(() => this.extract.extract(body ?? {}));
  }

  private async run<T>(fn: () => Promise<T> | T): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof HttpException) throw err;
      const status = err instanceof NosanaError && err.status && err.status >= 400 && err.status < 600 ? 502 : 400;
      throw new HttpException({ error: (err as Error).message }, err instanceof NosanaError ? 502 : status);
    }
  }
}
