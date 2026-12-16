export type DomainErrorContext = Record<string, unknown>;

export abstract class DomainException extends Error {
  readonly code: string;
  readonly context: DomainErrorContext;

  protected constructor(message: string, code: string, context: DomainErrorContext = {}) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.context = context;
    Object.setPrototypeOf(this, new.target.prototype);
  }

  toJSON(): { code: string; message: string; context: DomainErrorContext } {
    return {
      code: this.code,
      message: this.message,
      context: this.context,
    };
  }
}
