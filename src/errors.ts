export class NosanaError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'NosanaError';
  }
}

export class NosanaConfigError extends NosanaError {
  constructor(message: string) {
    super(message);
    this.name = 'NosanaConfigError';
  }
}

export class NosanaTimeoutError extends NosanaError {
  constructor(message: string) {
    super(message);
    this.name = 'NosanaTimeoutError';
  }
}
