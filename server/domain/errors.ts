/** Error carrying an HTTP status for the admin API error envelope `{success:false,message}`. */
export class HttpError extends Error {
  readonly statusCode: number
  readonly details?: string[]
  constructor(statusCode: number, message: string, details?: string[]) {
    super(message)
    this.name = 'HttpError'
    this.statusCode = statusCode
    if (details) this.details = details
  }
}

export const badRequest = (message: string, details?: string[]) => new HttpError(400, message, details)
export const notFound = (message: string) => new HttpError(404, message)
export const conflict = (message: string) => new HttpError(409, message)
