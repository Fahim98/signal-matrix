import type { IncomingMessage, ServerResponse } from 'node:http';
import { createVercelHandler } from '../server/vercel.mjs';

const handler = createVercelHandler();

/** Vercel Serverless Function entrypoint handling all `/api/*` requests. */
export default async function (req: IncomingMessage, res: ServerResponse): Promise<void> {
  await handler(req, res);
}
