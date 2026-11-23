declare module "multer" {
  import type { RequestHandler } from "express"
  type Options = { storage?: unknown; limits?: { fileSize?: number; files?: number; fields?: number; fieldSize?: number } }
  interface Multer { single(field: string): RequestHandler; array(field: string, maxCount?: number): RequestHandler }
  interface Factory { (options?: Options): Multer; memoryStorage(): unknown }
  const multer: Factory
  export default multer
}
