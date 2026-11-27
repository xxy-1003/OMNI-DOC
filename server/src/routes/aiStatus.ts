import type { Request, Response } from "express";
import type { AiGateway } from "../gateway/aiGateway";

/**
 * GET /api/ai/status. Returns exactly `{available}` or `{available:false, try}`.
 * Never counts, limits, remaining quota, model or mode (design §16.5 item 8).
 */
export function createStatusHandler(getGateway: () => Pick<AiGateway, "available">) {
  return (_req: Request, res: Response): void => {
    const state = getGateway().available();
    res.set("Cache-Control", "no-store");
    res.json(state.available ? { available: true } : { available: false, try: state.try });
  };
}
