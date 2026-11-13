export class ExpressionError extends Error {
  constructor(
    message: string,
    /** Character offset in the expression source, when known. */
    readonly position?: number
  ) {
    super(message)
    this.name = "ExpressionError"
  }
}
