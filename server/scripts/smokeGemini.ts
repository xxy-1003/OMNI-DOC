import "dotenv/config";
import { createGeminiProvider, getChatModel, ProviderError } from "../src/services/aiProvider";

async function main(): Promise<number> {
  if (!process.env.GEMINI_API_KEY?.trim()) {
    console.log("SKIP: GEMINI_API_KEY is not set; live Gemini smoke check not run.");
    return 0;
  }

  const model = await getChatModel();
  const provider = createGeminiProvider({
    getApiKey: () => process.env.GEMINI_API_KEY,
    getModel: () => model,
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const text = await provider.generateJson({
      prompt: 'Reply with only this JSON object: {"ok": true}',
      signal: controller.signal,
    });
    JSON.parse(text);
    console.log(`PASS: model "${model}" returned valid JSON.`);
    return 0;
  } catch (error) {
    if (error instanceof ProviderError && error.kind === "not-found") {
      console.error(`FAIL: model not found: "${model}". Check GEMINI_MODEL or the default model name.`);
    } else if (error instanceof ProviderError) {
      console.error(`FAIL: ${error.kind}: ${error.message}`);
    } else if (error instanceof SyntaxError) {
      console.error(`FAIL: model "${model}" did not return valid JSON.`);
    } else {
      console.error("FAIL: unexpected error.");
    }
    return 1;
  } finally {
    clearTimeout(timer);
  }
}

main().then((code) => {
  process.exitCode = code;
});
