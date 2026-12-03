import type { Request, Response } from "express";
import type { AiGateway } from "../gateway/aiGateway";

/**
 * GET /api/ai/status. Returns exactly `{available}` or `{available:false, try}`.
 * Never counts, limits, remaining quota, model or mode (design §16.5 item 8).
 * "Unavailable" also covers a server with no API key (the gateway asks its provider, a local check
 * that never contacts the service), and credentials or a model the service rejected recently, until the
 * key changes or the hold expires. No status check sends a request. The key is never part of any answer.
 */
export function createStatusHandler(getGateway: () => Pick<AiGateway, "available">) {
  return (_req: Request, res: Response): void => {
    const state = getGateway().available();
    res.set("Cache-Control", "no-store");
    res.json(state.available ? { available: true } : { available: false, try: state.try });
  };
}
