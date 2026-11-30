import fs from 'node:fs';
import path from 'node:path';
import {
  createOrGetModelRecord,
  createUlid,
  loadConfig,
  nowIso,
  openDatabase,
  sha256Text,
} from '@hma/api';
import { PROMPT_V1 } from '@hma/shared';

interface CliArgs {
  provider: string;
  modelId: string;
  displayName: string;
  modelVersion?: string;
  promptVersion: string;
  fromHtml?: string;
  temperature: number;
  maxTokens: number;
}

function parseArgs(argv: string[]): CliArgs {
  const map = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (!key?.startsWith('--')) continue;
    const val = argv[i + 1];
    if (val && !val.startsWith('--')) {
      map.set(key.slice(2), val);
      i++;
    } else {
      map.set(key.slice(2), 'true');
    }
  }

  const provider = map.get('provider') ?? 'openrouter';
  const modelId = map.get('model-id');
  const displayName = map.get('display-name') ?? modelId;

  if (!modelId || !displayName) {
    throw new Error(
      'Usage: pnpm cli:generate -- --provider <openrouter|openai|anthropic|gemini|manual> --model-id <id> --display-name <name> [--from-html <file.html>] [--prompt-version v1.0.0]',
    );
  }

  return {
    provider,
    modelId,
    displayName,
    modelVersion: map.get('model-version'),
    promptVersion: map.get('prompt-version') ?? PROMPT_V1.version,
    fromHtml: map.get('from-html'),
    temperature: Number(map.get('temperature') ?? 0.2),
    maxTokens: Number(map.get('max-tokens') ?? 8192),
  };
}

function extractHtmlBlock(rawText: string): string {
  const fenced = rawText.match(/```html\s*([\s\S]*?)```/i);
  if (fenced?.[1]) return fenced[1].trim();
  const generic = rawText.match(/```\s*([\s\S]*?)```/);
  if (generic?.[1] && generic[1].includes('<html')) return generic[1].trim();
  return rawText.trim();
}

export function scanGeneratedHtmlSafety(html: string): string[] {
  const warnings: string[] = [];
  if (/<script[^>]+src\s*=\s*["']https?:\/\//i.test(html)) {
    warnings.push('External HTTP script tag detected; verify offline/CSP safety before rendering.');
  }
  if (/\bfetch\s*\(|\bXMLHttpRequest\b|\bWebSocket\b/i.test(html)) {
    warnings.push('Network call primitive detected inside generated HTML/JS.');
  }
  if (/\beval\s*\(|new\s+Function\s*\(/i.test(html)) {
    warnings.push('Dynamic code evaluation (eval / new Function) detected.');
  }
  return warnings;
}

async function callProviderApi(
  args: CliArgs,
  promptText: string,
): Promise<{ rawText: string; requestId: string | null }> {
  if (args.fromHtml) {
    const content = fs.readFileSync(path.resolve(args.fromHtml), 'utf8');
    return { rawText: content, requestId: 'manual-file-import' };
  }

  if (args.provider === 'openrouter') {
    const apiKey = process.env.OPENROUTER_API_KEY?.trim();
    if (!apiKey) throw new Error('OPENROUTER_API_KEY is not set in environment.');
    const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: args.modelId,
        temperature: args.temperature,
        max_tokens: args.maxTokens,
        messages: [
          {
            role: 'system',
            content:
              'Return a single self-contained HTML5 HyperFrames animation file inside a ```html code block. Do not include external trackers or network calls.',
          },
          { role: 'user', content: promptText },
        ],
      }),
    });
    if (!res.ok) {
      throw new Error(`OpenRouter request failed (${res.status}): ${await res.text()}`);
    }
    const json = (await res.json()) as {
      id?: string;
      choices?: Array<{ message?: { content?: string } }>;
    };
    const rawText = json.choices?.[0]?.message?.content ?? '';
    return { rawText, requestId: json.id ?? null };
  }

  if (args.provider === 'openai') {
    const apiKey = process.env.OPENAI_API_KEY?.trim();
    if (!apiKey) throw new Error('OPENAI_API_KEY is not set in environment.');
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: args.modelId,
        temperature: args.temperature,
        max_completion_tokens: args.maxTokens,
        messages: [
          {
            role: 'system',
            content:
              'Return a single self-contained HTML5 HyperFrames animation file inside a ```html code block.',
          },
          { role: 'user', content: promptText },
        ],
      }),
    });
    if (!res.ok) {
      throw new Error(`OpenAI request failed (${res.status}): ${await res.text()}`);
    }
    const json = (await res.json()) as {
      id?: string;
      choices?: Array<{ message?: { content?: string } }>;
    };
    return {
      rawText: json.choices?.[0]?.message?.content ?? '',
      requestId: json.id ?? null,
    };
  }

  throw new Error(
    `Provider "${args.provider}" requires --from-html <path> or openrouter/openai adapter.`,
  );
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const config = loadConfig();
  const db = openDatabase({
    databasePath: config.databasePath,
    initialEloRating: config.eloInitialRating,
  });

  try {
    const prompt = db
      .prepare<[string], { id: string; prompt_text: string }>(
        'SELECT id, prompt_text FROM prompts WHERE version = ?',
      )
      .get(args.promptVersion);
    if (!prompt) {
      throw new Error(`Prompt version "${args.promptVersion}" not found in database.`);
    }

    const modelResult = createOrGetModelRecord(db, config, {
      provider: args.provider,
      providerModelId: args.modelId,
      displayName: args.displayName,
      modelVersion: args.modelVersion ?? null,
      isActive: true,
      isDemo: false,
    });

    const generationId = createUlid();
    const outDir = path.resolve(process.cwd(), 'data', 'generations', generationId);
    fs.mkdirSync(outDir, { recursive: true });

    const { rawText, requestId } = await callProviderApi(args, prompt.prompt_text);
    const rawPath = path.join(outDir, 'raw-response.txt');
    fs.writeFileSync(rawPath, rawText, 'utf8');

    const html = extractHtmlBlock(rawText);
    const warnings = scanGeneratedHtmlSafety(html);
    if (warnings.length > 0) {
      console.warn('Static HTML safety warnings:', warnings);
    }

    const sourcePath = path.join(outDir, 'index.html');
    fs.writeFileSync(sourcePath, html, 'utf8');
    const sourceHash = sha256Text(html);

    db.prepare(
      `INSERT INTO generations (
        id, model_id, prompt_id, provider_request_id, parameters_json, raw_output_path, source_path,
        status, error_message, is_demo, canonical_model_id, provider_model_id, prompt_version,
        generation_profile_id, source_hash, render_profile_version, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'generated', ?, 0, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      generationId,
      modelResult.id,
      prompt.id,
      requestId,
      JSON.stringify({ temperature: args.temperature, maxTokens: args.maxTokens }),
      path.relative(process.cwd(), rawPath),
      path.relative(process.cwd(), sourcePath),
      warnings.length > 0 ? warnings.join(' | ') : null,
      args.modelId,
      args.modelId,
      args.promptVersion,
      config.generationProfileId,
      sourceHash,
      config.renderProfileVersion,
      nowIso(),
    );

    console.log(
      JSON.stringify(
        {
          generationId,
          modelId: modelResult.id,
          sourcePath: path.relative(process.cwd(), sourcePath),
          warnings,
        },
        null,
        2,
      ),
    );
  } finally {
    db.close();
  }
}

void main();
