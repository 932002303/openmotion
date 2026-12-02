import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Modality, Model } from '../../shared/gateway.ts';
import type { GenerationOption, GenerationOptions } from '../../shared/generation-options.ts';
import {
  GatewayError,
  buildGatewayPollError,
  type GatewayBillingSummary,
  type GatewayCallContext,
  type GatewaySubmitInput,
  type GatewayTaskOutput,
  type GatewayTaskPollResult,
  type PlatformModelGateway,
} from './model-gateway.ts';

/**
 * Local ComfyUI media provider (MODEL_GATEWAY_MODE=comfyui).
 *
 * The adapter talks to a ComfyUI instance over its HTTP API (POST /prompt,
 * GET /history/<id>, GET /queue, GET /view, POST /upload/image). It deliberately
 * bypasses gateway/network.ts: that layer pins public DNS and rejects loopback
 * addresses, which is exactly where a local ComfyUI lives.
 *
 * Every catalog entry is a workflow template: either one of the built-in
 * templates below (verified against ComfyUI 0.46.3) or a JSON file placed in
 * COMFYUI_WORKFLOW_DIR carrying an optional _meta block.
 */

const DEFAULT_BASE_URL = 'http://127.0.0.1:8188';
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const MAX_JSON_BYTES = 8 * 1024 * 1024;
const CATALOG_CACHE_TTL_MS = 30_000;

export type ComfyNode = { class_type: string; inputs: Record<string, unknown> };
export type ComfyGraph = Record<string, ComfyNode>;

export interface ComfyWorkflowBuildInput {
  readonly prompt: string;
  readonly negativePrompt: string;
  readonly seed: number;
  readonly width: number;
  readonly height: number;
  readonly steps: number;
  readonly cfg: number;
  readonly frames: number;
  readonly fps: number;
  /** Reference image name returned by POST /upload/image, usable by LoadImage. */
  readonly imageName?: string;
  readonly parameters: Record<string, unknown>;
}

export interface ComfyWorkflow {
  readonly graph: ComfyGraph;
  readonly filenamePrefix: string;
}

export interface ComfyUiModelSpec {
  readonly modelId: string;
  readonly label: string;
  readonly modality: Modality;
  readonly mode: string;
  readonly description?: string;
  readonly supportsImageReference?: boolean;
  readonly maxInputImages?: number;
  readonly defaults?: Record<string, unknown>;
  readonly nativeOptions?: Record<string, unknown>;
  readonly build: (input: ComfyWorkflowBuildInput) => ComfyWorkflow;
}

export interface ComfyUiGatewayOptions {
  baseUrl?: string;
  /** Directory of extra workflow JSON files; each one adds a catalog model. */
  workflowDir?: string;
  requestTimeoutMs?: number;
  fetcher?: typeof fetch;
  /** Overrides the built-in catalog; used by tests. */
  models?: readonly ComfyUiModelSpec[];
  /** Set false to ignore workflowDir (tests). */
  loadWorkflows?: boolean;
}

// ---------------------------------------------------------------------------
// Parameter coercion
// ---------------------------------------------------------------------------

function asNumber(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function asString(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() !== '' ? value : fallback;
}

function roundTo(value: number, step: number): number {
  return Math.max(step, Math.round(value / step) * step);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function randomSeed(): number {
  return Math.floor(Math.random() * 2 ** 31);
}

// ---------------------------------------------------------------------------
// Built-in workflow templates (verified on ComfyUI 0.46.3, RTX 4060 8 GiB)
// ---------------------------------------------------------------------------

const DEFAULT_NEGATIVE_PROMPT =
  'blurry, low quality, distorted, watermark, text, extra limbs, jpeg artifacts';

/** Qwen-Image 2.1 text-to-image: 1024x1024, 20 steps, about 50 s on an RTX 4060. */
function buildQwenImageT2i(input: ComfyWorkflowBuildInput): ComfyWorkflow {
  const width = roundTo(clamp(input.width, 256, 2048), 16);
  const height = roundTo(clamp(input.height, 256, 2048), 16);
  return {
    filenamePrefix: 'openmotion/t2i',
    graph: {
      '1': { class_type: 'UNETLoader', inputs: { unet_name: 'qwen_image_2.1_int8_convrot.safetensors', weight_dtype: 'default' } },
      '2': { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen3.5_9b_qwen_image_2.1_pe_t2i.int8_convrot.safetensors', type: 'qwen_image', device: 'default' } },
      '3': { class_type: 'VAELoader', inputs: { vae_name: 'qwen_image_2.1_vae_bf16.safetensors' } },
      '4': { class_type: 'CLIPTextEncode', inputs: { text: input.prompt, clip: ['2', 0] } },
      '5': { class_type: 'CLIPTextEncode', inputs: { text: input.negativePrompt, clip: ['2', 0] } },
      '6': { class_type: 'EmptySD3LatentImage', inputs: { width, height, batch_size: 1 } },
      '7': { class_type: 'ModelSamplingAuraFlow', inputs: { model: ['1', 0], shift: 3.1 } },
      '8': {
        class_type: 'KSampler',
        inputs: {
          model: ['7', 0],
          seed: input.seed,
          steps: Math.round(clamp(input.steps, 1, 60)),
          cfg: input.cfg,
          sampler_name: 'euler',
          scheduler: 'simple',
          positive: ['4', 0],
          negative: ['5', 0],
          latent_image: ['6', 0],
          denoise: 1,
        },
      },
      '9': { class_type: 'VAEDecode', inputs: { samples: ['8', 0], vae: ['3', 0] } },
      '10': { class_type: 'SaveImage', inputs: { images: ['9', 0], filename_prefix: 'openmotion/t2i' } },
    },
  };
}

/** Qwen-Image-Edit 2509: instruction editing of one reference image. */
function buildQwenImageEdit(input: ComfyWorkflowBuildInput): ComfyWorkflow {
  if (!input.imageName) {
    throw new GatewayError('invalid_request', 'This ComfyUI model requires a reference image.', { status: 400 });
  }
  const width = roundTo(clamp(input.width, 256, 2048), 16);
  const height = roundTo(clamp(input.height, 256, 2048), 16);
  return {
    filenamePrefix: 'openmotion/edit',
    graph: {
      '1': { class_type: 'UNETLoader', inputs: { unet_name: 'qwen_image_edit_2509_fp8_e4m3fn.safetensors', weight_dtype: 'default' } },
      '2': { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen_2.5_vl_7b_fp8_scaled.safetensors', type: 'qwen_image', device: 'default' } },
      '3': { class_type: 'VAELoader', inputs: { vae_name: 'qwen_image_vae.safetensors' } },
      '4': { class_type: 'LoadImage', inputs: { image: input.imageName } },
      '5': {
        class_type: 'TextEncodeQwenImageEditPlus',
        inputs: { clip: ['2', 0], prompt: input.prompt, vae: ['3', 0], image1: ['4', 0] },
      },
      '6': { class_type: 'CLIPTextEncode', inputs: { text: input.negativePrompt, clip: ['2', 0] } },
      '7': { class_type: 'EmptySD3LatentImage', inputs: { width, height, batch_size: 1 } },
      '8': { class_type: 'ModelSamplingAuraFlow', inputs: { model: ['1', 0], shift: 3.1 } },
      '9': {
        class_type: 'KSampler',
        inputs: {
          model: ['8', 0],
          seed: input.seed,
          steps: Math.round(clamp(input.steps, 1, 60)),
          cfg: input.cfg,
          sampler_name: 'euler',
          scheduler: 'simple',
          positive: ['5', 0],
          negative: ['6', 0],
          latent_image: ['7', 0],
          denoise: 1,
        },
      },
      '10': { class_type: 'VAEDecode', inputs: { samples: ['9', 0], vae: ['3', 0] } },
      '11': { class_type: 'SaveImage', inputs: { images: ['10', 0], filename_prefix: 'openmotion/edit' } },
    },
  };
}

/** Wan 2.1 T2V 1.3B: 832x480, 49 frames at 16 fps (about 8-10 min on an RTX 4060). */
function buildWanTextToVideo(input: ComfyWorkflowBuildInput): ComfyWorkflow {
  const width = roundTo(clamp(input.width, 256, 1280), 16);
  const height = roundTo(clamp(input.height, 256, 1280), 16);
  const length = roundTo(clamp(input.frames, 5, 121), 4);
  return {
    filenamePrefix: 'openmotion/t2v',
    graph: {
      '1': { class_type: 'UNETLoader', inputs: { unet_name: 'wan2.1_t2v_1.3B_fp16.safetensors', weight_dtype: 'default' } },
      '2': { class_type: 'CLIPLoader', inputs: { clip_name: 'umt5_xxl_fp8_e4m3fn_scaled.safetensors', type: 'wan', device: 'default' } },
      '3': { class_type: 'VAELoader', inputs: { vae_name: 'wan_2.1_vae.safetensors' } },
      '4': { class_type: 'CLIPTextEncode', inputs: { text: input.prompt, clip: ['2', 0] } },
      '5': { class_type: 'CLIPTextEncode', inputs: { text: input.negativePrompt, clip: ['2', 0] } },
      '6': { class_type: 'EmptyHunyuanLatentVideo', inputs: { width, height, length, batch_size: 1 } },
      '7': {
        class_type: 'KSampler',
        inputs: {
          model: ['1', 0],
          seed: input.seed,
          steps: Math.round(clamp(input.steps, 1, 60)),
          cfg: input.cfg,
          sampler_name: 'uni_pc',
          scheduler: 'simple',
          positive: ['4', 0],
          negative: ['5', 0],
          latent_image: ['6', 0],
          denoise: 1,
        },
      },
      '8': { class_type: 'VAEDecode', inputs: { samples: ['7', 0], vae: ['3', 0] } },
      '9': { class_type: 'CreateVideo', inputs: { images: ['8', 0], fps: input.fps } },
      '10': { class_type: 'SaveVideo', inputs: { video: ['9', 0], filename_prefix: 'openmotion/t2v', format: 'auto' } },
    },
  };
}

/** Wan 2.1 1.3B image-to-video: the reference image becomes the first frame. */
function buildWanImageToVideo(input: ComfyWorkflowBuildInput): ComfyWorkflow {
  if (!input.imageName) {
    throw new GatewayError('invalid_request', 'This ComfyUI model requires a first-frame image.', { status: 400 });
  }
  const width = roundTo(clamp(input.width, 256, 1280), 16);
  const height = roundTo(clamp(input.height, 256, 1280), 16);
  const length = roundTo(clamp(input.frames, 5, 121), 4);
  return {
    filenamePrefix: 'openmotion/i2v',
    graph: {
      '1': { class_type: 'UNETLoader', inputs: { unet_name: 'wan2.1_t2v_1.3B_fp16.safetensors', weight_dtype: 'default' } },
      '2': { class_type: 'CLIPLoader', inputs: { clip_name: 'umt5_xxl_fp8_e4m3fn_scaled.safetensors', type: 'wan', device: 'default' } },
      '3': { class_type: 'VAELoader', inputs: { vae_name: 'wan_2.1_vae.safetensors' } },
      '4': { class_type: 'LoadImage', inputs: { image: input.imageName } },
      '5': { class_type: 'CLIPTextEncode', inputs: { text: input.prompt, clip: ['2', 0] } },
      '6': { class_type: 'CLIPTextEncode', inputs: { text: input.negativePrompt, clip: ['2', 0] } },
      '7': {
        class_type: 'WanImageToVideo',
        inputs: {
          positive: ['5', 0],
          negative: ['6', 0],
          vae: ['3', 0],
          width,
          height,
          length,
          batch_size: 1,
          start_image: ['4', 0],
        },
      },
      '8': {
        class_type: 'KSampler',
        inputs: {
          model: ['1', 0],
          seed: input.seed,
          steps: Math.round(clamp(input.steps, 1, 60)),
          cfg: input.cfg,
          sampler_name: 'uni_pc',
          scheduler: 'simple',
          positive: ['7', 0],
          negative: ['7', 1],
          latent_image: ['7', 2],
          denoise: 1,
        },
      },
      '9': { class_type: 'VAEDecode', inputs: { samples: ['8', 0], vae: ['3', 0] } },
      '10': { class_type: 'CreateVideo', inputs: { images: ['9', 0], fps: input.fps } },
      '11': { class_type: 'SaveVideo', inputs: { video: ['10', 0], filename_prefix: 'openmotion/i2v', format: 'auto' } },
    },
  };
}

const imageFields = (defaultSize: number): GenerationOption[] => [
  { key: 'width', label: 'Width', kind: 'number', default: defaultSize, min: 256, max: 2048, step: 16 },
  { key: 'height', label: 'Height', kind: 'number', default: defaultSize, min: 256, max: 2048, step: 16 },
  { key: 'steps', label: 'Steps', kind: 'number', default: 20, min: 1, max: 60, step: 1 },
  { key: 'cfg', label: 'CFG', kind: 'number', default: 2.5, min: 0, max: 20, step: 0.1 },
  { key: 'seed', label: 'Seed', kind: 'number', default: 0, min: 0, max: 2 ** 31, step: 1 },
  { key: 'negative_prompt', label: 'Negative prompt', kind: 'text' },
];

const videoFields: GenerationOption[] = [
  { key: 'width', label: 'Width', kind: 'number', default: 832, min: 256, max: 1280, step: 16 },
  { key: 'height', label: 'Height', kind: 'number', default: 480, min: 256, max: 1280, step: 16 },
  { key: 'frames', label: 'Frames', kind: 'number', default: 49, min: 5, max: 121, step: 4 },
  { key: 'fps', label: 'FPS', kind: 'number', default: 16, min: 1, max: 30, step: 1 },
  { key: 'steps', label: 'Steps', kind: 'number', default: 20, min: 1, max: 60, step: 1 },
  { key: 'cfg', label: 'CFG', kind: 'number', default: 6, min: 0, max: 20, step: 0.1 },
  { key: 'seed', label: 'Seed', kind: 'number', default: 0, min: 0, max: 2 ** 31, step: 1 },
  { key: 'negative_prompt', label: 'Negative prompt', kind: 'text' },
];

export const BUILTIN_COMFYUI_MODELS: readonly ComfyUiModelSpec[] = [
  {
    modelId: 'qwen-image-t2i',
    label: 'Qwen-Image 2.1 (text to image)',
    modality: 'image',
    mode: 'text-to-image',
    description: 'Local ComfyUI - Qwen-Image 2.1 - 1024x1024 - about 50 s',
    defaults: { width: 1024, height: 1024, steps: 20, cfg: 2.5 },
    nativeOptions: { ratios: { values: ['1:1', '16:9', '9:16'], default: '1:1' } },
    build: buildQwenImageT2i,
  },
  {
    modelId: 'qwen-image-edit',
    label: 'Qwen-Image-Edit 2509 (instruction edit)',
    modality: 'image',
    mode: 'text-to-image',
    description: 'Local ComfyUI - Qwen-Image-Edit 2509 - one reference image',
    supportsImageReference: true,
    maxInputImages: 1,
    defaults: { width: 1024, height: 1024, steps: 20, cfg: 2.5 },
    build: buildQwenImageEdit,
  },
  {
    modelId: 'wan-t2v',
    label: 'Wan 2.1 T2V 1.3B (text to video)',
    modality: 'video',
    mode: 'text-to-video',
    description: 'Local ComfyUI - Wan 2.1 1.3B - 832x480 - 49 frames - 8-10 min on 8 GiB',
    defaults: { width: 832, height: 480, frames: 49, fps: 16, steps: 20, cfg: 6 },
    nativeOptions: { durations: { values: [3, 5], default: 3 } },
    build: buildWanTextToVideo,
  },
  {
    modelId: 'wan-i2v',
    label: 'Wan 2.1 I2V 1.3B (first frame to video)',
    modality: 'video',
    mode: 'text-to-video',
    description: 'Local ComfyUI - Wan 2.1 1.3B - first-frame conditioning',
    supportsImageReference: false,
    maxInputImages: 1,
    defaults: { width: 832, height: 480, frames: 49, fps: 16, steps: 20, cfg: 6 },
    build: buildWanImageToVideo,
  },
];

function generationOptionsFor(spec: ComfyUiModelSpec): GenerationOptions {
  const fields =
    spec.modality === 'image'
      ? imageFields(Number(spec.defaults?.width) || 1024)
      : spec.modality === 'video'
        ? videoFields
        : [];
  return { delivery: 'provider', fields };
}

// ---------------------------------------------------------------------------
// Custom workflow templates (COMFYUI_WORKFLOW_DIR)
// ---------------------------------------------------------------------------

const TOKEN_PATTERN = /\{\{([a-zA-Z0-9_]+)\}\}/g;

function substituteTokens(value: unknown, tokens: Record<string, unknown>): unknown {
  if (typeof value === 'string') {
    const exact = /^\{\{([a-zA-Z0-9_]+)\}\}$/.exec(value);
    if (exact) {
      const replacement = tokens[exact[1]];
      return replacement === undefined ? value : replacement;
    }
    return value.replace(TOKEN_PATTERN, (match, name: string) => {
      const replacement = tokens[name];
      return replacement === undefined ? match : String(replacement);
    });
  }
  if (Array.isArray(value)) return value.map((item) => substituteTokens(item, tokens));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = substituteTokens(item, tokens);
    }
    return out;
  }
  return value;
}

interface WorkflowMeta {
  label?: string;
  modality?: string;
  mode?: string;
  description?: string;
  supportsImageReference?: boolean;
  maxInputImages?: number;
  defaults?: Record<string, unknown>;
  filenamePrefix?: string;
}

function isComfyGraph(value: unknown): value is ComfyGraph {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) return false;
  return entries.every(([, node]) => {
    if (!node || typeof node !== 'object') return false;
    const candidate = node as { class_type?: unknown; inputs?: unknown };
    return typeof candidate.class_type === 'string' && Boolean(candidate.inputs) && typeof candidate.inputs === 'object';
  });
}

function loadWorkflowDir(dir: string): ComfyUiModelSpec[] {
  const specs: ComfyUiModelSpec[] = [];
  let files: string[];
  try {
    files = readdirSync(dir).filter((name) => name.toLowerCase().endsWith('.json'));
  } catch {
    return specs;
  }
  for (const file of files) {
    const modelId = file.replace(/\.json$/i, '');
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/.test(modelId)) continue;
    let parsed: Record<string, unknown>;
    try {
      const raw = readFileSync(join(dir, file), 'utf8');
      if (raw.length > MAX_JSON_BYTES) continue;
      parsed = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      continue;
    }
    const meta = (parsed._meta && typeof parsed._meta === 'object' ? parsed._meta : {}) as WorkflowMeta;
    const graphCandidate: Record<string, unknown> = { ...parsed };
    delete graphCandidate._meta;
    if (!isComfyGraph(graphCandidate)) continue;
    const graph = graphCandidate as ComfyGraph;
    const modality: Modality =
      meta.modality === 'video' || meta.modality === 'audio' || meta.modality === 'image' ? meta.modality : 'image';
    const filenamePrefix =
      typeof meta.filenamePrefix === 'string' && meta.filenamePrefix ? meta.filenamePrefix : 'openmotion/custom';
    specs.push({
      modelId,
      label: typeof meta.label === 'string' && meta.label ? meta.label : modelId,
      modality,
      mode:
        typeof meta.mode === 'string' && meta.mode
          ? meta.mode
          : modality === 'video'
            ? 'text-to-video'
            : modality === 'audio'
              ? 'text-to-audio'
              : 'text-to-image',
      ...(typeof meta.description === 'string' ? { description: meta.description } : {}),
      ...(meta.supportsImageReference !== undefined
        ? { supportsImageReference: Boolean(meta.supportsImageReference) }
        : {}),
      ...(Number.isInteger(meta.maxInputImages) ? { maxInputImages: Number(meta.maxInputImages) } : {}),
      ...(meta.defaults && typeof meta.defaults === 'object' ? { defaults: meta.defaults } : {}),
      build: (input) => ({
        filenamePrefix,
        graph: substituteTokens(graph, {
          prompt: input.prompt,
          negative_prompt: input.negativePrompt,
          seed: input.seed,
          width: input.width,
          height: input.height,
          steps: input.steps,
          cfg: input.cfg,
          frames: input.frames,
          fps: input.fps,
          image: input.imageName ?? '',
          ...input.parameters,
        }) as ComfyGraph,
      }),
    });
  }
  return specs;
}

// ---------------------------------------------------------------------------
// Output discovery
// ---------------------------------------------------------------------------

const MIME_BY_EXTENSION: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
  flac: 'audio/flac',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
};

function extensionOf(filename: string): string {
  const index = filename.lastIndexOf('.');
  return index >= 0 ? filename.slice(index + 1).toLowerCase() : '';
}

export interface ComfyOutputFile {
  readonly filename: string;
  readonly subfolder?: string;
  readonly type?: string;
  readonly metadata?: Record<string, unknown>;
}

function collectOutputFiles(outputs: unknown): ComfyOutputFile[] {
  const files: ComfyOutputFile[] = [];
  if (!outputs || typeof outputs !== 'object') return files;
  for (const nodeOutput of Object.values(outputs as Record<string, unknown>)) {
    if (!nodeOutput || typeof nodeOutput !== 'object') continue;
    for (const value of Object.values(nodeOutput as Record<string, unknown>)) {
      if (!Array.isArray(value)) continue;
      for (const entry of value) {
        if (!entry || typeof entry !== 'object') continue;
        const item = entry as Record<string, unknown>;
        if (typeof item.filename !== 'string' || !item.filename) continue;
        files.push({
          filename: item.filename,
          ...(typeof item.subfolder === 'string' && item.subfolder ? { subfolder: item.subfolder } : {}),
          ...(typeof item.type === 'string' ? { type: item.type } : {}),
          ...(item.metadata && typeof item.metadata === 'object'
            ? { metadata: item.metadata as Record<string, unknown> }
            : {}),
        });
      }
    }
  }
  return files;
}

function pickOutput(files: readonly ComfyOutputFile[], modality: Modality): ComfyOutputFile | undefined {
  const saved = files.filter((file) => !file.type || file.type === 'output');
  const pool = saved.length > 0 ? saved : files;
  if (pool.length === 0) return undefined;
  const preferred =
    modality === 'video'
      ? ['mp4', 'webm', 'mov']
      : modality === 'audio'
        ? ['wav', 'mp3', 'flac', 'm4a', 'ogg']
        : ['png', 'jpg', 'jpeg', 'webp'];
  const match = pool.find((file) => preferred.includes(extensionOf(file.filename)));
  return match ?? pool[0];
}

// ---------------------------------------------------------------------------
// Adapter
// ---------------------------------------------------------------------------

interface ComfyTaskState {
  readonly modelId: string;
  readonly modality: Modality;
  readonly submittedAt: number;
}

export class ComfyUiModelGateway implements PlatformModelGateway {
  readonly providerId = 'comfyui' as const;
  readonly mode = 'comfyui' as const;

  private readonly baseUrl: string;
  private readonly requestTimeoutMs: number;
  private readonly fetcher: typeof fetch;
  private readonly workflowDir?: string;
  private readonly loadWorkflowsEnabled: boolean;
  private readonly fixedModels?: readonly ComfyUiModelSpec[];
  private readonly tasks = new Map<string, ComfyTaskState>();
  private specs: ComfyUiModelSpec[];
  private catalog: Model[] = [];
  private catalogBuiltAt = 0;

  constructor(options: ComfyUiGatewayOptions = {}) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.fetcher = options.fetcher ?? fetch;
    this.workflowDir = options.workflowDir;
    this.loadWorkflowsEnabled = options.loadWorkflows ?? true;
    this.fixedModels = options.models;
    this.specs = this.resolveSpecs();
    this.catalog = this.buildCatalog();
    this.catalogBuiltAt = Date.now();
  }

  private resolveSpecs(): ComfyUiModelSpec[] {
    if (this.fixedModels) return [...this.fixedModels];
    const specs = [...BUILTIN_COMFYUI_MODELS];
    if (this.workflowDir && this.loadWorkflowsEnabled) {
      const seen = new Set(specs.map((spec) => spec.modelId));
      for (const spec of loadWorkflowDir(this.workflowDir)) {
        if (seen.has(spec.modelId)) continue;
        seen.add(spec.modelId);
        specs.push(spec);
      }
    }
    return specs;
  }

  private buildCatalog(): Model[] {
    return this.specs.map((spec) => {
      const model: Model = {
        id: 'comfyui:' + spec.modelId,
        provider: 'comfyui',
        modelId: spec.modelId,
        label: spec.label,
        modality: spec.modality,
        mode: spec.mode,
        source: 'live',
        ...(spec.description ? { description: spec.description } : {}),
        ...(spec.supportsImageReference !== undefined
          ? { supportsImageReference: spec.supportsImageReference }
          : {}),
        ...(spec.maxInputImages !== undefined ? { maxInputImages: spec.maxInputImages } : {}),
        ...(spec.defaults ? { defaults: spec.defaults } : {}),
        ...(spec.nativeOptions ? { nativeOptions: spec.nativeOptions } : {}),
      };
      const options = generationOptionsFor(spec);
      if (options.fields.length > 0) model.generationOptions = options;
      return model;
    });
  }

  private findSpec(modelId: string): ComfyUiModelSpec | undefined {
    const bare = modelId.replace(/^comfyui:/, '');
    return this.specs.find((spec) => spec.modelId === bare);
  }

  private url(path: string): string {
    return this.baseUrl + (path.startsWith('/') ? path : '/' + path);
  }

  private async request(path: string, init: RequestInit = {}, timeoutMs = this.requestTimeoutMs): Promise<Response> {
    try {
      return await this.fetcher(this.url(path), {
        ...init,
        redirect: 'error',
        signal: init.signal ?? AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new GatewayError(
        'provider_error',
        'ComfyUI at ' + this.baseUrl + ' is unreachable: ' + (error instanceof Error ? error.message : String(error)),
        { status: 502, retryable: true },
      );
    }
  }

  private async readJson(response: Response): Promise<Record<string, unknown>> {
    const text = await response.text();
    if (text.length > MAX_JSON_BYTES) {
      throw new GatewayError('provider_error', 'ComfyUI response exceeded the size limit', { status: 502 });
    }
    try {
      return text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      throw new GatewayError('provider_error', 'ComfyUI returned malformed JSON', { status: 502, retryable: true });
    }
  }

  async listMediaModels(_ctx: GatewayCallContext, options?: { refresh?: boolean }): Promise<Model[]> {
    if (options?.refresh || Date.now() - this.catalogBuiltAt > CATALOG_CACHE_TTL_MS) {
      this.specs = this.resolveSpecs();
      this.catalog = this.buildCatalog();
      this.catalogBuiltAt = Date.now();
    }
    return this.catalog.map((model) => ({ ...model }));
  }

  async uploadReference(
    _ctx: GatewayCallContext,
    input: { bytes: Buffer; mimeType: string; idempotencyKey: string },
  ): Promise<{ remoteAssetId: string }> {
    const extension = input.mimeType.split('/')[1]?.replace(/[^a-zA-Z0-9]/g, '') || 'png';
    const stem = input.idempotencyKey.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 60) || 'ref';
    const name = 'openmotion-' + stem + '.' + extension;
    const form = new FormData();
    form.append('image', new Blob([new Uint8Array(input.bytes)], { type: input.mimeType }), name);
    form.append('overwrite', 'true');
    const response = await this.request('/upload/image', { method: 'POST', body: form }, 120_000);
    if (!response.ok) {
      throw new GatewayError(
        'invalid_request',
        'ComfyUI rejected the reference image (HTTP ' + response.status + ')',
        { status: 400 },
      );
    }
    const body = await this.readJson(response);
    const stored = typeof body.name === 'string' && body.name ? body.name : name;
    const subfolder = typeof body.subfolder === 'string' ? body.subfolder : '';
    return { remoteAssetId: subfolder ? subfolder + '/' + stored : stored };
  }

  async submitTask(_ctx: GatewayCallContext, input: GatewaySubmitInput): Promise<{ remoteTaskId: string }> {
    const spec = this.findSpec(input.modelId);
    if (!spec) {
      throw new GatewayError('invalid_request', 'Unknown ComfyUI model: ' + input.modelId, { status: 400 });
    }
    const parameters = input.parameters ?? {};
    const defaults = spec.defaults ?? {};
    const pick = (key: string, fallback: number) => asNumber(parameters[key], asNumber(defaults[key], fallback));
    const imageInput = input.inputs.find((item) => item.role !== 'last_frame') ?? input.inputs[0];
    const buildInput: ComfyWorkflowBuildInput = {
      prompt: input.prompt,
      negativePrompt: asString(parameters.negative_prompt, DEFAULT_NEGATIVE_PROMPT),
      seed: pick('seed', 0) || randomSeed(),
      width: pick('width', spec.modality === 'video' ? 832 : 1024),
      height: pick('height', spec.modality === 'video' ? 480 : 1024),
      steps: pick('steps', 20),
      cfg: pick('cfg', spec.modality === 'video' ? 6 : 2.5),
      frames: pick('frames', 49),
      fps: pick('fps', 16),
      ...(imageInput ? { imageName: imageInput.remoteAssetId } : {}),
      parameters,
    };
    const workflow = spec.build(buildInput);
    const response = await this.request(
      '/prompt',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: workflow.graph, client_id: 'openmotion-' + input.jobId }),
      },
      120_000,
    );
    const body = await this.readJson(response);
    if (!response.ok) {
      const detail = JSON.stringify(body.node_errors ?? body.error ?? {}).slice(0, 800);
      throw new GatewayError('invalid_request', 'ComfyUI rejected the workflow: ' + detail, { status: 400 });
    }
    const promptId = typeof body.prompt_id === 'string' ? body.prompt_id : '';
    if (!promptId) {
      throw new GatewayError('provider_error', 'ComfyUI did not return a prompt id', { status: 502, retryable: true });
    }
    this.tasks.set(promptId, { modelId: spec.modelId, modality: input.modality, submittedAt: Date.now() });
    return { remoteTaskId: promptId };
  }

  async pollTask(
    _ctx: GatewayCallContext,
    input: { modality: Modality; remoteTaskId: string },
  ): Promise<GatewayTaskPollResult> {
    const remoteTaskId = input.remoteTaskId;
    const known = this.tasks.get(remoteTaskId);
    const modality = known?.modality ?? input.modality;

    const historyResponse = await this.request('/history/' + encodeURIComponent(remoteTaskId), {}, 60_000);
    if (historyResponse.status === 404) {
      throw new GatewayError('provider_error', 'ComfyUI does not know this task', { status: 502, retryable: true });
    }
    if (!historyResponse.ok) {
      throw new GatewayError('provider_error', 'ComfyUI history request failed (HTTP ' + historyResponse.status + ')', {
        status: 502,
        retryable: true,
      });
    }
    const history = await this.readJson(historyResponse);
    const entry = history[remoteTaskId];
    if (entry && typeof entry === 'object') {
      const record = entry as Record<string, unknown>;
      const status = (record.status && typeof record.status === 'object' ? record.status : {}) as Record<string, unknown>;
      const statusStr = typeof status.status_str === 'string' ? status.status_str : '';
      if (statusStr === 'error') {
        return {
          remoteTaskId,
          status: 'failed',
          error: buildGatewayPollError({
            modality,
            code: 'provider_error',
            message: describeExecutionError(record) ?? 'ComfyUI reported an execution error',
          }),
        };
      }
      if (statusStr === 'success' || status.completed === true) {
        const files = collectOutputFiles(record.outputs);
        const output = pickOutput(files, modality);
        if (!output) {
          return {
            remoteTaskId,
            status: 'failed',
            error: buildGatewayPollError({
              modality,
              code: 'provider_error',
              message: 'ComfyUI finished without writing an output file',
            }),
          };
        }
        return {
          remoteTaskId,
          status: 'succeeded',
          outputs: [this.toGatewayOutput(output)],
          ...(output.metadata ? { metadata: output.metadata } : {}),
        };
      }
      return { remoteTaskId, status: 'running' };
    }

    const queueResponse = await this.request('/queue', {}, 30_000);
    if (queueResponse.ok) {
      const queueText = await queueResponse.text();
      if (queueText.includes(remoteTaskId)) return { remoteTaskId, status: 'running' };
    }

    // ComfyUI keeps finished prompts in history, so a task missing from both
    // history and the queue never ran, or its history was cleared.
    return {
      remoteTaskId,
      status: 'failed',
      error: buildGatewayPollError({
        modality,
        code: 'media_execution_unknown',
        message: 'ComfyUI no longer reports this task; it may have been interrupted or its history cleared.',
      }),
    };
  }

  private toGatewayOutput(file: ComfyOutputFile): GatewayTaskOutput {
    const query = new URLSearchParams({ filename: file.filename, type: file.type ?? 'output' });
    if (file.subfolder) query.set('subfolder', file.subfolder);
    const mimeType = MIME_BY_EXTENSION[extensionOf(file.filename)] ?? 'application/octet-stream';
    return {
      remoteAssetId: [file.subfolder, file.filename].filter(Boolean).join('/'),
      downloadUrl: this.url('/view?' + query.toString()),
      mimeType,
    };
  }

  async downloadOutput(_ctx: GatewayCallContext, output: GatewayTaskOutput): Promise<ReadableStream<Uint8Array>> {
    if (!output.downloadUrl) {
      throw new GatewayError('provider_error', 'ComfyUI output has no download URL');
    }
    const path = output.downloadUrl.startsWith(this.baseUrl)
      ? output.downloadUrl.slice(this.baseUrl.length)
      : output.downloadUrl;
    const response = await this.request(path, {}, 300_000);
    if (!response.ok || !response.body) {
      throw new GatewayError('provider_error', 'ComfyUI output download failed (HTTP ' + response.status + ')', {
        status: 502,
        retryable: true,
      });
    }
    return response.body;
  }

  async getBillingSummary(_ctx: GatewayCallContext): Promise<GatewayBillingSummary> {
    return { plan: 'local', mediaEntitlement: 'included', hasBalance: true };
  }
}

function describeExecutionError(record: Record<string, unknown>): string | undefined {
  const status = record.status;
  if (!status || typeof status !== 'object') return undefined;
  const messages = (status as Record<string, unknown>).messages;
  if (!Array.isArray(messages)) return undefined;
  for (const message of messages) {
    if (!Array.isArray(message) || message[0] !== 'execution_error') continue;
    const payload = message[1];
    if (payload && typeof payload === 'object') {
      const detail = payload as Record<string, unknown>;
      const text = [detail.node_type, detail.exception_message].filter(
        (value): value is string => typeof value === 'string' && Boolean(value),
      );
      if (text.length > 0) return text.join(': ').slice(0, 500);
    }
  }
  return undefined;
}

export const COMFYUI_PROVIDER_REFERENCE = [
  '# ComfyUI (local)',
  '',
  'OpenMotion talks to a ComfyUI instance on this machine; nothing leaves the host.',
  '',
  '- Base URL: COMFYUI_BASE_URL (default http://127.0.0.1:8188).',
  '- Every catalog entry is a workflow template: four built-in templates ship with the adapter, and any',
  '  *.json file in COMFYUI_WORKFLOW_DIR adds another model.',
  '- Custom workflow files are ComfyUI API graphs ({"1": {"class_type": ..., "inputs": {...}}}) plus an',
  '  optional _meta block: label, modality, mode, supportsImageReference, maxInputImages, defaults,',
  '  filenamePrefix.',
  '- Tokens usable anywhere in a custom graph: {{prompt}}, {{negative_prompt}}, {{seed}}, {{width}},',
  '  {{height}}, {{steps}}, {{cfg}}, {{frames}}, {{fps}}, {{image}}, plus any request parameter name.',
  '- Parameters are passed as generation options in Studio: width, height, frames, fps, steps, cfg, seed,',
  '  negative_prompt.',
].join('\n');
