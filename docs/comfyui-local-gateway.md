# Local ComfyUI as the media provider

`MODEL_GATEWAY_MODE=comfyui` swaps the OpenDesign cloud media gateway for a
local ComfyUI instance. Everything else (Studio UI, MCP tools, job queue,
asset library, thumbnails) is unchanged.

## Enable

```bash
# .env.comfyui (gitignored)
MODEL_GATEWAY_MODE=comfyui
COMFYUI_BASE_URL=http://127.0.0.1:8188
COMFYUI_WORKFLOW_DIR=            # optional: extra workflow templates
COMFYUI_REQUEST_TIMEOUT_MS=30000
```

```bash
node --env-file=.env.comfyui --experimental-strip-types src/entrypoints/api.ts
WORKER_ROLE=media node --env-file=.env.comfyui --experimental-strip-types src/entrypoints/worker.ts
```

Postgres, Redis and an S3-compatible bucket are still required (see
`deploy/docker-compose.yml`). The adapter itself only talks to ComfyUI over
plain HTTP on loopback, so no SSRF allow-list is involved.

## Built-in models

| modelId | modality | workflow |
| --- | --- | --- |
| `qwen-image` | image | Qwen-Image 2.1 text-to-image, 1024x1024, ~50 s |
| `qwen-image-edit` | image | Qwen-Image-Edit 2509 instruction edit, 1 reference image |
| `wan-t2v` | video | Wan 2.1 T2V 1.3B, 832x480, 49 frames @16 fps, 8-10 min on 8 GiB |
| `wan-i2v` | video | Wan 2.1 I2V 1.3B, first-frame conditioning |

Model ids are exposed as `comfyui:<modelId>`.

## Custom workflows

Drop `*.json` API-format graphs into `COMFYUI_WORKFLOW_DIR`. Each file becomes
one model. Optional `_meta` block:

```json
{
  "_meta": {
    "label": "My workflow",
    "modality": "video",
    "mode": "text-to-video",
    "description": "...",
    "supportsImageReference": true,
    "maxInputImages": 1,
    "defaults": { "steps": 20 },
    "filenamePrefix": "openmotion/custom"
  },
  "3": { "class_type": "KSampler", "inputs": { "seed": "{{seed}}" } }
}
```

Tokens substituted into any string input: `{{prompt}}`, `{{negative_prompt}}`,
`{{seed}}`, `{{width}}`, `{{height}}`, `{{steps}}`, `{{cfg}}`, `{{frames}}`,
`{{fps}}`, `{{image}}`, plus any generation parameter name. A string that is
exactly one token keeps the parameter's numeric type.

## Notes

- Video jobs take minutes; the media worker polls every 2 s for up to 15 min
  (`DEFAULT_MAX_POLL_MS` in `src/workers/media-generate.ts`).
- ComfyUI jobs are submitted to the shared queue; cancelling an openmotion job
  does not interrupt an already running ComfyUI prompt.
- `resumableJob()` in `shared/gateway.ts` only allows resume for OpenDesign
  jobs, so a failed ComfyUI job must be re-submitted.
