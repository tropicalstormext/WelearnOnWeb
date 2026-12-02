import { DemoClient } from "./demo";
import { WelearnClient } from "./welearn";

export const DEMO_MODE = process.env.WLEARN_DEMO === "1";

/** 演示模式返回假客户端，其余情况返回真实客户端。 */
export function createClient(): WelearnClient {
  if (DEMO_MODE) return new DemoClient() as unknown as WelearnClient;
  return new WelearnClient();
}
