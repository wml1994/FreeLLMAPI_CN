import { OpenAICompatProvider } from './openai-compat.js';

export const BLOCKRUN_BASE_URL = 'https://api.blockrun.ai/v1';

/** API-key gateway, NOT the separate wallet/x402 endpoint. Only tested $0
 * routes enter the signed catalog; the public roster also includes paid IDs. */
export class BlockRunProvider extends OpenAICompatProvider {
  constructor() {
    super({
      platform: 'blockrun', name: 'BlockRun', baseUrl: BLOCKRUN_BASE_URL,
      validateUrl: `${BLOCKRUN_BASE_URL}/account`, strictIdentity: true,
    });
  }
}
