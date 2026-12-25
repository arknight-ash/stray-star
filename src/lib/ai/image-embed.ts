import path from 'node:path';
import { env, AutoProcessor, CLIPVisionModel, RawImage } from '@huggingface/transformers';
import { IMAGE_EMBED_DIM } from '../constants';
import { log } from '../logger';

/**
 * 本地 CLIP 图像编码（512 维，Xenova/clip-vit-base-patch32 视觉塔，q8 量化）。
 *
 * 为什么是本地模型而不是云端多模态 API：
 * 1. 识别要解决的是「同一张照片必须稳定得到同一个向量」，而视觉语言模型每次
 *    写出的中文特征措辞都不同，文本向量天然不稳；
 * 2. CLIP 输出的是图像本身的特征，同图余弦 = 1.000，不同个体有明显间隔；
 * 3. 视觉塔只有约 89MB，CPU 单次编码约 50ms，无网络也能跑（首次需缓存模型）。
 *
 * 模型缓存默认放在项目 .models/（已进 .gitignore），可通过 CLIP_CACHE_DIR 改路径；
 * 首次下载走 hf-mirror（HF_ENDPOINT 可覆盖）。任何失败都返回 null，由识别链路降级，
 * 绝不把异常抛给业务层。
 */

const MODEL_ID = process.env.CLIP_MODEL_ID || 'Xenova/clip-vit-base-patch32';

interface ClipRuntime {
  processor: Awaited<ReturnType<typeof AutoProcessor.from_pretrained>>;
  model: Awaited<ReturnType<typeof CLIPVisionModel.from_pretrained>>;
}

let runtime: ClipRuntime | null = null;
let loading: Promise<ClipRuntime | null> | null = null;
let failed = false;

function configureEnv(): void {
  env.allowLocalModels = true;
  env.allowRemoteModels = true;
  env.remoteHost = process.env.HF_ENDPOINT || 'https://hf-mirror.com/';
  env.cacheDir = process.env.CLIP_CACHE_DIR || path.join(process.cwd(), '.models');
}

async function loadRuntime(): Promise<ClipRuntime | null> {
  if (runtime) return runtime;
  if (failed) return null;
  if (loading) return loading;

  loading = (async () => {
    try {
      configureEnv();
      const [processor, model] = await Promise.all([
        AutoProcessor.from_pretrained(MODEL_ID, { dtype: 'q8' }),
        CLIPVisionModel.from_pretrained(MODEL_ID, { dtype: 'q8' }),
      ]);
      runtime = { processor, model };
      log.info('ai.clip_ready', { model: MODEL_ID, dim: IMAGE_EMBED_DIM });
      return runtime;
    } catch (err) {
      failed = true;
      log.warn('ai.clip_unavailable', {
        model: MODEL_ID,
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    } finally {
      loading = null;
    }
  })();
  return loading;
}

/** 把 CLIP 输出归一化成单位向量，保证 pgvector 的 <=> 余弦距离口径一致 */
function normalizeVec(raw: Float32Array | number[]): number[] {
  const v = Array.from(raw, (x) => (Number.isFinite(x) ? x : 0));
  const norm = Math.sqrt(v.reduce((acc, x) => acc + x * x, 0));
  if (norm === 0) return new Array(IMAGE_EMBED_DIM).fill(0);
  return v.map((x) => x / norm);
}

/** 从图片字节算 512 维 CLIP 图像向量；模型不可用返回 null */
export async function encodeImage(bytes: Uint8Array): Promise<number[] | null> {
  const rt = await loadRuntime();
  if (!rt) return null;
  try {
    const image = await RawImage.fromBlob(new Blob([Buffer.from(bytes)]));
    const input = await rt.processor(image);
    const output = await rt.model(input);
    const embeds = output.image_embeds;
    if (!embeds || embeds.dims[1] !== IMAGE_EMBED_DIM) {
      throw new Error(`CLIP 输出维度异常：${embeds?.dims?.join('×') ?? '空'}`);
    }
    return normalizeVec(embeds.data);
  } catch (err) {
    log.warn('ai.clip_encode_failed', {
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

/** 便捷入口：从本地文件路径编码（种子/回填用） */
export async function encodeImageFile(filePath: string): Promise<number[] | null> {
  const rt = await loadRuntime();
  if (!rt) return null;
  try {
    const image = await RawImage.read(filePath);
    const input = await rt.processor(image);
    const output = await rt.model(input);
    const embeds = output.image_embeds;
    if (!embeds || embeds.dims[1] !== IMAGE_EMBED_DIM) {
      throw new Error(`CLIP 输出维度异常：${embeds?.dims?.join('×') ?? '空'}`);
    }
    return normalizeVec(embeds.data);
  } catch (err) {
    log.warn('ai.clip_encode_failed', {
      file: filePath,
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

/** 个体级图像向量 = 该个体所有照片 CLIP 向量的均值再归一化 */
export function averageImageEmbeddings(vectors: number[][]): number[] {
  if (vectors.length === 0) return new Array(IMAGE_EMBED_DIM).fill(0);
  const sum = new Array(IMAGE_EMBED_DIM).fill(0);
  for (const v of vectors) {
    for (let i = 0; i < IMAGE_EMBED_DIM; i += 1) sum[i] += v[i] ?? 0;
  }
  return normalizeVec(sum);
}
