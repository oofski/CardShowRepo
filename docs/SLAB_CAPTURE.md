# Technical Specification: Guided Slab Capture & Studio Rendering Pipeline

## 1. Objective & Core Constraints

Build a deterministic **Front + Back Slabbed Card Capture & Studio Rendering** pipeline for graded trading cards (e.g., PSA, BGS, SGC, CGC). Users capture photos of the front and back of a slab, and the system automatically detects the slab, corrects perspective distortion, isolates the case cleanly, normalizes lighting, and composites the asset onto a photorealistic studio backdrop with natural contact shadows.

### CRITICAL GUARDRAIL 1: Zero Generative Hallucination

* **DO NOT** pass the card or slab through any generative image-to-image, diffusion, or super-resolution model that synthesizes pixels.
* Serial numbers (e.g., `1/1`), PSA cert numbers, barcodes, QR codes, autographs, and patch fibers **must remain 100% bit-faithful** to the captured sensor pixels.
* All visual enhancement must be achieved through **deterministic computer vision, alpha matting, color/exposure normalization, and layered 2D/WebGL compositing**.

### CRITICAL GUARDRAIL 2: Strict Bandwidth & Storage Budget (Lightweight Assets)

* **DO NOT** upload or store uncompressed camera bitmaps (`PNG`/`TIFF`/`RAW` camera dumps) or unnecessarily store massive multi-gigabyte asset sets.
* **Total Storage Budget per Complete Slab Scan (Front + Back combined, all derivatives):** **Target `< 3.5 MB` total** (Hard ceiling: **`< 6 MB` per card**).
* **Upload Payload Budget:** Downscale and compress captures **on-device prior to network upload** so each raw upload is **`800 KB – 1.8 MB`** (never 15MB+ raw sensor dumps).

## 2. End-to-End Architecture Overview

```
[Guided Camera UI] 
       │ (Client-Side Resize & WebP/JPEG Compression < 1.8MB)
       ▼
[1. Corner Detection & Homography Warp] ──► (Manual 4-Point Fallback UI)
       │
       ▼
[2. Slab Alpha Matting & Bevel Preservation]
       │
       ▼
[3. Color, White-Balance & Glare Normalization]
       │
       ▼
[4. Studio Backdrop & Contact Shadow Compositor]
       │
       ▼
[5. Quality Gate & Cert/QR Verification]
       │
       ▼
[6. Storage Persistence (Compressed Originals + WebP Derivatives)]
```

## 3. Step-by-Step Implementation Instructions

### Step 1: Guided Dual-Side Camera Capture UI & On-Device Pre-Compression

Create a dedicated capture flow that collects both `FRONT` and `BACK` images sequentially into a single `SlabScanSession`.

1. **Viewport & Overlay Guide:**
   * Render a live camera preview (`getUserMedia` on Web/PWA or native camera session on iOS/Android) at high resolution (capped at `3000px` on the longest edge—do not capture 48MP/100MP full-sensor RAW files).
   * Draw an SVG/Canvas target reticle matching standard slab proportions (`~1 : 1.65` aspect ratio, e.g., `81mm x 134mm` for PSA) with safe-margin corner brackets.

2. **Real-Time Pre-Capture Telemetry (30fps lightweight loop):**
   * **Sharpness Check:** Compute Laplacian variance inside the bounding box. Warn `"Hold steady — image blurry"` if below threshold.
   * **Glare Hotspot Check:** Detect clipped pixel clusters (`RGB > 250` covering `> 3%` of the upper label zone). Warn `"Tilt slightly to reduce label glare"`.
   * **Alignment Check:** Run lightweight quad detection on preview frames; turn corner brackets green when detected quad aligns within `±8°` of target frame.

3. **Immediate Client-Side Downscale & Compression (Before Upload):**
   * Immediately resize captured frames on-device so the longest edge is capped at **`2400px`** (more than enough resolution to crop a `1400px` wide slab cleanly).
   * Encode as **`WebP (Quality 88)`** or **`JPEG (Quality 88, MozJPEG)`** with stripped non-essential EXIF bloat, keeping each upload under **`1.5 MB`**.
   * Store temporary blobs in memory/IndexedDB during the session and **purge IndexedDB immediately** after successful upload.

4. **Session State Machine:**
   * States: `CAPTURE_FRONT` $\rightarrow$ `REVIEW_FRONT` $\rightarrow$ `CAPTURE_BACK` $\rightarrow$ `REVIEW_BACK` $\rightarrow$ `PROCESSING` $\rightarrow$ `EDITOR_ADJUST` $\rightarrow$ `COMPLETE`.

### Step 2: 4-Point Corner Detection & Perspective Rectification (Homography)

Transform angled or skewed captures into perfectly rectangular, front-parallel plates.

1. **Automated Quad Detection:**
   * Convert a downsampled working proxy (`800px` height) to grayscale, apply bilateral filter (to preserve slab outer ridge while smoothing background texture), run Canny edge detection + morphological closing, and extract contours.
   * Filter contours by area (`> 25%` of frame), convexity, and aspect ratio (`1.45` to `1.80`). Approximate polygon to 4 vertices (`approxPolyDP`). Scale coordinates back up to full capture resolution.
   * *Optional ML Upgrade:* Use a lightweight keypoint/segmentation ONNX model (`MobileNetV3` / `YOLOv8n-pose` trained on 4 slab outer corners) for dark slabs on dark tables.

2. **Perspective Warp (Homography):**
   * Order detected corners clockwise: `[top-left, top-right, bottom-right, bottom-left]`.
   * Compute homography matrix $H$ mapping detected corners to canonical output dimensions:
     * Standard plate canvas: **`1200px × 1980px`** (preserving exact `1 : 1.65` slab aspect ratio while cutting pixel count by ~36% compared to `1500 × 2475` with zero visible loss on mobile/web).
   * Apply `warpPerspective` using `INTER_LANCZOS4` interpolation to preserve crispness on small text and QR codes.

3. **Mandatory Manual Fallback UI:**
   * Provide an interactive crop screen initialized with the auto-detected 4 points.
   * Allow the user to drag any corner handle with a **2.5x magnifier loupe** offset above their finger/cursor so they can snap precisely to the outer acrylic corners.

### Step 3: Background Removal & Clear Acrylic Edge Preservation

Standard background removers aggressively erase translucent plastic borders. Implement a slab-aware segmentation pipeline:

1. **Geometric Prior Mask:**
   * Because the image is already rectified to `1200px × 1980px`, the slab occupies the known inner region (e.g., inset `32px` margin for outer shadow/bevel bleed).

2. **Alpha Matting Refinement:**
   * Generate a trimap:
     * **Definite Foreground:** Inner `94%` of the rectified slab bounding box.
     * **Definite Background:** Outer `2%` perimeter outside the slab edge.
     * **Unknown Band:** The `4%` strip straddling the outer acrylic lip and rounded corners.
   * Run alpha matting (`MODNet` / `ViTMatte-S` via ONNX Runtime, or OpenCV GrabCut + guided filter) on the Unknown Band so rounded corners and semi-transparent polycarbonate edges blend cleanly without jagged aliasing or background color halos.

3. **Edge Decontamination:**
   * Perform color decontamination along the `3px` outer alpha fringe so colored tabletop bleed (e.g., wood or green mat reflections) does not tint the clear slab rim.

### Step 4: Lighting, White Balance & Glare Normalization

Ensure the front and back renders look like they were shot under identical, calibrated studio lighting.

1. **Exposure & White Balance Calibration:**
   * Sample neutral reference zones (e.g., white border of the PSA label or neutral card stock if present, or median highlight percentiles) to compute mild white-balance gain (`R/G/B` channel multipliers clamped to `[0.90, 1.10]` to avoid shifting team colors or card parallels).
   * Apply gentle tone-curve normalization (CLAHE on luminance channel `L` in `LAB` color space with a low clip limit `1.2–1.5`) to recover shadow detail inside recessed card wells without washing out blacks.

2. **Front-to-Back Consistency Pass:**
   * Match overall luminance histogram and color temperature between `front_plate` and `back_plate` so toggling between front and back in the UI feels seamless.

3. **Non-Destructive Specular Suppression:**
   * Identify isolated linear glare streaks *only* outside protected OCR/art zones, or apply soft highlight roll-off (`highlights -15%`). Never run inpainting over text, logos, patches, or autographs.

### Step 5: Realistic Studio Compositing Engine

Composite the cleaned slab plate onto a virtual studio stage so it looks physical, grounded, and crisp—not like a flat sticker.

1. **Canvas & Backdrop Layers (Bottom to Top):**
   * **Layer 0 — Studio Backdrop:**
     * Marketplace preset (`#FFFFFF` pure white for eBay/listings).
     * Catalog/Hero preset (subtle radial studio sweep `#F8F9FA` center to `#ECEEF2` edges).
   * **Layer 1 — Ambient Occlusion / Ground Shadow:**
     * Generate a tight, dark, soft-blurred contact shadow directly underneath the slab silhouette (`offsetY: +6px`, `blur: 14px`, `opacity: 0.22`, `#0A0D12`).
   * **Layer 2 — Directional Studio Key Shadow:**
     * Generate a broader, softer cast shadow (`offsetX: +12px`, `offsetY: +22px`, `blur: 38px`, `opacity: 0.14`, `#0A0D12`) to simulate an overhead softbox.
   * **Layer 3 — Rectified & Matted Slab Plate:**
     * Place centered with consistent padding (`~10%` margin on all sides, final output **`1440px × 2200px`**).
   * **Layer 4 — Subtle Bevel Rim & Micro-Reflection Overlay (Optional / Toggleable):**
     * Add a `1px` crisp inner rim highlight (`rgba(255,255,255,0.35)`) traced from the slab alpha mask edge to accentuate the physical thickness of the acrylic case.
     * Optionally blend a very low-opacity (`3%–5%`, `screen` blend mode) diagonal softbox gradient reflection across the slab face—automatically masked out over the barcode/QR region.

### Step 6: Automated Quality Gate & Metadata Extraction

Before marking a render as `READY`, run validation checks:

1. **Barcode / QR & Cert Verification:**
   * Crop the PSA label region (top `18%` of front and back plates).
   * Decode the QR code and Code-128 barcode on the back plate using `ZXing` / `zbar` / `BarcodeDetector API`.
   * Run OCR on the front cert number and verify `front_cert_number === back_barcode_cert_number`. If mismatched or unreadable, prompt the user to re-shoot or confirm manually.

2. **Resolution & Sharpness Gate:**
   * Reject/warn if effective cropped slab resolution is below `900px` wide or blur score falls below threshold.

### Step 7: Storage Schema, Compression & Lifecycle Policy

Keep storage footprints tiny, predictable, and fast to load across mobile networks.

#### 1. Smart Derivative Strategy (No Bloated Uncompressed PNGs)
* **Do NOT** store uncompressed lossless PNGs (`15MB–40MB` each). Use **Lossy WebP (`Q85–Q88`)** and **MozJPEG (`Q85`)**, which preserve razor-sharp text and gradients at **10x–20x smaller file sizes**.
* **Generate `studio_white` on-demand** via edge image transformation (e.g., Cloudflare Images / imgproxy) or only at marketplace export time instead of storing duplicate full-res white and catalog renders for every item.

#### 2. Generated Asset Derivatives & Target File Sizes (per side: `front` and `back`)

| Key | Dimensions | Format & Encoding | Target Size | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `raw_original` | Max `2400px` long edge | WebP (`Q85`) or JPEG (`Q85`) | **`~600 KB – 1.2 MB`** | Audit trail / re-crop source (moved to cold storage after 30 days) |
| `studio_catalog` | `1440 × 2200` | WebP (`Q86`) | **`~220 KB – 400 KB`** | Primary high-res gallery & zoom view |
| `thumb` | `360 × 550` | WebP (`Q80`) | **`~25 KB – 45 KB`** | Grid cards, search lists, and front/back switcher |
| *(On-Demand)* `marketplace_white` | `1440 × 2200` | JPEG (`Q88`) | **`~250 KB – 450 KB`** | Generated dynamically only when exporting to eBay/Shopify |

> **Total Footprint per Card (Front + Back combined):** **`~1.8 MB – 3.2 MB` total** (compared to `50MB–100MB+` with uncompressed pipelines).

#### 3. Storage Lifecycle & Caching Rules
* **Aggressive CDN Caching:** Serve `studio_catalog` and `thumb` with `Cache-Control: public, max-age=31536000, immutable` (using content-hashed filenames on re-renders) so repeat views cost zero egress bandwidth.
* **Cold Storage Tiering for Originals:** Automatically transition `raw_original` objects to Infrequent Access / Archive tier (e.g., R2 Infrequent Access or S3 Glacier Instant Retrieval) after **30 days**, since re-cropping rarely happens after initial intake.
* **Temporary Buffer Cleanup:** Delete any intermediate canvas buffers, trimaps, or debug masks immediately in memory/worker temp storage once the final WebP derivatives are written.

#### 4. Suggested Data Model (`SlabRenderRecord`)

```json
{
  "scan_id": "uuid-v4",
  "inventory_item_id": "string",
  "cert_number": "172129604",
  "grader": "PSA",
  "total_storage_bytes": 2415000,
  "quad_corners": {
    "front": [[x1, y1], [x2, y2], [x3, y3], [x4, y4]],
    "back": [[x1, y1], [x2, y2], [x3, y3], [x4, y4]]
  },
  "render_settings": {
    "backdrop_preset": "studio_catalog",
    "shadow_intensity": 1.0,
    "glare_suppression": true,
    "bevel_highlight": true
  },
  "assets": {
    "front": {
      "raw_url": ".../front_raw.webp",
      "studio_catalog_url": ".../front_studio_v1.webp",
      "thumb_url": ".../front_thumb_v1.webp"
    },
    "back": {
      "raw_url": ".../back_raw.webp",
      "studio_catalog_url": ".../back_studio_v1.webp",
      "thumb_url": ".../back_thumb_v1.webp"
    }
  },
  "qa_checks": {
    "cert_match": true,
    "blur_score": 0.91,
    "glare_warning": false
  }
}
```

## 4. Recommended Tech Stack by Execution Target

* **Client-Side (Browser / PWA / React Native):**
  * Image downscaling & WebP encoding before upload: `OffscreenCanvas` / `createImageBitmap` (Web) or native `UIImage` / `Bitmap` compression (Mobile).
  * Corner detection & homography: `OpenCV.js` (WASM) or native `Vision` (iOS) / `ML Kit` (Android).
  * Compositing & real-time preview: `HTML5 Canvas 2D` / `WebGL` shader for instant shadow + backdrop toggles without server round-trips.
* **Server-Side Worker (Python / Node.js):**
  * Image processing & homography: `opencv-python-headless` + `pyvips` / `Pillow` (use `libvips` / `pyvips` for streaming low-RAM image resizing and fast WebP encoding).
  * Alpha matting: `ONNX Runtime` with `ViTMatte-S` or `MODNet`.
  * Barcode/QR verification: `pyzbar` + `zxing-cpp`.

## 5. Acceptance Criteria for Engineering Team

1. **Data & Storage Ceiling:** Total stored size across all front + back files for a single slab **must average `< 3.5 MB`** and never exceed `6 MB`. Individual thumbnails must be `< 50 KB`, and full studio views must be `< 450 KB`.
2. **Client Pre-Compression:** Raw camera captures are resized (`<= 2400px`) and compressed (`<= 1.5 MB`) on the user's device **before** hitting the upload API.
3. **Speed:** End-to-end processing time from photo capture to rendered preview is **under 2.5 seconds**, and manual 4-corner adjustments re-render in **under 300ms**.
4. **Alignment:** Front and back renders align pixel-for-pixel in outer slab dimensions (`1200 × 1980` inside `1440 × 2200` frame) so switching thumbnails produces zero layout jump.
5. **Fidelity:** Cert numbers, QR codes, autographs, and surface textures show zero AI artifacts or compression blocking when inspected at 100% zoom.